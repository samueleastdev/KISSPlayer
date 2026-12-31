---
name: abr
description: >
  Which rendition to play, the throughput estimate behind it, and WHICH
  POLICY answers. Read this before adding a bitrate rule, before switching
  rendition anywhere, before changing a half-life or a headroom constant,
  before writing a new strategy, before letting ABR climb more than one rung,
  and before making any decision a log cannot explain. Also read it when
  quality oscillates, when a player climbs into a stall, when a device never
  picks 1080p and nothing says why, and when `./build.sh abr` fails.
---

# ABR

[contracts/scheduler](../scheduler/SKILL.md) decides **which stream** to fetch
from. This decides **which rendition** of it. They are separate because one
asks about buffers and answers with a stream, the other asks about throughput
and answers with a quality, and a module doing both would have no single
reason to change.

**Four parts, and the split is the contract.**

| Part | Lives in | Answers |
|---|---|---|
| Estimator | [`src/web/abr.js`](../../src/web/abr.js) | How fast is the line, on two horizons |
| Restrictions | same | Which renditions are *candidates at all* |
| Strategies | same, plus [`abr-hybrid.js`](../../src/web/abr-hybrid.js) | Which candidate to play, and **why** |
| Selection | `pick()` in `abr.js` | Which strategy **this device** should get |

All of it pure — samples in, state out; evidence in, an index and a reason
out. No clock, no storage, no memory. The registry is the one piece of
mutable state and it is *configuration*: which strategy is selected and which
restrictions are on. Nothing about a stream or a network is remembered there.

## A strategy is replaceable. A restriction is not.

> **A restriction says a rendition CANNOT be played. A strategy says which of
> the playable ones to choose.**

That asymmetry is why the candidate list handed to a strategy is already
filtered. Letting a strategy see the unplayable renditions would mean every
strategy anybody writes has to re-derive the device rules correctly, and the
first one that does not produces a black screen that looks like a player bug.
It is also what
[docs/architecture/configuration.md](../../docs/architecture/configuration.md#custom-abr)'s
`AbrStrategy` already said: *"`candidates` is pre-filtered, so a custom
strategy cannot accidentally pick an unplayable representation."*

A strategy is **one function**. No class to extend and no base to inherit,
which is what makes it genuinely replaceable — and what makes a third-party
one as testable as the built-in, because the whole case table and every
property below is swept over **everything in the registry**:

```js
KissAbr.register('mine', function (ctx) {
  // ctx.rungs      candidates, ascending by bitrate, already filtered
  // ctx.current    rank into ctx.rungs, or -1
  // ctx.throughputBps, fastBps, slowBps
  // ctx.bufferedAhead, bufferTarget, segmentSeconds
  // ctx.droppedRatio, sinceSwitchSeconds, latencySeconds, targetLatencySeconds
  // ctx.atSplice, startupRank
  return { rung: 0, reason: 'because' };
});
KissAbr.use('mine');              // or pass a function straight to use()
```

**An unknown strategy name is refused, not quietly defaulted.** A typo that
silently reinstates the default is a configuration bug nobody can see.

## Every decision explains itself

`decide()` returns the index, **the rung it came from and the rung it went
to**, the strategy that answered, **the reason**, the candidate list and every
rejected rendition with the restriction that rejected it. `choose()` still
returns the index alone, for callers that only want that.

**`fromRung` exists because a caller logging `rung 0->1` from its own array
index is logging the manifest's order, not the ladder's.** Those differ
whenever a manifest lists renditions high-to-low, and the loader did exactly
that — along with stepping *up* a position instead of down a rung after a
failed segment, on such a ladder. Both found by giving the rung and the index
different names, rather than by a test.

The reason is not decoration. A rendition change read off a television is the
only form most of these decisions will ever be seen in, and
*"a candidate dropped in silence is the hardest ABR bug there is"* — the
player simply never picks 1080p and nothing anywhere says why. A strategy
that returns no reason **fails the property sweep**.

## The asymmetry is still the whole design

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

These hold for **every** strategy, which is what the property sweep is for.
A policy that broke one of them would not be a different trade-off, it would
be a bug with a name.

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

Shaka's `SimpleAbrManager` runs the same two-EWMA shape with half-lives of 2s
and 5s. Five seconds is a third of the horizon here, and a reasonable choice
for a desktop browser; it is the wrong one for a 2016 television, where the
cost of a switch is measured in dropped frames rather than in a repaint. **The
number here was not copied from anywhere — it was fixed by the asymmetry
property.**

## The four restrictions, each switchable by name

```js
KissAbr.restrict('resolution', false);   // off
KissAbr.restrictions();                  // [{name, why, on}, ...]
```

| Restriction | Excludes a rendition when | Source |
|---|---|---|
| `deviceBytes` | it cannot be buffered to target in the memory this set has | learned, [device-profile](../device-profile/SKILL.md) |
| `bitrateRange` | it is outside a configured floor or ceiling | configured |
| `resolution` | it is taller or wider than configured | configured |
| `decode` | **this set has already dropped frames at it** | learned, device-profile |

**A byte ceiling is a bitrate ceiling.** A device holds a number of **bytes**;
the buffer wants a number of **seconds**. Together they cap bits per second:

```
maxBps = deviceByteCap * 8 / bufferTarget
```

A rendition above that **cannot be buffered to target however fast the line
is**, so it is not a candidate. 1.5MB over a 30s target is 400kbps — a 9Mbps
connection still gets the bottom rung. This is the ABR consequence of the
byte-versus-seconds correction, and the reason those three modules are worth
having separately: each is a different kind of evidence, and only here do they
meet.

**The decode restriction excludes at or above, not above.** The rendition that
dropped frames is itself the one that failed, so it goes with the more
expensive ones rather than surviving as the ceiling. Hence the fields are
named for the drop (`decodeDropBitrateBps`, `decodeDropHeight`) rather than
for a cap, and there is no safety factor fudging the boundary.

**Unknown is not a violation.** A rendition with no declared height is not
excluded by a resolution cap: a manifest that omits it is ordinary, and
reading the omission as zero would exclude the whole ladder.

**Never empty while the ladder is not.** If every rung is excluded the
cheapest survives anyway, flagged `forced`. A player with nothing to play is
worse than a player playing something it was told not to, and a set whose
profile excludes its own bottom rung has a profile problem — showing a picture
while saying so is the only useful behaviour.

## The two strategies

### `conservative` — the default, and the one measured on televisions

Throughput, the buffer gate, the one-rung rule. The Shaka shape, and right
about the common case. It reads two signals and ignores every other one
deliberately: it is the policy for a device nobody has measured.

### `hybrid` — four signals the first one is blind to

Loading `abr-hybrid.js` is how it is switched on. It registers itself and
changes nothing until something selects it. **A build that does not ship the
file is smaller by exactly that much and behaves exactly as it did before**,
which is the point of a registry on a television.

1. **The decoder.** Segments can arrive on time and still not play. A 2016 set
   pulling 20Mbps down the wire can fail to decode 1080p50, and no bandwidth
   estimator will ever discover it — the download was fine, the frames were
   lost afterwards. *A throughput-only ABR responds to dropped frames by doing
   nothing at all, forever.* Above 10% dropped, with the network healthy, it
   steps down **one rung** — the problem is specific to the rendition being
   played and the one below may decode perfectly. Below 10% but above zero it
   forbids a climb without forcing a drop: between visibly broken and
   perfectly clean there is a band where a set is coping and should not be
   asked to do more.
2. **What the buffer can afford, against a segment larger than advertised.**
   A climb must survive a segment `PEAK_FACTOR` (**1.7×, measured**) the
   advertised size out of the buffer *above the two-segment floor*
   [contracts/buffer](../buffer/SKILL.md) insists on. See below — the factor
   was an assumption and is not one any more.
3. **How recently it switched.** The one-rung rule bounds how *far* an
   oscillation travels and says nothing about how *often*. 3 seconds, from the
   proposal; Shaka's is 8. The difference is that the one-rung rule is already
   doing the distance half of the job here.
4. **Where the playhead is.** Behind the live edge by more than 1.5× the
   target, a climb is how a player *stays* behind it. At an advert splice, the
   measurement a climb would stand on was taken from a different encode.

### The invariant that makes switching safe

> **Every rule the hybrid adds can only hold a climb back or force a drop.
> None of them authorises a climb the conservative strategy would refuse.**

So on identical evidence the hybrid never picks a higher rendition than the
conservative one. **Swept as a property over 15,120 states, not asserted in
prose.** That is what makes choosing an algorithm per device safe rather than
a gamble on whichever was tested more: the richer policy is strictly more
cautious, and a device given it cannot be made worse off.

It is also why **there is no buffer-based upswitch**, which a reader who knows
BOLA or BBA will notice at once. A rule that climbs because the buffer is deep
would break the invariant, and on a set whose memory cliff is the reason it
got this strategy, *"the buffer is deep"* is the last signal that should be
encouraging anything. A deliberate omission, not an oversight.

## Which strategy a device gets

```js
KissAbr.pick(KissProfile.facts(profile, platform, { bitrateBps }))
// -> { strategy: 'hybrid', reason: 'this set has dropped frames before...' }
```

**The rule is whether the device has taught us anything, not whether it is
fast.**

| What the profile knows | Strategy | Why |
|---|---|---|
| nothing | `conservative` | Every extra signal the richer policy reads is absent or zero on a set with no profile, and a rule reading a zero it cannot tell from *unknown* is worse than no rule |
| a decode drop | `hybrid` | The decoder signal has something to say |
| a stall | `hybrid` | Buffer occupancy is worth weighing as well as throughput |
| a measured memory cliff | `hybrid` | The restrictions have a real ceiling to apply |
| — and `abr-hybrid.js` is not loaded | `conservative` | Said out loud rather than failing |

**The choice is re-derived at every decision**, not captured once per load. A
set that proves a memory cliff halfway through a programme is given the more
cautious policy for the rest of it rather than at the start of the next one,
and the change is logged — a player quietly swapping algorithms is the least
debuggable thing it could do.

`opts.abrStrategy` overrides it. A host that has decided is not second-guessed.

## Startup: where a session begins

A named `startupIndex` wins outright. Otherwise a learned `startupBps` from
the device profile is turned into a rung *here*, because converting bits per
second into a rung needs the ladder and the profile has never seen one.

It must be **identical for every strategy** — a startup rendition is a device
fact, not a policy preference, and two strategies disagreeing about it would
make the "never above conservative" property meaningless at the one moment a
viewer is actually waiting.

## Where switching happens, and where it does not

**At period boundaries, and mid-period where the evidence allows.** A period
boundary is already an init-segment boundary, so changing rendition there
costs nothing extra and needs no `changeType()`.

**Mid-period switching landed 2026-12-31**, measured first:
[`docs/measurements/2026-12-31-mid-period-switching.md`](../../docs/measurements/2026-12-31-mid-period-switching.md).
Appending the new rendition's **init segment** mid-`SourceBuffer` is
sufficient and needs no `changeType` — 471 frames across a splice, zero
dropped, resolution switching cleanly, including across an H.264 level change.

> **The init segment is not optional, and append-time success proves
> nothing.**

Skip it and Chrome *accepts* the new rendition's media: `appendBuffer`
resolves, no error fires, the buffered range extends. Then the decoder dies at
the first frame past the splice — `PIPELINE_ERROR_DECODE`, VideoToolbox
−12909, frozen at exactly the splice point. A fragmented-MP4 media segment
carries no SPS/PPS of its own. **This is the third time this repository has
learned that append-time success is not evidence of anything**, after a
decoder running ahead of the clock and a `readyState` of `HAVE_ENOUGH_DATA`
over an unreachable hole.

### Two gates, and both are the evidence rather than caution

**The codec strings must match.** Where they differ the switch is a codec
change, which per spec needs `changeType` — and `changeType` is **measured
absent** on webOS Chrome 53 and Tizen 3.0, the two sets that need a working
ABR most. Chrome tolerated a level change without it; that is one browser on a
desktop and is not evidence about a television. A differing-codec switch stays
at the period boundary, where it already works everywhere.

**The template must be interchangeable** — same `startNumber`, `timescale`,
`duration` and timeline length, because `c.segs` is expanded once per
representation and the segment index has to keep meaning the same thing.

> That gate compared the template *strings* first and was wrong. The
> reasoning — that a media template differs per rendition only through
> `$RepresentationID$` or `$Bandwidth$`, which `subst()` resolves — ignores
> that a packager may write the rendition into the path literally. **The
> repository's own advert test stream does exactly that**
> (`BBB_720_1M_video_$Number$.mp4` … `_2M_` … `_4M_`), with identical
> numbering. Every switch on that ladder was deferred for a difference that
> cannot affect a segment index, so the feature shipped and never fired.
> Found by running it. **A gate that never opens is worse than an absent
> feature, because it reads as implemented.**

### One switch per segment, at worst

A switch ends by re-entering the loader's tick, which asks the scheduler
again, which may name the same track again — and the only thing that changed
is the rung. So ABR, asked a second time on identical evidence, climbs again.
**Measured: 980 → 1950 → 3893 kbps at one segment index, two init appends and
two rungs with no media segment in between.**

The hysteresis does not save this, and that is not a defect in the hysteresis:
`SWITCH_INTERVAL` lives in the hybrid strategy and **the conservative one
deliberately has no clock**. So the floor belongs in the loader, where it is a
fact about having spent an init append rather than a policy preference. The
one-rung rule bounds how far a climb travels; this bounds how often, for a
strategy that cannot.

### What it enables beyond quality

[contracts/resilience](../resilience/SKILL.md) asks for a `downshift` when
retries are spent, and until now that could not take effect until the next
period boundary — **which on a single-period stream never came**. The penalty
is now spent where it is set.

## Measured in a browser, 2026-12-28

Chrome on macOS, `dash-vod-multiperiod-ads` (three periods, a 3-rung ladder
each: 980 / 1950 / 3893 kbps), profile persisted and reloaded between runs.

**The conservative strategy, three decisions:**

```
abr: using the conservative strategy - nothing learned about this device yet
abr: video 980kbps -> 1950kbps [rung 0->1 of 3, measured 603017kbps,
     buffer 27.5/30s, dropped 0%] conservative: up one rung to 1950kbps on a
     measured 603017kbps with 27.5s buffered
```

| At | current | measured | buffer | splice | → | reason |
|---|---|---|---|---|---|---|
| start | 0 | nothing | 0s | — | 0 | nothing measured yet, starting at the bottom rung |
| period 2 | 0 | 205 Mbps | 7.5/30s | **yes** | 0 | 7.5s buffered is under the 15s a climb needs |
| period 3 | 0 | 603 Mbps | 27.5/30s | no | **1** | up one rung |

Note what it shows: **603 Mbps measured, and it still climbed exactly one
rung.** On a fast line the estimate is the *pipe*, not sustainable bandwidth,
so the only thing restraining the ladder is the one-rung rule — the
conservatism doing its job rather than a bug.

**The hybrid strategy, same stream, same three decisions, same switch at the
same boundary.** The invariant permits equal and forbids higher, and here it
is equal: none of the four extra rules had anything to bite on, on a desktop
with a 600 Mbps line and no dropped frames. The affordability figure appears
in the reason anyway, which is the point — the decision can be checked even
when nothing restrained it.

### What the run itself taught

**Three things, all now in the code:**

- **A sub-second duration printed as `0s`.** `worst case 0s to fetch 5s of
  media` reads as a bug in the very log line written to make the decision
  arguable. On a 600 Mbps line a worst-case 1950kbps segment genuinely takes
  25 milliseconds. Durations under a second now print two decimals.
- **The decode observation is usually discarded on a desktop, and that is
  correct.** Fewer than 120 frames decode between period boundaries when the
  stream is warm in cache, and
  [contracts/device-profile](../device-profile/SKILL.md) throws away a ratio
  built from too few frames. The measurement needs real playback time, which
  is what a television gives it and a fast desktop does not.
- **A session can learn a startup estimate of 461 Mbps.** The slow EWMA over a
  whole session on a desktop against a CDN is genuinely that, and the next
  session would start at the top rung. On a real 461 Mbps line that is
  correct. On a television that measured it off a warm cache it is not — and
  the guard is already there and is not a new rule: the `deviceBytes`
  restriction excludes any rendition that cannot be buffered to target, which
  is why a 60 Mbps rung is refused on a 500 Mbps line once a memory cliff is
  known. The profile's own mitigation is the min-of-five-sessions fold.

## Enforcement

| Check | Enforces | Command |
|---|---|---|
| 13 fixtures × every strategy | the rules a policy has to obey to be one | `./build.sh abr` |
| 9 restriction fixtures × every strategy | which renditions are candidates, and that a rejection names itself | same |
| 13 hybrid fixtures | each of the four signals, in both directions | same |
| 4 selection fixtures | which strategy a device gets | same |
| 13 properties | never climbs more than one rung or while starving, never above throughput, monotonic in bandwidth, always a real index, **always a reason**, a collapse moves the estimate further than a windfall, **the hybrid never exceeds the conservative**, dropped frames never climb, the profile and the ABR agree on one threshold, every restriction changes an answer when switched off, an unknown strategy is refused | same |

The properties are swept over every combination of throughput, buffer depth,
dropped-frame ratio, segment duration, time since the last switch and current
rendition that matters. They exist because **the expensive ABR mistakes are
invisible in any single decision** — and because the registry means the policy
in use on a television may not be the policy anybody tested.

Two of them are worth naming:

- **"Every restriction changes an answer when switched off."** A seam that
  cannot be opened is a comment. Each restriction is toggled off, checked for
  a different answer, and toggled back.
- **"The profile and the ABR agree on one threshold."** `KissProfile.DROP_RATIO`
  and `KissAbrHybrid.DROPPED_RATIO` are compared directly. A profile recording
  a ceiling the ABR never acts on — or an ABR reacting to something the device
  never remembers — is a split brain that nothing in a log would reveal.

## A ceiling is not a filter, and the stacks diverge here

The `decode` restriction above excludes a rendition **at or above** the one
that dropped frames. That is exact, and it needs the ladder to apply — which
only the `mse` stack has, because only it does its own loading.

Every other framework owns the ladder and offers a **ceiling** instead:

| | Mechanism | Shape |
|---|---|---|
| `mse` | the `decode` restriction | **a filter**: excludes a rendition and leaves the rest |
| `avplayer` | `preferredPeakBitRate` + `preferredMaximumResolution` | **two inclusive ceilings**, and a *request* |
| `exoplayer` | `setMaxVideoBitrate` + `setMaxVideoSize` | **two inclusive ceilings**, applied |
| `roku` | none found | — |

**So the stacks are not equivalent and the contract says so rather than
leaving it to be discovered by someone comparing two televisions.** A ceiling
cannot admit a 3Mbps 720p rendition while refusing a 3Mbps 1080p one; a filter
can. Where a drop was observed at a known height, **both the Apple and the Media3
clients apply both ceilings**, which gets closer to the exact rule than a
bitrate limit alone — a 2016 set does not fail at 3Mbps, it fails at 1080p50,
and the two only correlate on a well-behaved ladder.

**AVFoundation's is explicitly a request**, in the SDK header's own words:
*"if network bandwidth consumption cannot be lowered to meet the
preferredPeakBitRate, it will be reduced as much as possible while continuing
to play the item"*. So a ceiling applied there is honoured where it can be and
not guaranteed, and a client must not report it as enforced.

### `PEAK_FACTOR` is measured, 2026-12-29

It was **1.5 and recorded as a stated assumption**, with a note that it should
move to whatever a measurement said. It said 1.7.

[`docs/measurements/2026-12-29-segment-size-variance.md`](../../docs/measurements/2026-12-29-segment-size-variance.md)
is the artefact: 19 renditions across **four distinct public DASH sources**,
500+ segments downloaded and divided by the `@bandwidth` their manifests
declared.

> **The same attribute means different things to different packagers**, and
> that is what makes the rule necessary rather than merely cautious.

| Source | Rungs | Segments | median | **max** | over 1.0 |
|---|---|---|---|---|---|
| Akamai `bbb_30fps` | 10 | 500 | 0.78 | **1.00** | 3 of 500 |
| Axinom MultiDRM | 5 | 125 | 0.99 | **1.22** | 59 of 125 |
| nomor `5_1c` | 3 | 75 | 1.05 | **1.69** | 45 of 75 |
| livesim2 `testpic_2s` | 1 | 25 | 0.54 | **0.55** | 0 of 25 |

On Akamai `@bandwidth` is a genuine ceiling — 500 segments, three over it, all
by under 1%. On Axinom it is roughly the mean. On nomor it is optimistic: the
median *exceeds* it and one segment ran **69% over**. **A player cannot read
`@bandwidth` and tell which of those it is holding**, which is precisely why a
climb has to be checked against something larger than the number.

**1.7 covers the worst segment seen anywhere in that sample**, and it covers
the max rather than the p95 because the trade is asymmetric: a factor under
the real peak costs a stall, a factor over it costs an upshift deferred by one
decision. Seconds of black against a few seconds of softer picture is not a
close call.

**And the cheapest rung overshoots most** — on the nomor asset, 1.69× at
980kbps falling monotonically to 1.29× at 3893kbps. A low bitrate target is
the hardest for an encoder to hold, so **the rung an ABR drops to in an
emergency is the one most likely to exceed its advertised rate**, exactly
where the buffer is thinnest. One asset shows it and Axinom's ladder does not,
so it is recorded rather than acted on: if it generalises it argues for a
rung-dependent factor, which nothing measured yet supports well enough to
build.

**The Apple access log was the obvious instrument and is the wrong one.**
`indicatedAverageBitrate` and `averageVideoBitrate` arrive in the same record —
declared against observed — but both are *averages over an access-log event*,
and an average cannot contain a peak. The `mse` stack is the right instrument
because it does its own loading and knows each segment's exact byte length.

#### The constant is bracketed by fixtures, not only by prose

Two hybrid cases now pin it from **both** sides, which it was not before:

- *"a segment larger than advertised must still fit in the buffer"* fails if the
  factor drops below about **1.34**.
- *"a comfortable climb still happens"* fails if it rises above about **3**.

Verified by setting it to 1.2 and 4.0 and watching `./build.sh abr` fail both
ways. Before the second fixture existed, an absurdly large value would have
passed the suite by being merely more conservative — which is the shape of
mistake a conservative-by-default design is least likely to notice.

### The conversion happens once

An exclusive *"drops at or above here"* becomes an inclusive *"allow up to
here"* in
[`DeviceProfile.facts()`](../device-profile/SKILL.md) — `decodePeakBitRate`
and `decodeMaxHeight` — identically in all three implementations and checked
by **6 shared fixtures**, because three clients each doing the arithmetic is
three chances to be subtly wrong. The rule:

- **the highest rendition known to decode**, when one is known. Measured,
  exact, no arithmetic.
- otherwise **one unit below the drop**, because an inclusive ceiling equal to
  the dropping rendition admits it. A single bit per second is not a safety
  factor in disguise — no ladder has two renditions that close — and a
  percentage here would be a guess wearing a measurement's clothes.
- **zero means do not set one.** Unknown is not unlimited for a buffer cap,
  where contracts/buffer has a preference to fall back on; for a decode
  ceiling there is nothing to fall back to, and inventing a limit from no
  evidence retires renditions a set plays perfectly.

## What is NOT done

- **Mid-period switching across a codec change.** The same-codec case is
  built and measured; a differing-codec switch needs `changeType`, which is
  absent on webOS and Tizen, and the existing probe is not strong enough to
  say which of the remaining sets could be trusted with it — it calls
  `changeType` with the mime the buffer already has, on an empty buffer,
  before any append. That is "does this method tolerate its own argument",
  not "can this decoder be reconfigured mid-stream".
- **Mid-period switching is not verified on a television.** It is measured in
  Chrome and gated on what the committed device reports already say. The sets
  it matters for have not run it.
- **Audio never switches mid-period either.** The gate is track-agnostic but
  the loader only offers video a ladder.
- ~~**`PEAK_FACTOR` is a stated assumption, not a measurement.**~~ Measured
  2026-12-29 and moved to 1.7; see above. What remains assumed is its
  *generality*: four public test streams are not a production encoder ladder,
  and the figure should be re-measured against whatever a deployment actually
  serves.
- **The hybrid's four rules have not fired on a television.** They fire in
  fixtures, and they are exercised end to end on a desktop where none of them
  had anything to bite on. A dated report in
  [`platforms/reports/`](../../platforms/reports/) from a 2016-era set
  dropping frames is what would make them *verified* rather than *built*.
- **Audio never switches in practice.** The policy is track-agnostic, but the
  loader hands it one audio rendition per period on the streams tested.
- **Resolution is ordered by bitrate.** The ladder is sorted on bitrate alone,
  so a 1080p rung at the same bitrate as a 720p one is indistinguishable to a
  strategy. Only the restrictions read height.
- **No viewport awareness.** `maxWidth`/`maxHeight` are configuration; nothing
  derives them from the element's rendered size. Correctly so by default — it
  is the wrong answer for a player about to go fullscreen.
- **`avplayer`, `exoplayer` and `roku` do not use any of this**, and
  [contracts/client-parity](../client-parity/SKILL.md) records `abr.strategy`
  and `abr.decodeCeiling` against each of them with the seam each framework
  does or does not have. Only **one** of those six entries is a true
  impossibility — the strategy half on Roku, where the `Video` node owns the
  ladder. The rest are deferred, and
  [`docs/architecture/portable-learning.md`](../../docs/architecture/portable-learning.md)
  scopes what porting them would take. The short version: **the learning ports
  and the strategies do not**, so the dull half is the valuable one.
