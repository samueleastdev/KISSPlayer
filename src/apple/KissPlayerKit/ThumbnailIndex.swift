import Foundation
#if canImport(UIKit)
import UIKit
#endif

/// Scrub thumbnails from a BIF, indexed the only way that is correct under
/// server-stitched ads.
///
/// BIF is a flat index followed by JPEGs: a 64-byte header giving the frame
/// count and the interval between frames, then `count + 1` eight-byte
/// `(timestamp, absolute offset)` entries, then the frames. Finding frame *n*
/// is two reads.
///
/// **The lookup takes STITCHED time and converts internally.** A BIF is keyed
/// by *source* time -- the programme without its ads -- while the playhead
/// reads stitched time, so handing the playhead straight to a BIF is correct
/// on every clear asset and wrong on every stitched one, by an amount that
/// grows at each break. contracts/thumbnail-scrubbing calls that the naive
/// version and it is the whole reason this type does not expose an
/// index-by-seconds entry point: the conversion is not a step a caller can
/// forget, because there is no API that skips it.
public struct ThumbnailIndex {

    /// Seconds between consecutive frames.
    public let interval: TimeInterval
    public let count: Int

    private let data: Data
    private let entries: [(timestamp: UInt32, offset: UInt32, size: Int)]

    public init?(data: Data) {
        guard data.count > 64 else { return nil }
        let magic: [UInt8] = [0x89, 0x42, 0x49, 0x46, 0x0D, 0x0A, 0x1A, 0x0A]
        for (i, b) in magic.enumerated() where data[i] != b { return nil }

        let imageCount = data.readUInt32LE(at: 12)
        let milliseconds = data.readUInt32LE(at: 16)
        guard imageCount > 0, milliseconds > 0 else { return nil }

        var raw: [(UInt32, UInt32)] = []
        var cursor = 64
        for _ in 0..<imageCount {
            raw.append((data.readUInt32LE(at: cursor), data.readUInt32LE(at: cursor + 4)))
            cursor += 8
        }
        // The last index entry is a sentinel whose offset is end-of-file; it
        // is what gives the final frame its length.
        let endOffset = data.readUInt32LE(at: cursor + 4)

        var sized: [(UInt32, UInt32, Int)] = []
        for (i, entry) in raw.enumerated() {
            let next = i + 1 < raw.count ? raw[i + 1].1 : endOffset
            let size = Int(next) - Int(entry.1)
            guard size > 0, Int(entry.1) + size <= data.count else { return nil }
            sized.append((entry.0, entry.1, size))
        }

        self.data = data
        self.entries = sized
        self.count = sized.count
        self.interval = TimeInterval(milliseconds) / 1000.0
    }

    /// The JPEG for a position on the *stitched* timeline, or nil when there
    /// is no frame to show -- which includes every position inside an ad
    /// break, because an ad is not part of the programme the BIF indexes.
    public func jpeg(atStitched stitched: Double, breaks: [TimeBase.Break]) -> Data? {
        guard let source = TimeBase.stitchedToSource(stitched, breaks: breaks) else { return nil }
        return jpeg(atSource: source)
    }

    private func jpeg(atSource seconds: Double) -> Data? {
        guard !entries.isEmpty, interval > 0, seconds >= 0 else { return nil }
        let index = max(0, min(entries.count - 1, Int((seconds / interval).rounded(.down))))
        let entry = entries[index]
        let range = Int(entry.offset)..<(Int(entry.offset) + entry.size)
        guard range.upperBound <= data.count else { return nil }
        return data.subdata(in: range)
    }

    #if canImport(UIKit)
    public func image(atStitched stitched: Double, breaks: [TimeBase.Break]) -> UIImage? {
        jpeg(atStitched: stitched, breaks: breaks).flatMap(UIImage.init(data:))
    }
    #endif
}

private extension Data {
    func readUInt32LE(at offset: Int) -> UInt32 {
        guard offset + 4 <= count else { return 0 }
        return withUnsafeBytes { buf in
            let p = buf.baseAddress!.advanced(by: offset).assumingMemoryBound(to: UInt8.self)
            return UInt32(p[0]) | (UInt32(p[1]) << 8) | (UInt32(p[2]) << 16) | (UInt32(p[3]) << 24)
        }
    }
}
