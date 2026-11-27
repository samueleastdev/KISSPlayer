/* Stitched time to source time. ES5 only, no dependencies.
 *
 * The one piece of arithmetic that thumbnail scrubbing and anything else
 * indexed by the original asset depends on. Kept in its own file, with no
 * knowledge of BIFs or seek bars, because it is a pure function and the
 * contract's conformance cases run against it directly.
 *
 * See contracts/thumbnail-scrubbing. The cases are in that folder's
 * cases.json and `./build.sh conformance` checks this file against them.
 *
 * Note which direction this goes. Subtitle cues arrive ALREADY shifted and
 * must not be touched; thumbnails arrive unshifted and must be converted.
 * Two time bases, opposite rules, and getting either backwards fails by an
 * amount that grows through the programme rather than failing at once.
 */
(function (w) {
  'use strict';

  /* Position on the playhead -> position in the source asset.
   *
   * Returns null when the playhead is inside an ad break: there is no source
   * frame there, and null is the honest answer. A caller shows nothing.
   *
   * breaks: [{ at, dur }] on the stitched timeline, any order. */
  function stitchedToSource(stitched, breaks) {
    var list = (breaks || []).slice().sort(function (a, b) { return a.at - b.at; });
    var i, shift = 0;

    /* Before zero is not a real position. Treated as inside whatever starts
       the programme rather than returned as a negative source time. */
    if (!(stitched >= 0)) return null;

    for (i = 0; i < list.length; i++) {
      var start = list[i].at, end = list[i].at + list[i].dur;
      if (stitched < start) break;          /* the rest start later still */
      if (stitched < end) return null;      /* inside this break */
      shift += list[i].dur;
    }
    return +(stitched - shift).toFixed(6);
  }

  /* The inverse, for seeking to a known point in the source asset. Returns
     the stitched position whose source time is `source`. */
  function sourceToStitched(source, breaks) {
    var list = (breaks || []).slice().sort(function (a, b) { return a.at - b.at; });
    var i, stitched = source;
    if (!(source >= 0)) return null;
    for (i = 0; i < list.length; i++) {
      /* A break at stitched `at` sits at source `at - shiftSoFar`. Compare in
         source terms so the walk stays monotonic. */
      var sourceAt = stitchedToSourceIgnoringBreaks(list[i].at, list, i);
      if (sourceAt !== null && sourceAt <= source) stitched += list[i].dur;
    }
    return +stitched.toFixed(6);
  }

  function stitchedToSourceIgnoringBreaks(at, list, upto) {
    var i, shift = 0;
    for (i = 0; i < upto; i++) shift += list[i].dur;
    return +(at - shift).toFixed(6);
  }

  /* Is the playhead inside a break, and which one. */
  function adAt(stitched, breaks) {
    var list = breaks || [], i;
    for (i = 0; i < list.length; i++) {
      if (stitched >= list[i].at && stitched < list[i].at + list[i].dur) {
        return { index: i, brk: list[i] };
      }
    }
    return null;
  }

  w.KissTimebase = {
    stitchedToSource: stitchedToSource,
    sourceToStitched: sourceToStitched,
    adAt: adAt
  };

  /* So the conformance runner can require() this outside a browser. */
  if (typeof module !== 'undefined' && module.exports) module.exports = w.KissTimebase;
})(typeof window !== 'undefined' ? window : this);
