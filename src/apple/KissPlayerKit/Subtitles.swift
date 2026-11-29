import Foundation

/// Subtitles, parsed by the player rather than rendered by AVFoundation.
///
/// **Why not the native pipeline.** AVPlayer's own HLS subtitle path
/// re-anchors cue times when a track is enabled, so on a server-stitched
/// stream the cues drift further out of sync at every ad boundary --
/// confirmed on device by OTNet's iOS client, which bypasses it for exactly
/// this reason, and matching a known WebKit bug on the web side.
///
/// **The direction matters, and it is the opposite of thumbnails.** These
/// cues arrive ALREADY shifted to stitched time, because the server built
/// the VTT for this stitch. They are matched against the playhead directly
/// and must never be passed through TimeBase. A BIF is the other way round.
/// Getting either backwards fails by an amount that grows through the
/// programme rather than failing at once.
public struct SubtitleTrack: Identifiable, Hashable {
    public let id: String
    public let language: String
    public let label: String
    public let cues: [SubtitleCue]

    public static func == (a: SubtitleTrack, b: SubtitleTrack) -> Bool { a.id == b.id }
    public func hash(into hasher: inout Hasher) { hasher.combine(id) }
}

public struct SubtitleCue {
    public let start: Double
    public let end: Double
    public let text: String
}

/// Fetch the HLS master, resolve each subtitle rendition's wrapper playlist
/// to the VTT behind it, then download and parse them in parallel.
enum HLSSubtitleLoader {

    static func load(masterUrl: URL) async -> [SubtitleTrack] {
        guard let master = try? await text(masterUrl) else { return [] }
        let entries = renditions(in: master, base: masterUrl)
        guard !entries.isEmpty else { return [] }
        return await withTaskGroup(of: SubtitleTrack?.self) { group in
            for entry in entries { group.addTask { await track(entry) } }
            var out: [SubtitleTrack] = []
            for await t in group { if let t { out.append(t) } }
            return out.sorted { $0.label.lowercased() < $1.label.lowercased() }
        }
    }

    private struct Rendition {
        let language: String
        let label: String
        let wrapper: URL
    }

    private static func renditions(in master: String, base: URL) -> [Rendition] {
        master.split(separator: "\n").compactMap { raw in
            let line = raw.trimmingCharacters(in: .whitespaces)
            guard line.hasPrefix("#EXT-X-MEDIA:"), line.contains("TYPE=SUBTITLES"),
                  let uri = attribute("URI", in: line),
                  let wrapper = URL(string: uri, relativeTo: base)?.absoluteURL
            else { return nil }
            let language = attribute("LANGUAGE", in: line) ?? ""
            return Rendition(language: language,
                             label: attribute("NAME", in: line) ?? language,
                             wrapper: wrapper)
        }
    }

    private static func attribute(_ key: String, in line: String) -> String? {
        guard let open = line.range(of: "\(key)=\"") else { return nil }
        let tail = line[open.upperBound...]
        guard let close = tail.firstIndex(of: "\"") else { return nil }
        return String(tail[..<close])
    }

    private static func track(_ r: Rendition) async -> SubtitleTrack? {
        // The rendition points at a one-segment playlist; the first
        // non-directive line in it is the VTT itself.
        guard let wrapper = try? await text(r.wrapper),
              let segment = wrapper.split(separator: "\n")
                  .map({ $0.trimmingCharacters(in: .whitespaces) })
                  .first(where: { !$0.isEmpty && !$0.hasPrefix("#") }),
              let vttURL = URL(string: segment, relativeTo: r.wrapper)?.absoluteURL,
              let vtt = try? await text(vttURL)
        else { return nil }
        let cues = VTTParser.parse(vtt)
        guard !cues.isEmpty else { return nil }
        return SubtitleTrack(id: vttURL.absoluteString, language: r.language,
                             label: r.label, cues: cues)
    }

    private static func text(_ url: URL) async throws -> String {
        var request = URLRequest(url: url)
        request.cachePolicy = .reloadIgnoringLocalCacheData
        let (data, _) = try await URLSession.shared.data(for: request)
        return String(decoding: data, as: UTF8.self)
    }
}

/// WebVTT, only as much as a player needs: `HH:MM:SS.mmm` and `MM:SS.mmm`
/// timings, multi-line text, inline tags stripped. No positioning, no
/// regions, no `::cue()` styling.
enum VTTParser {
    static func parse(_ text: String) -> [SubtitleCue] {
        var cues: [SubtitleCue] = []
        for block in text.replacingOccurrences(of: "\r\n", with: "\n")
                         .components(separatedBy: "\n\n") {
            let lines = block.split(separator: "\n").map(String.init)
            guard let first = lines.first?.trimmingCharacters(in: .whitespaces) else { continue }
            if ["WEBVTT", "STYLE", "NOTE", "REGION"].contains(where: first.hasPrefix) { continue }
            guard let i = lines.firstIndex(where: { $0.contains("-->") }),
                  let (start, end) = timing(lines[i]) else { continue }
            let body = lines[(i + 1)...].joined(separator: "\n")
                .trimmingCharacters(in: .whitespacesAndNewlines)
            guard !body.isEmpty else { continue }
            cues.append(SubtitleCue(start: start, end: end, text: stripTags(body)))
        }
        return cues
    }

    private static func timing(_ line: String) -> (Double, Double)? {
        let parts = line.components(separatedBy: "-->")
        guard parts.count == 2,
              let s = timestamp(parts[0].trimmingCharacters(in: .whitespaces)),
              let e = timestamp(parts[1].trimmingCharacters(in: .whitespaces)
                                        .components(separatedBy: " ").first ?? "")
        else { return nil }
        return (s, e)
    }

    private static func timestamp(_ s: String) -> Double? {
        let parts = s.split(separator: ":")
        guard parts.count == 2 || parts.count == 3 else { return nil }
        let hours = parts.count == 3 ? Double(parts[0]) ?? 0 : 0
        let minutes = Double(parts[parts.count - 2]) ?? 0
        let seconds = Double(String(parts[parts.count - 1])
            .replacingOccurrences(of: ",", with: ".")) ?? 0
        return hours * 3600 + minutes * 60 + seconds
    }

    private static func stripTags(_ s: String) -> String {
        var out = ""
        var inTag = false
        for c in s {
            if c == "<" { inTag = true } else if c == ">" { inTag = false } else if !inTag { out.append(c) }
        }
        return out
    }
}
