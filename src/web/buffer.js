/* Buffer targets: how much to hold ahead of the playhead, and how much to
 * keep behind it. ES5 only, no dependencies.
 *
 * The scheduler asks "which stream is furthest from its buffer target"
 * (contracts/scheduler). This decides what that target IS. Separated because
 * they fail differently: a wrong target buffers the right stream to the wrong
 * depth, which on a television means eviction of the data it is about to
 * play, and on a phone means a stall that no amount of bandwidth fixes.
 *
 * A PURE FUNCTION OVER EVIDENCE, by the 2026-12-14 architecture amendment.
 * Device facts and manifest facts go in, two numbers come out, and nothing is
 * remembered between calls. That is what lets contracts/buffer/cases.json
 * check it, and what stops four clients inventing four different depths.
 *
 * It knows nothing about DASH, HLS or MSE. Segment duration is a number here,
 * not a SegmentTemplate.
 */
(function (w) {
  'use strict';

  /* Steady-state depth when nothing constrains it. Deep enough to ride out a
     CDN hiccup, shallow enough that a 2016 set is not holding a minute of
     1080p it has nowhere to put. */
  var STEADY_AHEAD = 30;

  /* Kept behind the playhead for small backward seeks. A viewer who nudges
     back ten seconds should not re-download the programme. */
  var STEADY_BEHIND = 15;

  /* The floor, in segments. You need the NEXT segment before the current one
     finishes playing, so anything under two is a race with playback that the
     network wins only when it feels like it. */
  var FLOOR_SEGMENTS = 2;

  /* Targets for the state described.
   *
   * state = {
   *   started,            has playback actually begun
   *   segmentSeconds,     longest segment duration across the streams
   *   deviceAheadCap,     seconds this device will hold before it evicts or
   *                       misbehaves; 0 or absent means unknown, not unlimited
   *   live,               live stream
   *   dvrSeconds,         the DVR window, when live
   *   edgeAheadSeconds    how much media exists ahead of the playhead at the
   *                       live edge; absent means unconstrained
   * }
   *
   * Returns { ahead, behind, atRisk }.
   */
  function targets(state) {
    var s = state || {};
    var seg = s.segmentSeconds > 0 ? s.segmentSeconds : 2;
    var floor = FLOOR_SEGMENTS * seg;

    /* STARTUP IS A DIFFERENT PROBLEM FROM STEADY STATE, and one number does
       both badly. Before playback begins, every second buffered is a second
       the viewer spends looking at nothing, so target the floor and no more.
       Once it is running, depth is what keeps it running. */
    var ahead = s.started ? STEADY_AHEAD : floor;

    /* A device cap is a fact about the hardware and it wins over preference.
       A set that evicts the data it is about to play is the failure this
       exists to prevent, and it looks like a stall with a full buffer. */
    if (s.deviceAheadCap > 0 && ahead > s.deviceAheadCap) ahead = s.deviceAheadCap;

    /* Live: there is nothing past the edge to fetch, so targeting beyond it
       asks the scheduler for segments that do not exist. It already declines
       those (availableIn), but a target that can never be met means the
       stream is permanently "behind" and wins every tie forever. */
    if (s.live && typeof s.edgeAheadSeconds === 'number' &&
        ahead > s.edgeAheadSeconds) {
      ahead = s.edgeAheadSeconds;
    }

    /* The floor is a floor. If the device cannot hold two segments, that is
       worth saying rather than silently targeting something unplayable: the
       caller gets the honest number AND a flag, instead of a number that
       looks fine. */
    var atRisk = false;
    if (ahead < floor) {
      atRisk = true;
      ahead = floor;
    }

    var behind = STEADY_BEHIND;

    /* Behind competes with ahead for the same buffer. When the device cap is
       tight, the programme that is coming matters more than the ten seconds
       already watched. */
    if (s.deviceAheadCap > 0) {
      var spare = s.deviceAheadCap - ahead;
      if (spare < behind) behind = spare > 0 ? spare : 0;
    }

    /* Live: keeping more behind than the DVR window is keeping data the
       server has already forgotten, and on a short window it is most of the
       buffer. */
    if (s.live && s.dvrSeconds > 0 && behind > s.dvrSeconds / 2) {
      behind = Math.floor(s.dvrSeconds / 2);
    }

    return {
      ahead: round(ahead),
      behind: round(behind),
      atRisk: atRisk
    };
  }

  function round(n) { return +(+n).toFixed(3); }

  w.KissBuffer = {
    targets: targets,
    STEADY_AHEAD: STEADY_AHEAD,
    STEADY_BEHIND: STEADY_BEHIND,
    FLOOR_SEGMENTS: FLOOR_SEGMENTS
  };

  if (typeof module !== 'undefined' && module.exports) module.exports = w.KissBuffer;
})(typeof window !== 'undefined' ? window : this);
