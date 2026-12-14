---
name: buffer
description: >
  How deep to hold media ahead of the playhead, and how much to keep behind
  it. Read this before adding an `aheadSeconds` option, before picking a
  buffer depth, before writing an eviction rule, and before letting an
  application choose either. Also read it when a device stalls with a full
  buffer, when memory grows through a programme, when startup is slow, and
  when `./build.sh buffer` fails.
---

# Buffer targets

[contracts/scheduler](../scheduler/SKILL.md) asks *which stream is furthest
from its buffer target*. This decides what that target **is**.

They are separated because they fail differently. A wrong pick buffers the
wrong stream. A wrong target buffers the right stream to the wrong depth —
which on a television means evicting the data it is about to play, and shows
up as **a stall with a full buffer**, the hardest kind to diagnose.

> **Evidence in, two numbers out, nothing remembered between calls.**

That is the pure-function rule from the
[2026-12-14 architecture amendment](../../docs/architecture/README.md), and it
is the whole reason a learning player can be tested at all. The reference
implementation is [`src/web/buffer.js`](../../src/web/buffer.js): segment
duration is a number there, not a `SegmentTemplate`.

## Startup and steady state are different problems

One number does both badly, so there are two.

| | Target | Why |
|---|---|---|
| **Before playback starts** | the floor: **two segments** | every buffered second is a second the viewer spends looking at nothing |
| **Once running** | **30s**, clamped by the constraints below | depth is what rides out a CDN hiccup |

**The floor is two segments, not a constant.** You need the *next* segment
before the current one finishes, so under two is a race with playback that the
network wins only when it feels like it. A 2s-segment stream can start on 4s
of buffer; a 6s-segment stream cannot, and pretending otherwise delays one or
races the other.

## What clamps it, in order

1. **A device cap beats the preference.** It is a fact about the hardware.
2. **Live cannot target past the edge.** There is nothing there to fetch, and
   a target that can never be met leaves that stream permanently "behind", so
   it wins every tie forever and starves the others.
3. **The floor is a floor.** If a device cannot hold two segments, the honest
   answer is the floor *and* `atRisk: true` — a number smaller than the floor
   would look fine and be unplayable.
4. **Behind yields to ahead.** They compete for one buffer; the programme that
   is coming matters more than the seconds already watched.
5. **Live keeps no more behind than half the DVR window.** Beyond that is data
   the server has already forgotten.

**Absent is not unlimited.** An unknown device cap means nobody has measured
that set — the normal state — not permission to buffer without limit.

## Not an application's decision

`aheadSeconds` and `behindSeconds` defaulted to `0`, which meant *no throttle
and no eviction*. Fine for a probe appending twelve segments; a memory failure
on a television for anything longer. An application cannot know the right
value and should not be asked to guess one — see
[contracts/player-api](../player-api/SKILL.md).

Explicit options still win, because the probe sets them deliberately to
reproduce a specific buffer state. That is a diagnostic override, not a
configuration knob to hand a product team.

## Measured in a browser, 2026-12-14

Chrome, the harness, `dash-vod-clear` (4s segments), asked for **60 segments —
240 seconds of media**:

```
appended      14 segments, not 60
holding       31.62s ahead      (target 30s, plus one segment of overshoot)
later         buffered 16.0 -> 68.2s at t=40.95
              27.25s ahead, 24.95s behind, and FLAT
errors        none
```

The old default would have downloaded all 240s and held every second of it.
Eviction is visible in that second reading: the buffer no longer starts at
zero, because everything older than the behind target was dropped. Memory
stops growing with the length of the programme, which is the entire point.

## Enforcement

| Check | Enforces | Command |
|---|---|---|
| 12 fixtures | the table above, case by case | `./build.sh buffer` |
| 4 invariants over 192 combinations | floor, `atRisk` exactness, non-negativity, fitting inside a known cap | same |
| That a client *uses* it | **nothing yet** | — |

The invariants are the part a fixture table cannot state: *never below two
segments*, *`atRisk` set exactly when the cap cannot hold the floor* — a flag
that is sometimes right is worse than no flag — *never negative*, and *ahead
plus behind fits a known cap*.

## What is NOT done

- **`deviceAheadCap` is accepted and never supplied.** The clamp is
  implemented and gated; nothing measures a real set's cap yet. That number is
  exactly the kind of device fact the learning amendment says belongs in a
  persisted profile, and `platforms/reports/` is where the evidence for it
  would come from.
- **`avplayer`, `exoplayer` and `roku` do not use this.** Their frameworks own
  buffering. Whether this contract applies to them at all is unanswered.
- **The steady 30s and behind 15s are judgements, not measurements.** They are
  ordinary industry depths and nothing here has measured a better pair. When
  something does, change the constants and the fixtures together.
