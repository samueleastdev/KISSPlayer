// The probe contract, in Swift.
//
// These types mirror contracts/probe-contract/probe-report.schema.json
// one for one.
// If the schema changes, this changes with it — the point of the contract is
// that an Apple TV report and a webOS report read as one table, and that only
// holds while both emit the same shape.
//
// Optionals are load-bearing. `nil` encodes "this platform cannot be asked",
// which is a different claim from `false`. AVFoundation cannot answer anything
// about SourceBuffers, so those fields are nil here rather than false — a
// false would be a measurement nobody made.

import Foundation

enum Stack: String, Codable {
    case mse, avplayer, exoplayer
}

struct Device: Codable {
    let platform: String
    let stack: Stack
    let osVersion: String?
    let model: String?
    let engine: String?
    let userAgent: String?
    let screen: Screen?

    struct Screen: Codable {
        let w: Double?
        let h: Double?
    }
}

struct CodecSupport: Codable {
    let codec: String
    let label: String?
    let supported: Bool?
    /// How the question was asked. The answer is only as good as the question:
    /// a webOS set says yes to `com.apple.fps` if you ask it with cenc init
    /// data, so the method belongs in the record next to the answer.
    let method: String?
}

struct KeySystemSupport: Codable {
    let system: String
    let supported: Bool?
    let schemes: Schemes?
    let trustworthy: Bool?
    let robustness: String?
    let note: String?

    struct Schemes: Codable {
        let cenc: Bool?
        let cbcs: Bool?
    }
}

struct Protocols: Codable {
    let hls: Bool?
    let dash: Bool?
}

struct HDR: Codable {
    let hdr10: Bool?
    let dolbyVision: Bool?
    let p3: Bool?
    let rec2020: Bool?
}

struct Capabilities: Codable {
    let codecs: [CodecSupport]
    let keySystems: [KeySystemSupport]
    let protocols: Protocols
    let hdr: HDR
    let platformSpecific: [String: AnyCodable]?
}

struct ConformanceTest: Codable {
    let name: String
    let pass: Bool?
    let detail: String?
    let answers: String?
}

struct StreamProbe: Codable {
    let id: String?
    /// Always query-stripped. Session tokens live in query strings and these
    /// reports are committed to a public repository.
    let url: String
    let `protocol`: String?
    let stack: Stack?

    let periods: Int?
    let discontinuities: Int?
    let segments: Int?
    let bytes: Int?

    let firstFrameMs: Double?
    let playedSeconds: Double?
    let stalls: Int?
    let droppedFrames: Int?
    let gapJumps: Int?
    let observedBitrate: Double?

    let drm: DRM?
    let errors: [String]
    let notes: [String]?

    struct DRM: Codable {
        let provider: String?
        let container: String?
        let scheme: String?
        /// A count. Never the key ids themselves.
        let keyCount: Int?
    }
}

struct ProbeReport: Codable {
    let schema: String
    let generatedAt: String
    let note: String
    let device: Device
    let capabilities: Capabilities
    let conformance: [ConformanceTest]?
    let streamProbes: [StreamProbe]?

    static let schemaVersion = "kiss-probe/2"
    static let noteText = "KissPlayer device probe. Contains no credentials, "
        + "licence payloads or URL query strings. Safe to attach to a public issue."
}

/// Strip the query string from anything before it is recorded.
///
/// Not a convenience: it is the sanitisation rule from
/// docs/architecture/errors.md §3, and it is what makes a report safe to
/// commit. A stitched manifest URL carries a session token.
func sanitised(_ url: String) -> String {
    url.split(separator: "?", maxSplits: 1).first.map(String.init) ?? url
}

/// Minimal `Any` wrapper so `platformSpecific` can stay free-form without
/// pulling in a JSON library. Encoding only — nothing reads these back.
struct AnyCodable: Codable {
    let value: Any

    init(_ value: Any) { self.value = value }

    init(from decoder: Decoder) throws {
        value = ""   // never decoded; reports are write-only on the device
    }

    func encode(to encoder: Encoder) throws {
        var c = encoder.singleValueContainer()
        switch value {
        case let v as Bool:   try c.encode(v)
        case let v as Int:    try c.encode(v)
        case let v as Double: try c.encode(v)
        case let v as String: try c.encode(v)
        case let v as [String: Any]: try c.encode(v.mapValues(AnyCodable.init))
        case let v as [Any]:  try c.encode(v.map(AnyCodable.init))
        default: try c.encodeNil()
        }
    }
}
