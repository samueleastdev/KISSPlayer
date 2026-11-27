// The demo, built to contracts/demo-layout/SKILL.md.
//
// Same four things down the screen as the web demo, in the same order, with
// the same colours and the same badge wording: full-bleed video, a segmented
// timeline with one block per period, controls, then the catalogue. Someone
// who has used one should recognise the other, because the whole point is
// that the difference you notice is the device and not the app.

import AVFoundation
import AVKit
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

    @Published var player: AVPlayer?
    @Published var items: [Item] = []
    @Published var blocks: [Block] = []
    @Published var adBreaks: [OTNetSession.AdBreak] = []
    @Published var position: Double = 0
    @Published var duration: Double = 0
    @Published var paused = true
    @Published var subtitleLabel = "Subtitles: off"
    @Published var renditionLine = ""

    /// Every status change also goes to the beacon. A television has no
    /// console, and a demo that fails silently on a device in another room
    /// tells you nothing at all — the same reason the web harness mirrors
    /// its status line to the collector.
    @Published var status = "loading the demo catalogue…" {
        didSet { if status != oldValue { Beacon.log("demo: " + status) } }
    }

    private var keySession: AVContentKeySession?
    private var keyLoader: FairPlayKeyLoader?
    private var timeObserver: Any?
    private let queue = DispatchQueue(label: "kiss.fairplay")

    /// The ad breaks as the shared arithmetic wants them. The mint speaks
    /// {startTime, duration}; contracts/thumbnail-scrubbing speaks {at, dur}.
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
        if let first = items.first { play(first) }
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
        let asset = AVURLAsset(url: session.url)

        // FairPlay, where the stream is protected. The licence URL carries a
        // session token, so it goes to the key loader and nowhere else.
        if let certURL = session.fairplayCertificateURL,
           let licence = session.licenceURL(base: OTNetConfig.load()?.base ?? "https://otnet.io") {
            let keySession = AVContentKeySession(keySystem: .fairPlayStreaming)
            self.keySession = keySession
            FairPlayKeyLoader.make(certificateURL: certURL, licenceURL: licence,
                                   onLog: { [weak self] line in
                Task { @MainActor in self?.status = line }
            }) { [weak self] loader in
                Task { @MainActor in
                    guard let self, let loader else {
                        self?.status = "FairPlay certificate unavailable; cannot play protected content"
                        return
                    }
                    self.keyLoader = loader
                    keySession.setDelegate(loader, queue: self.queue)
                    keySession.addContentKeyRecipient(asset)
                    self.attach(asset, title: session.title)
                }
            }
        } else {
            attach(asset, title: session.title)
        }
    }

    private func startPlain(_ url: URL, title: String) {
        adBreaks = []
        attach(AVURLAsset(url: url), title: title)
    }

    private func attach(_ asset: AVURLAsset, title: String?) {
        let item = AVPlayerItem(asset: asset)
        let p = AVPlayer(playerItem: item)
        player = p
        paused = false
        status = title ?? "playing"

        loadSubtitles(item)

        timeObserver = p.addPeriodicTimeObserver(
            forInterval: CMTime(value: 1, timescale: 4), queue: .main
        ) { [weak self] t in
            guard let self else { return }
            self.position = t.seconds.isFinite ? t.seconds : 0
            let d = p.currentItem?.duration.seconds ?? 0
            if d.isFinite, d > 0, d != self.duration {
                self.duration = d
                self.rebuildBlocks()
            }
            self.paused = p.timeControlStatus != .playing
            self.noteAdBoundary()
            self.refreshRendition(p)
            self.heartbeat(p)
        }
        p.play()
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

    private var legibleGroup: AVMediaSelectionGroup?
    private var legibleOptions: [AVMediaSelectionOption] = []
    private var subIndex = -1

    private func loadSubtitles(_ item: AVPlayerItem) {
        Task { @MainActor in
            // Wait for the item before asking. Media selection groups are not
            // populated until the asset has loaded, and on a protected asset
            // that is after the content key lands — querying at attach time
            // silently returns nothing, which reads as "this title has no
            // subtitles" rather than "ask again in a moment".
            for _ in 0..<40 where item.status != .readyToPlay {
                try? await Task.sleep(nanoseconds: 250_000_000)
            }
            guard let group = try? await item.asset.loadMediaSelectionGroup(for: .legible),
                  !group.options.isEmpty else {
                self.legibleOptions = []
                self.subtitleLabel = "Subtitles: none"
                Beacon.log("demo: no legible media selection group on this asset")
                return
            }
            self.legibleGroup = group
            // Forced-only options are not a viewer choice; they are burned
            // in by policy. Filtering them keeps the cycle honest.
            self.legibleOptions = group.options.filter { !$0.hasMediaCharacteristic(.containsOnlyForcedSubtitles) }
            self.subIndex = -1
            self.subtitleLabel = self.legibleOptions.isEmpty ? "Subtitles: none" : "Subtitles: off"
            Beacon.log("demo: \(self.legibleOptions.count) subtitle track(s): "
                       + self.legibleOptions.compactMap { $0.locale?.identifier }.joined(separator: ","))
        }
    }

    /// Cycle off -> each language -> off, the same gesture as the web demo.
    /// A cycle rather than a menu because this is driven by a remote from
    /// across a room.
    func cycleSubtitles() {
        guard let item = player?.currentItem, let group = legibleGroup,
              !legibleOptions.isEmpty else {
            status = "this stream carries no subtitles"
            return
        }
        subIndex = subIndex + 1 >= legibleOptions.count ? -1 : subIndex + 1
        if subIndex < 0 {
            item.select(nil, in: group)
            subtitleLabel = "Subtitles: off"
            status = "subtitles off"
        } else {
            let option = legibleOptions[subIndex]
            item.select(option, in: group)
            let name = option.locale?.identifier ?? option.displayName
            subtitleLabel = "Subtitles: \(name)"
            status = "subtitles: \(name)"
        }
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
        let subs = legibleOptions.isEmpty ? "no subtitles"
                                          : "\(legibleOptions.count) subtitle track(s)"
        bits.append(subs)
        bits.append("chosen by AVPlayer")
        renditionLine = bits.joined(separator: "  ·  ")
    }

    /// A line every ten seconds saying where the playhead is and what the
    /// player thinks it is doing. On a television in another room this is the
    /// difference between "it is playing" and "it has been frozen for three
    /// minutes and nothing said so".
    private var lastHeartbeat: Double = -99

    private func heartbeat(_ p: AVPlayer) {
        guard position - lastHeartbeat >= 10 || position < lastHeartbeat else { return }
        lastHeartbeat = position
        let state: String
        switch p.timeControlStatus {
        case .playing: state = "playing"
        case .paused: state = "paused"
        case .waitingToPlayAtSpecifiedRate:
            state = "waiting(" + (p.reasonForWaitingToPlay?.rawValue ?? "?") + ")"
        @unknown default: state = "?"
        }
        var extra = ""
        if let err = p.currentItem?.error { extra = " error=" + err.localizedDescription }
        if let log = p.currentItem?.errorLog()?.events.last, let c = log.errorComment {
            extra += " errorLog=" + c
        }
        Beacon.log("demo: at \(String(format: "%.1f", position))s / "
                   + "\(String(format: "%.0f", duration))s \(state)\(extra)")
    }

    /// Ad boundary events. The contract makes these first-class: a player
    /// driving SSAI has to say when a break starts and ends, not merely play
    /// across it. Here they go to the beacon; in a real player they would be
    /// a typed event a host application subscribes to.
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

    func togglePlay() {
        guard let p = player else { return }
        if p.timeControlStatus == .playing { p.pause(); paused = true }
        else { p.play(); paused = false }
    }

    func seek(_ delta: Double) {
        guard let p = player else { return }
        let target = max(0, min(position + delta, duration > 0 ? duration : position + delta))
        p.seek(to: CMTime(seconds: target, preferredTimescale: 600))
        status = "seek to \(clock(target))"
    }

    func stop() {
        if let timeObserver { player?.removeTimeObserver(timeObserver) }
        timeObserver = nil
        player?.pause()
        player = nil
        keySession = nil
        keyLoader = nil
        blocks = []
        adBreaks = []
        legibleGroup = nil
        legibleOptions = []
        subIndex = -1
        subtitleLabel = "Subtitles: off"
        renditionLine = ""
        position = 0
        duration = 0
        paused = true
    }
}
