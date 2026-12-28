// The demo catalogue, the OTNet mint, and the probe instrumentation
// around playback. No UI: MediaLibraryView lists what this holds and
// KissPlayerView plays it.

// The demo, built to contracts/demo-layout/SKILL.md.
//
// Same four things down the screen as the web demo, in the same order, with
// the same colours and the same badge wording: full-bleed video, a segmented
// timeline with one block per period, controls, then the catalogue. Someone
// who has used one should recognise the other, because the whole point is
// that the difference you notice is the device and not the app.

import AVFoundation
import AVKit
import Combine
import SwiftUI

@MainActor
final class DemoModel: ObservableObject {

    struct Block {
        let start: Double
        let end: Double
        let isAd: Bool
    }

    struct Item: Identifiable {
        let id: String
        let title: String
        /// What the catalogue says this item is for. Shown, because a list
        /// of six bare titles does not tell anyone which one to tap.
        let subtitle: String
        let showcases: [String]
        let source: String
        let url: URL?
        /// Server-resolved items carry a content id; the mint turns it into a
        /// URL and decides the protocol.
        let contentId: String?
        /// A CLIENT-side-inserted item carries an ad tag instead: the content
        /// URL is an ordinary stream and the ads are fetched separately.
        /// contracts/client-side-ads.
        let adTag: String?
    }

    /// The player. Not an AVPlayer the app configures itself -- that was the
    /// bug: five playback decisions lived in this file and a sibling client
    /// in the same organisation had already paid for all five.
    let kiss = KissPlayer()
    @Published var items: [Item] = []
    @Published var adBreaks: [OTNetSession.AdBreak] = []

    /// Where the client-side breaks sit on the CONTENT timeline. Separate
    /// from `adBreaks` on purpose: these are positions, not spans, and they
    /// are NOT part of the content duration. Drawing them as blocks would
    /// make the bar longer than the programme and move every chapter mark
    /// and thumbnail after them. contracts/client-side-ads.
    @Published var cuePoints: [Double] = []

    /// Whether the full-screen player should be on screen.
    ///
    /// Owned HERE rather than by the list's local state, because the harness
    /// flag starts playback without anybody tapping a row - and with local
    /// state the player was never presented, so a client-side-ads run sat
    /// paused forever with no container for the SDK to render into. It used
    /// to look like it worked only because content auto-played, audibly,
    /// behind the list.
    @Published var presentPlayer = false
    @Published var adStatus: String = ""
    @Published var currentTitle: String?
    @Published var playingID: String?

    /// Every status change also goes to the beacon. A television has no
    /// console, and a demo that fails silently on a device in another room
    /// tells you nothing at all — the same reason the web harness mirrors
    /// its status line to the collector.
    @Published var status = "loading the demo catalogue…" {
        didSet { if status != oldValue { Beacon.log("demo: " + status) } }
    }

    private var tick: AnyCancellable?
    private var playerChanges: AnyCancellable?
    private lazy var harness = DemoHarness(kiss: kiss) { [weak self] d in self?.seek(d) }

    init() {
        // position, duration and paused read through to the player rather
        // than being copies, so a change inside KissPlayer has to be
        // republished here or SwiftUI never re-renders. Without this the
        // transport bar renders once and then sits still.
        playerChanges = kiss.objectWillChange.sink { [weak self] _ in
            self?.objectWillChange.send()
        }
    }

    /// The ad breaks as the shared arithmetic wants them. The mint speaks
    /// {startTime, duration}; contracts/thumbnail-scrubbing speaks {at, dur}.
    /// Read through to the player. These used to be @Published copies kept in
    /// step by a second periodic observer on the same AVPlayer -- two
    /// observers, two sources of truth, and the module's own published values
    /// going unread. One owner now: KissPlayer.
    var player: AVPlayer? { kiss.player }
    var position: Double { kiss.position }
    var duration: Double { kiss.duration }
    var paused: Bool { !kiss.isPlaying }

    private var timeBreaks: [TimeBase.Break] {
        adBreaks.map { .init(at: $0.startTime, dur: $0.duration,
                             kind: $0.type, skippable: $0.skippable) }
    }


    func clock(_ s: Double) -> String {
        guard s.isFinite, s >= 0 else { return "0:00" }
        return String(format: "%d:%02d", Int(s) / 60, Int(s) % 60)
    }

    /// An OTNet item appears when the source is configured; a catalogue item
    /// appears when its type is one AVFoundation can open. A DASH item does
    /// not appear at all, rather than appearing and failing: there is no MPD
    /// parser on this stack, so it is not a test.
    func load() {
        guard let url = Bundle.main.url(forResource: "demo-items", withExtension: "json"),
              let data = try? Data(contentsOf: url),
              let doc = try? JSONSerialization.jsonObject(with: data) as? [String: Any],
              let list = doc["items"] as? [[String: Any]]
        else { status = "could not read demo-items.json"; return }

        var catalogue: [String: (url: String, type: String)] = [:]
        if let su = Bundle.main.url(forResource: "streams", withExtension: "json"),
           let sd = try? Data(contentsOf: su),
           let sdoc = try? JSONSerialization.jsonObject(with: sd) as? [String: Any],
           let streams = sdoc["streams"] as? [[String: Any]] {
            for s in streams {
                if let id = s["id"] as? String, let u = s["url"] as? String {
                    catalogue[id] = (u, (s["type"] as? String) ?? "")
                }
            }
        }

        // An item is shown when this stack can play it. For a server-resolved
        // item that is simply "is OTNet configured" — the mint decides the
        // protocol and we read it back. For a catalogue item it is the
        // stream's own type against what AVFoundation can open, which is HLS
        // and not DASH. See contracts/playback-negotiation.
        items = list.compactMap { item in
            guard let id = item["id"] as? String,
                  let title = item["title"] as? String
            else { return nil }

            let source = (item["source"] as? String) ?? "catalogue"
            // A CSAI item resolves its CONTENT through the mint exactly like
            // an SSAI one. The difference is that the mint returns an asset
            // with no ad breaks and the player inserts them itself, so
            // availability is the same question: is OTNet configured.
            if source == "otnet" || source == "csai" {
                guard OTNetConfig.load() != nil else { return nil }
                return Item(id: id, title: title,
                            subtitle: (item["subtitle"] as? String) ?? "",
                            showcases: (item["showcases"] as? [String]) ?? [],
                            source: source, url: nil,
                            contentId: item["contentId"] as? String,
                            adTag: item["adTag"] as? String)
            }
            guard let sid = item["streamId"] as? String,
                  let entry = catalogue[sid],
                  entry.type == "hls",
                  let url = URL(string: entry.url)
            else { return nil }
            return Item(id: id, title: title,
                        subtitle: (item["subtitle"] as? String) ?? "",
                        showcases: (item["showcases"] as? [String]) ?? [],
                        source: source, url: url, contentId: nil,
                        adTag: item["adTag"] as? String)
        }

        status = items.isEmpty
            ? "no demo items apply to this stack"
            : "ready — \(items.count) item(s). OTNet first."
        // Nothing plays until someone picks something.
        //
        // This used to start item 0 as soon as the catalogue loaded, which
        // on a phone meant audio from a stream nobody chose, playing behind
        // a list, with no player on screen to pause it. It made sense when
        // the app was one screen that was already the player; it does not
        // now that the player is somewhere you navigate to.
        //
        // The exception is the probe harness: `-kissPlay <n>` exists so a
        // device run reproduces unattended, and an automated run has nobody
        // to tap the list.
        let args = ProcessInfo.processInfo.arguments
        // Not "-kissItem": devicectl reads a single-dash argument as
        // combined short flags, and the lowercase t in "Item" became its
        // own --timeout, which fails the launch before the app sees it.
        guard let i = args.firstIndex(of: "-kissPlay"), i + 1 < args.count,
              let n = Int(args[i + 1]), items.indices.contains(n) else { return }
        Beacon.log("demo: -kissPlay \(n), autostarting \(items[n].title)")
        play(items[n])
    }

    func play(_ item: Item) {
        stop()
        playingID = item.id
        presentPlayer = true
        if item.source == "otnet" {
            status = "minting OTNet session…"
            OTNet.resolve(contentId: item.contentId, protocol: "hls") { [weak self] result in
                Task { @MainActor in
                    switch result {
                    case .failure(let e):
                        self?.status = "mint failed: \(e.localizedDescription)"
                    case .success(let session):
                        // The mint decides; we obey or say why we cannot.
                        guard session.proto == "hls" else {
                            self?.status = "the mint chose \(session.proto), which AVFoundation "
                                + "cannot open — there is no MPD parser on this stack"
                            return
                        }
                        self?.startOTNet(session)
                    }
                }
            }
        } else if item.source == "csai", let tag = item.adTag {
            status = "minting clean content for client-side ads…"
            OTNet.resolve(contentId: item.contentId, protocol: "hls") { [weak self] result in
                Task { @MainActor in
                    switch result {
                    case .failure(let e):
                        self?.status = "mint failed: \(e.localizedDescription)"
                    case .success(let session):
                        guard session.proto == "hls" else {
                            self?.status = "the mint chose \(session.proto), which "
                                + "AVFoundation cannot open"
                            return
                        }
                        // If a CSAI asset ever comes back stitched, say so.
                        // Drawing blocks AND cue points would be two pictures
                        // of one timeline. contracts/client-side-ads.
                        if !session.adBreaks.isEmpty {
                            Beacon.log("demo: WARNING this CSAI asset returned "
                                       + "\(session.adBreaks.count) stitched break(s); its ads "
                                       + "are supposed to be client-side only")
                        }
                        self?.startClientSideAds(session.url, adTag: tag,
                                                 title: session.title ?? item.title,
                                                 thumbnails: session.bifURL)
                    }
                }
            }
        } else if let url = item.url {
            startPlain(url, title: item.title)
        } else {
            status = "\(item.title): no url"
        }
    }

    /// Client-side insertion: play the content untouched and let IMA put ads
    /// over the top.
    ///
    /// `adBreaks` IS DELIBERATELY LEFT EMPTY. The whole correctness argument
    /// of contracts/client-side-ads rests on it: with no breaks, the shared
    /// TimeBase conversion is the identity by construction, so the BIF and
    /// the chapter list are right without anybody remembering a rule. The
    /// break positions travel separately, as cue points, which is also the
    /// only shape the bar can draw them in honestly.
    private func startClientSideAds(_ url: URL, adTag: String, title: String,
                                    thumbnails: URL? = nil) {
        adBreaks = []
        cuePoints = []
        status = title
        // ONE CALL, and deliberately no rules repeated here.
        //
        // This used to pass `autoplay: false` and an empty break list, and
        // then make a second call to arm the ads - three things the app had
        // to know, in an order it had to get right, each of them silent when
        // wrong. They are all properties of HOW THE ADS WERE INSERTED, which
        // is the single thing said below. contracts/player-api.
        attach(url: url, drm: nil, title: title, thumbnails: thumbnails,
               ads: .clientSide(tag: adTag))

        // A fact about the build, read rather than discovered by waiting for
        // ads that are not coming.
        adStatus = KissPlayer.adsSupported
            ? "client-side ads armed"
            : "built without the IMA SDK, so this plays without ads"
        if !KissPlayer.adsSupported { Beacon.log("demo: " + adStatus) }
    }

    private func startOTNet(_ session: OTNetSession) {
        adBreaks = session.adBreaks

        // The player does FairPlay. This hands it a certificate and a licence
        // URL and nothing else: KissPlayer has never heard of OTNet, and the
        // licence URL carries a session token so it goes no further than the
        // key loader.
        var drm: KissPlayer.DRM? = nil
        if let certURL = session.fairplayCertificateURL,
           let licence = session.licenceURL(base: OTNetConfig.load()?.base ?? "https://otnet.io") {
            drm = KissPlayer.DRM(certificateURL: certURL, licenceURL: licence)
        }
        let breaks = session.adBreaks.map {
            TimeBase.Break(at: $0.startTime, dur: $0.duration,
                           kind: $0.type, skippable: $0.skippable)
        }
        attach(url: session.url, drm: drm, title: session.title,
               thumbnails: session.bifURL, ads: .serverStitched(breaks: breaks))

        // Chapters come from OTNet's sidecar, not from the asset: this
        // packaging carries none in-band. The player reads asset chapters
        // where they exist and takes these where they do not.
        if let metadata = session.metadataURL {
            OTNet.chapters(metadata: metadata, breaks: breaks) { [weak self] chapters in
                Task { @MainActor in
                    guard let self, !chapters.isEmpty else { return }
                    self.kiss.chapters = chapters
                    Beacon.log("demo: \(chapters.count) chapter(s) from the sidecar, "
                               + "source times converted to stitched")
                }
            }
        }
    }

    private func startPlain(_ url: URL, title: String) {
        adBreaks = []
        attach(url: url, drm: nil, title: title)
    }

    /// Hand the stream to KissPlayer and observe it. Everything about HOW
    /// it plays -- seek tolerance, audio session, media selection, FairPlay
    /// -- lives in src/apple/KissPlayerKit and is shared by every Apple
    /// client. This app is UI and measurement over that.
    private func attach(url: URL,
                        drm: KissPlayer.DRM?,
                        title: String?,
                        thumbnails: URL? = nil,
                        ads: KissPlayer.Ads = .none) {
        kiss.onLog = { [weak self] line in
            Task { @MainActor in self?.status = line }
        }
        kiss.onDurationChanged = { [weak self] was, now in
            guard let self else { return }
            // The stitch is not static: measured growing 978s -> 1119s at an
            // ad splice. adBreaks came from the mint once and carries
            // ABSOLUTE startTimes, so they now describe a timeline that no
            // longer exists -- the drawn blocks, the started/ended events and
            // the stitched-to-source conversion in
            // contracts/thumbnail-scrubbing all hang off those numbers.
            // Still unfixed; logged rather than silently absorbed.
            Beacon.log("demo: DURATION CHANGED \(String(format: "%.0f", was))s -> "
                       + "\(String(format: "%.0f", now))s at "
                       + "\(String(format: "%.1f", self.position))s; "
                       + "\(self.adBreaks.count) ad break(s) from the mint are "
                       + "unchanged and now describe a shorter timeline")
        }
        currentTitle = title

        // WHAT THIS SET HAS ALREADY TAUGHT THE PLAYER, handed over before the
        // item exists - the ceiling is applied to the AVPlayerItem at creation
        // and cannot be applied retrospectively to one already playing.
        //
        // The host holds storage and the player does not, which is the one
        // thing contracts/player-api permits a player to ask an application
        // for. Nil is the supported state: a set nobody has measured gets no
        // ceiling, which is correct rather than cautious.
        let platform = DeviceProfileStore.platform()
        kiss.deviceProfile = DeviceProfileStore.load(platform)
        if let facts = kiss.deviceProfile.map({ DeviceProfile.facts($0, platform, bitrateBps: 0) }),
           facts.decodePeakBitRate > 0 {
            Beacon.log("demo: applying a learned decode ceiling of "
                       + "\(Int(facts.decodePeakBitRate / 1000))kbps"
                       + (facts.decodeMaxHeight > 0
                          ? " and \(Int(facts.decodeMaxHeight))p" : "")
                       + " - this set dropped frames above it before")
        }

        kiss.load(url: url, drm: drm, thumbnails: thumbnails, ads: ads)
        status = title ?? "playing"

        instrument()
    }

    /// The probe's own measurement, driven off the player's clock rather
    /// than a second observer of its own.
    private func instrument() {
        tick = kiss.$position
            .receive(on: DispatchQueue.main)
            .sink { [weak self] _ in
                guard let self, let p = self.kiss.player else { return }
                self.harness.tick(p)
            }
    }


    /// Split the timeline into the blocks it is actually made of: the ad
    /// breaks, and the content between them. With no breaks it collapses to
    /// a single block and the bar looks ordinary.
    // MARK: subtitles
    //
    // AVFoundation does the hard part. There is no VTT to parse and no
    // timing rule to get wrong here: the cues ride in the HLS rendition and
    // AVPlayer places them. All this does is discovery and selection, which
    // is the half contracts/subtitles says every client must have.

    /// Index into the player's subtitle options. -1 is off. Discovery and
    /// selection are the player's; which one the demo is showing is the
    /// demo's.


    // MARK: what is playing
    //
    // AVPlayer picks the rendition itself, so unlike the web client this is
    // a report of ABR's choice rather than of ours. Taken from the access
    // log, which is the only place the real answer lives.




    func togglePlay() { kiss.togglePlay() }

    /// Seeking across an SSAI discontinuity is the case the natural-playback
    /// run never exercised: the measured Apple TV pass played straight
    /// through the preroll and never seeked at all. So this logs what the
    /// seek actually did rather than assuming it did anything.
    ///
    /// Two things beyond the bare seek. The completion handler says whether
    /// the seek finished or was superseded, which separates "the player
    /// refused to move" from "it moved and then stopped". And playback is
    /// re-asserted afterwards if it was playing before: AVPlayer can come out
    /// of a seek at rate 0, and a paused player with a correct clock looks
    /// exactly like a frozen picture from the outside.
    /// Fire the -kissSeek jump once, after playback has actually started.
    /// Seeking before the first frame is decoded gets swallowed, so this
    /// waits for a moving playhead rather than a ready item.
    /// Skip. The probe records what it asked for and what happened; HOW the
    /// seek is performed -- zero tolerance, measured off the player, clamped
    /// at zero -- is the player's, in src/apple/KissPlayerKit.
    func seek(_ delta: Double) {
        guard let p = player else { return }
        let now = p.currentTime().seconds.isFinite ? p.currentTime().seconds : position
        let target = max(0, now + delta)
        harness.lastSeekTarget = target
        status = "seek to \(clock(target))"
        Beacon.log("demo: seek \(delta > 0 ? "+" : "")\(Int(delta))s "
                   + "from \(String(format: "%.1f", now))s to "
                   + "\(String(format: "%.1f", target))s")
        kiss.skip(by: delta)
    }

    func dismissPlayer() {
        presentPlayer = false
        stop()
    }

    func stop() {
        tick = nil
        kiss.stop()
        adBreaks = []
    }
}
