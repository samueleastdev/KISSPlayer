// Play one stream and report what AVFoundation observed.
//
// The deliberate difference from the web harness: that one drives the loading
// itself, so it can count segments and bytes. AVPlayer owns its own loading,
// so those fields are nil here and the numbers that ARE reported come from
// AVPlayerItemAccessLog — numberOfStalls, numberOfDroppedVideoFrames,
// durationWatched, observedBitrate. They are measurements, not estimates,
// which is why they are the columns the contract compares across stacks.

import AVFoundation
import Foundation

final class StreamProbeRunner {

    struct Request {
        let id: String
        let url: URL
        let proto: String      // "hls" | "dash"
    }

    private var player: AVPlayer?
    private var item: AVPlayerItem?
    private var timeObserver: Any?
    private var statusObservation: NSKeyValueObservation?
    private var startedAt: CFAbsoluteTime = 0
    private var firstFrameMs: Double?
    private var errors: [String] = []
    private var notes: [String] = []
    private var finished = false

    /// Play for `seconds`, then report. The caller gets one callback, always.
    func run(_ request: Request,
             seconds: Double,
             onLog: @escaping (String) -> Void,
             completion: @escaping (StreamProbe) -> Void) {

        errors = []
        notes = []
        firstFrameMs = nil
        finished = false

        onLog("=== \(request.id)")

        // DASH is not a thing AVFoundation can open. Say so and stop, rather
        // than handing it an MPD and reporting the resulting failure as if it
        // told us something about the device.
        guard request.proto != "dash" else {
            onLog("unsupported here: AVFoundation has no DASH parser. HLS only on this stack.")
            completion(StreamProbe(
                id: request.id, url: sanitised(request.url.absoluteString),
                protocol: request.proto, stack: .avplayer,
                periods: nil, discontinuities: nil, segments: nil, bytes: nil,
                firstFrameMs: nil, playedSeconds: nil, stalls: nil,
                droppedFrames: nil, gapJumps: nil, observedBitrate: nil,
                drm: nil,
                errors: ["unsupported here: AVFoundation has no DASH parser"],
                notes: ["Apple needs HLS; that is the native fallback path the proposal describes"]
            ))
            return
        }

        let asset = AVURLAsset(url: request.url)
        let playerItem = AVPlayerItem(asset: asset)
        let avPlayer = AVPlayer(playerItem: playerItem)
        avPlayer.automaticallyWaitsToMinimizeStalling = true

        self.item = playerItem
        self.player = avPlayer
        startedAt = CFAbsoluteTimeGetCurrent()

        statusObservation = playerItem.observe(\.status, options: [.new]) { [weak self] it, _ in
            guard let self else { return }
            if it.status == .failed {
                let message = it.error?.localizedDescription ?? "unknown"
                self.errors.append("item failed: \(message)")
                onLog("FAILED: \(message)")
                self.finish(request, onLog: onLog, completion: completion)
            }
        }

        // First frame: the first time the playhead actually advances. Using
        // `readyToPlay` would report when loading finished, not when a picture
        // existed, and on a television those are visibly different moments.
        timeObserver = avPlayer.addPeriodicTimeObserver(
            forInterval: CMTime(value: 1, timescale: 10), queue: .main
        ) { [weak self] time in
            guard let self, self.firstFrameMs == nil, time.seconds > 0 else { return }
            self.firstFrameMs = (CFAbsoluteTimeGetCurrent() - self.startedAt) * 1000
            onLog("first frame at \(Int(self.firstFrameMs!))ms")
        }

        avPlayer.play()

        DispatchQueue.main.asyncAfter(deadline: .now() + seconds) { [weak self] in
            self?.finish(request, onLog: onLog, completion: completion)
        }
    }

    private func finish(_ request: Request,
                        onLog: @escaping (String) -> Void,
                        completion: @escaping (StreamProbe) -> Void) {
        guard !finished else { return }
        finished = true

        let played = player?.currentTime().seconds ?? 0
        var stalls: Int? = nil
        var dropped: Int? = nil
        var bitrate: Double? = nil
        var discontinuities: Int? = nil

        if let log = item?.accessLog(), !log.events.isEmpty {
            let events = log.events
            stalls = events.reduce(0) { $0 + max(0, $1.numberOfStalls) }
            dropped = events.reduce(0) { $0 + max(0, $1.numberOfDroppedVideoFrames) }
            // Last event's observed bitrate is the one that reflects where ABR
            // settled, rather than an average across the ramp-up.
            let observed = events.last?.observedBitrate ?? -1
            bitrate = observed > 0 ? observed : nil

            // AND NOW THE SAME NUMBERS ARE KEPT, not only printed.
            //
            // Three of the fields summed above were reported and then thrown
            // away every run. contracts/device-profile closed exactly this
            // loop for the memory cliff and recorded the rest as not done;
            // this is the Apple half of closing it.
            //
            // NOT the sums. DeviceProfileObserver takes the events
            // individually, because each one names its own rendition through
            // indicatedBitrate and a sum destroys the attribution that makes
            // a decode ceiling possible at all.
            learnFromPlayback(log, onLog: onLog)
        } else {
            notes.append("no access log events; stall and dropped-frame counts unavailable")
        }

        if let errorLog = item?.errorLog() {
            for e in errorLog.events {
                let comment = e.errorComment ?? "no comment"
                errors.append("errorLog \(e.errorStatusCode): \(comment)")
            }
        }

        // HLS discontinuity count is a property of the playlist, not of
        // AVFoundation, which exposes nothing about it. Counted separately by
        // the manifest reader so the number is comparable with the web
        // harness's period count.
        discontinuities = ManifestShape.discontinuities

        onLog("played \(String(format: "%.1f", played))s, stalls \(stalls.map(String.init) ?? "n/a"), "
              + "dropped \(dropped.map(String.init) ?? "n/a")")

        completion(StreamProbe(
            id: request.id,
            url: sanitised(request.url.absoluteString),
            protocol: request.proto,
            stack: .avplayer,
            periods: nil,
            discontinuities: discontinuities,
            // AVPlayer owns its loading; these are not ours to count.
            segments: nil,
            bytes: nil,
            firstFrameMs: firstFrameMs,
            playedSeconds: played.isFinite ? played : nil,
            stalls: stalls,
            droppedFrames: dropped,
            // Gap jumping is internal to AVPlayer and not observable.
            gapJumps: nil,
            observedBitrate: bitrate,
            drm: nil,
            errors: errors,
            notes: notes.isEmpty ? nil : notes
        ))

        teardown()
    }

    /// THE PROBE LEARNS AND DELIBERATELY DOES NOT APPLY.
    ///
    /// The demo player sets a learned ceiling on its item; this one does not,
    /// and the asymmetry is the point. A probe that limits itself to what the
    /// set managed last time measures the limit rather than the device, and
    /// would never discover anything about the rendition it has already
    /// retired. It is also consistent with the fold: a success may never raise
    /// a cap, so re-testing a failed rendition could only ever confirm the
    /// ceiling or produce evidence the fold would refuse anyway.
    ///
    /// Fold this session into the stored device profile.
    ///
    /// The frame rate is the asset's declared one and it is the gate on the
    /// decode half: without it there is no denominator for a dropped-frame
    /// ratio, and DeviceProfileObserver omits those observations rather than
    /// assuming 30fps — a guessed ratio becomes a ceiling nothing can raise
    /// again, which is the same reason contracts/device-profile forbids
    /// deriving bytes from a default bitrate.
    private func learnFromPlayback(_ log: AVPlayerItemAccessLog,
                                   onLog: @escaping (String) -> Void) {
        let platform = DeviceProfileStore.platform()
        let before = DeviceProfileStore.load(platform)

        let fps = nominalFrameRate()
        let events = DeviceProfileObserver.events(from: log)
        guard let after = DeviceProfileObserver.learn(before, from: events,
                                                     nominalFrameRate: fps,
                                                     height: videoHeight(),
                                                     platform: platform) else {
            return
        }
        DeviceProfileStore.save(after, platform)

        // SAID OUT LOUD, because a player that quietly remembers something
        // about a television is the least debuggable thing it could do. The
        // facts, not the raw profile: a cap in seconds means nothing without
        // the bitrate it was scaled against.
        let facts = DeviceProfile.facts(after, platform, bitrateBps: 0)
        var line = "device: learned from \(events.count) access-log event(s)"
        if fps <= 0 {
            line += "; no declared frame rate, so no decode evidence was recorded"
        }
        if facts.decodeDropBitrateBps > 0 {
            line += "; drops at \(Int(facts.decodeDropBitrateBps / 1000))kbps and above"
        }
        if facts.stalls > 0 { line += "; \(facts.stalls) stall(s) remembered" }
        if facts.startupBps > 0 {
            line += "; startup estimate \(Int(facts.startupBps / 1000))kbps"
                + " from \(facts.sessions) session(s)"
        }
        onLog(line)
    }

    /// The asset's declared frame rate, or 0 when it will not say.
    private func nominalFrameRate() -> Double {
        guard let tracks = item?.tracks else { return 0 }
        for t in tracks where t.assetTrack?.mediaType == .video {
            let r = Double(t.assetTrack?.nominalFrameRate ?? 0)
            if r > 0 { return r }
        }
        return 0
    }

    /// The rendition's pixel height where AVFoundation will say, and 0
    /// otherwise. Zero is a real answer: contracts/abr then learns the ceiling
    /// in bitrate alone, which is weaker but honest.
    private func videoHeight() -> Double {
        guard let tracks = item?.tracks else { return 0 }
        for t in tracks where t.assetTrack?.mediaType == .video {
            let size = t.assetTrack?.naturalSize ?? .zero
            if size.height > 0 { return Double(size.height) }
        }
        return 0
    }

    private func teardown() {
        if let timeObserver { player?.removeTimeObserver(timeObserver) }
        timeObserver = nil
        statusObservation?.invalidate()
        statusObservation = nil
        player?.pause()
        player = nil
        item = nil
    }
}

/// Counts the ad-insertion shape in an HLS playlist, so the Apple report can
/// be put next to the webOS one.
///
/// Text counting, not parsing: a count is all that is claimed. It follows the
/// master playlist to its first variant, because the master carries no
/// discontinuities at all — counting it and reporting zero would be a false
/// negative on the exact thing being measured, which is a mistake the web
/// harness made first.
enum ManifestShape {
    static var discontinuities: Int? = nil

    static func inspect(_ url: URL, completion: @escaping (Int?, Int?) -> Void) {
        fetch(url) { text in
            guard let text else { completion(nil, nil); return }

            if let variant = firstVariant(in: text, base: url) {
                fetch(variant) { vtext in
                    guard let vtext else { completion(nil, nil); return }
                    let d = count(of: "#EXT-X-DISCONTINUITY", in: vtext)
                    let r = count(of: "#EXT-X-DATERANGE", in: vtext)
                    discontinuities = d
                    completion(d, r)
                }
            } else {
                let d = count(of: "#EXT-X-DISCONTINUITY", in: text)
                let r = count(of: "#EXT-X-DATERANGE", in: text)
                discontinuities = d
                completion(d, r)
            }
        }
    }

    private static func fetch(_ url: URL, _ done: @escaping (String?) -> Void) {
        URLSession.shared.dataTask(with: url) { data, _, _ in
            done(data.flatMap { String(data: $0, encoding: .utf8) })
        }.resume()
    }

    private static func firstVariant(in text: String, base: URL) -> URL? {
        let lines = text.components(separatedBy: .newlines)
        for (i, line) in lines.enumerated() where line.hasPrefix("#EXT-X-STREAM-INF") {
            for candidate in lines.dropFirst(i + 1) {
                let trimmed = candidate.trimmingCharacters(in: .whitespaces)
                if trimmed.isEmpty || trimmed.hasPrefix("#") { continue }
                return URL(string: trimmed, relativeTo: base)?.absoluteURL
            }
        }
        return nil
    }

    private static func count(of needle: String, in haystack: String) -> Int {
        haystack.components(separatedBy: needle).count - 1
    }
}
