import Foundation

/// What to do when a request fails. A hand port of `src/web/retry.js`.
///
/// Held to `contracts/resilience/cases.json` — **the same 25 cases and 5
/// properties the JavaScript passes** — by `RetryPolicyCases.swift`, which
/// `./build.sh resilience` compiles and runs. There is no WebKit on tvOS, so
/// this stack cannot import the reference and ports every decision by hand;
/// the fixtures are what stops the port drifting.
///
/// THREE DECISIONS, and the first is the one that matters:
///
///   classify   is this worth asking again at all
///   plan       if so, how many times and how far apart
///   nextStep   when retries are spent, what is left to try
///
/// All three are pure. A failure and some context go in, an answer comes out,
/// and nothing is remembered between calls — which is what lets a gate check
/// them without unplugging anything.
///
/// THE CLASSIFICATION IS THE HARD PART, not the backoff loop. A 404 on a VOD
/// segment is permanent; the same 404 at the live edge means "not published
/// yet" and will succeed in two seconds. Getting that backwards either gives
/// up on a healthy stream or hammers a server for a segment that will never
/// exist.
///
/// ## What this stack does NOT yet do with it
///
/// Nothing calls this. AVFoundation retries inside `AVPlayer` on its own
/// schedule and this client has never characterised that schedule, so the
/// policy is a checked definition rather than a working loop here.
/// `docs/architecture/portable-learning.md` is where that gets wired, and
/// `contracts/client-parity` records it as deferred rather than impossible.
public enum RetryPolicy {

    /// Deliberately small. Each extra attempt is latency the viewer sees, and
    /// on a live stream it is latency the segment may not survive.
    public static let segmentAttempts = 3
    /// Cheap, and everything else depends on it.
    public static let manifestAttempts = 5
    /// A stall per attempt on a constrained set — see contracts/drm-continuity.
    public static let licenceAttempts = 2

    public static let baseDelayMs = 250
    public static let maxDelayMs = 4000

    // MARK: - Vocabulary

    /// The wire names are the contract: `cases.json` compares them as text,
    /// so a rename here is a rename in three implementations.
    public enum Kind: String {
        case transient, notYet, missing, behindWindow, auth, http, network, local, unknown
    }

    public enum What: String { case segment, manifest, licence }

    public enum Track: String { case video, audio, text }

    public enum Action: String { case rejoinLive, fail, dropTrack, downshift, skipSegment }

    /// Everything that changes the answer. Defaults match the reference's
    /// `ctx || {}` — an absent field is false or zero, never a guess.
    public struct Context {
        public var what: What = .segment
        public var attempt: Int = 0
        public var live = false
        public var atLiveEdge = false
        public var segmentSeconds: Double = 0
        public var deadlineMs: Double = 0

        // nextStep only
        public var kind: Kind = .unknown
        public var track: Track = .video
        public var hasLowerRendition = false
        public var isInitSegment = false

        public init(what: What = .segment, attempt: Int = 0, live: Bool = false,
                    atLiveEdge: Bool = false, segmentSeconds: Double = 0,
                    deadlineMs: Double = 0, kind: Kind = .unknown,
                    track: Track = .video, hasLowerRendition: Bool = false,
                    isInitSegment: Bool = false) {
            self.what = what; self.attempt = attempt; self.live = live
            self.atLiveEdge = atLiveEdge; self.segmentSeconds = segmentSeconds
            self.deadlineMs = deadlineMs; self.kind = kind; self.track = track
            self.hasLowerRendition = hasLowerRendition; self.isInitSegment = isInitSegment
        }
    }

    public struct Verdict {
        public let retryable: Bool
        public let kind: Kind
        /// For a human reading a television's log, not for a branch.
        public let reason: String
    }

    public struct Plan {
        public let retry: Bool
        public let delayMs: Int
        /// A RANGE, not an applied value. See `plan`.
        public let jitterMs: Int
        public let kind: Kind
        public let reason: String
    }

    public struct Step {
        public let action: Action
        public let reason: String
    }

    // MARK: - classify

    public static func classify(_ failure: String?, _ ctx: Context = Context()) -> Verdict {
        let f = failure ?? ""
        let status = httpStatus(f)

        if status > 0 {
            /// 408 and 429 are the server asking to be asked again. 5xx is the
            /// server having a bad moment. Both are the ordinary case on a
            /// busy live event and both recover.
            if status == 408 || status == 429 || status >= 500 {
                return Verdict(retryable: true, kind: .transient,
                               reason: "HTTP \(status) is transient")
            }

            /// 404 IS TWO DIFFERENT FAILURES. At the live edge the packager
            /// has simply not written it yet and it will exist shortly.
            /// Anywhere else it is a segment that does not exist and never
            /// will, and retrying is a server hammered for nothing.
            if status == 404 {
                if ctx.live && ctx.atLiveEdge {
                    return Verdict(retryable: true, kind: .notYet,
                                   reason: "HTTP 404 at the live edge: not published yet")
                }
                return Verdict(retryable: false, kind: .missing,
                               reason: "HTTP 404 and this is not the live edge")
            }

            /// 410 is the server stating that it HAS been written and is gone.
            /// On live that means the player has fallen out of the
            /// availability window, which retrying cannot fix and rejoining
            /// the edge can.
            if status == 410 {
                return Verdict(retryable: false, kind: ctx.live ? .behindWindow : .missing,
                               reason: ctx.live
                                ? "HTTP 410: fallen behind the availability window"
                                : "HTTP 410: gone")
            }

            if status == 401 || status == 403 {
                return Verdict(retryable: false, kind: .auth,
                               reason: "HTTP \(status): a token problem, not a network one")
            }

            return Verdict(retryable: false, kind: .http, reason: "HTTP \(status)")
        }

        if has(f, "timeout") {
            return Verdict(retryable: true, kind: .transient, reason: "timed out")
        }

        /// A TRANSPORT CANNOT TELL CORS FROM A DROPPED CONNECTION. On the web
        /// both arrive as an error with status 0, and the two want opposite
        /// answers: a CORS misconfiguration will never succeed, a dropped
        /// connection usually will on the next attempt. Treated as retryable
        /// with the normal small budget, because a network drop is the common
        /// case and a CORS problem simply fails its two retries quickly and
        /// then reports itself.
        if has(f, "network") || has(f, "CORS") {
            return Verdict(retryable: true, kind: .network,
                           reason: "network error or CORS; indistinguishable from here")
        }

        /// A throw from the request itself is this code being wrong, not the
        /// network.
        if has(f, "threw") {
            return Verdict(retryable: false, kind: .local, reason: "the request threw locally")
        }

        return Verdict(retryable: true, kind: .unknown, reason: "unrecognised failure")
    }

    /// The first `HTTP nnn` in the message, or 0. Hand-scanned rather than
    /// regexed: it is the reference's `/HTTP (\d{3})/` and nothing more, and a
    /// three-line scan is easier to check against it than a pattern is.
    private static func httpStatus(_ f: String) -> Int {
        let chars = Array(f)
        let needle = Array("HTTP ")
        guard chars.count >= needle.count + 3 else { return 0 }
        for i in 0...(chars.count - needle.count - 3) {
            if Array(chars[i..<(i + needle.count)]) != needle { continue }
            let digits = chars[(i + needle.count)..<(i + needle.count + 3)]
            if digits.allSatisfy({ $0.isASCII && $0.isNumber }) {
                return Int(String(digits)) ?? 0
            }
        }
        return 0
    }

    private static func has(_ haystack: String, _ needle: String) -> Bool {
        haystack.range(of: needle, options: .caseInsensitive) != nil
    }

    // MARK: - plan

    /// Should this be attempted again, and after how long.
    ///
    /// `ctx.attempt` is how many attempts have already been made, so the first
    /// call after a first failure passes 1.
    public static func plan(_ failure: String?, _ ctx: Context = Context()) -> Plan {
        let verdict = classify(failure, ctx)
        if !verdict.retryable {
            return Plan(retry: false, delayMs: 0, jitterMs: 0,
                        kind: verdict.kind, reason: verdict.reason)
        }

        let max: Int
        switch ctx.what {
        case .manifest: max = manifestAttempts
        case .licence: max = licenceAttempts
        case .segment: max = segmentAttempts
        }
        let attempt = ctx.attempt > 0 ? ctx.attempt : 1

        if attempt >= max {
            return Plan(retry: false, delayMs: 0, jitterMs: 0, kind: verdict.kind,
                        reason: "out of attempts after \(attempt)")
        }

        /// Exponential, capped.
        var delay = Double(baseDelayMs) * pow(2, Double(attempt - 1))
        if delay > Double(maxDelayMs) { delay = Double(maxDelayMs) }

        /// A SEGMENT HAS A SHELF LIFE ON LIVE. Waiting four seconds for a
        /// two-second segment means the playhead has moved past the point of
        /// wanting it, so the wait buys a stall and then a useless segment.
        /// Hold the total wait under one segment.
        if ctx.live && ctx.segmentSeconds > 0 && ctx.what == .segment {
            let cap = ctx.segmentSeconds * 1000
            if delay > cap { delay = cap }
        }

        /// A caller may impose a hard deadline — the live edge arriving, or a
        /// channel change. Nothing is worth retrying past it.
        if ctx.deadlineMs > 0 && delay > ctx.deadlineMs {
            return Plan(retry: false, delayMs: 0, jitterMs: 0, kind: verdict.kind,
                        reason: "no time left before the deadline")
        }

        /// JITTER IS NOT A REFINEMENT, IT IS THE POINT.
        ///
        /// Backoff alone spreads one client's attempts over time. It does
        /// nothing about three million clients that all failed at the same
        /// instant — a kickoff, a halftime whistle, a regional outage — and all
        /// back off by exactly 250ms, arriving together again at exactly the
        /// same moment. That is a retry storm, and the player's policy is part
        /// of the licence service's capacity plan whether anyone planned it
        /// that way or not.
        ///
        /// Returned as a RANGE rather than applied here, because a random
        /// number makes a function uncheckable and this one is gated. The
        /// caller waits `delayMs + random() * jitterMs`, which is where the
        /// clock and the randomness both belong. A caller that ignores it
        /// still backs off; it just backs off in step with everybody else.
        let ms = Int(delay)
        return Plan(retry: true, delayMs: ms, jitterMs: ms,
                    kind: verdict.kind, reason: verdict.reason)
    }

    // MARK: - timeoutMs

    /// How long to wait for a response before calling it a timeout.
    ///
    /// A FLAT TIMEOUT IS WRONG FOR EVERYTHING. The web loader used 25 seconds
    /// for every request, which for a two-second live segment means waiting 25
    /// seconds before even CONSIDERING a retry — by which time the segment has
    /// left the availability window and the answer no longer matters. A
    /// bounded timeout is what makes a controlled failure possible at all.
    public static func timeoutMs(_ ctx: Context = Context()) -> Int {
        if ctx.what == .manifest { return 10000 }
        /// A licence is on the critical path to the first frame and is the
        /// thing that saturates first at a kickoff. Waiting longer does not
        /// make a saturated service answer.
        if ctx.what == .licence { return 8000 }

        /// A segment is worth roughly as long as the media it carries, with a
        /// floor for the handshake and a ceiling so a VOD seek is not
        /// abandoned on a slow connection.
        let seg = ctx.segmentSeconds > 0 ? ctx.segmentSeconds : 4
        var ms = seg * 1000 * (ctx.live ? 2 : 4)
        if ms < 3000 { ms = 3000 }
        if ms > 20000 { ms = 20000 }
        return Int(ms)
    }

    // MARK: - nextStep

    /// Retries are spent. What is left?
    ///
    /// The web loader used to answer "abandon the period", which is the most
    /// destructive option available and was the only one. There are cheaper
    /// ones, and they already exist in a player.
    public static func nextStep(_ ctx: Context = Context()) -> Step {
        /// Fallen out of the live window. No amount of retrying or
        /// downshifting helps; the only move is to rejoin where the stream
        /// actually is.
        if ctx.kind == .behindWindow {
            return Step(action: .rejoinLive,
                        reason: "behind the availability window; rejoin at the edge")
        }

        /// A token problem is not a network problem and the host owns it.
        if ctx.kind == .auth {
            return Step(action: .fail, reason: "authorisation failed; the host must renew it")
        }

        /// AN INIT SEGMENT IS NOT OPTIONAL. Without it nothing in that track
        /// can be decoded, so there is no "skip it and carry on".
        if ctx.isInitSegment {
            if ctx.track != .video {
                return Step(action: .dropTrack,
                            reason: "initialisation failed; continuing without \(ctx.track.rawValue)")
            }
            return Step(action: .fail, reason: "video initialisation failed")
        }

        /// A CHEAPER RENDITION IS A SMALLER REQUEST. If the network is the
        /// problem, asking for less of it is the most likely thing to work,
        /// and contracts/abr already knows how to choose one.
        if ctx.hasLowerRendition {
            return Step(action: .downshift, reason: "retries spent; trying a cheaper rendition")
        }

        /// AUDIO OR TEXT FAILING MUST NOT KILL VIDEO. A programme with no
        /// subtitles is a degraded programme; a black screen is not a
        /// programme.
        if ctx.track == .text || ctx.track == .audio {
            return Step(action: .dropTrack, reason: "continuing without \(ctx.track.rawValue)")
        }

        /// SKIP, DO NOT ABANDON. One missing video segment is a hole, and a
        /// player that can jump holes loses a few seconds rather than the rest
        /// of the programme.
        return Step(action: .skipSegment, reason: "skipping one segment and carrying on")
    }
}
