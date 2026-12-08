// Stitched time to source time, on the Apple stack.
//
// A port of platforms/harness/timebase.js, and it must stay a port: the
// conformance cases in contracts/thumbnail-scrubbing/cases.json are the
// shared definition of correct, and `./build.sh conformance` runs them
// against the JavaScript reference. Anything changed here that is not
// changed there is drift.
//
// Note the direction. Subtitle cues arrive ALREADY shifted and must not be
// touched; thumbnails arrive unshifted and must be converted. Two time
// bases, opposite rules, and getting either backwards fails by an amount
// that grows through the programme rather than failing at once.

import Foundation

public enum TimeBase {

    public struct Break {
        public let at: Double
        public let dur: Double
        /// Presentation only. `kind` is the mint's own "preroll" / "midroll" /
        /// "postroll" and `skippable` its own flag; the ARITHMETIC IN THIS FILE
        /// IGNORES BOTH, and the conformance cases in
        /// contracts/thumbnail-scrubbing never set them. They are carried here
        /// so the ad badge can use the contract's wording - "Ad · before 1 of 4
        /// 65s left · skippable" - rather than inferring a type from a
        /// position, which would be inventing data the mint already supplies.
        public let kind: String?
        public let skippable: Bool?
        public init(at: Double, dur: Double, kind: String? = nil, skippable: Bool? = nil) {
            self.at = at
            self.dur = dur
            self.kind = kind
            self.skippable = skippable
        }
    }

    /// Position on the playhead to position in the source asset.
    ///
    /// `nil` when the playhead is inside an ad break: there is no source
    /// frame there, and nil is the honest answer. A caller shows nothing.
    public static func stitchedToSource(_ stitched: Double, breaks: [Break]) -> Double? {
        // Before zero is not a real position. Treated as inside whatever
        // starts the programme rather than returned as a negative time.
        guard stitched >= 0 else { return nil }

        let sorted = breaks.sorted { $0.at < $1.at }
        var shift = 0.0
        for b in sorted {
            if stitched < b.at { break }          // the rest start later still
            if stitched < b.at + b.dur { return nil }  // inside this break
            shift += b.dur
        }
        return (stitched - shift).rounded(toPlaces: 6)
    }

    /// Which break the playhead is inside, if any.
    /// Position in the source asset to position on the playhead.
    ///
    /// The other direction, and the one chapter marks need: chapter times
    /// describe the programme without its ads, the bar they are drawn on
    /// counts the ads too. A port of sourceToStitched in src/web/timebase.js,
    /// including its trick of comparing in SOURCE terms so the walk stays
    /// monotonic -- a break at stitched `at` sits at source `at - shiftSoFar`.
    public static func sourceToStitched(_ source: Double, breaks: [Break]) -> Double? {
        guard source >= 0 else { return nil }
        let sorted = breaks.sorted { $0.at < $1.at }
        var stitched = source
        for (i, b) in sorted.enumerated() {
            let shift = sorted[..<i].reduce(0.0) { $0 + $1.dur }
            if (b.at - shift).rounded(toPlaces: 6) <= source { stitched += b.dur }
        }
        return stitched.rounded(toPlaces: 6)
    }

    public static func adAt(_ stitched: Double, breaks: [Break]) -> Int? {
        for (i, b) in breaks.enumerated() where stitched >= b.at && stitched < b.at + b.dur {
            return i
        }
        return nil
    }
}

private extension Double {
    func rounded(toPlaces places: Int) -> Double {
        let f = pow(10.0, Double(places))
        return (self * f).rounded() / f
    }
}
