import Foundation

// cases.json against the Swift port, so the avplayer stack is held to the
// same definition of correct as the JavaScript reference.
//
// THE FIRST SWIFT CONFORMANCE RUNNER IN THIS REPOSITORY. It parses the
// fixture with Foundation's JSONSerialization rather than with a regex, which
// is where it differs from TimeBaseCases.java and why: Java has no JSON
// reader in its standard library and this repo has no dependencies, so the
// Java runner pattern-matches a fixed shape it owns. Swift does have one, and
// a conformance gate that cannot read its own fixture properly is a worse
// problem than a conformance gate using the platform's parser.
//
// Build and run via `./build.sh profile`.

let G = "\u{1B}[0;32m", R = "\u{1B}[0;31m", D = "\u{1B}[2m", N = "\u{1B}[0m"

typealias P = DeviceProfile

func platform(_ d: [String: Any]?) -> P.Platform {
    P.Platform(name: d?["name"] as? String,
               version: d?["version"] as? String,
               model: d?["model"] as? String)
}

/// A fixture profile is DELIBERATELY PARTIAL and sometimes deliberately
/// wrong - one case carries `kiss-profile/1` and expects to be discarded. So
/// this is lenient about what is present and faithful about what is not: a
/// missing number is zero, exactly as the reference's `|| 0` makes it.
func profile(_ d: [String: Any]?) -> P? {
    guard let d = d else { return nil }
    func n(_ k: String) -> Double { (d[k] as? NSNumber)?.doubleValue ?? 0 }
    return P(schema: d["schema"] as? String ?? "",
             key: d["key"] as? String ?? "",
             quotaBytes: n("quotaBytes"), quotaSeconds: n("quotaSeconds"),
             heldBytes: n("heldBytes"), heldSeconds: n("heldSeconds"),
             firstFrameMs: n("firstFrameMs"),
             dropBitrateBps: n("dropBitrateBps"), dropHeight: n("dropHeight"),
             cleanBitrateBps: n("cleanBitrateBps"), cleanHeight: n("cleanHeight"),
             stalls: Int(n("stalls")),
             sustainedBps: (d["sustainedBps"] as? [NSNumber])?.map { $0.doubleValue } ?? [],
             observations: Int(n("observations")))
}

/// One access-log event as the fixture writes it. Every field defaults to
/// zero, which is what an absent field means on a real event too.
func observerEvent(_ d: [String: Any]) -> DeviceProfileObserver.Event {
    func n(_ k: String) -> Double { (d[k] as? NSNumber)?.doubleValue ?? 0 }
    return DeviceProfileObserver.Event(
        durationWatched: n("durationWatched"),
        numberOfStalls: Int(n("numberOfStalls")),
        numberOfDroppedVideoFrames: Int(n("numberOfDroppedVideoFrames")),
        indicatedBitrate: n("indicatedBitrate"),
        observedBitrate: n("observedBitrate"),
        frameRate: n("frameRate"),
        height: n("height"))
}

func observation(_ d: [String: Any]) -> P.Observation? {
    guard let raw = d["kind"] as? String, let kind = P.Observation.Kind(rawValue: raw) else {
        return nil
    }
    func n(_ k: String) -> Double { (d[k] as? NSNumber)?.doubleValue ?? 0 }
    return P.Observation(kind: kind, bytes: n("bytes"), seconds: n("seconds"),
                         bitrateBps: n("bitrateBps"), droppedFrames: n("droppedFrames"),
                         totalFrames: n("totalFrames"), height: n("height"),
                         bps: n("bps"), ms: n("ms"))
}

/// Compared as text, because the fixture mixes words and numbers in one map
/// and the reference compares with `!==` against whatever the JSON held.
func show(_ v: Any) -> String {
    if let s = v as? String { return s }
    if let n = v as? NSNumber {
        let d = n.doubleValue
        return d == d.rounded() && abs(d) < 1e15
            ? String(Int(d)) : String(format: "%g", d)
    }
    return "\(v)"
}

func fact(_ f: P.Facts, _ key: String) -> String? {
    switch key {
    case "deviceAheadCap":         return show(NSNumber(value: f.deviceAheadCap))
    case "confidence":             return f.confidence
    case "firstFrameMs":           return show(NSNumber(value: f.firstFrameMs))
    case "decodeDropBitrateBps":   return show(NSNumber(value: f.decodeDropBitrateBps))
    case "decodeDropHeight":       return show(NSNumber(value: f.decodeDropHeight))
    case "decodeCleanBitrateBps":  return show(NSNumber(value: f.decodeCleanBitrateBps))
    case "decodeConfidence":       return f.decodeConfidence
    case "decodePeakBitRate":      return show(NSNumber(value: f.decodePeakBitRate))
    case "decodeMaxHeight":        return show(NSNumber(value: f.decodeMaxHeight))
    case "stalls":                 return String(f.stalls)
    case "startupBps":             return show(NSNumber(value: f.startupBps))
    case "sessions":               return String(f.sessions)
    default:                       return nil
    }
}

/// Swift allows top-level statements only in a file called `main.swift`, and
/// a conformance fixture runner is not that. So the whole run is one entry
/// point - which also keeps `plat` a parameter to `sweep` rather than a
/// global the sweep closes over.
@main
enum DeviceProfileCases {
static func main() {

guard CommandLine.arguments.count > 1,
      let data = FileManager.default.contents(atPath: CommandLine.arguments[1]),
      let doc = (try? JSONSerialization.jsonObject(with: data)) as? [String: Any] else {
    print("\(R)cannot read the fixture\(N)")
    exit(1)
}

let plat = platform(doc["platform"] as? [String: Any])
var failed = 0
// The main table and the ceiling table run identically - observations in,
// facts out - and are separate arrays in the fixture only because they check
// different halves: what is learned, and how it is handed to a framework that
// has no ladder to apply an exact rule to.
let cases = (doc["cases"] as? [[String: Any]] ?? [])
    + (doc["ceilingCases"] as? [[String: Any]] ?? [])

for c in cases {
    let name = c["name"] as? String ?? "(unnamed)"
    var p = profile(c["profile"] as? [String: Any])
    for o in (c["observations"] as? [[String: Any]] ?? []) {
        p = P.learn(p, observation(o), plat)
    }
    let bitrate = ((c["context"] as? [String: Any])?["bitrateBps"] as? NSNumber)?.doubleValue ?? 0
    let got = P.facts(p, plat, bitrateBps: bitrate)

    var bad: [String] = []
    for (k, want) in (c["facts"] as? [String: Any] ?? [:]) {
        guard let mine = fact(got, k) else {
            bad.append("\(k): the Swift port has no such fact")
            continue
        }
        if mine != show(want) { bad.append("\(k): expected \(show(want)), got \(mine)") }
    }

    if bad.isEmpty {
        let cap = show(NSNumber(value: got.deviceAheadCap))
        print("  \(G)ok\(N)   \(name) \(D)-> cap \(cap)s (\(got.confidence))\(N)")
    } else {
        failed += bad.count
        print("  \(R)FAIL\(N) \(name)")
        for b in bad { print("       \(D)\(b)\(N)") }
        if let why = c["why"] as? String { print("       \(D)\(why)\(N)") }
    }
}

// ---- the framework translation ----------------------------------------
//
// AVFoundation hands this stack an access log; these cases are the rules for
// reading one. Swift only, because the translation is per-framework: the web
// client reads getVideoPlaybackQuality deltas and needs no derivation at all.
// The RULES are shared even though the mechanisms cannot be.
func runObserverCases(_ plat: P.Platform) -> Int {
    var bad = 0
    for c in (doc["observerCases"] as? [[String: Any]] ?? []) {
        let name = c["name"] as? String ?? "(unnamed)"
        let fps = (c["nominalFrameRate"] as? NSNumber)?.doubleValue ?? 0
        let height = (c["height"] as? NSNumber)?.doubleValue ?? 0
        let events = (c["events"] as? [[String: Any]] ?? []).map(observerEvent)

        let p = DeviceProfileObserver.learn(nil, from: events, nominalFrameRate: fps,
                                            height: height, platform: plat)
        let got = P.facts(p, plat)

        var problems: [String] = []
        for (k, want) in (c["facts"] as? [String: Any] ?? [:]) {
            guard let mine = fact(got, k) else {
                problems.append("\(k): the Swift port has no such fact")
                continue
            }
            if mine != show(want) { problems.append("\(k): expected \(show(want)), got \(mine)") }
        }

        if problems.isEmpty {
            let obs = DeviceProfileObserver.observations(from: events,
                                                         nominalFrameRate: fps, height: height)
            print("  \(G)ok\(N)   \(name) \(D)-> \(obs.count) observation(s)\(N)")
        } else {
            bad += problems.count
            print("  \(R)FAIL\(N) \(name)")
            for pr in problems { print("       \(D)\(pr)\(N)") }
            if let why = c["why"] as? String { print("       \(D)\(why)\(N)") }
        }
    }
    return bad
}

// The invariants that a table can only sample. Four of the reference's eight
// are reproduced here; the other four are STRUCTURAL in Swift rather than
// skipped, and saying which is which is the point:
//
//   purity            `DeviceProfile` is a value type, so `learn` cannot
//                     mutate what it was given. The reference needs
//                     `.slice(0)` for the one array field; this gets it free
//   determinism       same, for the same reason
//
// Those two are the ones a port is most likely to get wrong by reaching for a
// class, so they are asserted below anyway - cheaply, and not on trust.
func sweep(_ plat: P.Platform) -> [String] {
    var bad: [String] = []
    let depths: [Double] = [1, 5, 12, 20, 35, 60, 120]

    for a in depths {
        for b in depths {
            // 1. A FAILURE NEVER RAISES THE CAP.
            let p1 = P.learn(nil, P.Observation(kind: .quota, seconds: a), plat)
            let p2 = P.learn(p1, P.Observation(kind: .quota, seconds: b), plat)
            if P.facts(p2, plat).deviceAheadCap > P.facts(p1, plat).deviceAheadCap + 1e-9 {
                bad.append("quota \(b) raised the cap above quota \(a)")
            }

            // 2. A SUCCESS NEVER MOVES A MEASURED ONE.
            let p3 = P.learn(p1, P.Observation(kind: .held, seconds: b), plat)
            if abs(P.facts(p3, plat).deviceAheadCap - P.facts(p1, plat).deviceAheadCap) > 1e-9 {
                bad.append("held \(b) moved a measured cap")
            }

            // 3. COMMUTATIVE over failures: two sets with the same history
            //    must agree whichever run happened first.
            let ab = P.facts(p2, plat).deviceAheadCap
            let ba = P.facts(P.learn(P.learn(nil, P.Observation(kind: .quota, seconds: b), plat),
                                     P.Observation(kind: .quota, seconds: a), plat), plat).deviceAheadCap
            if ab != ba { bad.append("order changed the cap: \(a) then \(b) = \(ab), reversed = \(ba)") }

            // 4. The cap must always sit BELOW the depth that actually failed.
            if ab >= Swift.min(a, b) {
                bad.append("cap \(ab) is not below the observed failure at \(Swift.min(a, b))s")
            }

            // 5. BYTES RE-SCALE AND SECONDS DO NOT.
            let byteProfile = P.learn(nil, P.Observation(kind: .quota, seconds: a, bitrateBps: 200_000), plat)
            let lo = P.facts(byteProfile, plat, bitrateBps: 1_000_000).deviceAheadCap
            let hi = P.facts(byteProfile, plat, bitrateBps: 2_000_000).deviceAheadCap
            if abs(lo / 2 - hi) > 1e-6 { bad.append("doubling the bitrate did not halve the cap") }
            let secProfile = P.learn(nil, P.Observation(kind: .quota, seconds: a), plat)
            if P.facts(secProfile, plat, bitrateBps: 1_000_000).deviceAheadCap
                != P.facts(secProfile, plat, bitrateBps: 8_000_000).deviceAheadCap {
                bad.append("a seconds-only cap changed with bitrate")
            }
        }
    }

    // 6. A DECODE CEILING ONLY EVER FALLS, agrees whichever session ran
    //    first, and clean playback never raises it.
    let rates: [Double] = [400_000, 1_000_000, 3_000_000, 6_000_000]
    for a in rates {
        for b in rates {
            func drop(_ bps: Double) -> P.Observation {
                P.Observation(kind: .decode, bitrateBps: bps, droppedFrames: 300, totalFrames: 1000)
            }
            let p1 = P.learn(nil, drop(a), plat)
            let p2 = P.learn(p1, drop(b), plat)
            let f1 = P.facts(p1, plat).decodeDropBitrateBps
            let f2 = P.facts(p2, plat).decodeDropBitrateBps
            if f2 > f1 { bad.append("a drop at \(b) raised the decode ceiling above a drop at \(a)") }

            let ba = P.facts(P.learn(P.learn(nil, drop(b), plat), drop(a), plat), plat).decodeDropBitrateBps
            if f2 != ba { bad.append("order changed the decode ceiling: \(f2) vs \(ba)") }

            var p3 = p2
            for _ in 0..<5 {
                p3 = P.learn(p3, P.Observation(kind: .decode, bitrateBps: 6_000_000,
                                               droppedFrames: 0, totalFrames: 5000), plat)
            }
            if P.facts(p3, plat).decodeDropBitrateBps != f2 {
                bad.append("clean playback moved a measured decode ceiling")
            }
        }
    }

    // 7. PURITY AND DETERMINISM ACROSS EVERY KIND. Structural in a value
    //    type, and checked anyway - reaching for a class is the one mistake
    //    that would undo it, and it would undo it silently.
    let kinds: [P.Observation] = [
        P.Observation(kind: .quota, seconds: 20),
        P.Observation(kind: .held, seconds: 30),
        P.Observation(kind: .decode, bitrateBps: 3_000_000, droppedFrames: 300, totalFrames: 1000, height: 1080),
        P.Observation(kind: .stall),
        P.Observation(kind: .throughput, bps: 5_000_000),
        P.Observation(kind: .firstFrame, ms: 800)
    ]
    for o in kinds {
        let base = P.learn(nil, P.Observation(kind: .throughput, bps: 1_000_000), plat)
        let snapshot = base
        let once = P.learn(base, o, plat)
        let twice = P.learn(base, o, plat)
        if base != snapshot { bad.append("learn('\(o.kind.rawValue)') mutated its input") }
        if once != twice {
            bad.append("learn('\(o.kind.rawValue)') gave two different answers for the same input")
        }
    }

    // 8. THE RING FORGETS. A mean cannot forget a network the viewer has
    //    moved off, so the oldest session must be dropped rather than
    //    averaged in.
    var ring: P? = nil
    ring = P.learn(ring, P.Observation(kind: .throughput, bps: 500_000), plat)
    for _ in 0..<P.throughputHistory {
        ring = P.learn(ring, P.Observation(kind: .throughput, bps: 8_000_000), plat)
    }
    if P.facts(ring, plat).startupBps != 8_000_000 {
        bad.append("the throughput ring did not forget the oldest session")
    }

    return bad
}

print()
failed += runObserverCases(plat)

let problems = sweep(plat)
if !problems.isEmpty {
    failed += problems.count
    for p in problems.prefix(6) { print("  \(R)FAIL\(N) property: \(p)") }
    if problems.count > 6 { print("       \(D)and \(problems.count - 6) more\(N)") }
} else {
    print("  \(G)ok\(N)   invariants hold in Swift too: monotonicity both ways, commutativity,")
    print("       \(D)the cap below the cliff, bytes re-scaling while seconds do not, a decode\(N)")
    print("       \(D)ceiling that only falls, purity across all six kinds, and a ring that forgets\(N)")
}

print()
if failed > 0 {
    print("\(R)\(failed) Swift device-profile failure(s).\(N)")
    exit(1)
}
let observerCount = (doc["observerCases"] as? [[String: Any]] ?? []).count
print("\(G)The Swift port holds: \(cases.count) case(s), \(observerCount) access-log"
      + " case(s) and 8 invariants.\(N)")
}
}
