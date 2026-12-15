/* Which rendition to play. ES5 only, no dependencies.
 *
 * contracts/scheduler decides WHICH STREAM to fetch from. This decides WHICH
 * RENDITION of it. They are deliberately separate: the scheduler asks a
 * question about buffers and the answer is a stream, this asks a question
 * about throughput and the answer is a quality, and a module that did both
 * would have no single reason to change.
 *
 * Two halves, as the component map has them:
 *
 *   estimator   fast and slow EWMA of measured throughput
 *   controller  a rendition, from that estimate plus the buffer and the device
 *
 * PURE, both of them. Samples go in and a new estimator state comes out;
 * evidence goes in and an index comes out. No clock, no storage, no memory of
 * its own - the 2026-12-14 amendment's rule, and the only reason
 * contracts/abr can check a thing like this at all.
 */
(function (w) {
  'use strict';

  /* Two horizons, because one cannot be both responsive and stable.
   *
   * The FAST estimate reacts within a couple of segments and is what notices
   * a lift collapsing. The SLOW one takes most of a minute and is what stops
   * a single quick segment off a warm cache from arguing for 4K. Decisions
   * use the LOWER of the two, always: on a collapse the fast one is lower
   * and governs, on a windfall the slow one is lower and governs. That is
   * the asymmetry the whole module is built on, and it is structural rather
   * than a rule anyone has to remember.
   *
   * THE SLOW HALF-LIFE WAS 8 SECONDS AND THE ASYMMETRY DID NOT HOLD. Against
   * four-second segments that is an alpha of 0.29, so a single tenfold
   * windfall moved the slow horizon - and therefore the decision - by 264%,
   * while a tenfold collapse moved it by 68%. The player was marginally
   * MORE eager to climb than to fall, which is the opposite of the design
   * and exactly the way an ABR oscillates. Caught by the property that a
   * collapse must move the estimate further than a windfall; no case in the
   * table below would have found it, because none of them look at two
   * samples in sequence. */
  var FAST_HALFLIFE = 2;    /* seconds of media */
  var SLOW_HALFLIFE = 30;   /* genuinely most of a minute - see below */

  /* Headroom before stepping up. A rendition is only chosen if the network
     sustains it with room to spare, because the measurement is of the past
     and the segment is in the future. */
  var UP_HEADROOM = 0.8;

  /* How full the buffer must be before any step up is considered. Climbing
     while starving is how a player turns a dip into a stall. */
  var UP_BUFFER_FRACTION = 0.5;

  /* ---- estimator ------------------------------------------------------ */

  function emptyEstimate() {
    return { fast: 0, slow: 0, samples: 0 };
  }

  /* One completed download. `bytes` over `seconds` of wall time, carrying
     `mediaSeconds` of media - the media duration is what weights the sample,
     so a 4-second segment counts for twice a 2-second one and a tiny init
     segment barely registers.
   *
   * A sample with no time is not a measurement. It happens: a cached segment
   * resolves in zero milliseconds and would otherwise report infinite
   * bandwidth and send the player straight to the top rung. */
  function sample(estimate, bytes, seconds, mediaSeconds) {
    var e = estimate || emptyEstimate();
    if (!(bytes > 0) || !(seconds > 0)) return e;
    var bps = bytes * 8 / seconds;
    var weight = mediaSeconds > 0 ? mediaSeconds : 1;
    return {
      fast: blend(e.fast, bps, weight, FAST_HALFLIFE),
      slow: blend(e.slow, bps, weight, SLOW_HALFLIFE),
      samples: e.samples + 1
    };
  }

  /* Exponential decay by elapsed MEDIA, not by sample count: ten small
     samples should not age the estimate faster than one large one. */
  function blend(previous, value, weight, halflife) {
    if (!(previous > 0)) return value;
    var alpha = 1 - Math.pow(0.5, weight / halflife);
    return previous + alpha * (value - previous);
  }

  /* What to plan with. The lower horizon wins, so a collapse is believed at
     once and a windfall has to persist to be believed at all. */
  function throughput(estimate) {
    var e = estimate || emptyEstimate();
    if (!(e.fast > 0)) return e.slow > 0 ? e.slow : 0;
    if (!(e.slow > 0)) return e.fast;
    return Math.min(e.fast, e.slow);
  }

  /* ---- controller ----------------------------------------------------- */

  /* Choose a rendition index.
   *
   * state = {
   *   renditions,        [{ bitrate }] - ANY order; sorted here
   *   current,           index now playing, or -1 before anything is chosen
   *   throughputBps,     from throughput() above; 0 means nothing measured
   *   bufferedAhead,     seconds
   *   bufferTarget,      seconds, from contracts/buffer
   *   deviceByteCap,     bytes this set will hold; 0 unknown. contracts/device-profile
   *   startupIndex       where to begin with no measurement; default lowest
   * }
   *
   * Returns an index into the ORIGINAL array, so a caller never has to know
   * this sorted anything.
   */
  function choose(state) {
    var s = state || {};
    var list = s.renditions || [];
    if (!list.length) return -1;

    /* Sorted ascending by bitrate, carrying the original index. A manifest
       is not promised to list renditions in any order and "one step up" is
       meaningless until they are ordered. */
    var rungs = [], i;
    for (i = 0; i < list.length; i++) rungs.push({ at: i, bitrate: +list[i].bitrate || 0 });
    rungs.sort(function (a, b) { return a.bitrate - b.bitrate; });

    var ceiling = rungs.length - 1;

    /* A BYTE CEILING IS A BITRATE CEILING. The device holds a number of
       BYTES (contracts/device-profile), and the buffer wants a number of
       SECONDS (contracts/buffer); together they say the most bits per second
       this set can hold for that long. A rendition above it cannot be
       buffered to target however fast the network is, so it is not a
       candidate - which is the ABR consequence of the thirty-fold byte/second
       correction, and the reason these three modules are worth having
       separately. */
    if (s.deviceByteCap > 0 && s.bufferTarget > 0) {
      var maxBps = s.deviceByteCap * 8 / s.bufferTarget;
      for (i = ceiling; i > 0; i--) {
        if (rungs[i].bitrate <= maxBps) break;
        ceiling = i - 1;
      }
    }

    var currentRung = indexOfOriginal(rungs, s.current);

    /* Nothing measured yet. Start where told, or at the bottom: the first
       segment is the one standing between a viewer and a picture, and a
       learned starting rendition belongs to the device profile rather than
       to a guess made here. */
    if (!(s.throughputBps > 0)) {
      var start = typeof s.startupIndex === 'number' && s.startupIndex >= 0
        ? indexOfOriginal(rungs, s.startupIndex) : 0;
      if (start < 0) start = 0;
      if (start > ceiling) start = ceiling;
      return rungs[start].at;
    }

    /* DOWN IS IMMEDIATE AND ANY DISTANCE. If the rendition playing costs
       more than the network is giving, the buffer is already draining and
       stepping one rung at a time just drains it more slowly. Drop straight
       to the highest rung the network actually sustains. */
    if (currentRung >= 0 && rungs[currentRung].bitrate > s.throughputBps) {
      var down = 0;
      for (i = ceiling; i >= 0; i--) {
        if (rungs[i].bitrate <= s.throughputBps) { down = i; break; }
      }
      if (down > ceiling) down = ceiling;
      return rungs[down].at;
    }

    /* UP IS ONE RUNG, AND ONLY WITH BUFFER AND HEADROOM.
     *
     * Headroom because the measurement is of the past and the segment is in
     * the future. Buffer because climbing while starving turns a dip into a
     * stall. One rung because a two-rung jump is a bet that the next segment
     * is like the last one, and losing it costs a rebuffer the viewer sees. */
    if (currentRung < 0) {
      var best = 0;
      for (i = ceiling; i >= 0; i--) {
        if (rungs[i].bitrate <= s.throughputBps * UP_HEADROOM) { best = i; break; }
      }
      return rungs[best].at;
    }

    var next = currentRung + 1;
    if (next <= ceiling &&
        rungs[next].bitrate <= s.throughputBps * UP_HEADROOM &&
        s.bufferTarget > 0 &&
        s.bufferedAhead >= s.bufferTarget * UP_BUFFER_FRACTION) {
      return rungs[next].at;
    }

    /* The device ceiling can fall underneath a rendition already playing -
       a profile learned mid-session, or a buffer target that shrank. Staying
       put would keep buffering something that cannot reach target. */
    if (currentRung > ceiling) return rungs[ceiling].at;

    return rungs[currentRung].at;
  }

  function indexOfOriginal(rungs, original) {
    if (!(original >= 0)) return -1;
    for (var i = 0; i < rungs.length; i++) if (rungs[i].at === original) return i;
    return -1;
  }

  w.KissAbr = {
    emptyEstimate: emptyEstimate,
    sample: sample,
    throughput: throughput,
    choose: choose,
    FAST_HALFLIFE: FAST_HALFLIFE,
    SLOW_HALFLIFE: SLOW_HALFLIFE,
    UP_HEADROOM: UP_HEADROOM,
    UP_BUFFER_FRACTION: UP_BUFFER_FRACTION
  };

  if (typeof module !== 'undefined' && module.exports) module.exports = w.KissAbr;
})(typeof window !== 'undefined' ? window : this);
