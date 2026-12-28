/* What this device has already taught us. ES5 only, no dependencies.
 *
 * The 2026-12-14 architecture amendment splits learning by how fast the
 * evidence changes. This is the slowest tier - DEVICE FACTS, true once per
 * firmware - and the amendment argues it is the most valuable one, because
 * not making the same mistake twice on the same television is worth more than
 * any ABR refinement.
 *
 * PURE. Evidence in, a new profile out, and nothing is remembered between
 * calls: no storage, no clock, no globals. Storage is genuinely
 * platform-specific - localStorage here, a registry section on Roku,
 * UserDefaults on Apple - so the caller holds the profile and hands it back.
 * That is the one thing contracts/player-api permits an application to be
 * asked for, because the player cannot derive where a device keeps files.
 *
 * The number that matters most already exists and was never used: the
 * harness's conformance panel appends until the set throws
 * QuotaExceededError and reports the depth it died at, calling it "the real
 * cap". It was printed for a human to read and then thrown away every time.
 * This is where it goes instead.
 *
 * SIX OBSERVATIONS, and one of them is not a device fact. `throughput`
 * records what the line sustained, which changes between sessions in a way a
 * television does not - so by the amendment's own tiering it belongs in the
 * fastest tier rather than this one. It is kept here anyway because startup
 * has nowhere else to learn from, and folded pessimistically because it is
 * the field most likely to be wrong. Said out loud rather than hidden: a
 * reader who assumes everything in this file is firmware-stable would
 * eventually trust a hotel wifi measurement on a home connection.
 *
 * See contracts/device-profile.
 */
(function (w) {
  'use strict';

  var SCHEMA = 'kiss-profile/3';

  /* How far below the observed cliff to actually sit.
   *
   * Not a round-down for tidiness: the depth at which append threw is the
   * depth at which the set was ALREADY in trouble, and bitrate varies through
   * a programme, so the same second count is more bytes later. The conformance
   * panel's own wording is "set the target well below it". */
  var SAFETY = 0.6;

  /* Dropped frames over decoded frames, above which this set is not keeping
     up with what it was handed. The same figure as contracts/abr's decoder
     rule, and `./build.sh abr` checks the two agree rather than trusting
     them to - a profile that records a drop the ABR does not react to, or an
     ABR reacting to a drop the profile never records, is a split brain that
     nothing in a log would reveal. */
  var DROP_RATIO = 0.1;

  /* The fewest decoded frames a decode observation may be built from.
   *
   * Two dropped frames out of ten is 20% and means nothing: a period
   * boundary, a seek, a browser tab losing focus. A ratio is only a fact
   * about a decoder once there are enough frames for it to be one, and
   * recording a transient as a permanent ceiling would retire a rendition
   * this television can play perfectly well - which nothing would ever
   * un-learn, because a success may never raise a cap. */
  var DECODE_MIN_FRAMES = 120;

  /* How many sessions of sustained throughput to keep. Small on purpose:
     this is the one number in here that is not a device fact, and a long
     history of it would be a claim about a network nobody measured. */
  var THROUGHPUT_HISTORY = 5;

  /* Identity. A profile describes a device running a firmware, and a firmware
     update invalidates every number in it - vendors change buffer behaviour
     in point releases and the old cap becomes a guess wearing a measurement's
     clothes. */
  function keyFor(platform) {
    var p = platform || {};
    return [
      p.name || 'unknown',
      p.version || 'unknown',
      p.model || 'unknown'
    ].join('/');
  }

  /* BYTES, NOT SECONDS, WHEREVER WE CAN GET THEM.
   *
   * This is the correction that makes the whole module safe. A television's
   * buffer limit is a memory limit, so it is measured in bytes - and the
   * harness's capacity test runs against a 200kbps fixture. Sixty seconds
   * held at 200kbps is about 1.5MB, which is roughly TWO SECONDS of a 6Mbps
   * programme. Feeding that 60 forward as a seconds-cap would not merely be
   * optimistic, it would be thirty times wrong in the dangerous direction.
   *
   * A byte ceiling transfers between streams. A second ceiling does not. So
   * seconds are only ever a fallback for evidence that arrived without a
   * byte count, and they are reported as such.
   */
  function empty(platform) {
    return {
      schema: SCHEMA,
      key: keyFor(platform),
      quotaBytes: 0,     /* bytes buffered when append threw. 0 = never seen */
      quotaSeconds: 0,   /* fallback: depth in seconds, bitrate unknown */
      heldBytes: 0,      /* most this set held WITHOUT complaining */
      heldSeconds: 0,
      firstFrameMs: 0,   /* best first-frame time observed */

      /* WHAT THIS SET CANNOT DECODE, which no bandwidth measurement contains.
         The segments arrived on time and the frames were lost afterwards, so
         the bottleneck is the decoder and the only way to know is to have
         watched it happen. Same asymmetry as the quota: a drop is hard
         evidence and only ever lowers, clean playback is soft and may never
         raise past a known drop. */
      dropBitrateBps: 0,   /* lowest bitrate it dropped frames at. 0 = never seen */
      dropHeight: 0,       /* lowest height it dropped frames at */
      cleanBitrateBps: 0,  /* highest bitrate it decoded cleanly */
      cleanHeight: 0,      /* highest height it decoded cleanly */

      /* Rebuffers, ever. Not a ceiling and not a cap - a reason to prefer a
         policy that weighs buffer occupancy, which is what contracts/abr's
         pick() reads it for. */
      stalls: 0,

      /* THE ONE FIELD IN HERE THAT IS NOT A DEVICE FACT. A network changes
         between sessions and a device does not, so by the amendment's own
         tiering this belongs in the fastest tier rather than the slowest.
         It is kept anyway, because startup is the one decision with nothing
         else to learn from: the first segment is chosen before any sample
         exists, and a player that always begins at the bottom rung spends
         the first eight seconds of every programme climbing. Folded
         pessimistically - the lowest of the last few sessions - precisely
         because it is the field most likely to be wrong. */
      sustainedBps: [],

      observations: 0
    };
  }

  /* Fold one observation into a profile and return a NEW profile.
   *
   * observation = {
   *   kind: 'quota'       bytes | seconds [, bitrateBps]   append threw here
   *       | 'held'        bytes | seconds [, bitrateBps]   held this without complaint
   *       | 'decode'      droppedFrames, totalFrames [, bitrateBps, height]
   *       | 'stall'                                        a rebuffer happened
   *       | 'throughput'  bps                              what the line sustained
   *       | 'firstFrame'  ms                               time to first picture
   * }
   *
   * Six kinds, and contracts/device-profile lists what each one is worth.
   * An observation that does not meet the bar for its kind - no bytes, no
   * frames, no milliseconds - is DISCARDED rather than recorded weakly, and
   * the call still counts as an observation so a caller can see that
   * something was offered and rejected.
   */
  function learn(profile, observation, platform) {
    var key = keyFor(platform);
    var p = profile;

    /* A profile for a different device - or a different firmware on the same
       device - is not evidence about this one. Replaced rather than merged,
       because merging two devices' caps produces a number that describes
       neither. */
    if (!p || p.schema !== SCHEMA || p.key !== key) p = empty(platform);

    var next = {
      schema: SCHEMA,
      key: key,
      quotaBytes: p.quotaBytes || 0,
      quotaSeconds: p.quotaSeconds || 0,
      heldBytes: p.heldBytes || 0,
      heldSeconds: p.heldSeconds || 0,
      firstFrameMs: p.firstFrameMs || 0,
      dropBitrateBps: p.dropBitrateBps || 0,
      dropHeight: p.dropHeight || 0,
      cleanBitrateBps: p.cleanBitrateBps || 0,
      cleanHeight: p.cleanHeight || 0,
      stalls: p.stalls || 0,
      /* COPIED, not referenced. learn() is a fold and a caller must be able
         to hand the same stored profile in twice; an array shared with the
         result would make the second call see the first one's work. */
      sustainedBps: (p.sustainedBps || []).slice(0),
      observations: (p.observations || 0) + 1
    };

    var o = observation || {};
    var bytes = bytesOf(o);

    if (o.kind === 'quota' && (bytes > 0 || o.seconds > 0)) {
      /* HARD EVIDENCE, AND IT ONLY EVER LOWERS. The set failed here; that it
         once managed more proves nothing about now, because the earlier run
         may simply have been a quieter scene at a lower bitrate. Taking the
         smallest failure ever seen is the only safe fold. */
      if (bytes > 0) {
        next.quotaBytes = next.quotaBytes > 0
          ? Math.min(next.quotaBytes, bytes) : bytes;
        if (next.heldBytes >= next.quotaBytes) next.heldBytes = 0;
      }
      if (o.seconds > 0) {
        next.quotaSeconds = next.quotaSeconds > 0
          ? Math.min(next.quotaSeconds, o.seconds) : o.seconds;
        /* A failure at or below what we believed the set could hold means
           that belief was wrong. Keeping it would let a stale success argue
           with a fresh failure, and the failure is the one that matters. */
        if (next.heldSeconds >= next.quotaSeconds) next.heldSeconds = 0;
      }

    } else if (o.kind === 'held' && (bytes > 0 || o.seconds > 0)) {
      /* SOFT EVIDENCE, AND IT ONLY EVER RAISES - and never past a known
         failure. "It did not break this time" is the weakest claim in
         streaming. */
      if (bytes > 0) {
        if (bytes > next.heldBytes) next.heldBytes = bytes;
        if (next.quotaBytes > 0 && next.heldBytes >= next.quotaBytes) {
          next.heldBytes = next.quotaBytes;
        }
      }
      if (o.seconds > 0) {
        if (o.seconds > next.heldSeconds) next.heldSeconds = o.seconds;
        if (next.quotaSeconds > 0 && next.heldSeconds >= next.quotaSeconds) {
          next.heldSeconds = next.quotaSeconds;
        }
      }

    } else if (o.kind === 'decode' && o.totalFrames >= DECODE_MIN_FRAMES) {
      /* A DECODE OBSERVATION IS A RATIO, AND A RATIO NEEDS FRAMES. Below the
         floor the observation is discarded entirely rather than recorded
         weakly: there is no "soft" version of a ceiling that can never be
         raised again. */
      var ratio = o.droppedFrames > 0 ? o.droppedFrames / o.totalFrames : 0;

      if (ratio > DROP_RATIO) {
        /* HARD EVIDENCE. This set failed to decode this rendition, and that
           it managed it in some quieter scene proves nothing about now. */
        if (o.bitrateBps > 0) {
          next.dropBitrateBps = next.dropBitrateBps > 0
            ? Math.min(next.dropBitrateBps, o.bitrateBps) : o.bitrateBps;
          /* A drop at or below a believed clean rendition means that belief
             was wrong, exactly as a quota failure invalidates a held depth. */
          if (next.cleanBitrateBps >= next.dropBitrateBps) next.cleanBitrateBps = 0;
        }
        if (o.height > 0) {
          next.dropHeight = next.dropHeight > 0
            ? Math.min(next.dropHeight, o.height) : o.height;
          if (next.cleanHeight >= next.dropHeight) next.cleanHeight = 0;
        }

      } else {
        /* SOFT EVIDENCE, AND IT MAY NEVER REACH A KNOWN FAILURE. "It decoded
           this time" is the same weak claim as "it did not run out of memory
           this time". */
        if (o.bitrateBps > next.cleanBitrateBps) next.cleanBitrateBps = o.bitrateBps;
        if (next.dropBitrateBps > 0 && next.cleanBitrateBps >= next.dropBitrateBps) {
          next.cleanBitrateBps = 0;
        }
        if (o.height > next.cleanHeight) next.cleanHeight = o.height;
        if (next.dropHeight > 0 && next.cleanHeight >= next.dropHeight) {
          next.cleanHeight = 0;
        }
      }

    } else if (o.kind === 'stall') {
      /* Counted, never decremented. A set that has stalled is a set that can
         stall, and a session that did not is not evidence it has stopped. */
      next.stalls = next.stalls + 1;

    } else if (o.kind === 'throughput' && o.bps > 0) {
      /* The last few sessions, oldest dropped. A ring and not a mean,
         because a mean cannot forget a network the viewer has moved off. */
      next.sustainedBps = next.sustainedBps.concat([o.bps]);
      while (next.sustainedBps.length > THROUGHPUT_HISTORY) next.sustainedBps.shift();

    } else if (o.kind === 'firstFrame' && o.ms > 0) {
      next.firstFrameMs = next.firstFrameMs > 0
        ? Math.min(next.firstFrameMs, o.ms)
        : o.ms;
    }

    return next;
  }

  /* Bytes, exact if the caller counted them, derived if it knew the bitrate,
     and absent otherwise. Never guessed from a default bitrate: a wrong
     bitrate here produces a wrong cap that looks measured. */
  function bytesOf(o) {
    if (o.bytes > 0) return o.bytes;
    if (o.seconds > 0 && o.bitrateBps > 0) return o.seconds * o.bitrateBps / 8;
    return 0;
  }

  /* The numbers a player actually uses. Separated from the profile so the
     stored shape can gain fields without every consumer learning them. */
  /* The numbers a player actually uses, FOR THE STREAM IT IS ABOUT TO PLAY.
   *
   * context = { bitrateBps } - the bitrate of what is being played now. A
   * byte ceiling only becomes a number of seconds once you know how fat the
   * seconds are, which is why this takes a context at all.
   */
  function facts(profile, platform, context) {
    var p = profile;
    var ctx = context || {};
    if (!p || p.schema !== SCHEMA || (platform && p.key !== keyFor(platform))) {
      /* UNKNOWN IS NOT UNLIMITED. contracts/buffer treats a cap of 0 as "not
         measured" and applies its own preference, which is the right default
         for a set nobody has tested. */
      return decorate(null, { deviceAheadCap: 0, confidence: 'none', firstFrameMs: 0 });
    }

    /* Bytes first, always: this is the only form that survives a change of
       bitrate between the measurement and the programme. */
    if (p.quotaBytes > 0 && ctx.bitrateBps > 0) {
      return decorate(p, {
        deviceAheadCap: round(p.quotaBytes * SAFETY / (ctx.bitrateBps / 8)),
        confidence: 'measured',
        firstFrameMs: p.firstFrameMs || 0
      });
    }

    /* Seconds, with no way to re-scale them. Honest but weaker, and SAID to
       be weaker: a caller that cannot tell these apart will eventually trust
       a 200kbps measurement on a 6Mbps stream. */
    if (p.quotaSeconds > 0) {
      return decorate(p, {
        deviceAheadCap: round(p.quotaSeconds * SAFETY),
        confidence: 'measured-seconds',
        firstFrameMs: p.firstFrameMs || 0
      });
    }

    /* Never seen it fail. That is not a cap, and inventing one from a success
       would be exactly the overconfidence the amendment warns about - so the
       honest answer stays "unknown" and only the first-frame figure survives. */
    return decorate(p, {
      deviceAheadCap: 0,
      confidence: (p.heldBytes > 0 || p.heldSeconds > 0) ? 'held' : 'none',
      firstFrameMs: p.firstFrameMs || 0
    });
  }

  /* The facts that do not depend on which memory-cliff branch answered, added
     to all four of them.
   *
   * Separate from the branches above because they are about different
   * hardware: the cliff is memory, these are the decoder, the history of
   * stalls and what the line did last time. A set can have a measured cliff
   * and no decode evidence, or the reverse, and a caller reading
   * `confidence` must not be led to believe it covers both - so the decode
   * facts carry their own word for how well they are known. */
  function decorate(p, out) {
    out.decodeDropBitrateBps = (p && p.dropBitrateBps) || 0;
    out.decodeDropHeight = (p && p.dropHeight) || 0;
    out.decodeCleanBitrateBps = (p && p.cleanBitrateBps) || 0;
    out.decodeConfidence = out.decodeDropBitrateBps > 0 || out.decodeDropHeight > 0
      ? 'measured'
      : (out.decodeCleanBitrateBps > 0 ? 'clean-so-far' : 'none');

    /* THE SAME EVIDENCE, AS A CEILING A FRAMEWORK CAN TAKE.
     *
     * contracts/abr's `decode` restriction excludes a rendition AT OR ABOVE
     * the one that dropped frames, which is the exact rule and needs the
     * ladder to apply. A framework ceiling - preferredPeakBitRate on
     * AVPlayer, setMaxVideoBitrate on Media3 - is INCLUSIVE and has no ladder:
     * it admits everything at or below a number. So the two forms are not
     * interchangeable and the conversion happens ONCE, here, rather than in
     * each client where three clients would get it subtly differently.
     *
     *   the highest rendition KNOWN TO DECODE, when one is known. Measured,
     *   exact, and no arithmetic.
     *
     *   otherwise one bit per second below the drop, because a ceiling that
     *   equals the dropping rendition admits it. A single bps is not a safety
     *   factor dressed up - no ladder has two renditions that close - and
     *   inventing a percentage here would be a guess with a measurement's
     *   clothes on.
     *
     * ZERO MEANS DO NOT SET ONE. Unknown is not unlimited for a BUFFER cap,
     * where contracts/buffer has its own preference to fall back on; for a
     * decode ceiling there is nothing to fall back to, and inventing a limit
     * from no evidence would retire renditions this set plays perfectly. */
    out.decodePeakBitRate = ceilingFrom(out.decodeDropBitrateBps, out.decodeCleanBitrateBps);
    out.decodeMaxHeight = ceilingFrom(out.decodeDropHeight, (p && p.cleanHeight) || 0);
    out.stalls = (p && p.stalls) || 0;

    /* THE LOWEST OF THE LAST FEW SESSIONS, not the mean and not the latest.
     *
     * A startup rendition chosen from an optimistic figure costs a stall in
     * the first seconds of a programme, which is the most visible stall there
     * is; chosen from a pessimistic one it costs one upshift, which the
     * viewer does not see. The two errors are not the same size, so the fold
     * is not symmetric. */
    var ring = (p && p.sustainedBps) || [], i;
    var startup = 0;
    for (i = 0; i < ring.length; i++) {
      if (ring[i] > 0 && (startup === 0 || ring[i] < startup)) startup = ring[i];
    }
    out.startupBps = startup;
    out.sessions = ring.length;
    return out;
  }

  /* An exclusive "drops at or above here" becomes an inclusive "allow up to
     here". Shared by the bitrate and the height because the arithmetic is the
     same and the two must not drift apart. */
  function ceilingFrom(drop, clean) {
    if (!(drop > 0)) return 0;
    if (clean > 0 && clean < drop) return clean;
    return drop - 1;
  }

  function round(n) { return +(+n).toFixed(3); }

  w.KissProfile = {
    learn: learn,
    facts: facts,
    keyFor: keyFor,
    empty: empty,
    SCHEMA: SCHEMA,
    SAFETY: SAFETY,
    DROP_RATIO: DROP_RATIO,
    DECODE_MIN_FRAMES: DECODE_MIN_FRAMES,
    THROUGHPUT_HISTORY: THROUGHPUT_HISTORY
  };

  if (typeof module !== 'undefined' && module.exports) module.exports = w.KissProfile;
})(typeof window !== 'undefined' ? window : this);
