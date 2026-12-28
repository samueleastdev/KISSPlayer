# Porting what the player learns to all four stacks — a proposal

> **Phase 1 is built. Everything after it is still a scope.** Written
> 2026-12-28 after [`docs/abr.md`](../abr.md) landed on `mse` only; the Swift
> and Java ports of the device profile landed the same day and are checked by
> the same fixtures the JavaScript passes. Phases 0 and 2–4 are unchanged
> proposals, and the five SDK claims in §3 are still unverified.
>
> | | Status |
> |---|---|
> | §4 Phase 0 — verify five SDK claims | **not started**, and it gates 2A, 3 |
> | §4 Phase 1 — the profile ports | **Swift and Java done and gated. Roku deliberately held** |
> | §4 Phase 1b — the retry policy ports | **Swift and Java done and gated. Roku deliberately held** |
> | §4 Phase 2 — observation sources | not started |
> | §4 Phase 3 — applying the ceiling | not started |
> | §4 Phase 4 — strategies | not recommended, unchanged |

## 1. One player, one rule set, four ports

> **"One player to rule them all" is one common API with a native
> implementation per playback stack — not one codebase.**

There is no WebKit on tvOS, no JavaScript on Roku, and Media3 is Java. The
Apple client cannot import the web one, so it **hand ports every decision**,
and [CLAUDE.md](../../CLAUDE.md) says what follows from that: *those ports
drift silently*, so `contracts/` is where the rules live.

**The shared thing is the rule, expressed as data.** That is not aspiration —
it already works:

```
contracts/thumbnail-scrubbing/cases.json
   -> src/web/timebase.js          (JavaScript reference)
   -> src/exoplayer/.../TimeBase.java  via TimeBaseCases.java
contracts/demo-layout/badge-cases.json
   -> src/web/adbadge.js
   -> src/exoplayer/.../AdBadge.java   via AdBadgeCases.java
```

One fixture file, two implementations, one definition of correct, and
`./build.sh` runs both. **That is the sharing mechanism, and this proposal is
one more application of it.**

## 2. Why the profile is the portable part

[`src/web/profile.js`](../../src/web/profile.js) is 190 lines with **no clock,
no storage, no globals and no protocol knowledge**. A profile and one
observation go in, a new profile comes out. That is precisely why it ports:
there is nothing platform-specific in it to port *wrong*.

The ABR splits into three halves and they travel very differently:

| Half | What it is | Portable? |
|---|---|---|
| **Learning** | observations → device facts | **Yes, to all four.** A pure fold plus a storage adapter |
| **Resilience** | a failure → retry, back off, or degrade | **Yes** — no clock and no randomness in it either (§Phase 1b) |
| **Restrictions** | facts → which renditions are candidates | **Mostly.** Each framework has a ceiling, not a filter |
| **Strategies** | candidates → which one to play | **No.** Needs a seam only Media3 has |

The pattern across those rows is not about subject matter. **Everything pure
ports; everything that needs a seam in somebody else's player does not.**

**So the order is backwards from the obvious one.** The instinct is to port the
clever part — the hybrid strategy. The valuable part is the dull one, and the
amendment said so before any of this existed:

> The highest-value intelligence here is probably not ABR at all. It is not
> making the same mistake twice on the same television.

A decode ceiling learned on an Apple TV and applied through
`preferredPeakBitRate` is worth more than a strategy that cannot run there at
all.

## 3. What each stack can and cannot do

Measured or read from this repository where marked; **everything marked
`verify` is an SDK claim this repository has not checked and that gates the
work it sits in.**

| | `mse` | `avplayer` | `exoplayer` | `roku` |
|---|---|---|---|---|
| Storage for a profile | `localStorage` ✅ | `UserDefaults` — **no use of it anywhere in the client today** (checked) | `SharedPreferences` *(verify)* | `roRegistrySection` *(verify)* |
| Dropped frames | `getVideoPlaybackQuality` ✅ | `accessLog().events[].numberOfDroppedVideoFrames` — **already collected and thrown away** (`StreamProbe.swift:113`) | `AnalyticsListener.onDroppedVideoFrames` *(verify)* | nothing per-rendition (**measured**, Roku Express 4K: `streamInfo` fires once, carries `measuredBitrate` and `streamBitrate` only) |
| Which rendition those frames belong to | the rep being played ✅ | `AVPlayerItemAccessLogEvent.indicatedBitrate` *(verify — **this one gates the whole Apple port**)* | `onVideoSizeChanged` / format in the analytics event *(verify)* | — |
| Stalls | gap jumper ✅ | `numberOfStalls`, **already collected** (`StreamProbe.swift:112`) | `onPlaybackStateChanged` → BUFFERING *(verify)* | playback state field *(verify)* |
| Throughput | the estimator ✅ | `observedBitrate`, **already collected** | the bandwidth meter *(verify)* | `measuredBitrate` ✅ (measured) |
| Apply a ceiling | restrictions ✅ | `preferredPeakBitRate` — a ceiling, not a filter *(verify)* | `setMaxVideoBitrate` / `setMaxVideoSize` *(verify)* | *(verify — no lever found in this client)* |
| Run a strategy | ✅ | **no seam** | `TrackSelection.Factory` *(verify)* | **impossible** — the `Video` node owns the ladder, and reimplementing playback is the one thing a Roku channel cannot do |

**Only one cell in that table is a true impossibility**, and it is the
strategy half on Roku. Everything else is deferred work or an unverified API.

> **The parity record currently overstates this.** `abr.decodeCeiling` is
> recorded against three clients with reasons like *"no profile on this stack,
> so there is nowhere to remember it"* — which is a **not yet**, written where
> `contracts/client-parity` reserves the word *impossible* for things like the
> Roku IMA entry (*"IMPOSSIBLE as client-side insertion, not deferred"*).
> Correcting that wording is step 0 and costs nothing.

## 4. The phases

### Phase 0 — verify the five claims that gate everything (half a day)

Nothing below is worth starting until these are answered, and four of the five
need a device or an SDK rather than an opinion:

1. **Does `AVPlayerItemAccessLogEvent` carry `indicatedBitrate` alongside
   `numberOfDroppedVideoFrames`?** Without per-rendition attribution the Apple
   client can learn *"this set dropped frames"* and not *"at which rendition"*,
   which is the only form the restriction can use. **If this is no, Phase 2A is
   dead** and Apple gets stalls and throughput only.
2. Does `preferredPeakBitRate` actually bind on tvOS, or is it advisory?
3. Does Media3's analytics event carry the `Format` the drops belong to?
4. Does Roku expose any per-rendition decode signal at all? (The measured
   `streamInfo` says no; this is asking whether anything else does.)
5. Does Roku expose a decode or bitrate ceiling the channel can set?

Each answer goes in [`platforms/docs/`](../../platforms/docs/README.md) for the
device it came from, dated, exactly as the `streamInfo` finding already did.

### Phase 1 — the profile ports (the shareable core) — **DONE, 2026-12-28**

| | Port | Case runner | Result |
|---|---|---|---|
| Swift | [`src/apple/KissPlayerKit/DeviceProfile.swift`](../../src/apple/KissPlayerKit/DeviceProfile.swift) | `DeviceProfileCases.swift` — **the first Swift case runner in this repo** | **24 cases, 8 invariants, green** |
| Java | [`src/exoplayer/com/kissplayer/player/DeviceProfile.java`](../../src/exoplayer/com/kissplayer/player/DeviceProfile.java) | `DeviceProfileCases.java` | **24 cases, 8 invariants, green** |
| BrightScript | — | — | **deliberately held**, see §7 |

All three implementations read **the same
[`cases.json`](../../contracts/device-profile/cases.json)**. No new fixtures,
no new rules, and `./build.sh profile` now runs the JavaScript, then the Swift,
then the Java, skipping rather than passing where a toolchain is absent — *a
gate that cannot run must say it did not run*.

**They compile in the real clients, not only in the gate.** Verified
2026-12-28:

- `KissProbeTV` and `KissProbeiOS` both build with `DeviceProfile.swift`
  compiled in, producing `DeviceProfile.o` for every architecture of both
  targets. **No project edit was needed**: `KissProbe.xcodeproj` is generated
  by XcodeGen from [`project.yml`](../../platforms/apple/project.yml), whose
  source entry is the *directory* `../../src/apple/KissPlayerKit`, so a new
  file there is picked up on the next generate. (The generated project is
  gitignored for exactly that reason, and a hand edit to it would have been
  thrown away by the next build — which is how this was established.)
- `:app:compileDebugJavaWithJavac` produces `DeviceProfile.class`, because
  `build.gradle.kts` already puts `../../../src/exoplayer` on the source path.

**So both clients pick up a new shared file automatically**, which is the
property that makes porting a module to them cheap. It is worth knowing before
phase 2 assumes otherwise.

#### What each language made explicit

- **Swift gets purity from value semantics.** `DeviceProfile` is a struct, so
  `learn` cannot mutate what it was handed. The reference needs `.slice(0)`
  for its one array field; this gets it free. Asserted anyway — reaching for a
  class is the one mistake that would undo it, and it would undo it silently.
- **Java has to decide to be pure**, because a profile there is a reference
  and the throughput ring is a shared list unless copied. `learn()` copies
  first and mutates only the copy, and *"learn mutated its input"* is the one
  invariant the Java runner can fail that the Swift one cannot.
- **The Swift runner parses JSON with `JSONSerialization` and the Java runner
  has eighty hand-written lines**, because Java's standard library has no JSON
  reader and this repo has no dependencies. `TimeBaseCases.java` uses a regex
  on a fixture that is a flat list of two-number records; this fixture is
  nested, and a regex over it is a gate that passes for the wrong reason the
  first time somebody reorders a field.

#### What moved out of this phase

**The storage adapters moved to Phase 2.** The scope put them here, and that
was wrong: an adapter with nothing producing observations is abandoned
scaffolding, which this repository fails a build for. The ports themselves are
not — they are compiled and exercised by the gate on every run, which is a
real consumer. The adapters land with their producer.

**This phase was the one worth doing.** It ports the asymmetry — a failure only
lowers, a success never raises — to the two stacks that can hold it, before
four stacks invent four answers to it.

### Phase 1b — the retry policy — **DONE, 2026-12-28**

Not in the original scope, and it should have been: **`retry.js` is the most
portable module in the repository** and the reason is the same property that
made it testable.

> `plan()` returns a jitter **range** rather than applying it, *"because a
> random number makes a function uncheckable and this one is gated"*. No clock,
> no randomness — so there was nothing platform-specific to port wrong, exactly
> as with the profile.

| | Port | Case runner | Result |
|---|---|---|---|
| Swift | [`RetryPolicy.swift`](../../src/apple/KissPlayerKit/RetryPolicy.swift) | `RetryPolicyCases.swift` | **25 cases, 5 properties, green** |
| Java | [`RetryPolicy.java`](../../src/exoplayer/com/kissplayer/player/RetryPolicy.java) | `RetryPolicyCases.java` | **25 cases, 5 properties, green** |
| BrightScript | — | — | **held**, same reason as §7 |

The properties are the interesting part, because they are **fleet** properties
rather than per-decision ones: three thousand clients that failed at the same
instant must not return in the same 25ms bucket. Both ports reproduce that
rather than assuming it — the Java runner with a **seeded** `Random`, because a
gate that flakes once a month is worse than no gate.

Verified compiled into the real clients: `RetryPolicy.o` for every
architecture of `KissProbeTV` and `KissProbeiOS`, and nine `RetryPolicy*.class`
files from `:app:compileDebugJavaWithJavac`.

**Nothing calls them.** `AVPlayer` and Media3 retry inside their own loaders on
schedules this repository has never characterised, so on those stacks the
policy is a checked definition and not a working loop. Replacing a framework's
retry schedule means measuring it first, which belongs with Phase 0.

#### What it cost the gate, and what that bought

Two Java runners needed the same JSON reader, so it moved to
[`contracts/JsonFixture.java`](../../contracts/JsonFixture.java) rather than
being copied. Worth noting because Java **cannot import from the unnamed
package at all** — the runners live in the default package like
`TimeBaseCases.java`, so the shared helpers are referenced qualified rather
than statically imported. A small thing that costs ten minutes to rediscover.

### Phase 2 — the observation sources

- **2A, Apple.** The port is in the target and ready to be fed.
  `StreamProbe.swift` already sums dropped frames, stalls and observed bitrate
  **and discards them**. Carries the `UserDefaults` adapter with it. This is the identical loop
  [`contracts/device-profile`](../../contracts/device-profile/SKILL.md) closed
  for the memory cliff — *"printed for a human to read and thrown away every
  time"*. Gated on Phase 0 Q1.
- **2B, Media3.** New collection: an `AnalyticsListener` folded into
  `KissPlayer.java`. Carries the `SharedPreferences` adapter with it.
- **2C, Roku.** Stalls and throughput only, on the measured evidence. **Say so
  in the parity record rather than leaving the capability looking deferred.**

Every source must respect the **120-frame floor** and the discard rule, or a
television gets a permanent ceiling from a seek. The floor is in the contract
already; each port has to honour it, and the shared fixtures check that it
does.

### Phase 3 — applying what was learned

The restriction half, through each framework's own ceiling rather than through
a candidate filter. `facts().decodeDropBitrateBps` →
`preferredPeakBitRate` / `setMaxVideoBitrate` + `setMaxVideoSize`.

**This is where the ports stop being equivalent and the contract has to say
so.** A ceiling is not a filter: it cannot exclude a 1080p rung while allowing
a 3Mbps 720p one, which the `mse` restrictions can. That difference belongs in
`contracts/abr` as a stated divergence, not discovered later by someone
comparing two devices.

### Phase 4 — strategies, only where there is a seam

`exoplayer` via `TrackSelection.Factory`, if ever wanted. Nowhere else.
**Explicitly not recommended**: a Java hand port of `abr-hybrid.js` is a second
implementation of a policy whose whole value is that it is checked, and the
invariant that makes it safe (*never above conservative*) is a property over
15,120 states rather than a case table — which no hand port would reproduce by
accident.

If a strategy is ever wanted on Media3, the cheaper shape is to let Media3
choose and let **the restrictions** constrain it, which is Phase 3.

## 5. Contract and gate changes

| Change | Why |
|---|---|
| `client-parity`: reword the two `abr.*` entries | deferred is not impossible, and three of six reasons are deferred |
| `client-parity`: add `profile.store`, `profile.decode`, `profile.stalls` | so a missing source is visible rather than absent |
| `device-profile/SKILL.md`: drop *"avplayer, exoplayer and roku have no profile"* as ports land | it is the only line that has to change per phase |
| `contracts/abr`: a stated divergence — a ceiling is not a filter | Phase 3 makes the stacks genuinely different, once |
| `player-api/api.json`: the host-supplied profile hook | the host holds storage on every stack; `contracts/player-api` permits exactly that, and `mse` already takes `opts.profile` / `opts.onProfile` without the API contract naming it |
| `build.sh profile`: run the Swift and Java ports | **a port nobody checks is how `sourceToStitched` went missing from the Swift client**, which is the comment already in `build.sh` |

## 6. Cost, honestly

| Phase | Shape of the work | Gated on |
|---|---|---|
| 0 | five answers, each dated in `platforms/docs/` | a device each |
| 1 | three ports of 190 pure lines + three case runners + three storage adapters | nothing — **startable today** |
| 2A | wiring an existing measurement into an existing fold | Phase 0 Q1 |
| 2B | new collection on Media3 | Phase 0 Q3 |
| 2C | stalls and throughput only | — |
| 3 | one ceiling call per stack, plus the divergence written down | Phase 0 Q2, Q5 |
| 4 | not recommended | — |

Phase 1 is the whole proposal's value and depends on nothing. **If only one
phase is ever done, do that one.**

## 7. Open questions this proposal does not answer

- **How does a BrightScript port get checked?** Still open, and **this is why
  the Roku port was held rather than written.** There is no `brs` runner here
  and no obvious one to add. Options: a Node reimplementation of the fixture
  runner driving `roku-deploy`, which is a dependency and a device; a tiny
  channel that runs `cases.json` on a real Roku and reports through the
  existing beacon, which is a device-gated check in the spirit of the JDK one;
  or accept that the Roku profile is **unchecked and say so in the gate
  output**. Writing the port first and deciding afterwards would have made the
  default the worst of the three, so `./build.sh profile` carries a comment
  saying the port is absent on purpose. Roku can also learn the least —
  §3 — so it is the cheapest one to leave until the question is answered.
- **Is a per-device profile the right key when the network moves?**
  `sustainedBps` is already flagged in `contracts/device-profile` as the one
  field that is not a device fact. Three more stacks storing it makes that
  wrong in three more places, and the fix — key network history by network
  rather than by device — is not designed.
- **Nothing here is verified on a television**, including the `mse`
  implementation it would be ported from. Porting an unverified decision to
  three more stacks multiplies whatever is wrong with it by four. A dated
  report in [`platforms/reports/`](../../platforms/reports/) from a set that
  actually drops frames should come **before** Phase 1, not after.
