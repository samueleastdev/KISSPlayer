/* What to do when a request fails. ES5 only, no dependencies.
 *
 * The loader's answer to any failure was to abandon the rest of the period.
 * One 503, one dropped connection on hotel wifi, and the stream stopped -
 * having done nothing to discover whether asking again would have worked.
 *
 * THREE DECISIONS, and the first is the one that matters:
 *
 *   classify   is this worth asking again at all
 *   plan       if so, how many times and how far apart
 *   nextStep   when retries are spent, what is left to try
 *
 * All three are pure. A failure string and some context go in, an answer
 * comes out, and nothing is remembered between calls - so contracts/resilience
 * can check them without unplugging anything.
 *
 * THE CLASSIFICATION IS THE HARD PART, not the backoff loop. A 404 on a VOD
 * segment is permanent; the same 404 at the live edge means "not published
 * yet" and will succeed in two seconds. Getting that backwards either gives
 * up on a healthy stream or hammers a server for a segment that will never
 * exist.
 */
(function (w) {
  'use strict';

  /* Deliberately small. Each extra attempt is latency the viewer sees, and
     on a live stream it is latency the segment may not survive. */
  var SEGMENT_ATTEMPTS = 3;
  var MANIFEST_ATTEMPTS = 5;   /* cheap, and everything else depends on it */
  var LICENCE_ATTEMPTS = 2;    /* a stall per attempt on a constrained set */

  var BASE_DELAY_MS = 250;
  var MAX_DELAY_MS = 4000;

  /* ---- classify -------------------------------------------------------- */

  /* `failure` is the string the fetch primitive produced. `ctx` carries what
   * changes the answer: { live, atLiveEdge }.
   *
   * Returns { retryable, kind, reason }. `kind` is for telemetry and for
   * nextStep; `reason` is for a human reading a television's log.
   */
  function classify(failure, ctx) {
    var f = String(failure || '');
    var c = ctx || {};
    var status = httpStatus(f);

    if (status) {
      /* 408 and 429 are the server asking to be asked again. 5xx is the
         server having a bad moment. Both are the ordinary case on a busy
         live event and both recover. */
      if (status === 408 || status === 429 || status >= 500) {
        return { retryable: true, kind: 'transient',
                 reason: 'HTTP ' + status + ' is transient' };
      }

      /* 404 IS TWO DIFFERENT FAILURES. At the live edge the packager has
         simply not written it yet and it will exist shortly. Anywhere else
         it is a segment that does not exist and never will, and retrying is
         a server hammered for nothing. */
      if (status === 404) {
        if (c.live && c.atLiveEdge) {
          return { retryable: true, kind: 'notYet',
                   reason: 'HTTP 404 at the live edge: not published yet' };
        }
        return { retryable: false, kind: 'missing',
                 reason: 'HTTP 404 and this is not the live edge' };
      }

      /* 410 is the server stating that it HAS been written and is gone.
         On live that means the player has fallen out of the availability
         window, which retrying cannot fix and rejoining the edge can. */
      if (status === 410) {
        return { retryable: false, kind: c.live ? 'behindWindow' : 'missing',
                 reason: c.live ? 'HTTP 410: fallen behind the availability window'
                                : 'HTTP 410: gone' };
      }

      if (status === 401 || status === 403) {
        return { retryable: false, kind: 'auth',
                 reason: 'HTTP ' + status + ': a token problem, not a network one' };
      }

      return { retryable: false, kind: 'http',
               reason: 'HTTP ' + status };
    }

    if (/timeout/i.test(f)) {
      return { retryable: true, kind: 'transient', reason: 'timed out' };
    }

    /* XHR CANNOT TELL CORS FROM A DROPPED CONNECTION. Both arrive as an
       error with status 0, and the two want opposite answers: a CORS
       misconfiguration will never succeed, a dropped connection usually
       will on the next attempt. Treated as retryable with the normal small
       budget, because a network drop is the common case and a CORS problem
       simply fails its two retries quickly and then reports itself. */
    if (/network|CORS/i.test(f)) {
      return { retryable: true, kind: 'network',
               reason: 'network error or CORS; indistinguishable from here' };
    }

    /* A throw from send() is this code being wrong, not the network. */
    if (/threw/i.test(f)) {
      return { retryable: false, kind: 'local', reason: 'the request threw locally' };
    }

    return { retryable: true, kind: 'unknown', reason: 'unrecognised failure' };
  }

  function httpStatus(f) {
    var m = /HTTP (\d{3})/.exec(f);
    return m ? +m[1] : 0;
  }

  /* ---- plan ------------------------------------------------------------ */

  /* Should this be attempted again, and after how long.
   *
   * ctx = { what: 'segment'|'manifest'|'licence', attempt, live,
   *         atLiveEdge, segmentSeconds, deadlineMs }
   *
   * `attempt` is how many have already been made, so the first call after a
   * first failure passes 1.
   */
  function plan(failure, ctx) {
    var c = ctx || {};
    var verdict = classify(failure, c);
    if (!verdict.retryable) {
      return { retry: false, delayMs: 0, kind: verdict.kind, reason: verdict.reason };
    }

    var max = c.what === 'manifest' ? MANIFEST_ATTEMPTS
            : c.what === 'licence' ? LICENCE_ATTEMPTS
            : SEGMENT_ATTEMPTS;
    var attempt = c.attempt > 0 ? c.attempt : 1;

    if (attempt >= max) {
      return { retry: false, delayMs: 0, kind: verdict.kind,
               reason: 'out of attempts after ' + attempt };
    }

    /* Exponential, capped. */
    var delay = BASE_DELAY_MS * Math.pow(2, attempt - 1);
    if (delay > MAX_DELAY_MS) delay = MAX_DELAY_MS;

    /* A SEGMENT HAS A SHELF LIFE ON LIVE. Waiting four seconds for a
       two-second segment means the playhead has moved past the point of
       wanting it, so the wait buys a stall and then a useless segment. Hold
       the total wait under one segment. */
    if (c.live && c.segmentSeconds > 0 && c.what === 'segment') {
      var cap = c.segmentSeconds * 1000;
      if (delay > cap) delay = cap;
    }

    /* A caller may impose a hard deadline - the live edge arriving, or a
       channel change. Nothing is worth retrying past it. */
    if (c.deadlineMs > 0 && delay > c.deadlineMs) {
      return { retry: false, delayMs: 0, kind: verdict.kind,
               reason: 'no time left before the deadline' };
    }

    /* JITTER IS NOT A REFINEMENT, IT IS THE POINT.
     *
     * Backoff alone spreads one client's attempts over time. It does nothing
     * about three million clients that all failed at the same instant - a
     * kickoff, a halftime whistle, a regional outage - and all back off by
     * exactly 250ms, arriving together again at exactly the same moment.
     * That is a retry storm, and the player's policy is part of the licence
     * service's capacity plan whether anyone planned it that way or not.
     *
     * Returned as a RANGE rather than applied here, because a random number
     * makes a function uncheckable and this one is gated. The caller waits
     * `delayMs + random() * jitterMs`, which is where the clock and the
     * randomness both belong. A caller that ignores it still backs off; it
     * just backs off in step with everybody else. */
    return { retry: true, delayMs: delay, jitterMs: delay,
             kind: verdict.kind, reason: verdict.reason };
  }

  /* How long to wait for a response before calling it a timeout.
   *
   * A FLAT TIMEOUT IS WRONG FOR EVERYTHING. The loader used 25 seconds for
   * every request, which for a two-second live segment means waiting 25
   * seconds before even CONSIDERING a retry - by which time the segment has
   * left the availability window and the answer no longer matters. A bounded
   * timeout is what makes a controlled failure possible at all, and a
   * controlled failure with somewhere to go is less damaging than every
   * request waiting until the dependencies collapse together.
   *
   * ctx = { what, segmentSeconds, live } */
  function timeoutMs(ctx) {
    var c = ctx || {};
    if (c.what === 'manifest') return 10000;
    /* A licence is on the critical path to the first frame and is the thing
       that saturates first at a kickoff. Waiting longer does not make a
       saturated service answer. */
    if (c.what === 'licence') return 8000;

    /* A segment is worth roughly as long as the media it carries, with a
       floor for the handshake and a ceiling so a VOD seek is not abandoned
       on a slow connection. */
    var seg = c.segmentSeconds > 0 ? c.segmentSeconds : 4;
    var ms = seg * 1000 * (c.live ? 2 : 4);
    if (ms < 3000) ms = 3000;
    if (ms > 20000) ms = 20000;
    return ms;
  }

  /* ---- nextStep -------------------------------------------------------- */

  /* Retries are spent. What is left?
   *
   * The loader used to answer "abandon the period", which is the most
   * destructive option available and was the only one. There are cheaper
   * ones, and they already exist in this player:
   *
   * ctx = { kind, track: 'video'|'audio'|'text',
   *         hasLowerRendition, live, isInitSegment }
   */
  function nextStep(ctx) {
    var c = ctx || {};

    /* Fallen out of the live window. No amount of retrying or downshifting
       helps; the only move is to rejoin where the stream actually is. */
    if (c.kind === 'behindWindow') {
      return { action: 'rejoinLive',
               reason: 'behind the availability window; rejoin at the edge' };
    }

    /* A token problem is not a network problem and the host owns it. */
    if (c.kind === 'auth') {
      return { action: 'fail', reason: 'authorisation failed; the host must renew it' };
    }

    /* AN INIT SEGMENT IS NOT OPTIONAL. Without it nothing in that track can
       be decoded, so there is no "skip it and carry on". */
    if (c.isInitSegment) {
      if (c.track !== 'video') {
        return { action: 'dropTrack',
                 reason: 'initialisation failed; continuing without ' + c.track };
      }
      return { action: 'fail', reason: 'video initialisation failed' };
    }

    /* A CHEAPER RENDITION IS A SMALLER REQUEST. If the network is the
       problem, asking for less of it is the most likely thing to work, and
       contracts/abr already knows how to choose one. */
    if (c.hasLowerRendition) {
      return { action: 'downshift',
               reason: 'retries spent; trying a cheaper rendition' };
    }

    /* AUDIO OR TEXT FAILING MUST NOT KILL VIDEO. A programme with no
       subtitles is a degraded programme; a black screen is not a programme. */
    if (c.track === 'text' || c.track === 'audio') {
      return { action: 'dropTrack',
               reason: 'continuing without ' + c.track };
    }

    /* SKIP, DO NOT ABANDON. One missing video segment is a hole, and this
       player already jumps holes - gapJumper exists and is measured. A few
       seconds lost is survivable; the rest of the programme is not worth
       throwing away for it. */
    return { action: 'skipSegment',
             reason: 'skipping one segment and carrying on' };
  }

  w.KissRetry = {
    classify: classify,
    plan: plan,
    timeoutMs: timeoutMs,
    nextStep: nextStep,
    SEGMENT_ATTEMPTS: SEGMENT_ATTEMPTS,
    MANIFEST_ATTEMPTS: MANIFEST_ATTEMPTS,
    LICENCE_ATTEMPTS: LICENCE_ATTEMPTS
  };

  if (typeof module !== 'undefined' && module.exports) module.exports = w.KissRetry;
})(typeof window !== 'undefined' ? window : this);
