import Foundation

/// What this device has already taught us. A hand port of `src/web/profile.js`.
///
/// There is no WebKit on tvOS, so this stack cannot import the reference
/// implementation and ports every decision by hand instead. `contracts/` is
/// what stops those ports drifting: this file is held to
/// `contracts/device-profile/cases.json` — **the same 24 cases and 8
/// invariants the JavaScript passes** — by `DeviceProfileCases.swift`, which
/// `./build.sh profile` compiles and runs. A port nobody checks is how
/// `sourceToStitched` went missing from this very client.
///
/// PURE. A profile and one observation in, a new profile out. No storage, no
/// clock, no globals. Storage is genuinely per-platform — `UserDefaults`
/// here, `localStorage` on the web, a registry section on Roku — so the host
/// holds the profile and hands it back, which is the one thing
/// `contracts/player-api` permits an application to be asked for.
///
/// Value semantics do for free what the JavaScript needs `.slice(0)` for: a
/// caller can hand the same stored profile in twice and the second call
/// cannot see the first one's work.
///
/// See `contracts/device-profile/SKILL.md` and
/// `docs/architecture/portable-learning.md`.
public struct DeviceProfile: Codable, Equatable {

    /// A profile describes a device running a firmware, and a firmware update
    /// invalidates every number in it — vendors change buffer behaviour in
    /// point releases and the old cap becomes a guess wearing a
    /// measurement's clothes. So the version is part of the key rather than a
    /// field inside the profile.
    public static let schemaVersion = "kiss-profile/3"

    /// How far below the observed cliff to actually sit. Not a round-down for
    /// tidiness: the depth at which append threw is the depth at which the set
    /// was ALREADY in trouble.
    public static let safety = 0.6

    /// Dropped frames over decoded frames, above which this set is not keeping
    /// up with what it was handed. The same figure as `contracts/abr`'s
    /// decoder rule, and `./build.sh abr` checks the two agree rather than
    /// trusting them to.
    public static let dropRatio = 0.1

    /// The fewest decoded frames a decode observation may be built from. Two
    /// dropped frames out of ten is 20% and means a period boundary, a seek,
    /// or an app going to the background. A ratio is only a fact about a
    /// decoder once there are enough frames for it to be one.
    public static let decodeMinFrames = 120.0

    /// How many sessions of sustained throughput to keep. Small on purpose:
    /// this is the one number in here that is not a device fact.
    public static let throughputHistory = 5

    public var schema: String
    public var key: String

    public var quotaBytes: Double      // bytes buffered when append threw. 0 = never seen
    public var quotaSeconds: Double    // fallback: depth in seconds, bitrate unknown
    public var heldBytes: Double       // most this set held WITHOUT complaining
    public var heldSeconds: Double
    public var firstFrameMs: Double    // best first-frame time observed

    /// WHAT THIS SET CANNOT DECODE, which no bandwidth measurement contains.
    /// The segments arrived on time and the frames were lost afterwards, so
    /// the bottleneck is the decoder and the only way to know is to have
    /// watched it happen.
    public var dropBitrateBps: Double  // lowest bitrate it dropped frames at
    public var dropHeight: Double      // lowest height it dropped frames at
    public var cleanBitrateBps: Double // highest bitrate it decoded cleanly
    public var cleanHeight: Double

    /// Rebuffers, ever. Not a ceiling — a reason to prefer a policy that
    /// weighs buffer occupancy.
    public var stalls: Int

    /// THE ONE FIELD IN HERE THAT IS NOT A DEVICE FACT. A network changes
    /// between sessions and a device does not. Kept anyway because startup is
    /// the one decision with nothing else to learn from, and folded
    /// pessimistically — the lowest of the ring — because it is the field most
    /// likely to be wrong.
    public var sustainedBps: [Double]

    public var observations: Int

    // MARK: - Identity

    public struct Platform: Equatable {
        public let name: String
        public let version: String
        public let model: String
        public init(name: String?, version: String?, model: String?) {
            self.name = (name?.isEmpty == false) ? name! : "unknown"
            self.version = (version?.isEmpty == false) ? version! : "unknown"
            self.model = (model?.isEmpty == false) ? model! : "unknown"
        }
    }

    public static func key(for platform: Platform?) -> String {
        guard let p = platform else { return "unknown/unknown/unknown" }
        return [p.name, p.version, p.model].joined(separator: "/")
    }

    public static func empty(_ platform: Platform?) -> DeviceProfile {
        DeviceProfile(schema: schemaVersion, key: key(for: platform),
                      quotaBytes: 0, quotaSeconds: 0, heldBytes: 0, heldSeconds: 0,
                      firstFrameMs: 0, dropBitrateBps: 0, dropHeight: 0,
                      cleanBitrateBps: 0, cleanHeight: 0, stalls: 0,
                      sustainedBps: [], observations: 0)
    }

    // MARK: - Observations

    /// Six kinds. An observation that does not meet the bar for its kind — no
    /// bytes, no frames, no milliseconds — is DISCARDED rather than recorded
    /// weakly, and the call still counts as an observation so a caller can see
    /// that something was offered and rejected.
    public struct Observation {
        public enum Kind: String {
            case quota, held, decode, stall, throughput, firstFrame
        }
        public var kind: Kind
        public var bytes: Double = 0
        public var seconds: Double = 0
        public var bitrateBps: Double = 0
        public var droppedFrames: Double = 0
        public var totalFrames: Double = 0
        public var height: Double = 0
        public var bps: Double = 0
        public var ms: Double = 0

        public init(kind: Kind, bytes: Double = 0, seconds: Double = 0,
                    bitrateBps: Double = 0, droppedFrames: Double = 0,
                    totalFrames: Double = 0, height: Double = 0,
                    bps: Double = 0, ms: Double = 0) {
            self.kind = kind; self.bytes = bytes; self.seconds = seconds
            self.bitrateBps = bitrateBps; self.droppedFrames = droppedFrames
            self.totalFrames = totalFrames; self.height = height
            self.bps = bps; self.ms = ms
        }

        /// Bytes, exact if the caller counted them, derived if it knew the
        /// bitrate, and absent otherwise. NEVER guessed from a default
        /// bitrate: a wrong bitrate here produces a wrong cap that looks
        /// measured.
        var derivedBytes: Double {
            if bytes > 0 { return bytes }
            if seconds > 0 && bitrateBps > 0 { return seconds * bitrateBps / 8 }
            return 0
        }
    }

    // MARK: - The fold

    /// Fold one observation into a profile and return a NEW profile.
    public static func learn(_ profile: DeviceProfile?,
                             _ observation: Observation?,
                             _ platform: Platform?) -> DeviceProfile {
        let k = key(for: platform)

        /// A profile for a different device — or a different firmware on the
        /// same device — is not evidence about this one. Replaced rather than
        /// merged, because merging two devices' caps produces a number that
        /// describes neither.
        var p = profile
        if p == nil || p!.schema != schemaVersion || p!.key != k {
            p = empty(platform)
        }

        var next = p!
        next.schema = schemaVersion
        next.key = k
        next.observations += 1

        guard let o = observation else { return next }
        let bytes = o.derivedBytes

        switch o.kind {

        case .quota where bytes > 0 || o.seconds > 0:
            /// HARD EVIDENCE, AND IT ONLY EVER LOWERS. The set failed here;
            /// that it once managed more proves nothing about now, because the
            /// earlier run may simply have been a quieter scene at a lower
            /// bitrate. Taking the smallest failure ever seen is the only safe
            /// fold.
            if bytes > 0 {
                next.quotaBytes = next.quotaBytes > 0
                    ? Swift.min(next.quotaBytes, bytes) : bytes
                if next.heldBytes >= next.quotaBytes { next.heldBytes = 0 }
            }
            if o.seconds > 0 {
                next.quotaSeconds = next.quotaSeconds > 0
                    ? Swift.min(next.quotaSeconds, o.seconds) : o.seconds
                /// A failure at or below what we believed the set could hold
                /// means that belief was wrong. Keeping it would let a stale
                /// success argue with a fresh failure.
                if next.heldSeconds >= next.quotaSeconds { next.heldSeconds = 0 }
            }

        case .held where bytes > 0 || o.seconds > 0:
            /// SOFT EVIDENCE, AND IT ONLY EVER RAISES — and never past a known
            /// failure. "It did not break this time" is the weakest claim in
            /// streaming.
            if bytes > 0 {
                if bytes > next.heldBytes { next.heldBytes = bytes }
                if next.quotaBytes > 0 && next.heldBytes >= next.quotaBytes {
                    next.heldBytes = next.quotaBytes
                }
            }
            if o.seconds > 0 {
                if o.seconds > next.heldSeconds { next.heldSeconds = o.seconds }
                if next.quotaSeconds > 0 && next.heldSeconds >= next.quotaSeconds {
                    next.heldSeconds = next.quotaSeconds
                }
            }

        case .decode where o.totalFrames >= decodeMinFrames:
            /// A DECODE OBSERVATION IS A RATIO, AND A RATIO NEEDS FRAMES.
            /// Below the floor the observation is discarded entirely rather
            /// than recorded weakly: there is no "soft" version of a ceiling
            /// that can never be raised again.
            let ratio = o.droppedFrames > 0 ? o.droppedFrames / o.totalFrames : 0

            if ratio > dropRatio {
                /// HARD EVIDENCE. This set failed to decode this rendition,
                /// and that it managed it in some quieter scene proves nothing.
                if o.bitrateBps > 0 {
                    next.dropBitrateBps = next.dropBitrateBps > 0
                        ? Swift.min(next.dropBitrateBps, o.bitrateBps) : o.bitrateBps
                    /// A drop at or below a believed clean rendition means that
                    /// belief was wrong, exactly as a quota failure invalidates
                    /// a held depth.
                    if next.cleanBitrateBps >= next.dropBitrateBps { next.cleanBitrateBps = 0 }
                }
                if o.height > 0 {
                    next.dropHeight = next.dropHeight > 0
                        ? Swift.min(next.dropHeight, o.height) : o.height
                    if next.cleanHeight >= next.dropHeight { next.cleanHeight = 0 }
                }
            } else {
                /// SOFT EVIDENCE, AND IT MAY NEVER REACH A KNOWN FAILURE.
                if o.bitrateBps > next.cleanBitrateBps { next.cleanBitrateBps = o.bitrateBps }
                if next.dropBitrateBps > 0 && next.cleanBitrateBps >= next.dropBitrateBps {
                    next.cleanBitrateBps = 0
                }
                if o.height > next.cleanHeight { next.cleanHeight = o.height }
                if next.dropHeight > 0 && next.cleanHeight >= next.dropHeight {
                    next.cleanHeight = 0
                }
            }

        case .stall:
            /// Counted, never decremented. A set that has stalled is a set
            /// that can stall, and a session that did not is not evidence it
            /// has stopped.
            next.stalls += 1

        case .throughput where o.bps > 0:
            /// The last few sessions, oldest dropped. A ring and not a mean,
            /// because a mean cannot forget a network the viewer has moved off.
            next.sustainedBps.append(o.bps)
            while next.sustainedBps.count > throughputHistory { next.sustainedBps.removeFirst() }

        case .firstFrame where o.ms > 0:
            next.firstFrameMs = next.firstFrameMs > 0
                ? Swift.min(next.firstFrameMs, o.ms) : o.ms

        default:
            /// Discarded. The observation count above already recorded that
            /// something was offered.
            break
        }

        return next
    }

    // MARK: - The facts a player uses

    public struct Facts: Equatable {
        public var deviceAheadCap: Double
        public var confidence: String
        public var firstFrameMs: Double
        public var decodeDropBitrateBps: Double
        public var decodeDropHeight: Double
        public var decodeCleanBitrateBps: Double
        public var decodeConfidence: String
        /// The same evidence as an INCLUSIVE ceiling a framework can take -
        /// `preferredPeakBitRate` here. 0 means do not set one.
        public var decodePeakBitRate: Double
        /// And as a resolution ceiling, for `preferredMaximumResolution`.
        public var decodeMaxHeight: Double
        public var stalls: Int
        public var startupBps: Double
        public var sessions: Int
    }

    /// The numbers a player actually uses, FOR THE STREAM IT IS ABOUT TO PLAY.
    ///
    /// A byte ceiling only becomes a number of seconds once you know how fat
    /// the seconds are, which is why this takes a bitrate at all. BYTES FIRST,
    /// ALWAYS: the harness's capacity test runs at 200kbps, and sixty seconds
    /// there is roughly two seconds of a 6Mbps programme — carrying that 60
    /// forward as a seconds-cap would be thirty times wrong in the direction
    /// that breaks televisions.
    public static func facts(_ profile: DeviceProfile?,
                             _ platform: Platform?,
                             bitrateBps: Double = 0) -> Facts {
        guard let p = profile, p.schema == schemaVersion,
              platform == nil || p.key == key(for: platform) else {
            /// UNKNOWN IS NOT UNLIMITED. `contracts/buffer` treats a cap of 0
            /// as "not measured" and applies its own preference, which is the
            /// right default for a set nobody has tested.
            return decorate(nil, cap: 0, confidence: "none", firstFrameMs: 0)
        }

        if p.quotaBytes > 0 && bitrateBps > 0 {
            return decorate(p, cap: round3(p.quotaBytes * safety / (bitrateBps / 8)),
                            confidence: "measured", firstFrameMs: p.firstFrameMs)
        }

        /// Seconds, with no way to re-scale them. Honest but weaker, and SAID
        /// to be weaker: a caller that cannot tell these apart will eventually
        /// trust a 200kbps measurement on a 6Mbps stream.
        if p.quotaSeconds > 0 {
            return decorate(p, cap: round3(p.quotaSeconds * safety),
                            confidence: "measured-seconds", firstFrameMs: p.firstFrameMs)
        }

        /// Never seen it fail. That is not a cap, and inventing one from a
        /// success would be exactly the overconfidence to avoid.
        return decorate(p, cap: 0,
                        confidence: (p.heldBytes > 0 || p.heldSeconds > 0) ? "held" : "none",
                        firstFrameMs: p.firstFrameMs)
    }

    /// The facts that do not depend on which memory-cliff branch answered.
    /// Separate because they are about different hardware: the cliff is
    /// memory, these are the decoder, the history of stalls and what the line
    /// did last time. So the decode facts carry their own word for how well
    /// they are known — a caller reading `confidence` must not be led to
    /// believe it covers both.
    private static func decorate(_ p: DeviceProfile?, cap: Double,
                                 confidence: String, firstFrameMs: Double) -> Facts {
        let dropB = p?.dropBitrateBps ?? 0
        let dropH = p?.dropHeight ?? 0
        let cleanB = p?.cleanBitrateBps ?? 0
        let ring = p?.sustainedBps ?? []

        /// THE LOWEST OF THE LAST FEW SESSIONS, not the mean and not the
        /// latest. An optimistic startup rendition costs a stall in the first
        /// seconds of a programme, which is the most visible stall there is;
        /// a pessimistic one costs one upshift, which the viewer does not see.
        /// The two errors are not the same size, so the fold is not symmetric.
        var startup = 0.0
        for v in ring where v > 0 {
            if startup == 0 || v < startup { startup = v }
        }

        return Facts(
            deviceAheadCap: cap,
            confidence: confidence,
            firstFrameMs: firstFrameMs,
            decodeDropBitrateBps: dropB,
            decodeDropHeight: dropH,
            decodeCleanBitrateBps: cleanB,
            decodeConfidence: (dropB > 0 || dropH > 0) ? "measured"
                : (cleanB > 0 ? "clean-so-far" : "none"),
            decodePeakBitRate: ceiling(drop: dropB, clean: cleanB),
            decodeMaxHeight: ceiling(drop: dropH, clean: p?.cleanHeight ?? 0),
            stalls: p?.stalls ?? 0,
            startupBps: startup,
            sessions: ring.count
        )
    }

    /// AN EXCLUSIVE "drops at or above here" BECOMES AN INCLUSIVE "allow up
    /// to here".
    ///
    /// `contracts/abr`'s decode restriction excludes a rendition at or above
    /// the one that dropped, which is the exact rule and needs the ladder to
    /// apply it. A framework ceiling has no ladder and admits everything at or
    /// below a number, so the forms are not interchangeable and the conversion
    /// happens once - here - rather than in each client.
    ///
    /// The highest rendition known to decode wins when there is one: measured,
    /// exact, no arithmetic. Otherwise one unit below the drop, because a
    /// ceiling equal to the dropping rendition admits it, and a single bit per
    /// second is not a safety factor in disguise - no ladder has two
    /// renditions that close.
    private static func ceiling(drop: Double, clean: Double) -> Double {
        guard drop > 0 else { return 0 }
        if clean > 0 && clean < drop { return clean }
        return drop - 1
    }

    /// Three decimals, matching the reference's `toFixed(3)`. The fixtures
    /// compare exact numbers, so the rounding is part of the contract rather
    /// than a presentation detail.
    private static func round3(_ n: Double) -> Double {
        (n * 1000).rounded() / 1000
    }
}
