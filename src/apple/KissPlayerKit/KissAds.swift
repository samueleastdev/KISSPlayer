// Client-side ad insertion, on the Apple stack.
//
// contracts/client-side-ads. The content timeline is UNTOUCHED here: the ads
// are separate media that IMA plays over the top, so unlike the OTNet path
// there is no stitching, no period arithmetic, and the correct conversion for
// a BIF or a chapter list is the IDENTITY. The way that is expressed is that
// a CAI title carries NO ad breaks into the player at all - `adBreaks` stays
// empty, TimeBase.stitchedToSource becomes identity by construction, and the
// break positions are handed to the bar as cue points instead. Getting that
// wrong is the failure the contract is about, and the shape of the data is
// what prevents it rather than a rule somebody has to remember.
//
// Behind canImport so the player still builds without the SDK: the ad module
// is optional, and a checkout with no package resolved must not fail.

import AVFoundation
import Foundation

#if canImport(GoogleInteractiveMediaAds)
import GoogleInteractiveMediaAds
#endif

#if canImport(UIKit)
import UIKit
#endif

/// What the host application is told while ads play.
///
/// This is the ad event family the OTNet path never had - the Apple client
/// draws a badge and emits nothing, which is why parity.json's demo.adEvents
/// claim for avplayer was really about a badge. A CAI player cannot get away
/// with that: the host has to be able to block seeking through a break and
/// report impressions, and neither is possible without events.
public enum KissAdEvent: Equatable {
    /// The ad tag resolved. `cuePoints` are positions on the CONTENT
    /// timeline, in seconds, and `-1` means a postroll whose position is only
    /// known as "the end".
    case loaded(cuePoints: [Double])
    case breakStarted
    case breakEnded
    /// `index` and `count` are the ad's position WITHIN THE POD, which is not
    /// the same number as which break this is - hence `breakIndex` and
    /// `breakCount` alongside them. Both pairs are needed and the contract
    /// is explicit that conflating them is wrong.
    ///
    /// `kind` is preroll / midroll / postroll, worked out from the pod's
    /// scheduled offset rather than its index: the SDKs disagree about
    /// whether a pod index is zero-based and an offset does not.
    case adStarted(index: Int, count: Int, breakIndex: Int, breakCount: Int,
                   kind: String, duration: Double, skippable: Bool)
    case adEnded
    case progress(remaining: Double)
    /// An ad failing is not playback failing. The content must continue.
    case failed(String)
    /// Every ad finished and content should resume.
    case allAdsCompleted
}

#if canImport(GoogleInteractiveMediaAds)

/// IMA, wrapped so the demo never touches the SDK's types.
public final class KissAds: NSObject {
    /// Content playback, which the ads interrupt. The player owns the
    /// AVPlayer; this only asks it to pause and resume.
    public var onPauseContent: (() -> Void)?
    public var onResumeContent: (() -> Void)?
    public var onEvent: ((KissAdEvent) -> Void)?
    public var onLog: ((String) -> Void)?

    private var loader: IMAAdsLoader?
    private var manager: IMAAdsManager?
    private var playhead: IMAAVPlayerContentPlayhead?

    /// True while an ad is on screen. The transport consults this: seeking
    /// during a break is the thing a host is supposed to be able to block.
    public private(set) var isPlayingAd = false

    /// The cue points the tag resolved to, kept so an ad can say WHICH break
    /// it is in. Content-timeline positions; -1 is the postroll.
    private var cuePoints: [Double] = []

    public override init() { super.init() }

    public func attach(player: AVPlayer) {
        playhead = IMAAVPlayerContentPlayhead(avPlayer: player)
        let settings = IMASettings()
        settings.enableDebugMode = false
        // The player draws its own title and controls; the SDK publishing a
        // second Now Playing entry fights with it.
        settings.disableNowPlayingInfo = true
        loader = IMAAdsLoader(settings: settings)
        loader?.delegate = self
    }

    /// Ask for ads. `container` is the view IMA renders into and must be on
    /// screen and the full size of the video.
    public func requestAds(adTag: String,
                           container: UIView,
                           viewController: UIViewController) {
        guard let playhead else {
            onLog?("ads: attach(player:) was not called")
            return
        }
        // NEVER LOG THE TAG. Its query string carries cust_params, a
        // correlator and, in production, identifiers - the same rule as a
        // licence URL. The host is told the length and nothing else.
        onLog?("ads: requesting (\(adTag.count)-character tag)")

        let display = IMAAdDisplayContainer(adContainer: container,
                                            viewController: viewController)
        let request = IMAAdsRequest(adTagUrl: adTag,
                                    adDisplayContainer: display,
                                    contentPlayhead: playhead,
                                    userContext: nil)
        loader?.requestAds(with: request)
    }

    /// MUST be called when the content reaches its end, or a postroll never
    /// fires and nothing reports an error. contracts/client-side-ads.
    public func contentComplete() {
        loader?.contentComplete()
    }

    public func pause() { manager?.pause() }
    public func resume() { manager?.resume() }

    public func stop() {
        manager?.destroy()
        manager = nil
        isPlayingAd = false
    }
}

extension KissAds: IMAAdsLoaderDelegate {
    public func adsLoader(_ loader: IMAAdsLoader, adsLoadedWith data: IMAAdsLoadedData) {
        manager = data.adsManager
        manager?.delegate = self

        let settings = IMAAdsRenderingSettings()
        manager?.initialize(with: settings)

        // Cue points are CONTENT-timeline positions. -1 is IMA's postroll,
        // whose position is "the end" rather than a number, and the bar has
        // to draw that at the right-hand edge rather than at zero.
        let cues = (manager?.adCuePoints as? [Double]) ?? []
        cuePoints = cues
        onLog?("ads: \(cues.count) cue point(s): "
               + cues.map { $0 < 0 ? "end" : String(Int($0)) + "s" }.joined(separator: ", "))
        onEvent?(.loaded(cuePoints: cues))
    }

    public func adsLoader(_ loader: IMAAdsLoader, failedWith data: IMAAdLoadingErrorData) {
        let message = data.adError.message ?? "unknown"
        onLog?("ads: FAILED to load: \(message)")
        // A tag that yields nothing is normal, not fatal. The content plays.
        onEvent?(.failed(message))
        onResumeContent?()
    }
}

extension KissAds {
    /// Where a pod sits in the programme, from its scheduled offset rather
    /// than from its index: the SDKs disagree about whether a pod index is
    /// zero-based and an offset does not. 0 is a preroll, a negative offset
    /// is a postroll - "the end" is not a number - and anything else is a
    /// midroll whose break number is its place in the cue point list.
    fileprivate func place(of pod: IMAAdPodInfo) -> (index: Int, kind: String) {
        let offset = pod.timeOffset
        let kind = offset == 0 ? "preroll" : (offset < 0 ? "postroll" : "midroll")
        if let at = cuePoints.firstIndex(of: offset) { return (at + 1, kind) }
        if kind == "postroll" && !cuePoints.isEmpty { return (cuePoints.count, kind) }
        return (pod.podIndex + 1, kind)
    }
}

extension KissAds: IMAAdsManagerDelegate {
    public func adsManager(_ adsManager: IMAAdsManager, didReceive event: IMAAdEvent) {
        switch event.type {
        case .LOADED:
            adsManager.start()
        case .AD_BREAK_STARTED:
            isPlayingAd = true
            onLog?("ads: ad break started")
            onEvent?(.breakStarted)
        case .AD_BREAK_ENDED:
            isPlayingAd = false
            onLog?("ads: ad break ended")
            onEvent?(.breakEnded)
        case .STARTED:
            if let ad = event.ad {
                let position = ad.adPodInfo.adPosition
                let total = ad.adPodInfo.totalAds
                let place = self.place(of: ad.adPodInfo)
                onLog?("ads: break \(place.index), ad \(position) of \(total), "
                       + "\(Int(ad.duration))s"
                       + (ad.isSkippable ? ", skippable" : ""))
                onEvent?(.adStarted(index: position, count: total,
                                    breakIndex: place.index, breakCount: cuePoints.count,
                                    kind: place.kind,
                                    duration: ad.duration, skippable: ad.isSkippable))
            }
        case .COMPLETE, .SKIPPED:
            onEvent?(.adEnded)
        case .ALL_ADS_COMPLETED:
            onLog?("ads: all ads completed")
            onEvent?(.allAdsCompleted)
        // NOT .PAUSE / .RESUME: those are the AD being paused and resumed,
        // not the content. Content pause and resume arrive as the two
        // delegate callbacks below, and mapping the ad's own pause onto the
        // content was a second, wrong path to the same call.
        default:
            break
        }
    }

    public func adsManager(_ adsManager: IMAAdsManager, didReceive error: IMAAdError) {
        let message = error.message ?? "unknown"
        onLog?("ads: ERROR \(message)")
        onEvent?(.failed(message))
        // An ad that cannot play must not take the content down with it.
        onResumeContent?()
    }

    public func adsManagerDidRequestContentPause(_ adsManager: IMAAdsManager) {
        onPauseContent?()
    }

    public func adsManagerDidRequestContentResume(_ adsManager: IMAAdsManager) {
        onResumeContent?()
    }

    public func adsManager(_ adsManager: IMAAdsManager,
                           adDidProgressToTime mediaTime: TimeInterval,
                           totalTime: TimeInterval) {
        onEvent?(.progress(remaining: max(0, totalTime - mediaTime)))
    }
}

#endif
