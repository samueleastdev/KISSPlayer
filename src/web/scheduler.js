/* The one streaming loop, and the session that owns it. ES5 only, no
 * dependencies.
 *
 * docs/architecture/README.md Decision 3: there is exactly one loop, and each
 * tick it asks a single question -
 *
 *     Of the streams that need data, which is furthest from its buffer
 *     target? Fetch that one's next segment.
 *
 * Audio, video and text share one priority queue and one in-flight budget.
 * That is the whole design: request prioritisation becomes the comparator of
 * a sort rather than an architecture, there is one place to put a breakpoint,
 * and there are no cross-stream races because there is no cross-stream
 * concurrency to race.
 *
 * THIS FILE KNOWS NOTHING ABOUT DASH, HLS, MSE OR THE DOM. It is handed
 * numbers and returns which stream to fetch next, which is why
 * `./build.sh scheduler` can check it against contracts/scheduler/cases.json
 * instead of trusting it. Decision 1 - protocol knowledge stops at the parser
 * - is enforced here by the module having no way to express a Period.
 *
 * See contracts/scheduler.
 */
(function (w) {
  'use strict';

  /* ---- Decision 2: cancellation is structural ------------------------- */

  /* Every asynchronous operation belongs to a Session. A session is created
   * by load() and ended by the next load(), unload() or destroy().
   *
   * In TypeScript the enforcement is the type system: NetworkClient.request()
   * REQUIRES a Session and there is no overload that lets you omit one, so a
   * request that outlives its source cannot be written down. ES5 has no such
   * thing, so the enforcement here is cruder and deliberately loud: acquiring
   * anything from a dead session throws, and a guarded callback from a dead
   * session never runs.
   *
   * The failure this targets is the one the prototype shows most clearly -
   * load() awaiting a 60-segment loop with no way to learn it has been
   * superseded, while unload() tears down the buffers it is appending into.
   * Rapid channel switching is exactly that race, on purpose, repeatedly.
   */
  var nextSessionId = 1;

  function Session() {
    this.id = nextSessionId++;
    this.alive = true;
    this._timers = [];
    this._releases = [];
  }

  /* Wrap a callback so it cannot run after the session ends. Every async
     continuation goes through this; that is the convention this file replaces
     ad-hoc `if (cancelled) return;` checks with. */
  Session.prototype.guard = function (fn) {
    var self = this;
    return function () {
      if (!self.alive) return undefined;
      return fn.apply(this, arguments);
    };
  };

  /* Timers are session property, not global. A timer that outlives its
     session is the same bug as a request that does, and harder to see. */
  Session.prototype.setTimeout = function (fn, ms) {
    var self = this;
    if (!this.alive) throw new Error('session ' + this.id + ' has ended');
    var id = setTimeout(function () { if (self.alive) fn(); }, ms);
    this._timers.push(id);
    return id;
  };

  /* Anything with a teardown - a SourceBuffer, a DRM session, a listener -
     registers it here rather than hoping someone remembers. */
  Session.prototype.onEnd = function (release) {
    if (!this.alive) { release(); return; }
    this._releases.push(release);
  };

  /* Acquire the right to do asynchronous work. Throws rather than returning
     false: a caller that ignores a false is exactly the caller this exists to
     stop, and a throw cannot be ignored by accident. */
  Session.prototype.claim = function (what) {
    if (!this.alive) {
      throw new Error('session ' + this.id + ' has ended; cannot ' +
                      (what || 'start work'));
    }
    return this;
  };

  Session.prototype.end = function () {
    if (!this.alive) return;
    this.alive = false;
    var i;
    for (i = 0; i < this._timers.length; i++) clearTimeout(this._timers[i]);
    this._timers.length = 0;
    /* Released newest first, so a thing torn down can still rely on whatever
       it was built on top of. */
    for (i = this._releases.length - 1; i >= 0; i--) {
      try { this._releases[i](); } catch (e) {}
    }
    this._releases.length = 0;
  };

  /* ---- Decision 3: one loop, one question ----------------------------- */

  /* Which kind to prefer when two streams are EQUALLY starved.
   *
   * Only a tie-break: deficit decides first and almost always decides alone.
   * It matters at startup, where every buffer is empty and every deficit is
   * identical, and there the order is the order of the first frame.
   *
   * video first, because video is the long pole - the bigger segment, and the
   * one the decoder needs before anything appears. audio second. text last
   * and always: a late cue is invisible for a moment, a late frame is a
   * stall, and text segments are small enough that they never win a tie worth
   * having.
   *
   * This is a judgement, not a measurement, and it is written down so four
   * clients make the SAME judgement rather than three defaults. See
   * contracts/scheduler for the case that would change it.
   */
  var KIND_ORDER = { video: 0, audio: 1, text: 2 };

  function kindRank(kind) {
    return KIND_ORDER[kind] === undefined ? 99 : KIND_ORDER[kind];
  }

  /* One tick.
   *
   * state = {
   *   streams: [{
   *     id,                 unique, and the tie-break of last resort
   *     kind,               'video' | 'audio' | 'text'
   *     bufferedAhead,      seconds of media ahead of the playhead
   *     target,             seconds this stream wants ahead of the playhead
   *     nextSegment,        truthy if there is something to fetch, else null
   *     availableIn         OPTIONAL seconds until nextSegment exists at the
   *                         live edge; <= 0 or absent means available now
   *   }],
   *   inFlight,             requests already outstanding
   *   maxConcurrent         the concurrency NUMBER, not an architecture:
   *                         1 on the legacy-TV preset where TVs cap sockets
   *                         and parallel requests actively hurt, 3 on desktop
   * }
   *
   * Returns the chosen stream's id, or null for "nothing to do" - which is a
   * real and common answer, and is the only thing that makes this a scheduler
   * rather than a download loop.
   */
  function pick(state) {
    var streams = (state && state.streams) || [];
    var inFlight = (state && state.inFlight) || 0;
    var max = (state && state.maxConcurrent) || 1;

    /* The in-flight budget is shared across every stream, so it is checked
       once here rather than per stream. */
    if (inFlight >= max) return null;

    var best = null, bestDeficit = 0, i;

    for (i = 0; i < streams.length; i++) {
      var s = streams[i];

      /* Nothing to fetch is not the same as satisfied, but it is the same
         answer: this stream is not a candidate. */
      if (!s.nextSegment) continue;

      /* Live: a segment that does not exist yet cannot be fetched, and
         fetching early is how a client gets a 404 it then treats as a
         failure. Absent means VOD, where everything is available. */
      if (typeof s.availableIn === 'number' && s.availableIn > 0) continue;

      /* "Furthest from its buffer target", in seconds. A stream AT its target
         has a deficit of zero and does not compete: the buffer target is a
         target, not a floor to exceed. */
      var deficit = (s.target || 0) - (s.bufferedAhead || 0);
      if (deficit <= 0) continue;

      if (best === null || isBetter(deficit, s, bestDeficit, best)) {
        best = s;
        bestDeficit = deficit;
      }
    }

    return best ? best.id : null;
  }

  /* Strictly ordered so the comparison is total: a tick must not depend on
     the order streams happen to appear in, or two clients with the same
     numbers make different choices and nobody can tell why. */
  function isBetter(deficit, s, bestDeficit, best) {
    if (deficit !== bestDeficit) return deficit > bestDeficit;
    var r = kindRank(s.kind), br = kindRank(best.kind);
    if (r !== br) return r < br;
    return String(s.id) < String(best.id);
  }

  /* How many more requests this tick may issue. The loop calls pick() until
     this is zero or pick() returns null; both are ordinary outcomes. */
  function budget(state) {
    var inFlight = (state && state.inFlight) || 0;
    var max = (state && state.maxConcurrent) || 1;
    return Math.max(0, max - inFlight);
  }

  w.KissScheduler = {
    Session: Session,
    pick: pick,
    budget: budget,
    KIND_ORDER: KIND_ORDER
  };

  /* So the conformance runner can require() this outside a browser. */
  if (typeof module !== 'undefined' && module.exports) module.exports = w.KissScheduler;
})(typeof window !== 'undefined' ? window : this);
