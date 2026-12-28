import AVFoundation
#if canImport(UIKit)
import UIKit
#endif
import Foundation

/// KissPlayer, AVPlayer stack.
///
/// One player to rule them all means one API with a native implementation
/// behind it per stack. This is the `avplayer` one: Apple TV, iPhone, iPad.
/// tvOS has no WebKit, so on that platform this is the only option there is.
///
/// An app embeds this and calls it. It does not create an `AVPlayer`, choose
/// seek tolerances, configure an audio session or touch media selection --
/// every one of those is a playback decision, every one of them was learned
/// the hard way, and every one of them belongs here where all Apple clients
/// get it. See contracts/playback-negotiation.
@MainActor
public final class KissPlayer: ObservableObject {

    /// What a host needs to play one protected stream. The player knows
    /// nothing about where these came from -- a mint, a config file, a
    /// hard-coded URL -- which is what keeps content sources out of it.
    public struct DRM {
        public let certificateURL: URL
        public let licenceURL: URL
        public init(certificateURL: URL, licenceURL: URL) {
            self.certificateURL = certificateURL
            self.licenceURL = licenceURL
        }
    }

    @Published public private(set) var player: AVPlayer?
    @Published public private(set) var position: Double = 0
    @Published public private(set) var duration: Double = 0
    @Published public private(set) var isPlaying = false
    /// Subtitle tracks parsed from the master playlist, not AVFoundation's
    /// legible group. See Subtitles.swift for why the native pipeline is
    /// bypassed on stitched streams.
    @Published public private(set) var subtitleTracks: [SubtitleTrack] = []
    @Published public private(set) var selectedSubtitle: SubtitleTrack?
    /// The cue that should be on screen right now, or empty.
    @Published public private(set) var activeCue: String = ""
    /// Scrub thumbnails, once the BIF has loaded. nil means this title has
    /// none, or it has not arrived yet.
    @Published public private(set) var thumbnails: ThumbnailIndex?

    /// Chapters, when the host has them. Positions are STITCHED time, the
    /// same base the playhead reads, because a chapter mark is a place on
    /// the bar the viewer is looking at.
    /// WHAT THIS DEVICE HAS ALREADY TAUGHT US, SUPPLIED BY THE HOST.
    ///
    /// The player never touches storage - `localStorage` on the web,
    /// `UserDefaults` here, a registry section on Roku - so the host loads a
    /// profile and hands it over, which is the one thing
    /// `contracts/player-api` permits an application to be asked for. The web
    /// client takes the same thing as `opts.profile`.
    ///
    /// Set it before `load(...)`. Nil is the supported state and means a set
    /// nobody has measured: no ceiling is applied, which is correct rather
    /// than cautious - inventing a limit from no evidence would retire
    /// renditions this television plays perfectly.
    public var deviceProfile: DeviceProfile?

    @Published public var chapters: [Chapter] = []

    public struct Chapter: Identifiable, Equatable {
        public let id = UUID()
        public let title: String
        public let start: Double
        public init(title: String, start: Double) {
            self.title = title
            self.start = start
        }
    }

    /// Whether the video surface should be showing content.
    ///
    /// False from the moment client-side ads are armed until content actually
    /// starts. AVPlayer RENDERS THE FIRST FRAME OF AN ATTACHED ITEM EVEN
    /// WHILE PAUSED, so with a preroll pending the viewer saw a frame of the
    /// programme, then an advert, then the programme again - which is both
    /// untidy and, for a real publisher, a frame of content delivered before
    /// the ad that paid for it.
    ///
    /// Opacity rather than removing the surface: the layer stays attached, so
    /// nothing re-buffers when it comes back.
    @Published public var contentVisible = true

    /// Whether `load` should start playing by itself. False only for
    /// client-side ads, where the SDK owns that decision. DERIVED from the
    /// insertion mode, never passed in: contracts/player-api.
    private var shouldAutoplay = true

    /// Held between `load` and the player being built, because arming ads
    /// needs a live AVPlayer and the DRM path builds one asynchronously.
    private var pendingAds: Ads = .none

    /// How this title's ads were inserted. The ONE thing an application has
    /// to know about ads, and the only ad argument `load` takes.
    ///
    /// Everything that follows - autoplay, whether the break list is
    /// populated, which conversion a BIF lookup needs, when ads are
    /// requested - is derived from this rather than asked for separately, so
    /// a wrong combination cannot be written down. contracts/player-api.
    public enum Ads {
        /// No advertising. A plain title.
        case none
        /// Server-side insertion: the ads ARE periods in this manifest, and
        /// the playhead is stitched time. contracts/client-side-ads.
        case serverStitched(breaks: [TimeBase.Break])
        /// Client-side insertion: the content is untouched, the playhead is
        /// source time, and the player fetches the ads itself from this tag.
        case clientSide(tag: String)
    }

    /// Whether this build can play client-side ads at all.
    ///
    /// A compile-time fact, readable before anything is loaded, so a host can
    /// draw an honest UI instead of waiting for ads that are never coming. It
    /// is `false` when the ad SDK is not linked, which is a real and silent
    /// state: an iPhone played a client-side title with no ads, no error and
    /// a log line indistinguishable from an ad server returning nothing.
    /// contracts/player-api.
    public static var adsSupported: Bool {
        #if canImport(GoogleInteractiveMediaAds)
        return true
        #else
        return false
        #endif
    }

    #if canImport(GoogleInteractiveMediaAds)
    private var endObserver: NSObjectProtocol?
    #endif

    /// Where client-side ad breaks sit on the CONTENT timeline. Positions,
    /// not spans, and NOT part of the duration - the bar draws them as cue
    /// marks. Empty for a server-stitched title, where the breaks are periods
    /// and live in `adBreaks` instead. The two are never both populated:
    /// contracts/client-side-ads.
    @Published public var cuePoints: [Double] = []

    /// Set while an ad is on screen, from the SDK rather than from a
    /// manifest. The transport reads it so seeking cannot run during a break.
    @Published public var isPlayingAd = false

    /// The ad on screen right now, for the badge. Client-side ads have no
    /// breaks on the content timeline -- the mint returns this asset with
    /// none -- so TimeBase.adAt finds nothing and the SSAI badge never
    /// appears. These come from the ad SDK instead, which is the only thing
    /// that knows. Nil between breaks.
    ///
    /// It is published as the badge's own state so the view does no
    /// arithmetic: `AdBadge.label` turns it into the one line every client
    /// prints. contracts/demo-layout.
    @Published public var sdkAd: AdBadge.State?

    #if canImport(GoogleInteractiveMediaAds)
    /// Client-side ads, when a title has an ad tag. Created lazily so a
    /// stitched title never constructs an ads loader it will not use.
    public private(set) var ads: KissAds?
    /// Held until the view can supply a container and a view controller,
    /// because IMA renders into a real UIView and SwiftUI has neither to
    /// give until the player is on screen.
    private var pendingAdTag: String?
    #endif

    /// Arm client-side ads for the title now loading. The request itself
    /// happens when the view hands over a container.
    ///
    /// Returns whether ads were actually armed, which is false in a build
    /// with no ad SDK. DELIBERATELY NOT BEHIND THE GUARD: a client-side
    /// title is loaded paused because the SDK owns the decision to start
    /// content, so a build without one has to hand that decision back to the
    /// player. It did not, and the consequence was not "no ads" but no
    /// playback at all - the title sat at 0:00 on a black screen until
    /// somebody pressed play. contracts/client-side-ads.
    @discardableResult
    private func enableAds(tag: String) -> Bool {
        #if canImport(GoogleInteractiveMediaAds)
        guard let player else { return false }
        let manager = KissAds()
        manager.attach(player: player)
        manager.onLog = { [weak self] line in self?.onLog?(line) }
        manager.onPauseContent = { [weak self] in
            self?.onLog?("ads: content paused for an ad")
            self?.pause()
        }
        manager.onResumeContent = { [weak self] in
            guard let self else { return }
            // WHETHER AN AD IS STILL ON SCREEN is the whole question here. A
            // resume after the break is correct; a resume during one puts the
            // programme underneath the advert that paid for the slot, which
            // is audible long before it is visible because the content
            // surface is hidden and its audio is not.
            self.onLog?("ads: content resumed (ad still on screen: "
                        + "\(self.isPlayingAd))")
            self.contentVisible = true
            self.play()
        }
        manager.onEvent = { [weak self] event in
            Task { @MainActor in
                guard let self else { return }
                switch event {
                case .loaded(let cues):       self.cuePoints = cues
                case .breakStarted:           self.isPlayingAd = true
                case .adStarted(let i, let n, let bi, let bc, let kind, let dur, let skip):
                    self.sdkAd = AdBadge.State(kind: kind, remaining: dur,
                                               podIndex: i, podCount: n,
                                               breakIndex: bi, breakCount: bc,
                                               skippable: skip)
                case .progress(let remaining):
                    if let ad = self.sdkAd {
                        self.sdkAd = AdBadge.State(kind: ad.kind, remaining: remaining,
                                                   podIndex: ad.podIndex, podCount: ad.podCount,
                                                   breakIndex: ad.breakIndex,
                                                   breakCount: ad.breakCount,
                                                   skippable: ad.skippable)
                    }
                case .adEnded:                self.sdkAd = nil
                case .breakEnded, .allAdsCompleted:
                                              self.isPlayingAd = false
                                              self.sdkAd = nil
                // A tag that yields nothing must not leave a dark screen over
                // a stream that plays perfectly well.
                case .failed:
                                              self.isPlayingAd = false
                                              self.sdkAd = nil
                                              self.contentVisible = true
                // NO `default`. Every KissAdEvent is handled above, so an
                // event added later is a compile error here rather than a
                // silent no-op - which is the only way a badge stops being
                // drawn for a case nobody remembered. CLAUDE.md: dead code
                // fails the build, and an unreachable default is dead code.
                }
            }
        }
        ads = manager
        pendingAdTag = tag
        // Dark until the SDK says content starts, or says it cannot.
        contentVisible = false
        return true
        #else
        // No SDK, so nobody is coming to start the content. load(autoplay:)
        // left it paused for an ad break that will never be requested.
        onLog?("ads: no IMA SDK in this build, playing the content unadvertised")
        contentVisible = true
        play()
        return false
        #endif
    }

    #if canImport(GoogleInteractiveMediaAds)
    /// The content reached its end.
    ///
    /// IMA WILL NOT PLAY A POSTROLL UNTIL IT IS TOLD THIS. Nothing errors if
    /// the call is missing - the programme simply ends and the last break
    /// never happens - which is why contracts/client-side-ads states it as a
    /// rule rather than leaving it to the SDK's documentation.
    private func notifyContentComplete() {
        ads?.contentComplete()
        onLog?("ads: content complete, postroll may follow")
    }

    /// Called by the view once it has somewhere to render. Idempotent: the
    /// tag is cleared so a re-appearing view does not request twice and get
    /// two prerolls.
    public func startPendingAds(container: UIView, viewController: UIViewController) {
        guard let tag = pendingAdTag, let ads else { return }
        pendingAdTag = nil
        ads.requestAds(adTag: tag, container: container, viewController: viewController)
    }
    #endif

    /// The ad breaks this stream was stitched with. The player needs them for
    /// the thumbnail time-base conversion; a host that has none passes none
    /// and gets straight source-time lookups, which is the unstitched case.
    public var adBreaks: [TimeBase.Break] = []

    /// Every state change worth seeing, as a line of text. The host decides
    /// where it goes: a beacon on a television, a console on a phone.
    public var onLog: ((String) -> Void)?
    /// Fired when the stream's own duration changes underneath playback,
    /// which a server-stitched timeline does. Anything the host derived from
    /// the old duration -- ad break positions above all -- is now stale.
    public var onDurationChanged: ((Double, Double) -> Void)?

    private var keySession: AVContentKeySession?
    private var keyLoader: FairPlayKeyLoader?
    private var timeObserver: Any?
    private let queue = DispatchQueue(label: "kissplayer.fairplay")

    public init() {}

    // MARK: - Loading

    /// Load a stream. `drm` nil plays it clear. `thumbnails` is a BIF keyed
    /// by source time. `ads` says how this title's ads were inserted, and is
    /// the only thing the caller has to know about them.
    ///
    /// THERE IS NO `autoplay` PARAMETER, deliberately. It had exactly one
    /// caller and exactly one correct value there, and getting it wrong was
    /// invisible: a client-side title that autoplays races past its first
    /// midroll - measured 2026-12-08, content resumed at 10s and the 15s cue
    /// point never fired, with nothing logged. A parameter whose only correct
    /// value is a function of another parameter is the player asking the
    /// application to do the player's thinking. contracts/player-api.
    ///
    /// Likewise the break list: `.clientSide` carries none, which is the
    /// correctness argument rather than an omission. With no breaks the
    /// shared conversion is the identity by construction, so this title's BIF
    /// and chapters are right without anybody remembering a rule - and that
    /// only holds while the PLAYER is what sets it empty.
    public func load(url: URL,
                     drm: DRM? = nil,
                     thumbnails bif: URL? = nil,
                     ads: Ads = .none) {
        stop()
        switch ads {
        case .none:
            shouldAutoplay = true
            adBreaks = []
        case .serverStitched(let breaks):
            shouldAutoplay = true
            adBreaks = breaks
        case .clientSide:
            // The SDK starts content: after a preroll, or at once when the
            // tag has none. It also tracks cue points against the content
            // playhead it was handed, so content must not be running before
            // the ads are even requested.
            shouldAutoplay = false
            adBreaks = []
        }
        pendingAds = ads
        if let bif { loadThumbnails(bif) }
        let asset = AVURLAsset(url: url)
        guard let drm else { attach(asset); return }

        keySession = AVContentKeySession(keySystem: .fairPlayStreaming)
        FairPlayKeyLoader.make(certificateURL: drm.certificateURL,
                               licenceURL: drm.licenceURL,
                               onLog: { [weak self] line in
            Task { @MainActor in self?.onLog?(line) }
        }) { [weak self] loader in
            Task { @MainActor in
                guard let self, let loader, let keySession = self.keySession else {
                    self?.onLog?("FairPlay certificate unavailable; cannot play protected content")
                    return
                }
                self.keyLoader = loader
                keySession.setDelegate(loader, queue: self.queue)
                keySession.addContentKeyRecipient(asset)
                self.attach(asset)
            }
        }
    }

    /// Fetch and parse the BIF off the main actor. A miss is not an error:
    /// plenty of titles have no thumbnails and the seek bar simply shows none.
    private func loadThumbnails(_ url: URL) {
        Task { [weak self] in
            var request = URLRequest(url: url)
            request.cachePolicy = .returnCacheDataElseLoad
            guard let (data, response) = try? await URLSession.shared.data(for: request),
                  (200..<300).contains((response as? HTTPURLResponse)?.statusCode ?? 0),
                  let index = ThumbnailIndex(data: data)
            else {
                await MainActor.run { self?.onLog?("thumbnails: none for this title") }
                return
            }
            await MainActor.run {
                self?.thumbnails = index
                self?.onLog?("thumbnails: \(index.count) frame(s), "
                             + "\(String(format: "%.1f", index.interval))s apart")
            }
        }
    }

    /// The scrub frame for a position on the playhead's own timeline. Returns
    /// nil inside an ad break, because an ad is not in the programme's BIF.
    public func thumbnailJPEG(atStitched stitched: Double) -> Data? {
        thumbnails?.jpeg(atStitched: stitched, breaks: adBreaks)
    }

    /// ACT ON WHAT THE SET HAS ALREADY FAILED TO DECODE.
    ///
    /// *A learned number is worth nothing until something acts on it* —
    /// `contracts/device-profile` has said so since the buffer cap taught it,
    /// and until this existed the Apple client learned a decode ceiling,
    /// stored it, and then asked the television the same question again.
    ///
    /// ## A CEILING IS NOT A FILTER, and this is where that stops being
    /// ## academic
    ///
    /// `contracts/abr` excludes a rendition **at or above** the one that
    /// dropped frames, which is exact and needs the ladder to apply.
    /// AVFoundation owns the ladder and offers two ceilings instead, both
    /// INCLUSIVE and both a *request*: the header's own words are that if
    /// bandwidth cannot be lowered to meet `preferredPeakBitRate` *"it will be
    /// reduced as much as possible while continuing to play the item"*. So
    /// this stack cannot do what the `mse` restrictions do — it cannot admit a
    /// 3Mbps 720p rendition while refusing a 3Mbps 1080p one — and the
    /// conversion from the exact rule to the inclusive number happens once, in
    /// `DeviceProfile.facts()`, so three clients cannot each get it slightly
    /// differently.
    ///
    /// ## Both ceilings, because a decoder fails at a frame size
    ///
    /// The bitrate ceiling is the one every framework has. The resolution
    /// ceiling is the one that matches what actually failed: a 2016 set does
    /// not fail at 3Mbps, it fails at 1080p50, and a bitrate limit only
    /// catches that because the two correlate on most ladders. Where a height
    /// was observed, both are applied.
    ///
    /// `preferredMaximumResolution` caps a BOX rather than a height, so the
    /// width is set wide and the height does the work. Real ladders are 16:9
    /// and inventing an aspect ratio to cap the width properly would be
    /// inventing a measurement.
    private func applyDecodeCeiling(to item: AVPlayerItem) {
        guard let profile = deviceProfile else { return }
        let facts = DeviceProfile.facts(profile, nil, bitrateBps: 0)

        if facts.decodePeakBitRate > 0 {
            item.preferredPeakBitRate = facts.decodePeakBitRate
        }

        if #available(tvOS 11.0, iOS 11.0, macOS 10.13, *), facts.decodeMaxHeight > 0 {
            item.preferredMaximumResolution = CGSize(width: 100_000,
                                                     height: facts.decodeMaxHeight)
        }
    }

    private func attach(_ asset: AVURLAsset) {
        activateAudioSession()
        loadSubtitles(from: asset.url)
        let item = AVPlayerItem(asset: asset)
        applyDecodeCeiling(to: item)
        let p = AVPlayer(playerItem: item)

        // Take media selection off AVFoundation.
        //
        // Left on -- the default -- automatic selection re-runs from the
        // system's language and accessibility preferences every time a new
        // item loads. A server-stitched stream changes init segment at every
        // ad splice, so that re-selection fires mid-programme: measured on an
        // iPhone, audio was present through the preroll and silent for the
        // rest of the programme afterwards. With selection off, audio stays
        // the rendition the manifest marks DEFAULT and nothing re-picks it.
        p.appliesMediaSelectionCriteriaAutomatically = false

        player = p
        isPlaying = shouldAutoplay
        observe(p)
        deselectNativeSubtitles(item)
        loadChapters(item)
        if shouldAutoplay { p.play() }

        // Ads are armed HERE rather than by a second call the application has
        // to make in the right order after load(). `enableAds` needs a live
        // AVPlayer, which is why it used to be the caller's job to sequence
        // the two - an ordering an app could get wrong with no error.
        // contracts/player-api: two calls that must happen in a particular
        // sequence are one call.
        if case .clientSide(let tag) = pendingAds { enableAds(tag: tag) }
        pendingAds = .none
    }

    // MARK: - The audio session
    //
    // iOS will not give a video app sound until it asks for it. The default
    // category is `.soloAmbient`: silenced by the Ring/Silent switch, and
    // handed to any other app that wants audio without being handed back.
    // tvOS has neither a silent switch nor that default, which is why an
    // Apple TV plays with sound without this and an iPhone does not.
    private func activateAudioSession() {
        #if os(iOS)
        let s = AVAudioSession.sharedInstance()
        do {
            try s.setCategory(.playback, mode: .moviePlayback, options: [])
            try s.setActive(true)
        } catch {
            onLog?("audio session refused: \(error.localizedDescription)")
        }
        #endif
    }

    // MARK: - Transport

    public func play() { player?.play(); isPlaying = true }
    public func pause() { player?.pause(); isPlaying = false }

    public func togglePlay() {
        guard let p = player else { return }
        if p.timeControlStatus == .playing { pause() } else { play() }
    }

    public func skip(by delta: Double) {
        guard let p = player else { return }
        // Measured off the player, not off the published `position`, which is
        // a tick behind. Clamped only at zero: an upper clamp against
        // `duration` clamps to a number a stitched timeline rewrites.
        let now = p.currentTime().seconds.isFinite ? p.currentTime().seconds : position
        seek(to: max(0, now + delta))
    }

    /// Seek, exactly.
    ///
    /// Zero tolerance is load-bearing. `seek(to:)` on its own is the
    /// *approximate* variant and lets AVPlayer land wherever it finds
    /// convenient. Measured: while a server-stitched timeline was being
    /// rewritten at an ad splice, "convenient" became 0.0s -- the seek
    /// reported finished=true having silently restarted the programme.
    public func seek(to seconds: Double) {
        guard let p = player else { return }
        let wasPlaying = p.timeControlStatus == .playing
        p.seek(to: CMTime(seconds: seconds, preferredTimescale: 600),
               toleranceBefore: .zero, toleranceAfter: .zero) { [weak self] finished in
            guard let self, let p = self.player else { return }
            // Only .paused is actually stopped. .waitingToPlayAtSpecifiedRate
            // is the player holding at rate 1.0 while it rebuffers and
            // resolves itself.
            if finished, wasPlaying, p.timeControlStatus == .paused { p.play() }
        }
    }

    // MARK: - Subtitles

    /// Load and parse the tracks ourselves, and keep AVFoundation's own
    /// legible group deselected so it never paints a second, drifting set of
    /// cues underneath ours.
    private func loadSubtitles(from master: URL) {
        Task { [weak self] in
            let tracks = await HLSSubtitleLoader.load(masterUrl: master)
            await MainActor.run {
                guard let self else { return }
                self.subtitleTracks = tracks
                self.onLog?("\(tracks.count) subtitle track(s): "
                            + tracks.map(\.language).joined(separator: ","))
            }
        }
    }

    private func deselectNativeSubtitles(_ item: AVPlayerItem) {
        Task { @MainActor in
            for _ in 0..<40 where item.status != .readyToPlay {
                try? await Task.sleep(nanoseconds: 250_000_000)
            }
            guard let group = try? await item.asset
                    .loadMediaSelectionGroup(for: .legible) else { return }
            item.select(nil, in: group)
        }
    }

    /// Pass nil for off.
    public func selectSubtitle(_ track: SubtitleTrack?) {
        selectedSubtitle = track
        activeCue = ""
        refreshCue()
    }

    /// Cues are matched against the playhead directly: the server built this
    /// VTT for this stitch, so they are already in stitched time.
    private func refreshCue() {
        guard let track = selectedSubtitle else {
            if !activeCue.isEmpty { activeCue = "" }
            return
        }
        let now = position
        let text = track.cues.first { now >= $0.start && now < $0.end }?.text ?? ""
        if text != activeCue { activeCue = text }
    }

    // MARK: - Chapters
    //
    // Read from the asset, never invented. An HLS asset carries them when
    // the packager wrote them and carries none when it did not, and an empty
    // list is the honest answer rather than a set of marks derived from
    // something else and presented as chapters.
    private func loadChapters(_ item: AVPlayerItem) {
        Task { @MainActor in
            for _ in 0..<40 where item.status != .readyToPlay {
                try? await Task.sleep(nanoseconds: 250_000_000)
            }
            let languages = Locale.preferredLanguages
            guard let groups = try? await item.asset
                    .loadChapterMetadataGroups(bestMatchingPreferredLanguages: languages),
                  !groups.isEmpty
            else { return }

            var found: [Chapter] = []
            for group in groups {
                let start = group.timeRange.start.seconds
                guard start.isFinite else { continue }
                let titleItem = group.items.first { $0.commonKey == .commonKeyTitle }
                let title = (try? await titleItem?.load(.stringValue)) ?? nil
                found.append(Chapter(title: title ?? "Chapter \(found.count + 1)", start: start))
            }
            if !found.isEmpty {
                self.chapters = found.sorted { $0.start < $1.start }
                self.onLog?("chapters: \(found.count) from the asset")
            }
        }
    }

    // MARK: - Observation

    private func observe(_ p: AVPlayer) {
        #if canImport(GoogleInteractiveMediaAds)
        // The content reaching its end is what releases a postroll. Observed
        // on the item rather than inferred from the playhead, because a
        // playhead comparison against duration is exactly the sort of
        // almost-right test that fires early on one device and never on
        // another.
        if let item = p.currentItem {
            endObserver = NotificationCenter.default.addObserver(
                forName: .AVPlayerItemDidPlayToEndTime,
                object: item,
                queue: .main
            ) { [weak self] _ in
                Task { @MainActor in self?.notifyContentComplete() }
            }
        }
        #endif

        timeObserver = p.addPeriodicTimeObserver(
            forInterval: CMTime(value: 1, timescale: 4), queue: .main
        ) { [weak self] t in
            guard let self else { return }
            self.position = t.seconds.isFinite ? t.seconds : 0
            self.isPlaying = p.timeControlStatus == .playing
            self.refreshCue()
            let d = p.currentItem?.duration.seconds ?? 0
            if d.isFinite, d > 0, d != self.duration {
                let was = self.duration
                self.duration = d
                if was > 0 { self.onDurationChanged?(was, d) }
            }
        }
    }

    public func stop() {
        if let timeObserver { player?.removeTimeObserver(timeObserver) }
        timeObserver = nil
        player?.pause()
        player = nil
        keySession = nil
        keyLoader = nil
        subtitleTracks = []
        selectedSubtitle = nil
        activeCue = ""
        thumbnails = nil
        adBreaks = []
        cuePoints = []
        isPlayingAd = false
        contentVisible = true
        #if canImport(GoogleInteractiveMediaAds)
        ads?.stop()
        ads = nil
        pendingAdTag = nil
        if let endObserver {
            NotificationCenter.default.removeObserver(endObserver)
            self.endObserver = nil
        }
        #endif
        chapters = []
        position = 0
        duration = 0
        isPlaying = false
        #if os(iOS)
        try? AVAudioSession.sharedInstance()
            .setActive(false, options: [.notifyOthersOnDeactivation])
        #endif
    }
}
