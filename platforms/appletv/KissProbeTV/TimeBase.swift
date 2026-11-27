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

enum TimeBase {

    struct Break {
        let at: Double
        let dur: Double
    }

    /// Position on the playhead to position in the source asset.
    ///
    /// `nil` when the playhead is inside an ad break: there is no source
    /// frame there, and nil is the honest answer. A caller shows nothing.
    static func stitchedToSource(_ stitched: Double, breaks: [Break]) -> Double? {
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
    static func adAt(_ stitched: Double, breaks: [Break]) -> Int? {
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
