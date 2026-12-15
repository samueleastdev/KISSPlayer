---
name: abr
description: >
  Which rendition to play, and the throughput estimate behind it. Read this
  before adding a bitrate rule, before switching rendition anywhere, before
  changing a half-life or a headroom constant, and before letting ABR climb
  more than one rung. Also read it when quality oscillates, when a player
  climbs into a stall, and when `./build.sh abr` fails.
---

# ABR

[contracts/scheduler](../scheduler/SKILL.md) decides **which stream** to fetch
from. This decides **which rendition** of it. They are separate because one
asks about buffers and answers with a stream, the other asks about throughput
and answers with a quality, and a module doing both would have no single
reason to change.

Two halves, as the proposal's component map has them: an **estimator** and a
**controller**. Both pure — samples in, state out; evidence in, an index out.

## The asymmetry is the whole design

> **Down is immediate and any distance. Up is one rung, and only with buffer
> and headroom.**

- **Down immediately**, because if what is playing costs more than the network
  gives, the buffer is *already* draining. Stepping one rung at a time drains
  it more slowly rather than stopping it.
- **Down ignores the buffer rule entirely.** The buffer gate guards climbing.
  Refusing to drop because the buffer is low is refusing to act on the one
  signal saying you must.
- **Up one rung**, because a two-rung jump bets the next segment is like the
  last one, and losing that bet costs a rebuffer the viewer sees.
- **Up needs headroom** (80%), because the measurement is of the past and the
  segment is in the future.
- **Up needs buffer** (half the target), because climbing during a dip is how
  a player turns a wobble into a stall.

## Two horizons, and why the slow one is 30 seconds

The estimator keeps a **fast** EWMA (2s half-life) and a **slow** one (30s),
both weighted by the *media duration* a sample carried — so a four-second
segment counts for twice a two-second one, and ten small samples do not age
the estimate faster than one large one.

Decisions use **the lower of the two, always**. On a collapse the fast one is
lower and governs; on a windfall the slow one is lower and governs. The
asymmetry is structural rather than a rule anyone has to remember.

**The slow half-life was 8 seconds and the asymmetry did not hold.** Against
four-second segments that is an alpha of 0.29, so a single tenfold windfall
moved the decision by 264% while a tenfold collapse moved it by 68% — the
player was marginally *more* eager to climb than to fall, which is precisely
how an ABR oscillates. **No fixture would have caught it**, because none of
them look at two samples in sequence; the property that a collapse must move
the estimate further than a windfall did.

**A sample with no elapsed time is not a measurement.** A cached segment
resolving in zero milliseconds reports infinite bandwidth and sends the player
straight to the top rung.

## A byte ceiling is a bitrate ceiling

A device holds a number of **bytes**
([device-profile](../device-profile/SKILL.md)); the buffer wants a number of
**seconds** ([buffer](../buffer/SKILL.md)). Together they cap bits per second:

```
maxBps = deviceByteCap * 8 / bufferTarget
```

A rendition above that **cannot be buffered to target however fast the line
is**, so it is not a candidate. 1.5MB over a 30s target is 400kbps — a 9Mbps
connection still gets the bottom rung.

This is the ABR consequence of the byte-versus-seconds correction, and it is
the reason those three modules are worth having separately: each is a
different kind of evidence, and only here do they meet.

## Where switching happens, and where it does not

**At period boundaries only.** A period boundary is already an init-segment
boundary in this loader, so changing rendition there costs nothing extra and
needs no `changeType()` — which the conformance panel probes precisely because
old sets disagree about whether it exists, let alone works.

**Mid-period switching is the valuable version and is not done.** It needs
`changeType` or a fresh init segment append mid-flight, on hardware nobody has
measured. Recorded rather than attempted blind.

## Measured in a browser, 2026-12-15

Chrome, `dash-vod-multiperiod-ads` (three periods, a 3-rung ladder each):

```
abr: video 927kbps -> 1866kbps [rung 0->1 of 3, measured 588197kbps, buffer 31.6/30s]
```

Every input that produced the decision is in the line, so it can be checked
against the rules above from a log read off a television. Note what it shows:
**588 Mbps measured, and it still climbed exactly one rung.** On a fast line
the estimate is the *pipe*, not sustainable bandwidth, so the only thing
restraining the ladder is the one-rung rule — which is the conservatism doing
its job rather than a bug.

The ladder itself was the first thing that had to change: the loader
previously discarded every rendition but the cheapest the moment it found it,
which made it a probe rather than a player. There was nothing to switch to.

## Enforcement

| Check | Enforces | Command |
|---|---|---|
| 13 fixtures | the rules above, case by case | `./build.sh abr` |
| 7 properties | never climbs more than one rung or while starving, never above throughput, monotonic in bandwidth, always a real index, and a collapse moves the estimate further than a windfall | same |

The properties are swept over every combination of throughput, buffer depth
and current rendition that matters. They exist because the expensive ABR
mistakes are invisible in any single decision.

## What is NOT done

- **Mid-period switching**, as above.
- **Audio never switches in practice.** The policy is track-agnostic, but the
  loader hands it one audio rendition per period on the streams tested.
- **No startup rendition from the device profile.** `startupIndex` is
  accepted and nothing supplies it, so every session still begins at the
  bottom rung. Wiring it is what the learning amendment means by "most
  zap-time misery is three upshifts in the first eight seconds".
- **Resolution and codec are ignored.** The ladder is ordered by bitrate
  alone; a 1080p rung at the same bitrate as a 720p one is indistinguishable
  here.
- **`avplayer`, `exoplayer` and `roku` do not use this.** Their frameworks
  own rendition selection entirely.
