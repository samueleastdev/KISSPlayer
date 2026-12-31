# ABR: the rendition engine

> **Status: built and measured in a browser. Not verified on a television.**
> Every rule below runs, every rule below is checked by `./build.sh abr`, and
> the whole pipeline was exercised end to end on a real multi-period stream on
> 2026-12-28. The signals that exist *for* old televisions have not yet fired
> on one, and that is said again at the bottom rather than only here. This
> repository labels a proposal a proposal and does not publish a performance
> claim without a committed report.

This is the long-form companion to [`contracts/abr`](../contracts/abr/SKILL.md),
which is the authoritative rule set. Read the contract before changing code.
Read this to understand why it is shaped the way it is.

---

## 1. The problem with one ABR

An off-the-shelf player ships one adaptation algorithm. Shaka's
`SimpleAbrManager` is a good one: two exponentially-weighted moving averages
of measured throughput, the lower of them used for decisions, a safety factor
on the way up, a switch interval to stop it flapping. It is throughput-based,
it is well tested, and on a desktop browser it is close to the right answer.

It is the same answer for every device it will ever run on.

That is fine when the devices are broadly alike. It stops being fine at the
edges this repository cares about — a 2016 Samsung with 200MB of buffer and a
decoder that quietly gives up at 1080p50, an operator box whose `remove()`
blocks, a Fire TV stick that reports codecs it cannot play. On that hardware
the binding constraint is usually **not the network**, and an algorithm that
only measures the network cannot see it.

So the design question is not *"what is the best ABR algorithm"*. It is:

> **How does a player end up running the right algorithm on a device nobody
> on the team has ever held?**

The answer here has three parts: make the algorithm replaceable, make the
device teach the player what it is, and make every decision explain itself in
a log you can read off a television.

---

## 2. Four parts, and why they are separate

```
   segment downloads
          |
          v
   +--------------+        bytes / seconds / media-duration
   |  estimator   |        fast EWMA (2s)  slow EWMA (30s)
   +--------------+        decisions use the LOWER, always
          |
          |  throughputBps, fastBps, slowBps
          v
   +--------------+        deviceBytes  bitrateRange  resolution  decode
   | restrictions |  <---- device profile + configuration
   +--------------+        a rendition that CANNOT be played is removed here
          |
          |  candidates (ascending, already filtered) + rejected[] with reasons
          v
   +--------------+        conservative | hybrid | yours
   |  strategy    |  <---- chosen by pick(deviceFacts)
   +--------------+
          |
          v
   { index, rung, of, reason, strategy, candidates, rejected, forced }
```

**Estimator and strategy are separate** because one is a measurement and the
other is a policy, and a measurement should not change when a policy does.

**Restrictions and strategy are separate** because they answer different
questions, and only one of them is safe to replace:

> A restriction says a rendition **cannot be played**.
> A strategy says which of the playable ones to **choose**.

Handing a custom strategy the unplayable renditions would mean every strategy
anybody writes has to re-derive the device rules correctly. The first one that
does not produces a black screen that looks like a player bug. So the
candidate list is filtered before any strategy sees it.

**Selection is separate from both** because adding a strategy should not mean
editing the others, and because *which* algorithm a device gets is itself a
decision somebody will want to argue with later.

---

## 3. The estimator

Two horizons, because one cannot be both responsive and stable.

| | Half-life | Notices |
|---|---|---|
| Fast | 2s of media | A lift, a tunnel, a CDN going sideways |
| Slow | 30s of media | Whether that was real |

Each completed download is one sample:

```
bps = bytes * 8 / seconds
```

weighted by the **media duration** it carried, not by sample count — so a
four-second segment counts for twice a two-second one, and ten small samples
do not age the estimate faster than one large one.

**Decisions use the lower of the two, always.** On a collapse the fast one is
lower and governs; on a windfall the slow one is lower and governs. The
caution is structural rather than a rule anyone has to remember.

### The 8-second slow half-life that broke it

The slow horizon was originally 8 seconds. Against four-second segments that
is an alpha of 0.29, so a single tenfold windfall moved the decision by
**264%** while a tenfold collapse moved it by **68%**. The player was
marginally *more eager to climb than to fall* — the exact opposite of the
design, and exactly how an ABR oscillates.

No fixture would have caught it. None of them look at two samples in
sequence. The property that *a collapse must move the estimate further than a
windfall* did, which is the argument for property-based tests in one
paragraph.

### Why not Shaka's 5 seconds

Five seconds is a third of the horizon used here, and a reasonable choice for a
desktop browser where a wrong switch costs a repaint. On a 2016 television a
wrong switch costs dropped frames and sometimes a decoder reset. The number
here was not copied from anywhere — it is whatever satisfies the asymmetry
property, and 8 did not.

### A sample with no elapsed time is not a measurement

A cached segment resolving in zero milliseconds reports infinite bandwidth and
sends the player straight to the top rung. Discarded.

---

## 4. The restrictions

Each one answers a single question about a single rung, returns a **reason**
when it says no, and can be switched off by name.

```js
KissAbr.restrictions();                 // [{name, why, on}, ...]
KissAbr.restrict('resolution', false);  // off
```

| Restriction | Excludes when | Where the number comes from |
|---|---|---|
| `deviceBytes` | it cannot be buffered to target in this set's memory | **learned** |
| `bitrateRange` | outside a configured floor/ceiling | configured |
| `resolution` | taller or wider than configured | configured |
| `decode` | **this set has already dropped frames at it** | **learned** |

### A byte ceiling is a bitrate ceiling

A television's buffer limit is a *memory* limit, so it is measured in bytes.
The buffer wants a number of *seconds*. Together:

```
maxBps = deviceByteCap * 8 / bufferTarget
```

A rendition above that cannot be buffered to target **however fast the line
is**. 1.5MB over a 30s target is 400kbps, so a 9Mbps connection still gets the
bottom rung. This is why a 60Mbps rung is refused on a 500Mbps line once a
memory cliff is known — and it is the guard that stops a wildly optimistic
startup estimate from doing damage.

### The decode restriction excludes at or above, not above

The rendition that dropped frames is itself the one that failed, so it goes
with the more expensive ones rather than surviving as the ceiling. The fields
are named for the drop (`decodeDropBitrateBps`, `decodeDropHeight`) rather
than for a cap, so there is no safety factor fudging the boundary.

### Two rules that stop a restriction becoming a bug

- **Unknown is not a violation.** A rendition with no declared height is not
  excluded by a resolution cap. A manifest that omits it is ordinary, and
  reading the omission as zero would exclude the whole ladder.
- **Never empty while the ladder is not.** If every rung is excluded the
  cheapest survives anyway, flagged `forced`. A set whose profile excludes its
  own bottom rung has a profile problem; showing a picture while saying so is
  the only useful behaviour.

---

## 5. The strategies

### `conservative` — the default

```
down   immediate, any distance, ignores the buffer gate entirely
up     one rung, needs 80% headroom and half the buffer target
start  startupIndex, else a learned startupBps, else the bottom rung
```

The Shaka shape, and right about the common case. It reads two signals and
ignores every other one deliberately: it is the policy for a device nobody has
measured, and every signal it does not read is a signal that would be zero or
absent on such a device anyway.

### `hybrid` — four signals the first is blind to

Shipped as a **separate file**. Loading `abr-hybrid.js` registers it;
selecting it is a second step. A build that omits the file is smaller by
exactly that much and behaves exactly as it did before.

| # | Signal | What it does |
|---|---|---|
| 1 | **Dropped frames** | > 10% with a healthy network: down one rung, because this is the decoder and not the line. > 0%: no climb. |
| 2 | **Buffer vs. a worst-case segment** | A climb must survive a segment **1.7×** the advertised size — measured, not assumed — out of the buffer *above the two-segment floor*. |
| 3 | **Time since the last switch** | No climb within 3s. |
| 4 | **Playhead position** | No climb more than 1.5× the latency target behind the live edge, and none across an advert splice. |

#### Why the decoder matters more than anything else here

> Segments can arrive on time and the frames be lost anyway.

Then the bottleneck is the decoder. A 2016 set can pull 20Mbps down the wire
and fail to decode 1080p50 — the download was fine, the frames went afterwards.
**No bandwidth estimator contains that signal, so a throughput-only ABR
responds to it by doing nothing at all, forever.** This is the single biggest
practical difference between an ABR designed for browsers and one designed for
televisions.

It steps **one rung**, not any distance, because the problem is specific to the
rendition being played and the one below may decode perfectly. A sustained
problem fires again at the next decision and keeps stepping. And if the
*cheapest* rung is dropping frames, it says so plainly — there is no ABR answer
to that, and the log line is worth more than a pretence.

#### Why a worst-case segment, not the advertised bitrate

A ladder states an **average** — sometimes. Measured across four public DASH
sources on 2026-12-29, `@bandwidth` is a hard ceiling on one packager,
approximately the mean on another, and optimistic on a third, where the median
segment exceeded it and one ran **69% over**. A player cannot read the
attribute and tell which it is holding.

This correction is what makes the affordability rule mean anything. Without it
the rule cannot fire at all — a climb already requires the rendition to fit
inside 80% of measured throughput, so a segment of exactly the advertised size
is predicted to arrive in 0.8 of real time and the buffer is predicted to
*grow*. That prediction is only ever wrong in one direction.

```
predicted = bitrate * 1.7 * segmentSeconds / throughput
slack     = max(0, bufferedAhead - 2 * segmentSeconds)
affordable if predicted <= segmentSeconds + slack
```

A deep buffer can absorb a segment that takes longer than real time to arrive;
a shallow one cannot. A fixed headroom gives both the same answer.

#### The invariant that makes switching algorithms safe

> **Every rule the hybrid adds can only hold a climb back or force a drop.
> None of them authorises a climb the conservative strategy would refuse.**

On identical evidence the hybrid never picks a higher rendition than the
conservative one. This is swept as a property over **15,120 states**, not
asserted in prose — and it is the reason choosing an algorithm per device is
safe rather than a gamble on whichever one was tested more. A device given the
richer policy cannot be made worse off.

It is also why there is **no buffer-based upswitch**, which anyone who knows
BOLA or BBA will notice immediately. A rule that climbs because the buffer is
deep would break the invariant, and on a set whose memory cliff is the reason
it got this strategy, *"the buffer is deep"* is the last signal that should be
encouraging anything. A deliberate omission, written down as one.

### Writing your own

```js
KissAbr.register('mine', function (ctx) {
  // ctx.rungs      candidates, ascending by bitrate, ALREADY FILTERED
  // ctx.current    rank into ctx.rungs, or -1
  // ctx.throughputBps / fastBps / slowBps
  // ctx.bufferedAhead / bufferTarget / segmentSeconds
  // ctx.droppedRatio / sinceSwitchSeconds (Infinity if no clock)
  // ctx.latencySeconds / targetLatencySeconds / atSplice / startupRank
  return { rung: n, reason: 'why, in a sentence a log can carry' };
});

KissAbr.use('mine');
```

One function. No class to extend, no base to inherit — the same shape
[the proposal](architecture/configuration.md#custom-abr) specified. Yours is
then swept by **every case and every property** in `./build.sh abr`, because
the suite iterates the registry rather than naming the built-ins. A strategy
that climbs two rungs, climbs while starving, or returns no reason fails.

An index outside the ladder is clamped rather than trusted: this is the
boundary with third-party code, and an exception thrown deep in the loader
would never be connected back to a custom strategy.

---

## 6. What the player learns from the device

The companion half of the design. Full list in
[`contracts/device-profile`](../contracts/device-profile/SKILL.md).

| Observation | Teaches | Asymmetry |
|---|---|---|
| `quota` | the memory cliff, in bytes | **hard** — only lowers |
| `held` | what it managed without complaint | **soft** — never raises past a failure |
| `decode` | the rendition it could not decode | **hard** on a drop |
| `stall` | that throughput alone was not enough here | counted, never decremented |
| `throughput` | what the line sustained | lowest of the last five sessions |
| `firstFrame` | time to first picture | best ever seen |

Two rules run through all of it:

- **A failure is hard evidence and only ever lowers a ceiling. A success is
  soft evidence and may never raise one.** *"It did not break this time"* is
  the weakest claim in streaming.
- **An observation that does not meet its bar is discarded, not recorded
  weakly.** A decode observation needs 120 decoded frames. Two dropped frames
  out of ten is 20% and means nothing, and there is no soft version of a
  ceiling that can never be raised again. (Tizen 3.0 also returns 0 from
  `totalVideoFrames` for ever, measured 2026-11-28, so a zero count is usually
  a silent device rather than a silent decoder.)

### Picking the algorithm from the facts

```js
KissAbr.pick(KissProfile.facts(profile, platform, { bitrateBps }))
// { strategy: 'hybrid', reason: 'this set has dropped frames before, so the
//   decoder signal has something to say' }
```

| The profile knows | Strategy |
|---|---|
| nothing | `conservative` |
| a decode drop | `hybrid` |
| a stall | `hybrid` |
| a measured memory cliff | `hybrid` |

**The rule is whether the device has taught us anything, not whether it is
fast.** A set nobody has measured gets the policy that assumes least, because
a rule reading a zero it cannot tell from *unknown* is worse than no rule.

The choice is **re-derived at every decision**, so a set that proves a memory
cliff halfway through a programme gets the more cautious policy for the rest
of it rather than at the start of the next one. The change is logged, because
a player quietly swapping algorithms is the least debuggable thing it could do.

---

## 7. Every decision explains itself

`decide()` returns the chosen index, the strategy that answered, the reason,
the candidate list, and **every rejected rendition with the restriction that
rejected it**.

```
abr: video 980kbps -> 1950kbps [rung 0->1 of 3, measured 603017kbps,
     buffer 27.5/30s, dropped 0%] conservative: up one rung to 1950kbps on a
     measured 603017kbps with 27.5s buffered
```

Everything that produced the decision is in the line, so it can be checked
against the contract from a log read off a television — which is the only form
most of these decisions will ever be seen in. A strategy that returns no reason
fails the property sweep.

And when nothing changes but something was excluded, it says that too:

```
abr: video holding, 2 rendition(s) not candidates
     (decode: 3000kbps is at or above the 3000kbps this set has dropped frames at;
      deviceBytes: needs 3893kbps, this set holds 1200kbps for 30s)
```

> **A candidate dropped in silence is the hardest ABR bug there is.** The
> player simply never picks 1080p and nothing anywhere says why.

---

## 8. How it compares

Not a benchmark. A map of where the design sits, so the differences are
arguable.

| | Shaka `SimpleAbrManager` | This |
|---|---|---|
| Bandwidth estimate | dual EWMA, 2s / 5s, min | dual EWMA, 2s / **30s**, min |
| Up safety factor | 0.85 | 0.80 |
| Down threshold | 0.95 | **1.00** — a rendition above the line is already draining the buffer |
| Climb distance | to the best affordable variant | **one rung, always** |
| Switch interval | 8s | 3s (and the one-rung rule does the distance half) |
| Initial estimate | 500 kbps default | **learned per device**, or the bottom rung |
| Memory ceiling | — | a byte cliff learned from `QuotaExceededError`, applied as a bitrate ceiling |
| Dropped frames | restrictions in recent versions | **a first-class signal: down one rung, and a remembered ceiling across sessions** |
| Segment-size variance | — | a **measured** 1.7× worst case a climb must survive |
| Advert splices | — | no climb across one |
| Replaceable | `abrFactory` | a registry of named one-function strategies, **swept by the same contract suite** |
| Per-device choice | — | `pick(deviceFacts)` |
| Explainability | — | a reason on every decision, and every rejection named |

And the other direction, honestly: Shaka is a complete, widely deployed player
with HLS, low-latency live, offline, a dozen DRM paths and years of field
hardening. This is a rendition engine plus a device profile, with one DASH
loader behind it. **Comparing the ABR designs is fair. Comparing the players
is not.**

| Approach | What it optimises | Here |
|---|---|---|
| Throughput (Shaka, this) | match the line | the base of both strategies |
| BBA / BOLA | buffer occupancy | **deliberately not adopted** — it would break the never-climb-higher invariant |
| MPC, FESTIVE | predicted trajectory, fairness | not attempted; needs a simulator this repository does not have |
| Pensieve, L2A, LoL+ | learned policies | not attempted; a model that cannot be read off a log cannot be argued with on a television |

---

## 9. Measured, 2026-12-28

Chrome on macOS, the harness over plain http, `dash-vod-multiperiod-ads` —
three periods, a 3-rung ladder each (980 / 1950 / 3893 kbps), with the device
profile persisted to `localStorage` and reloaded between runs.

**Conservative, three decisions, one switch:**

| At | current | measured | buffer | splice | → | reason |
|---|---|---|---|---|---|---|
| start | 0 | nothing | 0s | — | 0 | nothing measured yet, starting at the bottom rung |
| period 2 | 0 | 205 Mbps | 7.5/30s | **yes** | 0 | 7.5s buffered is under the 15s a climb needs |
| period 3 | 0 | 603 Mbps | 27.5/30s | no | **1** | up one rung |

**603 Mbps measured, and it still climbed exactly one rung.** On a fast line
the estimate is the *pipe*, not sustainable bandwidth, so the only thing
restraining the ladder is the one-rung rule — the conservatism doing its job.

**Hybrid, same stream: the same three decisions and the same switch at the same
boundary.** The invariant permits equal and forbids higher; here it is equal,
because on a 600 Mbps desktop line with no dropped frames none of the four
extra rules had anything to bite on. The affordability figure appears in the
reason regardless, which is the point — the decision is checkable even when
nothing restrained it.

**The profile learned, across runs:** a soft `cleanBitrateBps` of 980104 at
720p, `sustainedBps` folded at session end, `stalls: 0`, and a first-frame
time of 2344ms cold / 13ms warm.

### Three things the run itself taught, all now in the code

1. **A sub-second duration printed as `0s`** — in the very log line written to
   make the decision arguable. On a 600 Mbps line a worst-case 1950kbps segment
   genuinely takes 25ms. Durations under a second now carry two decimals.
2. **A desktop usually learns nothing about its decoder, and that is correct.**
   Fewer than 120 frames decode between period boundaries when the stream is
   warm, so the frame floor discards the observation. The measurement needs
   real playback time, which is what a television gives it.
3. **A session can learn a startup estimate of 461 Mbps.** The slow EWMA over a
   whole session against a CDN genuinely is that, and the next session would
   start at the top rung. On a real 461 Mbps line that is right; on a
   television that measured it off a warm cache it is not — and the guard is
   already there and is not a new rule, because `deviceBytes` refuses any
   rendition that cannot be buffered to target.

---

## 10. Enforcement

```bash
./build.sh abr        # 39 cases across every registered strategy, 13 properties
./build.sh profile    # 24 cases, 8 invariants
./build.sh parity     # abr.strategy and abr.decodeCeiling, per client
```

The property sweep is the part worth reading. Cases sample; properties cover.
Thirteen of them, over every combination of throughput, buffer depth,
dropped-frame ratio, segment duration, time since the last switch and current
rendition that matters — **applied to everything in the registry**, because the
policy running on a television may not be the policy anybody tested.

Three are structural rather than behavioural:

- **The hybrid never exceeds the conservative** on identical evidence.
- **Every restriction changes an answer when switched off**, and restores it
  when switched back on. A seam that cannot be opened is a comment.
- **The profile and the ABR agree on one drop threshold.** The 10% figure
  lives in two files and they are compared directly. A profile recording a
  ceiling the ABR never acts on — or an ABR reacting to something the device
  never remembers — is a split brain nothing in a log would reveal.

---

## 11. What is not done

- **None of the hybrid's four rules has fired on a television.** They fire in
  fixtures and the pipeline runs end to end on a desktop where none of them had
  anything to bite on. A dated report in
  [`platforms/reports/`](../platforms/reports/) from a 2016-era set dropping
  frames is what would make them **verified** rather than **built**.
- ~~**Mid-period switching.**~~ Landed 2026-12-31 for the same-codec case,
  measured first:
  [`docs/measurements/2026-12-31-mid-period-switching.md`](../docs/measurements/2026-12-31-mid-period-switching.md).
  A fresh init append mid-`SourceBuffer` is sufficient and needs no
  `changeType`. **A differing-codec switch is still deferred to a boundary**,
  because that case provably needs `changeType`, which is measured absent on
  webOS 53 and Tizen 3.0. Not verified on a television.
- ~~**`PEAK_FACTOR = 1.5` is a stated assumption, not a measurement.**~~
  Measured 2026-12-29 across four public DASH sources and moved to **1.7**:
  [`docs/measurements/2026-12-29-segment-size-variance.md`](../docs/measurements/2026-12-29-segment-size-variance.md).
  What remains assumed is its generality — four test streams are not a
  production ladder.
- **Resolution is not part of the ordering.** The ladder sorts on bitrate
  alone, so a 1080p rung at the same bitrate as a 720p one is
  indistinguishable to a strategy. Only the restrictions read height.
- **No viewport awareness.** `maxWidth`/`maxHeight` are configuration; nothing
  derives them from the element's rendered size — correctly so by default, since
  it is the wrong answer for a player about to go fullscreen.
- **Audio never switches in practice.** The policy is track-agnostic; the loader
  hands it one audio rendition per period on the streams tested.
- **Codec lies and `changeType` support are still not collected**, though the
  conformance panel already asks both questions and throws the answers away —
  the same loop this closed for the memory cliff.
- **`avplayer`, `exoplayer` and `roku` use none of this** — yet.
  [`contracts/client-parity`](../contracts/client-parity/SKILL.md) records
  `abr.strategy` and `abr.decodeCeiling` against each of them, and exactly one
  of those six entries is a true impossibility: the strategy half on Roku,
  where the `Video` node owns the ladder and nothing can be inserted into it.

  **What would port is the learning, not the strategies**, and that is the
  more valuable half anyway — a decode ceiling learned on an Apple TV and
  applied through `preferredPeakBitRate` beats a strategy that cannot run
  there at all. [`docs/architecture/portable-learning.md`](architecture/portable-learning.md)
  scopes the whole thing: `profile.js` is a pure fold held to 24 shared
  fixtures, so a Swift and a Java port are checked rather than trusted — the
  pattern `TimeBaseCases.java` and `AdBadgeCases.java` already use.
