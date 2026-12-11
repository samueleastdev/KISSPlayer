/* The ad badge's wording. ES5 only, no dependencies.
 *
 * One line of text, and the reason it has a file of its own is that FOUR
 * clients draw it and the words have to match. "Update the badge" had
 * previously meant "update one client", and the drift was invisible until
 * two devices sat side by side.
 *
 * See contracts/demo-layout. The cases are in that folder's
 * badge-cases.json and `./build.sh conformance` checks this file against
 * them; the Java, Swift and BrightScript ports reproduce it case for case.
 *
 * It knows nothing about WHERE the state came from, which is the point: a
 * server-stitched title derives it from the break list on the content
 * timeline, and a client-side one gets it from the ad SDK because its
 * content timeline has no breaks at all. Same words either way.
 */
(function (w) {
  'use strict';

  /* m:ss, or h:mm:ss past an hour. The same clock every other part of the
     demo prints, so the badge and the bar never disagree about a minute. */
  function clock(secs) {
    var t = Math.ceil(secs);
    if (!(t > 0)) t = 0;
    var hrs = Math.floor(t / 3600);
    var mins = Math.floor((t - hrs * 3600) / 60);
    var rest = t - hrs * 3600 - mins * 60;
    var ss = rest < 10 ? '0' + rest : '' + rest;
    if (hrs > 0) {
      var mm = mins < 10 ? '0' + mins : '' + mins;
      return hrs + ':' + mm + ':' + ss;
    }
    return mins + ':' + ss;
  }

  /* state: { kind, remaining, podIndex, podCount, breakIndex, breakCount,
              skippable }
     Indexes are 1-based for display; 0 or missing means "not known", and a
     thing that is not known is left out rather than guessed at. */
  function label(state) {
    var s = state || {};
    var out = 'Ad ' + clock(s.remaining || 0);

    if (s.kind === 'preroll') out += ' · before';
    if (s.kind === 'postroll') out += ' · after';

    var breakIndex = s.breakIndex || 0;
    if (breakIndex > 0) {
      var where = 'break ' + breakIndex;
      if (s.breakCount > 0) where += ' of ' + s.breakCount;
      /* The pod counter and the break counter are DIFFERENT NUMBERS, and
         contracts/client-side-ads is explicit that conflating them is the
         expensive mistake. "2 of 3 in break 2 of 3" spells it out; the
         preposition is what stops them reading as one. Only shown for a
         real pod, because "1 of 1 in" is noise on a stitched stream. */
      if (s.podCount > 1 && s.podIndex > 0) {
        where = s.podIndex + ' of ' + s.podCount + ' in ' + where;
      }
      out += ' · ' + where;
    }

    if (s.skippable) out += ' · skippable';
    return out;
  }

  w.KissAdBadge = { label: label, clock: clock };

  /* So the conformance runner can require() this outside a browser. */
  if (typeof module !== 'undefined' && module.exports) module.exports = w.KissAdBadge;
})(typeof window !== 'undefined' ? window : this);
