package com.kissplayer.player;

import java.util.ArrayList;
import java.util.Collections;
import java.util.List;

/**
 * Stitched time to source time, on the ExoPlayer stack.
 *
 * A port of src/web/timebase.js, and it must stay a port: the conformance
 * cases in contracts/thumbnail-scrubbing/cases.json are the shared
 * definition of correct and `./build.sh conformance` runs them against this
 * as well as the JavaScript. Anything changed here that is not changed there
 * is drift.
 *
 * Note the direction. Subtitle cues arrive ALREADY shifted and must not be
 * touched; thumbnails and chapter marks arrive unshifted and must be
 * converted. Two time bases, opposite rules, and getting either backwards
 * fails by an amount that grows through the programme rather than at once.
 */
public final class TimeBase {

    public static final class Break {
        public final double at;
        public final double dur;
        /**
         * Presentation only. `kind` is the mint's own "preroll" / "midroll" /
         * "postroll" and `skippable` its own flag; THE ARITHMETIC IN THIS
         * FILE IGNORES BOTH, and the conformance cases in
         * contracts/thumbnail-scrubbing never set them. They are carried
         * here so the ad badge can use the contract's wording - "Ad 1:19 ·
         * before · break 1 of 4" - rather than inferring a type from a
         * position, which would be inventing data the mint already supplies.
         * The Swift port carries them for the same reason; this one did not,
         * so the Fire TV badge could not say "before" or "after" at all.
         */
        public final String kind;
        public final boolean skippable;

        public Break(double at, double dur) { this(at, dur, null, false); }

        public Break(double at, double dur, String kind, boolean skippable) {
            this.at = at;
            this.dur = dur;
            this.kind = kind;
            this.skippable = skippable;
        }
    }

    /**
     * Position on the playhead to position in the source asset.
     *
     * Null when the playhead is inside an ad break: there is no source frame
     * there, and null is the honest answer. A caller shows nothing.
     */
    public static Double stitchedToSource(double stitched, List<Break> breaks) {
        if (!(stitched >= 0)) return null;
        List<Break> sorted = sortedCopy(breaks);
        double shift = 0;
        for (Break b : sorted) {
            if (stitched < b.at) break;
            if (stitched < b.at + b.dur) return null;
            shift += b.dur;
        }
        return round6(stitched - shift);
    }

    /**
     * Position in the source asset to position on the playhead.
     *
     * The direction chapter marks need: a chapter time describes the
     * programme without its ads, the bar it is drawn on counts them.
     * Comparison happens in SOURCE terms so the walk stays monotonic -- a
     * break at stitched `at` sits at source `at - shiftSoFar`.
     */
    public static Double sourceToStitched(double source, List<Break> breaks) {
        if (!(source >= 0)) return null;
        List<Break> sorted = sortedCopy(breaks);
        double stitched = source;
        double shift = 0;
        for (Break b : sorted) {
            if (round6(b.at - shift) <= source) stitched += b.dur;
            shift += b.dur;
        }
        return round6(stitched);
    }

    /** Index of the break the playhead is inside, or -1. */
    public static int adAt(double stitched, List<Break> breaks) {
        List<Break> sorted = sortedCopy(breaks);
        for (int i = 0; i < sorted.size(); i++) {
            Break b = sorted.get(i);
            if (stitched >= b.at && stitched < b.at + b.dur) return i;
        }
        return -1;
    }

    private static List<Break> sortedCopy(List<Break> breaks) {
        List<Break> out = new ArrayList<>(breaks == null ? new ArrayList<Break>() : breaks);
        Collections.sort(out, (a, b) -> Double.compare(a.at, b.at));
        return out;
    }

    private static double round6(double v) {
        return Math.round(v * 1e6) / 1e6;
    }

    private TimeBase() {}
}
