/* The hybrid ABR strategy. ES5 only, no dependencies, loads on top of abr.js.
 *
 * LOADING THIS FILE IS HOW IT IS SWITCHED ON. It registers itself with
 * KissAbr under the name `hybrid` and changes nothing until something selects
 * it - KissAbr.use('hybrid'), a per-call `strategy: 'hybrid'`, or
 * KissAbr.pick(facts) deciding this device has taught us enough for it to
 * have something to act on. A build that does not ship the file has a player
 * that is smaller by exactly this much and behaves exactly as it did before,
 * which is the point of a registry on a television.
 *
 * ## What it adds over the conservative strategy
 *
 * The conservative one answers with throughput, a buffer gate and a one-rung
 * rule. That is the Shaka shape, and it is right about the common case. It is
 * blind to four things that decide playback on the hardware this repository
 * is actually pointed at:
 *
 *   1. THE DECODER. Segments can arrive on time and still not play. A 2016
 *      television pulling 20Mbps down the wire can fail to decode 1080p50,
 *      and no bandwidth estimator will ever discover it - the download was
 *      fine, the frames were dropped after it. A throughput-only ABR
 *      responds to dropped frames by doing nothing at all, forever.
 *
 *   2. WHAT THE BUFFER CAN AFFORD, against a segment larger than the one the
 *      manifest advertises. A ladder states an AVERAGE bitrate and the
 *      segment that stalls a player is never the average one. Thirty seconds
 *      of buffer can absorb a high-motion segment half again the advertised
 *      size; four seconds cannot. A fixed 80% headroom gives both the same
 *      answer, and it is too brave in one case and too timid in the other.
 *
 *   3. HOW RECENTLY IT SWITCHED. The one-rung rule bounds how FAR an
 *      oscillation travels. It does nothing about how OFTEN, and a player
 *      changing rendition at every period boundary is visibly worse than one
 *      that sat still, even when every individual decision was defensible.
 *
 *   4. WHERE THE PLAYHEAD IS. Behind the live edge, a climb is how a player
 *      stays behind it. At an advert splice, the measurement it would climb
 *      on was taken from a different encode.
 *
 * ## The invariant that makes it safe to switch on
 *
 * > **Every rule here can only ever hold a climb back or force a drop. None
 * > of them authorises a climb the conservative strategy would refuse.**
 *
 * So on identical evidence this never picks a higher rendition than the
 * conservative strategy does - which contracts/abr sweeps as a property over
 * the whole input space rather than asserting in prose. That is what makes
 * picking an algorithm per device a safe thing to do rather than a gamble on
 * whichever one happened to be tested more: the richer policy is strictly
 * more cautious, and a device that gets it cannot be made worse off.
 *
 * It is also why there is no buffer-based upswitch in here, which a reader
 * who knows BOLA or BBA will notice at once. A buffer-based rule that climbs
 * because the buffer is deep would break the invariant, and on a set whose
 * memory cliff is the reason it got this strategy, "the buffer is deep" is
 * the last signal that should be encouraging anything. Recorded as a
 * deliberate omission rather than an oversight: see contracts/abr.
 */
(function (w) {
  'use strict';

  if (!w.KissAbr || !w.KissAbr.register) return;

  /* Below this, the buffer is not low - it is nearly gone, and the next
     decision will be made too late to matter. Drop to the bottom rung
     immediately rather than stepping: a rebuffer is now seconds away, and
     the cheapest rendition is the only one that can refill in time.
     docs/architecture/configuration.md calls this emergencyBufferSeconds. */
  var EMERGENCY_SECONDS = 2;

  /* Dropped frames over decoded frames, above which the decoder is the
     bottleneck rather than the network.
   *
   * One in ten is not subtle and it is not a measurement artefact. Televisions
   * drop a frame here and there at a period boundary and at a seek, so a
   * threshold tight enough to catch those would fire on every healthy stream;
   * this one fires when a set is genuinely failing to keep up. The figure
   * matches docs/architecture/configuration.md's droppedFrameThreshold. */
  var DROPPED_RATIO = 0.1;

  /* Minimum seconds between switches, in the UP direction only.
   *
   * Shaka's switch interval is 8 seconds. This is 3, from
   * docs/architecture/configuration.md, and the difference is that the
   * one-rung rule already bounds how far an oscillation can travel - so the
   * interval only has to bound how often, and 8 seconds on a stream with
   * 2-second segments means a climb may consider itself once every four
   * segments, which is slow enough to be felt at a zap.
   *
   * It binds only where switches can actually be frequent. In this loader
   * rendition changes happen at period boundaries, so on most streams it
   * never fires at all; it is here for the mid-period switching
   * contracts/abr records as not done, and so that a host which supplies a
   * clock gets hysteresis rather than a surprise. */
  var SWITCH_INTERVAL = 3;

  /* HOW MUCH BIGGER THAN ADVERTISED THE NEXT SEGMENT MIGHT BE.
   *
   * A manifest states one bitrate per rendition and real segments are not
   * that size. An encoder ladder is an AVERAGE: a high-motion segment in the
   * same rendition can be half again as large as a static one, and the
   * segment that stalls a player is never the average one.
   *
   * This is the correction that makes the affordability rule mean anything.
   * Without it the rule cannot fire at all - a climb already requires the
   * rendition to fit inside 80% of measured throughput, so a segment of
   * exactly the advertised size is predicted to arrive in 0.8 of real time
   * and the buffer is predicted to GROW. That prediction is only ever wrong
   * in one direction, and 1.5 is what it is wrong by.
   *
   * MEASURED 2026-12-29, and it moved. It was 1.5 and recorded as a stated
   * assumption; 19 renditions across four public DASH sources, 500+ segments,
   * say the worst single segment ran 69% over its advertised rate.
   * docs/measurements/2026-12-29-segment-size-variance.md has the table.
   *
   * THE SAME ATTRIBUTE MEANS DIFFERENT THINGS TO DIFFERENT PACKAGERS, which
   * is what makes the rule necessary at all. On the Akamai ladder @bandwidth
   * is a genuine ceiling - 500 segments, three over it, all by under 1%. On
   * Axinom it is roughly the mean: half the segments exceed it, by up to 22%.
   * On nomor it is optimistic: the MEDIAN exceeds it and one segment was 1.69x.
   * A player cannot read @bandwidth and tell which of those it is holding.
   *
   * 1.7 covers the worst segment seen anywhere in that sample. The trade is
   * asymmetric and that is why it covers the max rather than the p95: a factor
   * under the real peak costs a stall, and a factor over it costs an upshift
   * deferred by one decision. Seconds of black against a few seconds of softer
   * picture is not a close call. */
  var PEAK_FACTOR = 1.7;

  /* How far behind the live edge is far enough to stop climbing. A bigger
     rendition takes longer to fetch, and a player that is already late does
     not get back to the edge by asking for more bytes. */
  var LATENCY_SLACK = 1.5;

  /* Copies of the conservative strategy's two gates. Duplicated deliberately
     rather than imported: this file must be droppable from a build without
     taking anything with it, and two constants is a cheaper coupling than a
     shared module that exists only to hold them. If they ever disagree,
     contracts/abr's "never above conservative" property fails, which is the
     cheapest possible way to find out. */
  var UP_HEADROOM = w.KissAbr.UP_HEADROOM;
  var UP_BUFFER_FRACTION = w.KissAbr.UP_BUFFER_FRACTION;

  w.KissAbr.register('hybrid', function (ctx) {
    var rungs = ctx.rungs, top = rungs.length - 1, i;

    /* Nothing measured. Identical to the conservative answer, and
       deliberately so: a startup rendition is a device fact
       (contracts/device-profile), not a strategy preference, so the two
       policies must not disagree about it. */
    if (!(ctx.throughputBps > 0)) {
      var start = ctx.startupRank >= 0 ? ctx.startupRank : 0;
      if (start > top) start = top;
      return { rung: start, reason: ctx.startupRank >= 0
        ? 'startup rendition from the device profile'
        : 'nothing measured yet, starting at the bottom rung' };
    }

    /* 1. NEARLY EMPTY. Not a gate on climbing - a reason to abandon the
       current rendition outright. Checked before the network rule because
       the buffer running out is a fact and the throughput estimate is an
       opinion about why. */
    if (ctx.current > 0 && ctx.bufferedAhead > 0 &&
        ctx.bufferedAhead < EMERGENCY_SECONDS) {
      return { rung: 0, reason: 'emergency: ' + round(ctx.bufferedAhead) + 's buffered, ' +
        'straight to the cheapest rung rather than stepping down to it' };
    }

    /* 2. THE NETWORK RULE, unchanged and in the same place. Down is
       immediate and any distance, and it is checked before the decoder so
       that a collapse is still answered with a collapse-sized drop - a set
       dropping frames on a line that has also fallen away needs the bigger
       of the two answers, not the first one that fires. */
    if (ctx.current >= 0 && rungs[ctx.current].bitrate > ctx.throughputBps) {
      var down = 0;
      for (i = top; i >= 0; i--) {
        if (rungs[i].bitrate <= ctx.throughputBps) { down = i; break; }
      }
      return { rung: down, reason: down === 0 && rungs[0].bitrate > ctx.throughputBps
        ? 'nothing fits on ' + kbps(ctx.throughputBps) + ', taking the cheapest rung'
        : 'down to ' + kbps(rungs[down].bitrate) + ': ' + kbps(rungs[ctx.current].bitrate) +
          ' costs more than the measured ' + kbps(ctx.throughputBps) };
    }

    /* 3. THE DECODER, which is the signal no throughput estimate contains.
     *
     * The network is fine - rule 2 did not fire - and frames are being lost
     * anyway, so the bottleneck is this set's decoder at this rendition.
     * ONE RUNG, not any distance: the problem is specific to the rendition
     * being played and the rung below it may well decode cleanly, whereas a
     * drop to the bottom over what might be a transient costs the viewer
     * picture they did not need to lose. A sustained problem fires again at
     * the next decision and keeps stepping. */
    if (ctx.droppedRatio > DROPPED_RATIO) {
      if (ctx.current > 0) {
        return { rung: ctx.current - 1, reason: 'decoder: ' + pct(ctx.droppedRatio) +
          ' of frames dropped at ' + kbps(rungs[ctx.current].bitrate) + ' on a healthy ' +
          kbps(ctx.throughputBps) + ' line, so this is the decoder and not the network' };
      }
      if (ctx.current === 0) {
        /* THE CHEAPEST RENDITION IS ALREADY TOO MUCH FOR THIS SET. There is
           no ABR answer to that and pretending otherwise wastes the log line
           that says so - it is a device fact, and contracts/device-profile
           is where it belongs. */
        return { rung: 0, reason: 'decoder: ' + pct(ctx.droppedRatio) + ' of frames dropped ' +
          'on the cheapest rung there is - this set cannot decode this stream' };
      }
    }

    /* 4. Measured, with nothing playing that is still a candidate. Take the
       best rung the measurement supports AND the buffer can afford. */
    if (ctx.current < 0) {
      var best = 0;
      for (i = top; i >= 0; i--) {
        if (rungs[i].bitrate <= ctx.throughputBps * UP_HEADROOM && affordable(rungs[i], ctx)) {
          best = i; break;
        }
      }
      return { rung: best, reason: 'joining at ' + kbps(rungs[best].bitrate) +
        ' on a measured ' + kbps(ctx.throughputBps) };
    }

    /* 5. UP, through every gate. One rung, as the conservative strategy has
       it, and then four more questions - each of which can only ever answer
       "not yet". */
    var next = ctx.current + 1;
    if (next > top) return { rung: ctx.current, reason: 'holding at the top rung' };

    var hold = holdReason(rungs[next], ctx);
    if (hold) return { rung: ctx.current, reason: 'holding: ' + hold };

    return { rung: next, reason: 'up one rung to ' + kbps(rungs[next].bitrate) +
      ' on a measured ' + kbps(ctx.throughputBps) + ' with ' + round(ctx.bufferedAhead) +
      's buffered' + (ctx.segmentSeconds > 0
        ? ', worst case ' + secs(predicted(rungs[next], ctx)) + ' to fetch ' +
          secs(ctx.segmentSeconds) + ' of media' : '') };
  });

  /* Why not to climb onto this rung, or '' for no reason not to.
     In the order a reader would want them: the cheap arithmetic first, the
     contextual rules after. */
  function holdReason(rung, ctx) {
    if (rung.bitrate > ctx.throughputBps * UP_HEADROOM) {
      return kbps(rung.bitrate) + ' needs ' + kbps(rung.bitrate / UP_HEADROOM) +
        ' of headroom and the measurement is ' + kbps(ctx.throughputBps);
    }
    if (!(ctx.bufferTarget > 0) || !(ctx.bufferedAhead >= ctx.bufferTarget * UP_BUFFER_FRACTION)) {
      return round(ctx.bufferedAhead) + 's buffered is under the ' +
        round((ctx.bufferTarget || 0) * UP_BUFFER_FRACTION) + 's a climb needs';
    }
    /* Dropped frames forbid a climb even below the threshold that forces a
       drop. Between "visibly broken" and "perfectly clean" there is a band
       where a set is coping and should not be asked to do more. */
    if (ctx.droppedRatio > 0) {
      return pct(ctx.droppedRatio) + ' of frames are being dropped already';
    }
    if (!affordable(rung, ctx)) {
      return 'a worst-case ' + kbps(rung.bitrate) + ' segment would take ' +
        secs(predicted(rung, ctx)) + ' to fetch ' + secs(ctx.segmentSeconds) +
        ' of media, and there is only ' + secs(slack(ctx)) +
        ' of buffer above the floor to absorb that';
    }
    if (ctx.sinceSwitchSeconds < SWITCH_INTERVAL) {
      return 'it switched ' + round(ctx.sinceSwitchSeconds) + 's ago and the interval is ' +
        SWITCH_INTERVAL + 's';
    }
    if (ctx.targetLatencySeconds > 0 &&
        ctx.latencySeconds > ctx.targetLatencySeconds * LATENCY_SLACK) {
      return round(ctx.latencySeconds) + 's behind the live edge against a ' +
        round(ctx.targetLatencySeconds) + 's target, and a bigger segment takes longer';
    }
    if (ctx.atSplice) {
      return 'the next append crosses an advert splice, and the measurement ' +
        'behind this climb was taken from the other side of it';
    }
    return '';
  }

  /* HOW LONG A SEGMENT OF THIS RENDITION WOULD TAKE, which is the question
     a bitrate comparison is a proxy for. Zero when nothing is known about
     segment length, which turns the affordability rule off rather than
     guessing a duration. */
  function predicted(rung, ctx) {
    if (!(ctx.segmentSeconds > 0) || !(ctx.throughputBps > 0)) return 0;
    return rung.bitrate * PEAK_FACTOR * ctx.segmentSeconds / ctx.throughputBps;
  }

  /* What the buffer has above the floor contracts/buffer insists on - two
     segments, because you need the next one before the current one finishes.
     That surplus, and only that surplus, is what can be spent on a segment
     that takes longer than real time to arrive. */
  function slack(ctx) {
    if (!(ctx.segmentSeconds > 0)) return 0;
    var floor = 2 * ctx.segmentSeconds;
    return ctx.bufferedAhead > floor ? ctx.bufferedAhead - floor : 0;
  }

  /* A rendition is affordable if its segment arrives before the buffer above
     the floor runs out. Deep buffer, a segment may take longer than real
     time; shallow buffer, it may not. The rule is off entirely when segment
     duration is unknown - an unknown is not an excuse to invent one. */
  function affordable(rung, ctx) {
    var p = predicted(rung, ctx);
    if (!(p > 0)) return true;
    return p <= ctx.segmentSeconds + slack(ctx);
  }

  function kbps(bps) { return Math.round(bps / 1000) + 'kbps'; }
  function pct(r) { return Math.round(r * 100) + '%'; }
  function round(n) { return +(+n).toFixed(1); }

  /* A duration, with enough precision to still be a number. One decimal
     place turns 25 milliseconds into "0s", which reads as a bug in the log
     line that was written to make the decision arguable. Measured on a
     600Mbps desktop line, 2026-12-28. */
  function secs(n) { return (n < 1 ? +(+n).toFixed(2) : +(+n).toFixed(1)) + 's'; }

  w.KissAbrHybrid = {
    EMERGENCY_SECONDS: EMERGENCY_SECONDS,
    DROPPED_RATIO: DROPPED_RATIO,
    PEAK_FACTOR: PEAK_FACTOR,
    SWITCH_INTERVAL: SWITCH_INTERVAL,
    LATENCY_SLACK: LATENCY_SLACK
  };

  if (typeof module !== 'undefined' && module.exports) module.exports = w.KissAbrHybrid;
/* The registry is shared state, so every strategy file must land on the SAME
   object. In a browser that is `window`; under node each module's `this` is
   its own exports, so a strategy required separately would register itself
   into a registry nobody else can see - which is exactly how a test suite
   ends up proving nothing. `global` is the node answer, and it is the reason
   this tail differs from every other module here. */
})(typeof window !== 'undefined' ? window
   : (typeof global !== 'undefined' ? global : this));
