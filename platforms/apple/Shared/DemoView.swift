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

    /// The player. Not an AVPlayer the app configures itself -- that was the
    /// bug: five playback decisions lived in this file and a sibling client
    /// in the same organisation had already paid for all five.
    let kiss = KissPlayer()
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

    private var timeObserver: Any?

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

    /// Read the master playlist and report its SHAPE, never its contents.
    ///
    /// Chasing "video plays, audio is silent" from the client side alone got
    /// as far as proving the audio path is healthy -- volume up, not muted,
    /// .playback category, routed to the speaker -- and exactly one FairPlay
    /// key request for the session. The next question is whether the audio
    /// rendition is separately keyed, and only the manifest can answer it.
    ///
    /// No URL, query string or URI is logged: those carry the session token,
    /// which is on the never-log list in CLAUDE.md. Tag names, counts and
    /// non-URI attributes only.
    private func probeManifestShape(_ url: URL) {
        URLSession.shared.dataTask(with: url) { data, _, _ in
            guard let data, let text = String(data: data, encoding: .utf8) else {
                Beacon.log("demo: manifest probe: unreadable"); return
            }
            var media: [String] = []
            var keys: [String] = []
            var variants = 0
            for raw in text.split(separator: "\n") {
                let line = raw.trimmingCharacters(in: .whitespaces)
                if line.hasPrefix("#EXT-X-STREAM-INF") {
                    variants += 1
                    // The whole line is safe: STREAM-INF carries no URI (the
                    // URI is the following line, which is never logged).
                    // AUDIO= is the attribute that pairs a variant with the
                    // audio rendition group -- without it a player renders
                    // video and nothing else, while the media selection group
                    // still cheerfully lists the audio option.
                    if variants <= 2 { Beacon.log("demo: manifest VARIANT \(line.prefix(200))") }
                }
                let strip: (String) -> String = { s in
                    s.split(separator: ",")
                     .filter { !$0.uppercased().contains("URI") }
                     .joined(separator: ",")
                }
                if line.hasPrefix("#EXT-X-MEDIA") { media.append(strip(line)) }
                if line.hasPrefix("#EXT-X-KEY") || line.hasPrefix("#EXT-X-SESSION-KEY") {
                    keys.append(strip(line))
                }
            }
            var types: [String: Int] = [:]
            for m in media {
                let t = m.components(separatedBy: "TYPE=").dropFirst().first?
                    .components(separatedBy: ",").first ?? "?"
                types[t, default: 0] += 1
            }
            Beacon.log("demo: manifest: \(variants) variant(s), \(media.count) EXT-X-MEDIA "
                       + "\(types.map { "\($0.key)=\($0.value)" }.sorted().joined(separator: " ")), "
                       + "\(keys.count) key line(s)")
            for m in media where !m.uppercased().contains("TYPE=SUBTITLES") {
                Beacon.log("demo: manifest MEDIA \(m.prefix(180))")
            }
            // Audio is its own rendition here, so it has its own playlist and
            // therefore its own EXT-X-KEY. Compare the two: if they key
            // differently and only one key was ever requested, the unasked
            // one is the silence. URIs are compared but never logged -- only
            // whether they match, and the non-URI attributes.
            self.compareRenditionKeys(master: url, body: text)
            for k in keys.prefix(4) { Beacon.log("demo: manifest KEY \(k.prefix(180))") }
        }.resume()
    }

    /// Fetch the audio rendition playlist and the first video variant, and
    /// report how each is encrypted. Attributes only; a KEY line's URI is the
    /// licence locator and is never logged.
    private func compareRenditionKeys(master: URL, body: String) {
        func uri(after tag: String, in line: String) -> String? {
            guard line.hasPrefix(tag),
                  let r = line.range(of: "URI=\"") else { return nil }
            let rest = line[r.upperBound...]
            guard let end = rest.firstIndex(of: "\"") else { return nil }
            return String(rest[..<end])
        }
        var audioURI: String? = nil
        var videoURI: String? = nil
        let lines = body.split(separator: "\n").map { $0.trimmingCharacters(in: .whitespaces) }
        for (i, line) in lines.enumerated() {
            if line.hasPrefix("#EXT-X-MEDIA"), line.uppercased().contains("TYPE=AUDIO"),
               audioURI == nil {
                audioURI = uri(after: "#EXT-X-MEDIA", in: line)
            }
            if line.hasPrefix("#EXT-X-STREAM-INF"), videoURI == nil, i + 1 < lines.count {
                let next = lines[i + 1]
                if !next.isEmpty, !next.hasPrefix("#") { videoURI = next }
            }
        }
        func report(_ label: String, _ rel: String?, _ done: @escaping (String?) -> Void) {
            guard let rel, let u = URL(string: rel, relativeTo: master) else {
                Beacon.log("demo: \(label) playlist: no URI"); done(nil); return
            }
            URLSession.shared.dataTask(with: u) { d, _, _ in
                guard let d, let t = String(data: d, encoding: .utf8) else {
                    Beacon.log("demo: \(label) playlist: unreadable"); done(nil); return
                }
                let keys = t.split(separator: "\n").map { $0.trimmingCharacters(in: .whitespaces) }
                    .filter { $0.hasPrefix("#EXT-X-KEY") || $0.hasPrefix("#EXT-X-SESSION-KEY") }
                let attrs = keys.map { k in
                    k.split(separator: ",").filter { !$0.uppercased().contains("URI") }
                        .joined(separator: ",")
                }
                let discos = t.components(separatedBy: "#EXT-X-DISCONTINUITY").count - 1
                // DISTINCT key URIs, not the URIs. One per period means a key
                // request per period; the client has only ever made one.
                let distinct = Set(keys.compactMap { uri(after: "#EXT-X-KEY", in: $0) }).count
                // EXT-X-MAP is the init segment: it carries the codec, sample
                // rate and channel layout. One per period that DIFFERS means
                // the periods are encoded differently, and an audio format
                // change across a discontinuity is the classic way SSAI loses
                // sound while video carries on. Count only; never the URI.
                let maps = t.split(separator: "\n").map { $0.trimmingCharacters(in: .whitespaces) }
                    .filter { $0.hasPrefix("#EXT-X-MAP") }
                let distinctMaps = Set(maps.compactMap { uri(after: "#EXT-X-MAP", in: $0) }).count
                Beacon.log("demo: \(label) init segments: \(maps.count) EXT-X-MAP, "
                           + "\(distinctMaps) DISTINCT")
                Beacon.log("demo: \(label) playlist: \(keys.count) key line(s), "
                           + "\(distinct) DISTINCT key URI(s), \(discos) discontinuity(ies)")
                for a in Set(attrs).sorted().prefix(3) {
                    Beacon.log("demo: \(label) KEY \(a.prefix(160))")
                }
                done(keys.compactMap { uri(after: "#EXT-X-KEY", in: $0) }.first)
            }.resume()
        }
        report("audio", audioURI) { aKey in
            report("video", videoURI) { vKey in
                let verdict: String
                switch (aKey, vKey) {
                case let (a?, v?): verdict = (a == v) ? "SAME key URI" : "DIFFERENT key URIs"
                case (nil, nil):   verdict = "neither is encrypted"
                case (nil, _):     verdict = "audio UNENCRYPTED, video encrypted"
                case (_, nil):     verdict = "audio encrypted, video unencrypted"
                }
                Beacon.log("demo: audio vs video key: \(verdict)")
            }
        }
    }

    private func startOTNet(_ session: OTNetSession) {
        adBreaks = session.adBreaks
        probeManifestShape(session.url)

        // The player does FairPlay. This hands it a certificate and a licence
        // URL and nothing else: KissPlayer has never heard of OTNet, and the
        // licence URL carries a session token so it goes no further than the
        // key loader.
        var drm: KissPlayer.DRM? = nil
        if let certURL = session.fairplayCertificateURL,
           let licence = session.licenceURL(base: OTNetConfig.load()?.base ?? "https://otnet.io") {
            drm = KissPlayer.DRM(certificateURL: certURL, licenceURL: licence)
        }
        attach(url: session.url, drm: drm, title: session.title)
    }

    private func startPlain(_ url: URL, title: String) {
        adBreaks = []
        attach(AVURLAsset(url: url), title: title)
    }

    /// Hand the stream to KissPlayer and observe it. Everything about HOW
    /// it plays -- seek tolerance, audio session, media selection, FairPlay
    /// -- lives in src/apple/KissPlayerKit and is shared by every Apple
    /// client. This app is UI and measurement over that.
    private func attach(_ asset: AVURLAsset, title: String?) {
        attach(url: asset.url, drm: nil, title: title)
    }

    private func attach(url: URL, drm: KissPlayer.DRM?, title: String?) {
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
        kiss.load(url: url, drm: drm)
        paused = false
        status = title ?? "playing"

        // load() is asynchronous when DRM is involved -- the certificate has
        // to be fetched before an AVPlayer exists -- so the probe's own
        // instrumentation attaches when the player appears, not before.
        Task { @MainActor in
            for _ in 0..<80 where self.kiss.player == nil {
                try? await Task.sleep(nanoseconds: 100_000_000)
            }
            guard let p = self.kiss.player else {
                Beacon.log("demo: player never came up"); return
            }
            self.player = p
            self.instrument(p)
            if let item = p.currentItem { self.loadSubtitles(item) }
        }
    }

    /// The probe's own measurement. Not the player's job.
    private func instrument(_ p: AVPlayer) {
        timeObserver = p.addPeriodicTimeObserver(
            forInterval: CMTime(value: 1, timescale: 4), queue: .main
        ) { [weak self] t in
            guard let self else { return }
            self.position = t.seconds.isFinite ? t.seconds : 0
            self.duration = kissDuration(p)
            self.paused = p.timeControlStatus != .playing
            if self.blocks.isEmpty || self.lastBlockDuration != self.duration {
                self.lastBlockDuration = self.duration
                self.rebuildBlocks()
            }
            self.applyAutoSeek(p)
            self.noteAdBoundary()
            self.refreshRendition(p)
            self.heartbeat(p)
        }
    }

    private var lastBlockDuration: Double = -1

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
            // Start with the legible group DESELECTED.
            //
            // AVFoundation will otherwise have auto-picked a legible track
            // from the system's language preferences -- which is why this
            // app came up showing German subtitles nobody asked for. OTNet's
            // own iOS client deselects the group for the same reason, and
            // goes further: it bypasses AVPlayer's native subtitle pipeline
            // entirely, because that pipeline re-anchors cue times at
            // enable-time and SSAI-shifted cues then drift across every ad
            // boundary. Confirmed on device on their side.
            item.select(nil, in: group)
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
    private var previousHeartbeat: Double = -99

    /// `-kissSeek <seconds>` on the command line: jump there once, as soon as
    /// playback is genuinely running. The device harness equivalent of the
    /// web targets' `#play=` hook -- without it, reproducing anything past a
    /// 79-second preroll needs somebody standing over the phone pressing a
    /// button, which is not a test.
    private lazy var autoSeekTarget: Double? = {
        let args = ProcessInfo.processInfo.arguments
        guard let i = args.firstIndex(of: "-kissSeek"), i + 1 < args.count,
              let v = Double(args[i + 1]), v > 0 else { return nil }
        return v
    }()
    private var autoSeekDone = false

    /// `-kissTap <n>`: n successive +10s seeks about two seconds apart, which
    /// is what a person jabbing the skip button actually produces. The freeze
    /// being chased did not reproduce from one large seek but did from seven
    /// small ones, so the pattern is part of the repro and belongs in the
    /// harness rather than in somebody's thumb.
    private lazy var autoTapCount: Int? = {
        let args = ProcessInfo.processInfo.arguments
        guard let i = args.firstIndex(of: "-kissTap"), i + 1 < args.count,
              let v = Int(args[i + 1]), v > 0 else { return nil }
        return v
    }()
    private var autoTapsFired = 0
    private var autoTapLast = Date.distantPast

    /// Where the last seek was aimed, so the backwards-jump detector can tell
    /// "the seek landed" from "the player moved on its own". Suppressing the
    /// detector for the whole duration of a seek -- which is what this used
    /// to do -- hid a real reset to 0.0s that happened while one was in
    /// flight. The window a seek excuses is the seek's own target, nothing
    /// else.
    var lastSeekTarget: Double? = nil

    /// The audible selection and whether the item actually has an enabled
    /// audio track. The symptom being chased is video continuing into the
    /// content with no sound, so "which audio track, and is it on" is the
    /// question -- a stalled splice and a dropped audio rendition look the
    /// same from the sofa and are not the same bug.
    private func audioDescription(_ p: AVPlayer) -> String {
        guard let item = p.currentItem else { return "" }
        var bits: [String] = []
        if let group = item.asset.mediaSelectionGroup(forMediaCharacteristic: .audible) {
            let chosen = item.currentMediaSelection.selectedMediaOption(in: group)
            bits.append("audio=" + (chosen?.displayName ?? "none")
                        + " of \(group.options.count)")
        } else {
            bits.append("audio=nogroup")
        }
        // NOT a measure of whether audio is playing. AVPlayerItem.tracks
        // reflects what is loaded this instant, and on HLS it empties
        // transiently all the time -- measured flapping 1 -> 0 -> 1 mid
        // preroll with the timeline untouched. It was read here as "the
        // audio track disappeared" once already, which was wrong. Kept
        // because the flap itself is occasionally interesting; named so that
        // nobody draws that conclusion from it again.
        let enabled = item.tracks.filter { $0.assetTrack?.mediaType == .audio && $0.isEnabled }
        bits.append("loadedAudioTracksNowUnreliable=\(enabled.count)")
        if let ev = item.accessLog()?.events.last {
            bits.append("stalls=\(ev.numberOfStalls)")
        }
        // Everything between the decoder and the speaker, because "no sound"
        // has several boring causes and they should be eliminated before any
        // interesting one is proposed.
        bits.append("playerVol=\(p.volume)")
        bits.append("muted=\(p.isMuted)")
        #if os(iOS)
        let sess = AVAudioSession.sharedInstance()
        bits.append("deviceVol=\(String(format: "%.2f", sess.outputVolume))")
        bits.append("cat=\(sess.category.rawValue.replacingOccurrences(of: "AVAudioSessionCategory", with: ""))")
        bits.append("route=\(sess.currentRoute.outputs.map { $0.portType.rawValue }.joined(separator: "+"))")
        bits.append("otherAudio=\(sess.isOtherAudioPlaying)")
        #endif
        return " " + bits.joined(separator: " ")
    }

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
        // A backwards jump nobody asked for. Measured on an iPhone crossing
        // the preroll splice of the OTNet stitch: 91.8s -> 79.0s, with 79.0s
        // exactly the preroll duration, and no seek in the log before it. The
        // player crossed the discontinuity, played on, then snapped back to
        // the splice and stalled. Worth shouting about, because from the
        // outside it is indistinguishable from a frozen picture and the clock
        // keeps moving the whole time.
        let explainedBySeek = lastSeekTarget.map { abs(position - $0) < 2.0 } ?? false
        if previousHeartbeat > 0, position < previousHeartbeat - 1, !explainedBySeek {
            Beacon.log("demo: PLAYHEAD WENT BACKWARDS "
                       + "\(String(format: "%.1f", previousHeartbeat))s -> "
                       + "\(String(format: "%.1f", position))s with no seek"
                       + (lastSeekTarget.map { " (last seek aimed at \(String(format: "%.1f", $0))s)" } ?? "")
                       + audioDescription(p))
        }
        previousHeartbeat = position

        Beacon.log("demo: at \(String(format: "%.1f", position))s / "
                   + "\(String(format: "%.0f", duration))s \(state)\(extra)"
                   + audioDescription(p))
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
        kiss.togglePlay()
        paused = !kiss.isPlaying
    }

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
    private func applyAutoSeek(_ p: AVPlayer) {
        if let n = autoTapCount {
            // Wait for playback to actually resume before the next tap. The
            // first version fired on a timer regardless, so each seek
            // cancelled the one before it (finished=false) -- which no
            // person does, and which was provoking failures the harness had
            // manufactured rather than found.
            guard autoTapsFired < n, duration > 0, position > 0.5,
                  p.timeControlStatus == .playing,
                  Date().timeIntervalSince(autoTapLast) > 2.0 else { return }
            autoTapLast = Date()
            autoTapsFired += 1
            Beacon.log("demo: -kissTap \(autoTapsFired)/\(n)")
            seek(10)
            return
        }
        guard !autoSeekDone, let target = autoSeekTarget,
              duration > 0, position > 0.5, p.timeControlStatus == .playing else { return }
        autoSeekDone = true
        Beacon.log("demo: -kissSeek \(String(format: "%.0f", target))s, "
                   + "jumping from \(String(format: "%.1f", position))s")
        seek(target - position)
    }

    /// Skip. The probe records what it asked for and what happened; HOW the
    /// seek is performed -- zero tolerance, measured off the player, clamped
    /// at zero -- is the player's, in src/apple/KissPlayerKit.
    func seek(_ delta: Double) {
        guard let p = player else { return }
        let now = p.currentTime().seconds.isFinite ? p.currentTime().seconds : position
        let target = max(0, now + delta)
        lastSeekTarget = target
        status = "seek to \(clock(target))"
        Beacon.log("demo: seek \(delta > 0 ? "+" : "")\(Int(delta))s "
                   + "from \(String(format: "%.1f", now))s to "
                   + "\(String(format: "%.1f", target))s")
        kiss.skip(by: delta)
    }

    func stop() {
        if let timeObserver { player?.removeTimeObserver(timeObserver) }
        timeObserver = nil
        kiss.stop()
        player = nil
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
