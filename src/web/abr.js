/* Which rendition to play. ES5 only, no dependencies.
 *
 * contracts/scheduler decides WHICH STREAM to fetch from. This decides WHICH
 * RENDITION of it. They are deliberately separate: the scheduler asks a
 * question about buffers and the answer is a stream, this asks a question
 * about throughput and the answer is a quality, and a module that did both
 * would have no single reason to change.
 *
 * FOUR PARTS, and the split is the whole point of the file:
 *
 *   estimator     fast and slow EWMA of measured throughput
 *   restrictions  which rungs are candidates at all, each switchable
 *   strategies    a named policy: evidence in, a rung out, with a reason
 *   registry      which strategy is active, and how a device picks one
 *
 * A STRATEGY IS REPLACEABLE AND THE RESTRICTIONS ARE NOT. That asymmetry is
 * deliberate. A restriction says a rendition CANNOT be played - the set has
 * not got the memory for it, or the panel is not that tall, or the decoder
 * already proved it drops frames at that height. A strategy says which of the
 * playable ones to choose. Letting a custom strategy see the unplayable ones
 * would mean every strategy anybody writes has to re-derive the device rules
 * correctly, and the first one that does not produces a black screen that
 * looks like a player bug. So the candidate list handed to a strategy is
 * already filtered, exactly as docs/architecture/configuration.md's
 * `AbrStrategy` says it must be.
 *
 * PURE, all of it. Samples go in and a new estimator state comes out;
 * evidence goes in and an index comes out. No clock, no storage, no memory of
 * its own - the 2026-12-14 amendment's rule, and the only reason
 * contracts/abr can check a thing like this at all.
 *
 * The registry is the one piece of mutable state and it is CONFIGURATION,
 * not measurement: which strategy is selected and which restrictions are on.
 * Nothing about a stream or a network is remembered here. Every call may
 * also name its own strategy, which is how contracts/abr sweeps all of them
 * without touching the global selection.
 */
(function (w) {
  'use strict';

  /* ---- estimator ------------------------------------------------------
   *
   * Two horizons, because one cannot be both responsive and stable.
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
   * collapse must move the estimate further than a windfall; no case in
   * contracts/abr/cases.json would have found it, because none of them look
   * at two samples in sequence.
   *
   * Shaka's SimpleAbrManager runs the same two-EWMA shape with half-lives of
   * 2s and 5s. Five seconds is a third of the horizon used here and it is a
   * reasonable choice for a desktop browser; it is the wrong one for a 2016
   * television, where the cost of a switch is measured in dropped frames
   * rather than in a repaint. The number here was not copied, it was fixed
   * by the asymmetry property above.
   */
  var FAST_HALFLIFE = 2;    /* seconds of media */
  var SLOW_HALFLIFE = 30;   /* genuinely most of a minute - see above */

  /* Headroom before stepping up. A rendition is only chosen if the network
     sustains it with room to spare, because the measurement is of the past
     and the segment is in the future. Shaka's equivalent is 0.85 on the way
     up and 0.95 on the way down; here the way down is 1.0, because a
     rendition that costs more than the line gives is already draining the
     buffer and there is nothing to be gained by waiting until it is 5% worse. */
  var UP_HEADROOM = 0.8;

  /* How full the buffer must be before any step up is considered. Climbing
     while starving is how a player turns a dip into a stall. */
  var UP_BUFFER_FRACTION = 0.5;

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

  /* Both horizons plus the planning figure, for a strategy that wants to
     know HOW FAR APART they are - a wide gap is a network in motion, and a
     strategy may reasonably refuse to climb into one. Nothing is obliged to
     look. */
  function horizons(estimate) {
    var e = estimate || emptyEstimate();
    return { fast: e.fast || 0, slow: e.slow || 0, plan: throughput(e), samples: e.samples || 0 };
  }

  /* ---- the ladder -----------------------------------------------------
   *
   * Sorted ascending by bitrate, carrying the original index. A manifest is
   * not promised to list renditions in any order and "one rung up" is
   * meaningless until they are ordered. Every answer this module gives is an
   * index into the ORIGINAL array, so no caller ever has to know this
   * happened.
   */
  function rungsOf(list) {
    var rungs = [], i, r;
    for (i = 0; i < (list || []).length; i++) {
      r = list[i] || {};
      rungs.push({
        at: i,
        bitrate: +r.bitrate || +r.bandwidth || 0,
        width: +r.width || 0,
        height: +r.height || 0
      });
    }
    rungs.sort(function (a, b) { return a.bitrate - b.bitrate; });
    return rungs;
  }

  function rankOfOriginal(rungs, original) {
    if (!(original >= 0)) return -1;
    for (var i = 0; i < rungs.length; i++) if (rungs[i].at === original) return i;
    return -1;
  }

  /* ---- restrictions ---------------------------------------------------
   *
   * Each one answers a single question about a single rung: is this
   * rendition playable on this device, under this configuration, at all.
   * They return '' for yes and a REASON for no, because a candidate that was
   * silently dropped is the hardest kind of ABR bug to find - the player
   * simply never picks 1080p and nothing anywhere says why.
   *
   * Switchable individually, by name. A restriction that cannot be turned
   * off is a restriction nobody can test the effect of, and all four of
   * these encode a belief about hardware that may turn out to be wrong on
   * the next television.
   */
  var RESTRICTIONS = [];
  var OFF = {};

  function restriction(name, why, allows) {
    RESTRICTIONS.push({ name: name, why: why, allows: allows });
  }

  /* A BYTE CEILING IS A BITRATE CEILING. The device holds a number of BYTES
     (contracts/device-profile), and the buffer wants a number of SECONDS
     (contracts/buffer); together they say the most bits per second this set
     can hold for that long. A rendition above it cannot be buffered to
     target however fast the network is, so it is not a candidate - which is
     the ABR consequence of the thirty-fold byte/second correction, and the
     reason those three modules are worth having separately. */
  restriction('deviceBytes', 'cannot be buffered to target in the memory this set has',
    function (rung, s) {
      if (!(s.deviceByteCap > 0) || !(s.bufferTarget > 0)) return '';
      var maxBps = s.deviceByteCap * 8 / s.bufferTarget;
      return rung.bitrate <= maxBps ? ''
        : 'needs ' + kbps(rung.bitrate) + ', this set holds ' + kbps(maxBps) + ' for ' +
          s.bufferTarget + 's';
    });

  /* A floor and a ceiling in bits. Data caps, contractual limits, and a
     publisher who does not want 4K served to a phone. */
  restriction('bitrateRange', 'outside the configured bitrate range',
    function (rung, s) {
      if (s.maxBitrateBps > 0 && rung.bitrate > s.maxBitrateBps) {
        return kbps(rung.bitrate) + ' is above the ' + kbps(s.maxBitrateBps) + ' ceiling';
      }
      if (s.minBitrateBps > 0 && rung.bitrate < s.minBitrateBps) {
        return kbps(rung.bitrate) + ' is below the ' + kbps(s.minBitrateBps) + ' floor';
      }
      return '';
    });

  /* Resolution, independently of bitrate - which matters because they come
     apart. A 2016 television can pull 20Mbps down the wire and still not
     decode 1080p50; the limit is the panel and the decoder, and no bandwidth
     measurement will ever discover it.
   *
   * UNKNOWN IS NOT A VIOLATION. A rendition with no declared height is not
   * excluded, because a manifest that omits it is common and treating the
   * omission as 0 would exclude everything. */
  restriction('resolution', 'taller or wider than this device will decode or display',
    function (rung, s) {
      if (s.maxHeight > 0 && rung.height > 0 && rung.height > s.maxHeight) {
        return rung.height + 'p is above the ' + s.maxHeight + 'p cap';
      }
      if (s.maxWidth > 0 && rung.width > 0 && rung.width > s.maxWidth) {
        return rung.width + 'px is above the ' + s.maxWidth + 'px cap';
      }
      return '';
    });

  /* WHAT THIS SET HAS ALREADY FAILED TO DECODE, which is the one restriction
     that is learned rather than configured.
   *
   * contracts/device-profile records the lowest bitrate at which this device
   * dropped frames. That is not a bandwidth fact and no estimator will ever
   * produce it: the segments arrived on time and the decoder could not keep
   * up. Excluding that rung is how the same television stops being asked the
   * same question in every session. */
  restriction('decode', 'this set has already dropped frames at this rendition',
    function (rung, s) {
      /* AT OR ABOVE, not above. The rendition that dropped frames is itself
         the one that failed, so it is excluded along with everything more
         expensive - which is why these fields are named for the drop rather
         than for a cap, and why there is no safety factor fudging the
         boundary. contracts/device-profile calls them
         decodeDropBitrateBps and decodeDropHeight. */
      if (s.decodeDropBitrateBps > 0 && rung.bitrate >= s.decodeDropBitrateBps) {
        return kbps(rung.bitrate) + ' is at or above the ' +
          kbps(s.decodeDropBitrateBps) + ' this set has dropped frames at';
      }
      if (s.decodeDropHeight > 0 && rung.height > 0 &&
          rung.height >= s.decodeDropHeight) {
        return rung.height + 'p is at or above the ' + s.decodeDropHeight +
          'p this set has dropped frames at';
      }
      return '';
    });

  function kbps(bps) { return Math.round(bps / 1000) + 'kbps'; }

  /* Switch one on or off by name. Returns whether it is now on, so a caller
     that names a restriction that does not exist finds out. */
  function restrict(name, on) {
    var i, found = false;
    for (i = 0; i < RESTRICTIONS.length; i++) if (RESTRICTIONS[i].name === name) found = true;
    if (!found) return false;
    OFF[name] = (on === false);
    return !OFF[name];
  }

  function restrictions() {
    var out = [], i;
    for (i = 0; i < RESTRICTIONS.length; i++) {
      out.push({ name: RESTRICTIONS[i].name, why: RESTRICTIONS[i].why, on: !OFF[RESTRICTIONS[i].name] });
    }
    return out;
  }

  /* The candidate list, and everything that did not make it.
   *
   * NEVER EMPTY WHILE THE LADDER IS NOT. If every rung is excluded the
   * cheapest one survives anyway, flagged as forced: a player with nothing to
   * play is worse than a player playing something it was told not to, and
   * "nowhere to go" must never reach a strategy as an empty array. A set
   * whose profile excludes its own bottom rung has a profile problem, and
   * showing a picture while saying so is the only useful behaviour. */
  function candidates(state) {
    var s = state || {};
    var rungs = rungsOf(s.renditions);
    var kept = [], rejected = [], i, j, why;

    for (i = 0; i < rungs.length; i++) {
      why = '';
      for (j = 0; j < RESTRICTIONS.length && !why; j++) {
        if (OFF[RESTRICTIONS[j].name]) continue;
        why = RESTRICTIONS[j].allows(rungs[i], s);
        if (why) rejected.push({ at: rungs[i].at, bitrate: rungs[i].bitrate,
                                 by: RESTRICTIONS[j].name, why: why });
      }
      if (!why) kept.push(rungs[i]);
    }

    var forced = false;
    if (!kept.length && rungs.length) { kept.push(rungs[0]); forced = true; }

    return { rungs: rungs, kept: kept, rejected: rejected, forced: forced };
  }

  /* ---- strategies -----------------------------------------------------
   *
   * A strategy is one function. No class to extend and no base to inherit,
   * which is what makes it genuinely replaceable - and what makes a
   * third-party one as testable as the built-in, because contracts/abr can
   * sweep anything with this shape.
   *
   *   choose(ctx) -> { rung, reason }
   *
   * `ctx.rungs` is the candidate list, ascending by bitrate and ALREADY
   * FILTERED, so a strategy cannot pick something unplayable. `ctx.current`
   * is a rank into that list, or -1 when what is playing is not a candidate
   * any more (a profile learned mid-session) or nothing is playing yet.
   * `reason` is not decoration: it is what makes the decision arguable
   * afterwards from a log read off a television, which is the only place
   * most of these decisions will ever be seen.
   */
  var STRATEGIES = {};
  var ORDER = [];
  var active = 'conservative';

  function register(name, choose) {
    if (!name || typeof choose !== 'function') return false;
    if (!STRATEGIES[name]) ORDER.push(name);
    STRATEGIES[name] = choose;
    return true;
  }

  function strategies() { return ORDER.slice(); }

  /* Select the active strategy. A function is accepted directly, for a host
     that has written its own and has no reason to name it. An unknown name
     is REFUSED rather than silently falling back, because a typo that
     quietly reinstates the default is a configuration bug nobody can see. */
  function use(nameOrFn) {
    if (typeof nameOrFn === 'function') {
      register('custom', nameOrFn);
      active = 'custom';
      return 'custom';
    }
    if (STRATEGIES[nameOrFn]) { active = nameOrFn; return active; }
    return null;
  }

  function using() { return active; }

  /* ---- the conservative strategy, which is the default -----------------
   *
   * THE ASYMMETRY IS THE WHOLE DESIGN: down is immediate and any distance,
   * up is one rung and only with buffer and headroom. Everything else in
   * this file exists to let other policies be tried WITHOUT this one
   * changing, because this is the one that has been measured on televisions.
   */
  register('conservative', function (ctx) {
    var rungs = ctx.rungs, top = rungs.length - 1, i;

    /* Nothing measured yet. Start where told, or at the bottom: the first
       segment is the one standing between a viewer and a picture, and a
       learned starting rendition belongs to the device profile rather than
       to a guess made here. */
    if (!(ctx.throughputBps > 0)) {
      var start = ctx.startupRank >= 0 ? ctx.startupRank : 0;
      if (start > top) start = top;
      return { rung: start, reason: ctx.startupRank >= 0
        ? 'startup rendition from the device profile'
        : 'nothing measured yet, starting at the bottom rung' };
    }

    /* DOWN IS IMMEDIATE AND ANY DISTANCE. If the rendition playing costs
       more than the network is giving, the buffer is already draining and
       stepping one rung at a time just drains it more slowly. Drop straight
       to the highest rung the network actually sustains. */
    if (ctx.current >= 0 && rungs[ctx.current].bitrate > ctx.throughputBps) {
      var down = 0;
      for (i = top; i >= 0; i--) {
        if (rungs[i].bitrate <= ctx.throughputBps) { down = i; break; }
      }
      return { rung: down, reason: down === 0 && rungs[0].bitrate > ctx.throughputBps
        ? 'nothing fits on ' + kbps(ctx.throughputBps) + ', taking the cheapest rung'
        : 'down to ' + kbps(rungs[down].bitrate) + ': ' +
          kbps(rungs[ctx.current].bitrate) + ' costs more than the measured ' +
          kbps(ctx.throughputBps) };
    }

    /* Measured, but nothing is playing that is still a candidate. Take the
       best rung the measurement supports outright - there is no rendition to
       step from, so the one-rung rule has nothing to apply to. */
    if (ctx.current < 0) {
      var best = 0;
      for (i = top; i >= 0; i--) {
        if (rungs[i].bitrate <= ctx.throughputBps * UP_HEADROOM) { best = i; break; }
      }
      return { rung: best, reason: 'joining at ' + kbps(rungs[best].bitrate) +
        ' on a measured ' + kbps(ctx.throughputBps) };
    }

    /* UP IS ONE RUNG, AND ONLY WITH BUFFER AND HEADROOM.
     *
     * Headroom because the measurement is of the past and the segment is in
     * the future. Buffer because climbing while starving turns a dip into a
     * stall. One rung because a two-rung jump is a bet that the next segment
     * is like the last one, and losing it costs a rebuffer the viewer sees. */
    var next = ctx.current + 1;
    if (next <= top) {
      if (rungs[next].bitrate > ctx.throughputBps * UP_HEADROOM) {
        return { rung: ctx.current, reason: 'holding: ' + kbps(rungs[next].bitrate) +
          ' needs ' + kbps(rungs[next].bitrate / UP_HEADROOM) + ' of headroom and the ' +
          'measurement is ' + kbps(ctx.throughputBps) };
      }
      if (!(ctx.bufferTarget > 0) || !(ctx.bufferedAhead >= ctx.bufferTarget * UP_BUFFER_FRACTION)) {
        return { rung: ctx.current, reason: 'holding: ' + round(ctx.bufferedAhead) + 's buffered ' +
          'is under the ' + round((ctx.bufferTarget || 0) * UP_BUFFER_FRACTION) + 's a climb needs' };
      }
      return { rung: next, reason: 'up one rung to ' + kbps(rungs[next].bitrate) +
        ' on a measured ' + kbps(ctx.throughputBps) + ' with ' + round(ctx.bufferedAhead) +
        's buffered' };
    }

    return { rung: ctx.current, reason: 'holding at the top rung' };
  });

  /* ---- the facade -----------------------------------------------------
   *
   * Restrictions, then a strategy, then back to an index in the caller's own
   * array. Every caller gets the same pipeline in the same order whichever
   * strategy is selected, which is the only way the device rules can be
   * guaranteed to have been applied.
   *
   * state = {
   *   renditions,            [{ bitrate, width, height }] - ANY order
   *   current,               index now playing, or -1 before anything is chosen
   *   throughputBps,         from throughput() above; 0 means nothing measured
   *   fastBps, slowBps,      the two horizons, for a strategy that wants both
   *   bufferedAhead,         seconds
   *   bufferTarget,          seconds, from contracts/buffer
   *   segmentSeconds,        how long one segment is
   *   deviceByteCap,         bytes this set will hold; 0 unknown
   *   decodeDropBitrateBps,  bitrate this set has already dropped frames at; 0 unknown
   *   decodeDropHeight,      height it has already dropped frames at; 0 unknown
   *   maxBitrateBps, minBitrateBps, maxWidth, maxHeight,
   *   droppedRatio,          dropped frames / decoded frames, this session
   *   sinceSwitchSeconds,    since the last switch; absent means no clock
   *   latencySeconds, targetLatencySeconds,   live only
   *   atSplice,              the next append crosses an advert splice
   *   startupIndex,          where to begin with no measurement
   *   startupBps,            what this device sustained last time, if anything
   *   strategy               name, for this call only
   * }
   */
  function decide(state) {
    var s = state || {};
    var pool = candidates(s);

    if (!pool.kept.length) {
      return { index: -1, reason: 'no renditions', strategy: null,
               candidates: [], rejected: pool.rejected, forced: false };
    }

    var name = s.strategy && STRATEGIES[s.strategy] ? s.strategy : active;
    var choose = STRATEGIES[name];

    var ctx = {
      rungs: pool.kept,
      current: rankOfOriginal(pool.kept, s.current),
      startupRank: startupRank(pool.kept, s),
      throughputBps: +s.throughputBps || 0,
      fastBps: +s.fastBps || 0,
      slowBps: +s.slowBps || 0,
      bufferedAhead: +s.bufferedAhead || 0,
      bufferTarget: +s.bufferTarget || 0,
      segmentSeconds: +s.segmentSeconds || 0,
      droppedRatio: +s.droppedRatio || 0,
      /* No clock means no hysteresis rather than a hysteresis of zero: a
         strategy must be able to tell "the caller did not say" from "it
         just switched". */
      sinceSwitchSeconds: typeof s.sinceSwitchSeconds === 'number'
        ? s.sinceSwitchSeconds : Infinity,
      latencySeconds: +s.latencySeconds || 0,
      targetLatencySeconds: +s.targetLatencySeconds || 0,
      atSplice: !!s.atSplice
    };

    var out = choose(ctx) || {};
    var rung = out.rung;

    /* A STRATEGY THAT ANSWERS OFF THE LADDER IS CLAMPED, NOT TRUSTED. This
       is the boundary with third-party code, and an index out of range here
       becomes an exception deep in the loader where nothing will connect it
       back to a custom strategy. */
    if (!(rung >= 0)) rung = 0;
    if (rung > pool.kept.length - 1) rung = pool.kept.length - 1;

    return {
      index: pool.kept[rung].at,
      rung: rung,
      /* WHERE IT CAME FROM, AS A RUNG. A caller that logs "rung 0->1" from
         its own array index is logging the manifest's order, not the ladder's,
         and those differ whenever a manifest lists renditions high-to-low.
         Returned here so no caller has to work it out, and -1 when what was
         playing is not a candidate any more. */
      fromRung: ctx.current,
      of: pool.kept.length,
      reason: out.reason || name,
      strategy: name,
      candidates: pool.kept,
      rejected: pool.rejected,
      forced: pool.forced
    };
  }

  /* WHERE TO BEGIN, BEFORE ANY SAMPLE EXISTS.
   *
   * A named index wins outright - a host that has decided is not second
   * guessed. Otherwise a learned throughput figure from
   * contracts/device-profile is turned into a rung here rather than in the
   * profile, because converting bits per second into a rung needs the ladder
   * and the profile has never seen one.
   *
   * THE SAME HEADROOM AS A CLIMB, for the same reason doubled: the
   * measurement is of the past, and this particular measurement is of a past
   * SESSION - possibly on another network entirely. Starting at the bottom
   * costs a few seconds of soft picture; starting too high costs the stall
   * that happens while the viewer is still deciding whether to keep
   * watching.
   *
   * Returns -1 for "nothing says", which both strategies read as the bottom
   * rung. It must be identical for every strategy: a startup rendition is a
   * device fact, not a policy preference, and two strategies disagreeing
   * about it would make the "never above conservative" property meaningless
   * at the only moment a viewer is actually waiting. */
  function startupRank(kept, s) {
    var named = rankOfOriginal(kept, s.startupIndex);
    if (named >= 0) return named;
    if (!(s.startupBps > 0)) return -1;
    var best = -1, i;
    for (i = kept.length - 1; i >= 0; i--) {
      if (kept[i].bitrate <= s.startupBps * UP_HEADROOM) { best = i; break; }
    }
    return best;
  }

  /* The index alone. The signature every existing caller already uses, and
     the one contracts/abr checks against. */
  function choose(state) {
    return decide(state).index;
  }

  /* ---- which strategy this device should get --------------------------
   *
   * Device facts in (contracts/device-profile's facts()), a strategy name
   * out. Pure, like everything else, and separate from the strategies
   * themselves so that adding one does not mean editing them.
   *
   * THE RULE IS WHETHER THE DEVICE HAS TAUGHT US ANYTHING, not whether it is
   * fast. A television nobody has measured gets the policy that assumes
   * least, because every extra signal the richer policy consumes is a signal
   * that is absent or zero on a set with no profile, and a rule reading a
   * zero it cannot distinguish from "unknown" is worse than no rule.
   *
   * Once a set HAS taught us something - a memory cliff, a decoder that drops
   * frames, a stall - the richer policy has something to act on, and every
   * one of its extra rules can only ever restrain a climb. That is the
   * property contracts/abr sweeps: hybrid never picks a higher rung than
   * conservative on the same evidence. It is what makes switching the
   * algorithm per device a safe thing to do at all, rather than a gamble on
   * whichever one was tested more.
   */
  function pick(facts) {
    var f = facts || {};

    if (!STRATEGIES.hybrid) {
      return { strategy: 'conservative',
               reason: 'the hybrid strategy is not loaded on this build' };
    }
    if (f.decodeDropBitrateBps > 0 || f.decodeDropHeight > 0) {
      return { strategy: 'hybrid',
               reason: 'this set has dropped frames before, so the decoder signal has ' +
                       'something to say' };
    }
    if (f.stalls > 0) {
      return { strategy: 'hybrid',
               reason: 'this set has stalled before, so buffer occupancy is worth ' +
                       'weighing as well as throughput' };
    }
    if (f.confidence === 'measured' || f.confidence === 'measured-seconds') {
      return { strategy: 'hybrid',
               reason: 'a measured memory cliff: the restrictions have a real ceiling ' +
                       'to apply' };
    }
    return { strategy: 'conservative',
             reason: 'nothing learned about this device yet' };
  }

  function round(n) { return +(+n).toFixed(1); }

  w.KissAbr = {
    /* estimator */
    emptyEstimate: emptyEstimate,
    sample: sample,
    throughput: throughput,
    horizons: horizons,
    /* decisions */
    choose: choose,
    decide: decide,
    candidates: candidates,
    /* the registry */
    register: register,
    strategies: strategies,
    use: use,
    using: using,
    restrict: restrict,
    restrictions: restrictions,
    pick: pick,
    /* constants, so a test does not restate them */
    FAST_HALFLIFE: FAST_HALFLIFE,
    SLOW_HALFLIFE: SLOW_HALFLIFE,
    UP_HEADROOM: UP_HEADROOM,
    UP_BUFFER_FRACTION: UP_BUFFER_FRACTION
  };

  if (typeof module !== 'undefined' && module.exports) module.exports = w.KissAbr;
/* The registry is shared state, so every strategy file must land on the SAME
   object. In a browser that is `window`; under node each module's `this` is
   its own exports, so a strategy required separately would register itself
   into a registry nobody else can see - which is exactly how a test suite
   ends up proving nothing. `global` is the node answer, and it is the reason
   this tail differs from every other module here. */
})(typeof window !== 'undefined' ? window
   : (typeof global !== 'undefined' ? global : this));
