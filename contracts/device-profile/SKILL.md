---
name: device-profile
description: >
  What a device has already taught us, kept between sessions - and the list of
  exactly what that is. Read this before adding a hardcoded device quirk,
  before writing a buffer cap into a preset, before storing anything learned
  about a set, before adding an observation kind, and before letting a success
  override a failure. Also read it when a television runs out of memory, when
  a television drops frames, when a device-specific number appears in a
  constant, when asking which ABR a device should get, and when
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

## The list

Six observations go in. Nine facts come out. This is the whole of what the
player learns from a television, and nothing else about a device is
remembered anywhere.

| Observation | Carries | Teaches | Asymmetry |
|---|---|---|---|
| `quota` | bytes or seconds, + the bitrate it happened at | `quotaBytes`, `quotaSeconds` | **hard** — only ever lowers |
| `held` | bytes or seconds, + bitrate | `heldBytes`, `heldSeconds` | **soft** — only ever raises, never past a failure |
| `decode` | droppedFrames, totalFrames, bitrate, height | `dropBitrateBps`, `dropHeight`, `cleanBitrateBps`, `cleanHeight` | **hard** on a drop, **soft** on clean playback |
| `stall` | — | `stalls` | counted, never decremented |
| `throughput` | bps sustained over a session | `sustainedBps` (a ring of 5) | the lowest of the ring wins |
| `firstFrame` | ms to first picture | `firstFrameMs` | the best ever seen |

`facts(profile, platform, { bitrateBps })` turns them into the numbers a
player uses:

| Fact | Unit | Read by |
|---|---|---|
| `deviceAheadCap` | seconds, scaled to this stream's bitrate | [contracts/buffer](../buffer/SKILL.md) |
| `confidence` | `measured` / `measured-seconds` / `held` / `none` | callers deciding how much to trust the cap |
| `decodeDropBitrateBps` | bps | [contracts/abr](../abr/SKILL.md), as a restriction |
| `decodeDropHeight` | px | contracts/abr, as a restriction |
| `decodeCleanBitrateBps` | bps | the same, for context |
| `decodeConfidence` | `measured` / `clean-so-far` / `none` | **separate from `confidence`, on purpose** |
| `stalls` | count | contracts/abr, choosing a strategy |
| `startupBps` | bps | contracts/abr, choosing where to begin |
| `sessions` | count | how much the startup figure is worth |

**`confidence` describes the memory cliff and nothing else.** A set can have a
measured cliff and no decode evidence, or the reverse: they are different
hardware failing in different ways, and one word covering both would
eventually be read as covering both.

## An observation that does not meet its bar is DISCARDED, not recorded weakly

Every kind has a bar. No bytes and no seconds, no frames, no milliseconds — the
observation is thrown away, and the call still counts as an observation so a
caller can see that something was offered and rejected.

**There is no soft version of a ceiling that can never be raised again.** Two
dropped frames out of ten is 20% and means nothing: a period boundary, a seek,
a tab losing focus. A decode observation needs **120 decoded frames** before
it is a fact about a decoder rather than about a moment, because recording a
transient as a permanent ceiling would retire a rendition this television can
play perfectly well — and nothing would ever un-learn it, since a success may
never raise a cap.

That floor also handles a measured lie. **Tizen 3.0 returns 0 from
`totalVideoFrames` for ever** (measured 2026-11-28), so a frame count of zero
means *"this set does not report"* far more often than it means *"nothing
decoded"*, on exactly the televisions this was written for.

## What the decoder teaches, which no bandwidth measurement contains

> **Segments can arrive on time and the frames be lost anyway.**

Then the bottleneck is the decoder, not the line, and the only way to know is
to have watched it happen. A 2016 set pulling 20Mbps down the wire can fail to
decode 1080p50; the download was fine. **A throughput-only ABR responds to
that by doing nothing at all, forever.**

So a drop above 10% of decoded frames is recorded against this device and
firmware, and [contracts/abr](../abr/SKILL.md) excludes that rendition **and
everything above it** in every later session. The same asymmetry as the quota
governs it: a drop only ever lowers the ceiling, clean playback may never
raise one past a known drop, and a drop below a believed-clean rendition
invalidates that belief.

The 10% figure appears in two files — here and in the ABR's decoder rule — and
`./build.sh abr` **compares them directly** rather than trusting them to
agree. A profile recording a ceiling the ABR never acts on, or an ABR reacting
to something the device never remembers, is a split brain nothing in a log
would reveal.

## One field in here is not a device fact, and it says so

`throughput` records what the **line** sustained. A network changes between
sessions and a television does not, so by the amendment's own tiering it
belongs in the fastest tier rather than this one.

It is kept here anyway, because **startup is the one decision with nothing
else to learn from**: the first segment is chosen before any sample exists,
and a player that always begins at the bottom rung spends the first seconds of
every programme climbing. It is folded pessimistically — a ring of five
sessions, and the *lowest* of them wins — precisely because it is the field
most likely to be wrong.

A ring and not a mean, because **a mean cannot forget a network the viewer has
moved off**. And the lowest rather than the latest, because the two errors are
not the same size: an optimistic startup rendition costs a stall in the first
seconds of a programme, which is the most visible stall there is, while a
pessimistic one costs a single upshift that nobody sees.

Said out loud rather than hidden, because a reader who assumed everything in
this file was firmware-stable would eventually trust a hotel wifi measurement
on a home connection.

## Where the observations come from, per stack

The six kinds above are the shared vocabulary. **How a client fills them in is
per-framework and cannot be shared, because the APIs disagree** — so the
mechanisms differ and the rules must not.

| | Source | Denominator | Who attributes the drop |
|---|---|---|---|
| `mse` | `getVideoPlaybackQuality()` deltas | **reported** — `totalVideoFrames` | the client, by resetting at each switch |
| `avplayer` | `AVPlayerItemAccessLog`, per event | **derived**: `durationWatched × nominalFrameRate` | **the framework** — `indicatedBitrate` is on the event |
| `exoplayer` | `AnalyticsListener`, per rendition span | **derived**: `elapsedMs × Format.frameRate` | **the client** — see below |
| `roku` | `streamInfo.measuredBitrate` + the playback state | — | **nothing to attribute** |

**The third column is the one that bites.** `onDroppedVideoFrames(EventTime,
count, elapsedMs)` says how many frames were lost and over how long, and
**not which rendition lost them** — verified against media3-exoplayer 1.11.0,
2026-12-28. AVFoundation attributes it for you; Media3 makes the client hold
the `Format` that `onVideoInputFormatChanged` last reported and close the span
when it changes.

So **on that stack the attribution is only as good as the listener**. A span
left open across a format change credits one rendition's drops to another —
which is exactly the mistake a sum makes, arrived at by a different route, and
the reason the span is opened and closed in one place.

Media3 does know more about the rendition once attributed: `Format` carries
`frameRate`, `height` and `bitrate`, so a span names its own frame rate rather
than borrowing the session's. The shared `Event` shape carries **per-event
overrides** for exactly that, defaulting to the session-level figures the
Apple stack has to use — which is how **ten fixtures hold both translations**
even though the two frameworks know different amounts about the same thing.

Two rules hold on every stack regardless:

> **One observation per rendition, never a sum across renditions.**

On the web that means resetting the baseline at every switch. On Apple it means
reading the access log event by event rather than reducing it — and
`StreamProbe.swift` was reducing it, which is the right number for the probe
report and destroys the attribution a ceiling needs. *Each access-log event
names its own rendition through `indicatedBitrate`*, verified in the tvOS SDK
header 2026-12-28.

> **A denominator is measured or derived, never guessed.**

Apple's access log has no decoded-frame count, so the denominator comes from a
measured duration and a declared frame rate. **Where the frame rate is unknown,
no decode observation is produced at all** — the same rule that forbids
deriving bytes from a default bitrate, and for the same reason: a guessed ratio
becomes a ceiling nothing can ever raise again.

## The loop this closes: a device picks its own algorithm

```
the set drops frames  ->  learn('decode')  ->  facts().decodeDropBitrateBps
                      ->  KissAbr.pick()   ->  the hybrid strategy
                      ->  that rendition is never offered again
```

**The rule is whether the device has taught us anything, not whether it is
fast.** A television nobody has measured gets the policy that assumes least,
because every extra signal a richer policy reads is absent or zero on a set
with no profile — and a rule reading a zero it cannot tell from *unknown* is
worse than no rule. [contracts/abr](../abr/SKILL.md) has the table.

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
| 24 fixtures | the asymmetry, the byte/seconds distinction, keying, schema rejection, **the decode ceiling, the frame floor, the stall count and the throughput ring** | `./build.sh profile` |
| 8 invariants over 49 observation pairs | purity, monotonicity both ways, commutativity, cap below the cliff, **bytes re-scale with bitrate while seconds do not**, **a decode ceiling only ever falls and clean playback never raises it**, **every one of the six kinds leaves its input untouched** | same |
| **The same 24 fixtures against the Swift port** | that `avplayer` folds evidence identically | same |
| **10 translation fixtures** | how a framework's report becomes observations: per rendition, never summed, no guessed denominator | same |
| **The same 30 fixtures against the BrightScript port** | that `roku` folds evidence identically | same |
| **The same 24 fixtures against the Java port** | that `exoplayer` folds evidence identically | same |
| That the ABR agrees on the drop threshold | the 10% figure in both files, compared directly | `./build.sh abr` |
| That a client stores or uses one | the `mse` client does: `abr.strategy` and `abr.decodeCeiling` in [client-parity](../client-parity/SKILL.md) | `./build.sh parity` |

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
- ~~**`avplayer`, `exoplayer` and `roku` have no profile.**~~ Two of the three
  now have the fold, as of 2026-12-28:
  [`DeviceProfile.swift`](../../src/apple/KissPlayerKit/DeviceProfile.swift)
  and [`DeviceProfile.java`](../../src/exoplayer/com/kissplayer/player/DeviceProfile.java),
  both **held to the 24 fixtures in this directory** and both compiled into
  their real clients rather than only into a gate. What makes that possible is
  that this module is a pure fold with no clock, no storage and no protocol
  knowledge - the same property that let `TimeBaseCases.java` hold the Java
  time base to one definition of correct.

  **All four stacks now have the fold, and three of four feed and store one.** As of
  2026-12-28 the Apple client translates its access log into observations
  ([`DeviceProfileObserver.swift`](../../src/apple/KissPlayerKit/DeviceProfileObserver.swift),
  8 fixtures) and persists the result to `UserDefaults`
  ([`DeviceProfileStore.swift`](../../platforms/apple/Shared/DeviceProfileStore.swift)).
  The Java port is still a checked definition with nothing feeding it. See
  [`docs/architecture/portable-learning.md`](../../docs/architecture/portable-learning.md)
  phase 2.
- **Nothing APPLIES what Apple learns.** The ceiling is learned, stored and
  logged; it is not handed to `preferredPeakBitRate`, so a set that drops
  frames is remembered and then asked the same question again next time. That
  is phase 3, and it is the half that makes the loop worth anything -
  **a learned number is worth nothing until something acts on it**, which this
  file has said since the buffer cap taught it.
- ~~**The Roku port is deliberately absent.**~~ It landed 2026-12-28, with its
  gate. The blocker was that there was no way to check a BrightScript port and
  a hand port nobody checks is the one thing contracts exist to prevent; the
  answer was an **off-Roku interpreter**, which is the same kind of external
  tool this gate already relies on for `swiftc` and `javac`. `./build.sh
  profile` runs it where one is present and says the port is unchecked where
  it is not.

  **The interpreter earned its place immediately.** It found that `Cdbl()`
  truncated — `KissProfileNum(1.2)` returned `1` — and because the runner
  compares both sides through that helper, **every fixture with a fractional
  expectation was passing vacuously**. The suite was green and was checking
  nothing about the one branch that produces a non-integer: the byte ceiling
  scaled to a stream's bitrate, which is the whole point of the module. It
  surfaced only because the runner printed `cap 1s` where the other three
  print `cap 1.2s`. **A gate whose output disagrees with its siblings is worth
  chasing even when it says ok.**
- **Roku learns throughput and stalls and cannot learn a decode ceiling.** Not
  deferred — absent. `streamInfo` fires once per title with `measuredBitrate`
  and `streamBitrate` and names no rendition, so there is no evidence to build
  one from. The Event shape is shared anyway with the decode fields left at
  zero, and **the fold discards the decode observation for want of a
  denominator** — the same rule that discards one on Apple when the frame rate
  is unknown, so the omission is enforced by a shared rule rather than by one
  file remembering to leave something out.
- **Apple already collects the evidence and throws it away.** `StreamProbe.swift`
  sums dropped frames, stalls and observed bitrate for the probe report and
  discards all three - the identical loop this file closed for the memory
  cliff, one stack over.
- ~~**Only three observations exist.**~~ Six now: `decode`, `stall` and
  `throughput` were added 2026-12-28, which is what let
  [contracts/abr](../abr/SKILL.md) choose a policy per device instead of
  shipping one. **Codec lies and `changeType` support are still not
  collected**, and both are device facts the amendment describes — the
  conformance panel already asks both questions and still throws the answers
  away, which is the same loop this file closed for the memory cliff.
- **The decode ceiling has not been learned on a television.** It is learned
  end to end in Chrome, and the fixtures cover the asymmetry, but the thing it
  exists for is a 2016 set failing to decode 1080p50 and no dated report in
  [`platforms/reports/`](../../platforms/reports/) contains one. Built and
  measured in a browser; **not verified on the hardware it was written for**.
- **A desktop usually learns nothing about its decoder, correctly.** Measured
  2026-12-28: with the stream warm in cache, fewer than 120 frames decode
  between period boundaries, so the observation is discarded by the frame
  floor above. The measurement needs real playback time, which is what a
  television gives it.
- **`platforms/reports/` is not a source.** The committed device reports are a
  far richer corpus than anything learned at runtime, and the profile cannot
  read them.
