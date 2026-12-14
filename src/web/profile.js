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
 * See contracts/device-profile.
 */
(function (w) {
  'use strict';

  var SCHEMA = 'kiss-profile/1';

  /* How far below the observed cliff to actually sit.
   *
   * Not a round-down for tidiness: the depth at which append threw is the
   * depth at which the set was ALREADY in trouble, and bitrate varies through
   * a programme, so the same second count is more bytes later. The conformance
   * panel's own wording is "set the target well below it". */
  var SAFETY = 0.6;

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

  function empty(platform) {
    return {
      schema: SCHEMA,
      key: keyFor(platform),
      quotaSeconds: 0,   /* depth at which append threw. 0 = never seen */
      heldSeconds: 0,    /* deepest this set held WITHOUT complaining */
      firstFrameMs: 0,   /* best first-frame time observed */
      observations: 0
    };
  }

  /* Fold one observation into a profile and return a NEW profile.
   *
   * observation = { kind: 'quota' | 'held' | 'firstFrame', seconds | ms }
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
      quotaSeconds: p.quotaSeconds || 0,
      heldSeconds: p.heldSeconds || 0,
      firstFrameMs: p.firstFrameMs || 0,
      observations: (p.observations || 0) + 1
    };

    var o = observation || {};

    if (o.kind === 'quota' && o.seconds > 0) {
      /* HARD EVIDENCE, AND IT ONLY EVER LOWERS. The set failed at this depth;
         that it once managed more proves nothing about now, because the
         earlier run may simply have been a quieter scene at a lower bitrate.
         Taking the smallest failure ever seen is the only safe fold. */
      next.quotaSeconds = next.quotaSeconds > 0
        ? Math.min(next.quotaSeconds, o.seconds)
        : o.seconds;
      /* A failure at or below what we believed the set could hold means that
         belief was wrong. Keeping it would let a stale success argue with a
         fresh failure, and the failure is the one that matters. */
      if (next.heldSeconds >= next.quotaSeconds) next.heldSeconds = 0;

    } else if (o.kind === 'held' && o.seconds > 0) {
      /* SOFT EVIDENCE, AND IT ONLY EVER RAISES - and never past a known
         failure. "It did not break this time" is the weakest claim in
         streaming. */
      if (o.seconds > next.heldSeconds) next.heldSeconds = o.seconds;
      if (next.quotaSeconds > 0 && next.heldSeconds >= next.quotaSeconds) {
        next.heldSeconds = next.quotaSeconds;
      }

    } else if (o.kind === 'firstFrame' && o.ms > 0) {
      next.firstFrameMs = next.firstFrameMs > 0
        ? Math.min(next.firstFrameMs, o.ms)
        : o.ms;
    }

    return next;
  }

  /* The numbers a player actually uses. Separated from the profile so the
     stored shape can gain fields without every consumer learning them. */
  function facts(profile, platform) {
    var p = profile;
    if (!p || p.schema !== SCHEMA || (platform && p.key !== keyFor(platform))) {
      /* UNKNOWN IS NOT UNLIMITED. contracts/buffer treats a cap of 0 as "not
         measured" and applies its own preference, which is the right default
         for a set nobody has tested. */
      return { deviceAheadCap: 0, confidence: 'none', firstFrameMs: 0 };
    }
    if (p.quotaSeconds > 0) {
      return {
        deviceAheadCap: round(p.quotaSeconds * SAFETY),
        confidence: 'measured',
        firstFrameMs: p.firstFrameMs || 0
      };
    }
    /* Never seen it fail. That is not a cap, and inventing one from a success
       would be exactly the overconfidence the amendment warns about - so the
       honest answer stays "unknown" and only the first-frame figure survives. */
    return { deviceAheadCap: 0, confidence: p.heldSeconds > 0 ? 'held' : 'none',
             firstFrameMs: p.firstFrameMs || 0 };
  }

  function round(n) { return +(+n).toFixed(3); }

  w.KissProfile = {
    learn: learn,
    facts: facts,
    keyFor: keyFor,
    empty: empty,
    SCHEMA: SCHEMA,
    SAFETY: SAFETY
  };

  if (typeof module !== 'undefined' && module.exports) module.exports = w.KissProfile;
})(typeof window !== 'undefined' ? window : this);
