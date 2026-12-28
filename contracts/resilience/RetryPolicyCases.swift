import Foundation

// cases.json against the Swift port, so the avplayer stack is held to the
// same definition of correct as the JavaScript reference.
//
// Same shape as DeviceProfileCases.swift, and for the same reason: a port
// nobody checks is how sourceToStitched went missing from this client. The
// fixture is read with JSONSerialization because Foundation has one; the Java
// runner next to it hand-writes a reader because Java does not, and this repo
// has no dependencies.
//
// Build and run via `./build.sh resilience`.

let G = "\u{1B}[0;32m", R = "\u{1B}[0;31m", D = "\u{1B}[2m", N = "\u{1B}[0m"

typealias RP = RetryPolicy

func context(_ d: [String: Any]?) -> RP.Context {
    var c = RP.Context()
    guard let d = d else { return c }
    func n(_ k: String) -> Double { (d[k] as? NSNumber)?.doubleValue ?? 0 }
    func b(_ k: String) -> Bool { (d[k] as? NSNumber)?.boolValue ?? false }

    if let w = d["what"] as? String, let what = RP.What(rawValue: w) { c.what = what }
    if let t = d["track"] as? String, let track = RP.Track(rawValue: t) { c.track = track }
    if let k = d["kind"] as? String, let kind = RP.Kind(rawValue: k) { c.kind = kind }
    c.attempt = Int(n("attempt"))
    c.live = b("live")
    c.atLiveEdge = b("atLiveEdge")
    c.segmentSeconds = n("segmentSeconds")
    c.deadlineMs = n("deadlineMs")
    c.hasLowerRendition = b("hasLowerRendition")
    c.isInitSegment = b("isInitSegment")
    return c
}

/// Swift allows top-level statements only in a file called `main.swift`, and a
/// conformance runner is not that.
@main
enum RetryPolicyCases {
static func main() {

    guard CommandLine.arguments.count > 1,
          let data = FileManager.default.contents(atPath: CommandLine.arguments[1]),
          let doc = (try? JSONSerialization.jsonObject(with: data)) as? [String: Any] else {
        print("\(R)cannot read the fixture\(N)")
        exit(1)
    }

    var failed = 0

    func check(_ name: String, _ why: String, _ bad: Bool, _ detail: String) {
        if bad {
            failed += 1
            print("  \(R)FAIL\(N) \(name)")
            print("       \(D)\(detail)\(N)")
            print("       \(D)\(why)\(N)")
        } else {
            print("  \(G)ok\(N)   \(name) \(D)\(detail)\(N)")
        }
    }

    // ---- classify -------------------------------------------------------
    for co in (doc["classify"] as? [[String: Any]] ?? []) {
        let expect = co["expect"] as? [String: Any] ?? [:]
        let wantRetry = (expect["retryable"] as? NSNumber)?.boolValue ?? false
        let wantKind = expect["kind"] as? String ?? ""
        let got = RP.classify(co["failure"] as? String, context(co["ctx"] as? [String: Any]))
        let bad = got.retryable != wantRetry || got.kind.rawValue != wantKind
        check(co["name"] as? String ?? "(unnamed)", co["why"] as? String ?? "", bad,
              "-> \(got.retryable ? "retry" : "fatal") / \(got.kind.rawValue)"
                + (bad ? " (wanted \(wantRetry ? "retry" : "fatal") / \(wantKind))" : ""))
    }

    // ---- plan -----------------------------------------------------------
    for co in (doc["plan"] as? [[String: Any]] ?? []) {
        let expect = co["expect"] as? [String: Any] ?? [:]
        let wantRetry = (expect["retry"] as? NSNumber)?.boolValue ?? false
        let got = RP.plan(co["failure"] as? String, context(co["ctx"] as? [String: Any]))
        var bad = got.retry != wantRetry
        if !bad, let wantDelay = (expect["delayMs"] as? NSNumber)?.intValue {
            bad = got.delayMs != wantDelay
        }
        check(co["name"] as? String ?? "(unnamed)", co["why"] as? String ?? "", bad,
              "-> \(got.retry ? "retry in \(got.delayMs)ms" : "no retry")")
    }

    // ---- nextStep ---------------------------------------------------------
    for co in (doc["nextStep"] as? [[String: Any]] ?? []) {
        let want = co["expect"] as? String ?? ""
        let got = RP.nextStep(context(co["ctx"] as? [String: Any]))
        check(co["name"] as? String ?? "(unnamed)", co["why"] as? String ?? "",
              got.action.rawValue != want, "-> \(got.action.rawValue)")
    }

    // ---- the properties ---------------------------------------------------
    //
    // A retry policy is a FLEET behaviour, and a table of single decisions
    // cannot say anything about a fleet. These are the five the JavaScript is
    // held to, reproduced rather than assumed.
    var bad: [String] = []

    // 1. THE RETRY STORM. Three thousand clients that all failed at the same
    //    instant. Without jitter every one of them returns at the same
    //    millisecond and a service that was merely slow becomes one that is
    //    down. This is the property the whole jitterMs field exists for.
    let clients = 3000
    func peakPerBucket(_ useJitter: Bool) -> Int {
        var buckets: [Int: Int] = [:]
        for _ in 0..<clients {
            let p = RP.plan("HTTP 503", RP.Context(what: .licence, attempt: 1))
            let wait = Double(p.delayMs)
                + (useJitter ? Double.random(in: 0..<1) * Double(p.jitterMs) : 0)
            let b = Int(wait / 25)
            buckets[b, default: 0] += 1
        }
        return buckets.values.max() ?? 0
    }
    let synced = peakPerBucket(false)
    let spread = peakPerBucket(true)
    if synced != clients {
        bad.append("without jitter the fleet should arrive together, got \(synced)")
    }
    if spread > clients / 4 {
        bad.append("jitter left \(spread) of \(clients) clients in one 25ms bucket")
    }

    // 2. EVERY RETRY SEQUENCE TERMINATES. A policy that can loop forever is
    //    worse than one that gives up immediately.
    for what in [RP.What.segment, .manifest, .licence] {
        var attempt = 1, guardCount = 0
        while RP.plan("HTTP 503", RP.Context(what: what, attempt: attempt)).retry {
            attempt += 1
            guardCount += 1
            if guardCount > 100 { bad.append("\(what.rawValue) retries never terminate"); break }
        }
    }

    // 3. A FATAL CLASSIFICATION IS NEVER RETRIED, at any attempt number.
    for f in ["HTTP 404", "HTTP 403", "HTTP 410", "send threw: x"] {
        for a in 1...10 {
            if RP.plan(f, RP.Context(what: .segment, attempt: a)).retry {
                bad.append("\(f) was retried at attempt \(a)")
            }
        }
    }

    // 4. nextStep ALWAYS has an answer. "Nothing to do" is not one of the
    //    options, because the caller has to do something.
    var actions = Set<String>()
    for kind in [RP.Kind.transient, .missing, .network, .auth, .behindWindow, .local, .unknown] {
        for track in [RP.Track.video, .audio, .text] {
            for lower in [true, false] {
                for initSeg in [true, false] {
                    let a = RP.nextStep(RP.Context(kind: kind, track: track,
                                                   hasLowerRendition: lower,
                                                   isInitSegment: initSeg))
                    actions.insert(a.action.rawValue)
                }
            }
        }
    }
    if actions.count < 4 {
        bad.append("nextStep only ever answered \(actions.sorted().joined(separator: ", "))")
    }

    // 5. TIMEOUTS ARE BOUNDED AND ORDERED. A flat 25s for a 2s live segment is
    //    waiting past the point where the answer matters.
    let liveSeg = RP.timeoutMs(RP.Context(what: .segment, live: true, segmentSeconds: 2))
    let vodSeg = RP.timeoutMs(RP.Context(what: .segment, segmentSeconds: 4))
    if !(liveSeg < vodSeg) { bad.append("a live segment should time out sooner than a VOD one") }
    for t in [liveSeg, vodSeg, RP.timeoutMs(RP.Context(what: .licence)),
              RP.timeoutMs(RP.Context(what: .manifest))] {
        if !(t >= 3000 && t <= 20000) { bad.append("timeout \(t)ms is outside the bounded range") }
    }

    if !bad.isEmpty {
        failed += bad.count
        for p in bad.prefix(6) { print("  \(R)FAIL\(N) property: \(p)") }
        if bad.count > 6 { print("       \(D)and \(bad.count - 6) more\(N)") }
    } else {
        print("  \(G)ok\(N)   properties hold in Swift too: jitter spreads a 3000-client fleet")
        print("       \(D)that failed together, every sequence terminates, fatals are never\(N)")
        print("       \(D)retried, timeouts are bounded, and nextStep always answers\(N)")
        print("       \(D)(\(actions.sorted().joined(separator: ", ")))\(N)")
    }

    let total = (doc["classify"] as? [[String: Any]] ?? []).count
        + (doc["plan"] as? [[String: Any]] ?? []).count
        + (doc["nextStep"] as? [[String: Any]] ?? []).count

    print()
    if failed > 0 {
        print("\(R)\(failed) Swift resilience failure(s).\(N)")
        exit(1)
    }
    print("\(G)The Swift port holds: \(total) case(s) and 5 properties.\(N)")
}
}
