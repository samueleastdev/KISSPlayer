/* Keeping one DRM session alive across an advert break. ES5 only, no deps.
 *
 * SSAI splices adverts into an encrypted programme, and the adverts are very
 * often CLEAR - MediaTailor makes no promise either way, so nothing here may
 * assume they are encrypted. The sequence a television actually sees is
 *
 *     encrypted programme -> clear advert -> encrypted programme
 *
 * and the second encrypted stretch frequently re-fires `encrypted` with init
 * data describing keys the CDM already holds. Answering that with a fresh
 * session and a fresh licence request is the expensive mistake: on
 * constrained Tizen and webOS sets a mid-break renegotiation stalls the
 * hardware decoder, and that stall lands in the middle of the most valuable
 * inventory of the day.
 *
 * THIS FILE DECIDES WHETHER A LICENCE IS NEEDED AT ALL, and nothing else. It
 * has no MediaKeys, no XHR, no DOM and no knowledge of DASH or HLS - it is
 * handed key ids and statuses and answers yes or no, which is why
 * contracts/drm-continuity can check it without a television.
 *
 * KEY IDS ARE COMPARED AND NEVER LOGGED. CLAUDE.md's rule, and the reason
 * every public function here returns a reason string that names no key.
 */
(function (w) {
  'use strict';

  /* EME key statuses that mean "this key will decrypt frames". Anything else
     either cannot be fixed by a licence or needs a new one. */
  var USABLE = { 'usable': 1, 'usable-in-future': 1 };

  /* Statuses a fresh licence genuinely might fix. `output-restricted` is
     deliberately NOT here: the key is fine and the display is the problem,
     so asking again just burns a round trip and a decoder stall for nothing.
     `status-pending` is not here either - the answer is simply not back. */
  var RETRYABLE = { 'expired': 1, 'released': 1, 'internal-error': 1 };

  function create() {
    return {
      /* kid -> status, for every key the CDM has reported on. */
      status: {},
      /* fingerprint -> true, for init data already answered. */
      answered: {},
      /* How many licence requests this load has made, so a broken licence
         server cannot be hammered once per splice for a whole match. */
      requests: 0
    };
  }

  /* Fold a keystatuseschange into the state.
   *
   * `entries` is [{ kid, status }] - the caller flattens the CDM's map,
   * because MediaKeyStatusMap iteration differs between the engines this
   * targets and that difference does not belong in a decision function. */
  function observe(state, entries) {
    var s = state || create(), i;
    for (i = 0; i < (entries || []).length; i++) {
      var e = entries[i];
      if (!e || !e.kid) continue;
      s.status[e.kid] = e.status || 'status-pending';
    }
    return s;
  }

  /* THE QUESTION THIS MODULE EXISTS FOR.
   *
   * `kids` is the key ids this init data names, or null when none could be
   * parsed. `fingerprint` identifies the init data itself, for the case
   * where key ids are unavailable.
   *
   * Returns { request: bool, reason: string }. The reason is for telemetry
   * and names no key id.
   */
  function decide(state, kids, fingerprint, opts) {
    var s = state || create();
    var o = opts || {};
    var max = o.maxRequests > 0 ? o.maxRequests : 32;

    if (s.requests >= max) {
      /* A licence server that has failed this often will not be fixed by
         asking during the next advert break, and each attempt costs a
         decoder stall on the sets this is written for. */
      return { request: false, reason: 'licence request budget exhausted' };
    }

    if (!kids || !kids.length) {
      /* No key ids to reason about - a v0 pssh we could not read, or a
         format we do not parse. Fall back to init-data identity, which is
         what the player did before this module existed. */
      if (fingerprint && s.answered[fingerprint]) {
        return { request: false, reason: 'this init data was already answered' };
      }
      return { request: true, reason: 'no key ids could be read; treating as new' };
    }

    var unknown = 0, retry = 0, held = 0, i;
    for (i = 0; i < kids.length; i++) {
      var st = s.status[kids[i]];
      if (st === undefined) unknown++;
      else if (USABLE[st]) held++;
      else if (RETRYABLE[st]) retry++;
      else held++;   /* output-restricted and friends: a licence will not help */
    }

    /* THE HEADLINE. Every key this init data names is already held, so the
       programme resuming after a clear advert can keep the session it had.
       No createSession, no generateRequest, no licence round trip, and no
       decoder renegotiation at the splice. */
    if (!unknown && !retry) {
      return { request: false, reason: 'all keys already held' };
    }

    if (retry) {
      return { request: true, reason: 'a held key expired or errored' };
    }

    if (held) {
      /* Key rotation: some of these are new. The session is still needed,
         but saying so distinctly matters - a rotation mid-programme is
         expected and a completely unknown set at a splice is not. */
      return { request: true, reason: 'key rotation: some keys are new' };
    }

    return { request: true, reason: 'no keys held for this init data' };
  }

  /* Record that a request was actually made, so the budget means something
     and a repeat of the same init data is not asked twice. */
  function requested(state, fingerprint) {
    var s = state || create();
    s.requests++;
    if (fingerprint) s.answered[fingerprint] = true;
    return s;
  }

  /* ---- what would reset the decoder --------------------------------- */

  /* A splice is risky when the advert does not match the programme.
   *
   * This is the client-side half of "mezzanine ladder parity": the packager
   * is supposed to normalise creatives to the live ladder, and when it has
   * not, the television tears down and re-initialises its hardware decoder
   * at the splice. We cannot stop that from here - but a player that SAYS
   * which mismatch it is about to hit turns a mystery freeze into a line in
   * a log, which is the difference between a support call and a fix.
   *
   * Returns a list of reasons, empty when the splice is clean.
   */
  function spliceRisk(from, to) {
    var a = from || {}, b = to || {}, out = [];

    if (a.codec && b.codec && baseCodec(a.codec) !== baseCodec(b.codec)) {
      out.push('codec changes (' + baseCodec(a.codec) + ' -> ' + baseCodec(b.codec) + ')');
    } else if (a.codec && b.codec && a.codec !== b.codec) {
      /* Same family, different profile or level. Still a reconfiguration on
         many sets, and far more common than a family change because an ad
         server rarely matches the live encoder's exact profile. */
      out.push('codec profile changes (' + a.codec + ' -> ' + b.codec + ')');
    }

    if (a.sampleRate && b.sampleRate && a.sampleRate !== b.sampleRate) {
      out.push('audio sample rate changes (' + a.sampleRate + ' -> ' + b.sampleRate + ')');
    }
    if (a.channels && b.channels && a.channels !== b.channels) {
      out.push('audio channel count changes (' + a.channels + ' -> ' + b.channels + ')');
    }

    /* cenc <-> cbcs is not a key change, it is a different decryption mode,
       and a CDM configured for one is not necessarily configured for the
       other. The costliest transition in this list. */
    if (a.scheme && b.scheme && a.scheme !== b.scheme) {
      out.push('encryption scheme changes (' + a.scheme + ' -> ' + b.scheme + ')');
    }

    return out;
  }

  /* avc1.640028 -> avc1. The part that decides which decoder, as opposed to
     which profile of it. */
  function baseCodec(c) {
    var dot = String(c).indexOf('.');
    return dot > 0 ? String(c).substring(0, dot) : String(c);
  }

  w.KissDrmContinuity = {
    create: create,
    observe: observe,
    decide: decide,
    requested: requested,
    spliceRisk: spliceRisk,
    USABLE: USABLE,
    RETRYABLE: RETRYABLE
  };

  if (typeof module !== 'undefined' && module.exports) module.exports = w.KissDrmContinuity;
})(typeof window !== 'undefined' ? window : this);
