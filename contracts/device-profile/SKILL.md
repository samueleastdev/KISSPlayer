---
name: device-profile
description: >
  What a device has already taught us, kept between sessions. Read this before
  adding a hardcoded device quirk, before writing a buffer cap into a preset,
  before storing anything learned about a set, and before letting a success
  override a failure. Also read it when a television runs out of memory, when
  a device-specific number appears in a constant, and when
  `./build.sh profile` fails.
---

# The device profile

The [2026-12-14 architecture amendment](../../docs/architecture/README.md)
splits learning by how fast the evidence changes, and argues that the slowest
tier is the most valuable:

> The highest-value intelligence here is probably not ABR at all. It is not
> making the same mistake twice on the same television.

This is that tier. **Device facts: true once per firmware, learned from what
the set actually did, and remembered.**

## The number that already existed

The harness's conformance panel appends until the set throws
`QuotaExceededError` and reports the depth it died at. Its own wording:

> "This is the real cap: set buffer.targetSeconds well below it, and it is the
> number the lowMemoryTv preset should be built from."

It was printed for a human to read and thrown away every time. Nothing
consumed it, and no preset was ever built from it. **That is the loop this
closes** — and it is why risk 1 in the proposal ("devices misreport
`isTypeSupported`", buffer behaviour undocumented and inconsistent) is better
answered by a learned profile than by a hand-maintained quirks table that
goes stale between releases.

## A ceiling is BYTES, and this is the correction that matters most

The panel's own note said to re-run at a higher bitrate to find the real cap.
It was right, and the reason is worse than it sounds.

**A television's buffer limit is a memory limit.** The capacity test runs
against a 200kbps fixture, so sixty seconds there is about 1.5MB — roughly
**two seconds** of a 6Mbps programme. Carrying that `60` forward as a
seconds-cap would not be slightly optimistic, it would be **thirty times wrong
in the direction that breaks televisions**.

Measured on desktop Chrome, 2026-12-14, the capacity test held **13.87 MB**.
Read as a failure, that same byte figure is:

| Stream | Cap |
|---|---|
| 200kbps (what it was measured on) | **332.9s** |
| 6Mbps (a real programme) | **11.1s** |

So the ceiling is stored in bytes, and
[`facts()`](../../src/web/profile.js) takes the bitrate of the stream about to
play. Seconds survive only as a fallback for evidence that arrived without a
byte count, and they report `confidence: 'measured-seconds'` rather than
`'measured'` — because a caller that cannot tell the two apart will eventually
trust a 200kbps figure on a 6Mbps stream, which is the exact mistake this
paragraph exists to prevent.

The player reports its own quota failures with the bitrate they happened at,
summed across tracks: the buffer holds all of them, so the ceiling is reached
by their combined weight rather than by video alone.

## Pure, like every other policy here

[`src/web/profile.js`](../../src/web/profile.js) is a fold: a profile and one
observation in, a new profile out. **No storage, no clock, no globals.**

Storage is genuinely per-platform — `localStorage` here, a registry section on
Roku, `UserDefaults` on Apple — so the host holds the profile and hands it
back. That is the one thing
[contracts/player-api](../player-api/SKILL.md) permits an application to be
asked for, because where a device keeps files is not something a player can
derive. The web side of it is
[`platforms/harness/device-store.js`](../../platforms/harness/device-store.js),
which is deliberately tiny and deliberately forgiving: a profile that cannot
be read is the same as a device nobody has tested, and that is a supported
state rather than an error.

## The asymmetry, which is the whole contract

> **A failure is hard evidence and only ever lowers the cap. A success is soft
> evidence and may never raise one.**

- **A quota failure lowers it, permanently.** The smallest failure ever seen
  wins. That the set once managed more proves nothing: the earlier run may
  have been a quieter scene at a lower bitrate, and the same second count is
  more bytes later.
- **A success raises nothing.** *"It did not break this time"* is the weakest
  claim in streaming. Holding 40s without complaint is **not** a cap, and
  inventing one from it is exactly the overconfidence the amendment warns
  about.
- **A failure below a believed success invalidates the belief.** Otherwise a
  stale success argues with a fresh failure, and the failure is the one that
  matters.
- **We sit well below the cliff** — 60% of it. The depth at which append threw
  is the depth at which the set was *already* in trouble. Sitting at the cliff
  is the same as falling off it.
- **Unknown is not unlimited.** A device nobody has tested reports a cap of
  `0`, which [contracts/buffer](../buffer/SKILL.md) reads as *not measured*
  and answers with its own preference.
- **A firmware update invalidates everything.** Vendors change buffer
  behaviour in point releases, so the version is part of the key rather than a
  field inside the profile. A profile for another device, or an older schema,
  is discarded rather than merged — merging two devices' caps produces a
  number that describes neither.

## Measured in a browser, 2026-12-14

Chrome, the harness, `dash-vod-clear` (4s segments), a profile carrying a 25s
quota failure, stored in `localStorage` and read back on the next run:

| Profile state | Target | Buffered ahead |
|---|---|---|
| no lesson | 30s | 31.6s |
| **learned 25s cliff** | **15s** | **11.6s** |

Same stream, same code, and the only difference is what the device had already
taught us. That is the loop running end to end: measured, persisted, reloaded,
and changing playback.

### It also found a bug that had nothing to do with learning

The first attempt buffered **63.5s against a 15s target**. The cap was
computed, correct, and ignored — because the throttle read:

```js
if (!ahead || !playbackStarted() || bufferedAhead() <= ahead) { next(); return; }
```

`!playbackStarted()` let the entire startup burst through unthrottled, so the
startup target `contracts/buffer` computes was never enforced during the one
window where a television is most likely to run out of memory. Removed. If
playback never starts the buffer now settles at the floor and stays there,
which is correct rather than a deadlock: nobody wants four minutes buffered
for a video that is not playing.

**A learned number is worth nothing until something acts on it**, and only a
real run shows whether anything does.

## Enforcement

| Check | Enforces | Command |
|---|---|---|
| 16 fixtures | the asymmetry, the byte/seconds distinction, keying, schema rejection | `./build.sh profile` |
| 6 invariants over 49 observation pairs | purity, monotonicity both ways, commutativity, cap below the cliff, **bytes re-scale with bitrate while seconds do not** | same |
| That a client stores or uses one | **nothing yet** | — |

Commutativity matters more than it looks: two sets with the same history must
agree whichever run happened first, or the same television reports different
caps depending on the order somebody tested it in.

## What is NOT done

- ~~**The capacity test does not push hard enough to fail a desktop.**~~
  Fixed 2026-12-15 by escalating. **"No limit found" is not an answer — it is
  the test being too small to find one.** The light 200kbps pass still runs
  first, because a constrained television refuses there and never needs
  asking louder; if it does *not* refuse, the same question is asked again
  with a 1080p 8Mbps fixture at seventeen times the bytes per append. It
  costs one extra download, since the test appends the same segment
  repeatedly with a moving `timestampOffset`.

  Measured on Chrome:

  ```
  light (200kbps)   600s / 13.5 MB    no quota error - teaches nothing
  heavy (8Mbps)     392s / 151 MB     QuotaExceededError  <- a real cap
  ```

  The asymmetry fired on the way through: the 392s failure invalidated the
  believed 600s success, exactly as the rules above say it must.

  That one number then drives everything:

  | Stream | Learned cap | Buffer target |
  |---|---|---|
  | 1 Mbps | 742s | 30s, no clamp |
  | 6 Mbps | 124s | 30s, no clamp |
  | 25 Mbps | **29.7s** | **29.7s**, behind drops to 0 |
  | 80 Mbps | **9.3s** | **9.3s** |

  And [abr](../abr/SKILL.md) refuses a 60 Mbps rung even on a 500 Mbps line,
  because 60 Mbps for 30 seconds does not fit in 147 MB. Three contracts,
  one measurement, no guesses.
- **`avplayer`, `exoplayer` and `roku` have no profile.** Their frameworks own
  buffering, so the facts worth learning there are different ones - and
  nobody has asked which.
- **Only three observations exist**: quota, held, first frame. Codec lies,
  `changeType` support and startup-rendition history are all device facts the
  amendment describes and none of them are collected.
- **`platforms/reports/` is not a source.** The committed device reports are a
  far richer corpus than anything learned at runtime, and the profile cannot
  read them.
