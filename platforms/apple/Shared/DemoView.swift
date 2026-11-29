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

struct DemoView: View {
    @StateObject private var model = DemoModel()

    var body: some View {
        ZStack {
            Color.black.ignoresSafeArea()

            if let player = model.player {
                VideoPlayer(player: player)
                    .ignoresSafeArea()
                    .allowsHitTesting(false)
            }

            VStack(spacing: 0) {
                HStack {
                    if let ad = model.currentAd {
                        AdBadge(ad: ad, index: model.currentAdIndex, total: model.adBreaks.count,
                                remaining: model.adRemaining)
                    }
                    Spacer()
                }
                .padding(50)

                Spacer()

                VStack(alignment: .leading, spacing: 18) {
                    SegmentedTimeline(blocks: model.blocks,
                                      position: model.position,
                                      duration: model.duration)
                        .frame(height: 18)

                    HStack {
                        Text(model.clock(model.position))
                        Spacer()
                        Text(model.clock(model.duration))
                    }
                    .font(.footnote.monospacedDigit())
                    .foregroundStyle(.secondary)

                    HStack(spacing: 14) {
                        Button(model.paused ? "Play" : "Pause") { model.togglePlay() }
                        Button("« 10s") { model.seek(-10) }
                        Button("10s »") { model.seek(10) }
                        Button(model.subtitleLabel) { model.cycleSubtitles() }
                        Button("Stop") { model.stop() }
                    }

                    if !model.items.isEmpty {
                        HStack(spacing: 14) {
                            ForEach(model.items, id: \.id) { item in
                                Button(item.title) { model.play(item) }
                            }
                        }
                    }

                    if !model.renditionLine.isEmpty {
                        Text(model.renditionLine)
                            .font(.footnote).foregroundStyle(.tertiary)
                    }

                    Text(model.status)
                        .font(.footnote).foregroundStyle(.secondary)
                        .lineLimit(2)
                }
                .padding(50)
                .background(.black.opacity(0.75))
            }
        }
        .onAppear { model.load() }
        .onDisappear { model.stop() }
    }
}

// MARK: - the segmented timeline

/// One pill per block of the timeline, sized by its real duration.
///
/// A server-stitched stream genuinely IS a sequence of blocks, so the bar
/// says so. Gaps are cut from each block's right edge rather than added
/// between them, which keeps every block's offset true to the timeline.
struct SegmentedTimeline: View {
    let blocks: [DemoModel.Block]
    let position: Double
    let duration: Double

    var body: some View {
        GeometryReader { geo in
            ZStack(alignment: .leading) {
                ForEach(Array(blocks.enumerated()), id: \.offset) { i, block in
                    let total = max(duration, 0.001)
                    let x = geo.size.width * (block.start / total)
                    let w = geo.size.width * ((block.end - block.start) / total)
                    let live = position >= block.start && position < block.end
                    let fill = min(max((position - block.start) / max(block.end - block.start, 0.001), 0), 1)

                    ZStack(alignment: .leading) {
                        RoundedRectangle(cornerRadius: 5)
                            .fill(block.isAd ? Color(red: 0.29, green: 0.20, blue: 0.06)
                                             : Color(white: 0.21))
                        RoundedRectangle(cornerRadius: 5)
                            .fill(block.isAd ? Color(red: 0.94, green: 0.63, blue: 0.12)
                                             : Color(red: 0.23, green: 0.62, blue: 1.0))
                            .frame(width: max(0, (w - 4) * fill))
                    }
                    // The 4pt gap comes off the right edge, never from the offset.
                    .frame(width: max(0, w - 4), height: live ? 18 : 12)
                    .offset(x: x, y: live ? 0 : 3)
                }

                Circle()
                    .fill(.white)
                    .frame(width: 16, height: 16)
                    .offset(x: geo.size.width * (position / max(duration, 0.001)) - 8, y: 1)
            }
        }
    }
}

struct AdBadge: View {
    let ad: OTNetSession.AdBreak
    let index: Int
    let total: Int
    let remaining: Int

    private var label: String {
        switch ad.type {
        case "preroll": return "Ad · before"
        case "postroll": return "Ad · after"
        default: return "Ad"
        }
    }

    var body: some View {
        HStack(spacing: 14) {
            Text(label).bold()
            Text("\(index + 1) of \(total)")
            Text("\(remaining)s left" + (ad.skippable == true ? " · skippable" : ""))
                .foregroundStyle(.white.opacity(0.9))
        }
        .font(.title3)
        .foregroundStyle(.white)
        .padding(.horizontal, 20).padding(.vertical, 12)
        .background(Color(red: 0.75, green: 0.47, blue: 0.0).opacity(0.92))
        .clipShape(RoundedRectangle(cornerRadius: 6))
    }
}

// MARK: - model

@MainActor
final class DemoModel: ObservableObject {

    struct Block {
        let start: Double
        let end: Double
        let isAd: Bool
    }

    struct Item {
        let id: String
        let title: String
        let source: String
        let url: URL?
        /// Server-resolved items carry a content id; the mint turns it into a
        /// URL and decides the protocol.
        let contentId: String?
    }

    /// The player. Not an AVPlayer the app configures itself -- that was the
    /// bug: five playback decisions lived in this file and a sibling client
    /// in the same organisation had already paid for all five.
    let kiss = KissPlayer()
    @Published var items: [Item] = []
    @Published var blocks: [Block] = []
    @Published var adBreaks: [OTNetSession.AdBreak] = []
    @Published var subtitleLabel = "Subtitles: off"
    @Published var renditionLine = ""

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
        adBreaks.map { .init(at: $0.startTime, dur: $0.duration) }
    }

    var currentAdIndex: Int = 0
    var currentAd: OTNetSession.AdBreak? {
        // TimeBase, not a private loop. The same reasoning lives in
        // timebase.js and is checked by ./build.sh conformance; a second
        // copy here is the drift contracts/ exists to stop.
        guard let i = TimeBase.adAt(position, breaks: timeBreaks) else { return nil }
        DispatchQueue.main.async { self.currentAdIndex = i }
        return adBreaks[i]
    }
    var adRemaining: Int {
        guard let ad = currentAd else { return 0 }
        return max(0, Int((ad.startTime + ad.duration - position).rounded(.up)))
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
            if source == "otnet" {
                guard OTNetConfig.load() != nil else { return nil }
                return Item(id: id, title: title, source: source, url: nil,
                            contentId: item["contentId"] as? String)
            }
            guard let sid = item["streamId"] as? String,
                  let entry = catalogue[sid],
                  entry.type == "hls",
                  let url = URL(string: entry.url)
            else { return nil }
            return Item(id: id, title: title, source: source, url: url, contentId: nil)
        }

        status = items.isEmpty
            ? "no demo items apply to this stack"
            : "ready — \(items.count) item(s). OTNet first."
        // `-kissItem <n>`: autostart a different item. Needed to answer "does
        // ANY stream have sound in this app", which separates a broken audio
        // setup from something specific to the OTNet stitch. Item 0 is still
        // the default.
        let args = ProcessInfo.processInfo.arguments
        var startIndex = 0
        if let i = args.firstIndex(of: "-kissItem"), i + 1 < args.count,
           let v = Int(args[i + 1]), v >= 0, v < items.count { startIndex = v }
        if items.indices.contains(startIndex) {
            Beacon.log("demo: autostarting item \(startIndex) "
                       + "(\(items[startIndex].title)) of \(items.count)")
            play(items[startIndex])
        }
    }

    func play(_ item: Item) {
        stop()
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
        } else if let url = item.url {
            startPlain(url, title: item.title)
        } else {
            status = "\(item.title): no url"
        }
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
        attach(url: session.url, drm: drm, title: session.title,
               thumbnails: session.bifURL,
               breaks: session.adBreaks.map { .init(at: $0.startTime, dur: $0.duration) })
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
                        breaks: [TimeBase.Break] = []) {
        kiss.onLog = { [weak self] line in
            Task { @MainActor in self?.status = line }
        }
        kiss.onDurationChanged = { [weak self] was, now in
            guard let self else { return }
            self.rebuildBlocks()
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
        kiss.load(url: url, drm: drm, thumbnails: thumbnails, breaks: breaks)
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
                if self.blocks.isEmpty, self.duration > 0 {
                    self.rebuildBlocks()
                    Beacon.log("demo: timeline built — \(self.blocks.count) block(s) "
                               + "over \(String(format: "%.0f", self.duration))s "
                               + "from \(self.adBreaks.count) ad break(s)")
                }
                self.harness.tick(p)
                self.noteAdBoundary()
                self.refreshRendition(p)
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
    private var subIndex = -1

    func cycleSubtitles() {
        let options = kiss.subtitleOptions
        guard !options.isEmpty else {
            status = "this stream carries no subtitles"
            return
        }
        subIndex = subIndex + 1 >= options.count ? -1 : subIndex + 1
        guard subIndex >= 0 else {
            kiss.selectSubtitle(nil)
            subtitleLabel = "Subtitles: off"
            status = "subtitles off"
            return
        }
        let option = options[subIndex]
        kiss.selectSubtitle(option)
        let name = option.locale?.identifier ?? option.displayName
        subtitleLabel = "Subtitles: \(name)"
        status = "subtitles: \(name)"
    }

    // MARK: what is playing
    //
    // AVPlayer picks the rendition itself, so unlike the web client this is
    // a report of ABR's choice rather than of ours. Taken from the access
    // log, which is the only place the real answer lives.
    private func refreshRendition(_ p: AVPlayer) {
        guard let event = p.currentItem?.accessLog()?.events.last else { return }
        var bits: [String] = []
        if event.indicatedBitrate > 0 {
            bits.append("\(Int(event.indicatedBitrate / 1000)) kbps")
        }
        if event.observedBitrate > 0 {
            bits.append("observed \(Int(event.observedBitrate / 1000)) kbps")
        }
        let subs = kiss.subtitleOptions.isEmpty ? "no subtitles"
                                                : "\(kiss.subtitleOptions.count) subtitle track(s)"
        bits.append(subs)
        bits.append("chosen by AVPlayer")
        renditionLine = bits.joined(separator: "  ·  ")
    }

    private var lastAdIndex: Int? = nil

    func noteAdBoundary() {
        let hit = TimeBase.adAt(position, breaks: timeBreaks)
        if hit != lastAdIndex {
            if let previous = lastAdIndex, hit == nil || hit != previous {
                Beacon.log("demo: ad break ended (\(adBreaks[previous].type))")
            }
            if let i = hit {
                let b = adBreaks[i]
                Beacon.log("demo: ad break started: \(b.type) \(i + 1)/\(adBreaks.count) "
                           + "at \(Int(b.startTime))s for \(Int(b.duration))s"
                           + (b.skippable == true ? " (skippable)" : ""))
            }
            lastAdIndex = hit
        }
    }

    private func rebuildBlocks() {
        var out: [Block] = []
        var cursor = 0.0
        for b in adBreaks {
            if b.startTime > cursor + 0.5 {
                out.append(Block(start: cursor, end: b.startTime, isAd: false))
            }
            out.append(Block(start: b.startTime, end: b.startTime + b.duration, isAd: true))
            cursor = b.startTime + b.duration
        }
        if duration > cursor + 0.5 { out.append(Block(start: cursor, end: duration, isAd: false)) }
        if out.isEmpty, duration > 0 { out = [Block(start: 0, end: duration, isAd: false)] }
        blocks = out
    }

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

    func stop() {
        tick = nil
        kiss.stop()
        blocks = []
        adBreaks = []
        subIndex = -1
        subtitleLabel = "Subtitles: off"
        renditionLine = ""
    }
}
