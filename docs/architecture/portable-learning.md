# Porting what the player learns to all four stacks — a proposal

> **Phase 1 is built. Everything after it is still a scope.** Written
> 2026-12-28 after [`docs/abr.md`](../abr.md) landed on `mse` only; the Swift
> and Java ports of the device profile landed the same day and are checked by
> the same fixtures the JavaScript passes. Phases 0 and 2–4 are unchanged
> proposals, and the five SDK claims in §3 are still unverified.
>
> | | Status |
> |---|---|
> | §4 Phase 0 — verify five SDK claims | **four of five answered from the SDKs, 2026-12-28.** Only the two Roku ones are open |
> | §4 Phase 1 — the profile ports | **All three done and gated — Roku included, 2026-12-28** |
> | §4 Phase 1b — the retry policy ports | **All three done and gated — Roku included, 2026-12-29** |
> | §4 Phase 2 — observation sources | **2A, 2B and 2C all done and gated** |
> | §4 Phase 3 — applying the ceiling | **Apple and Media3 both done. Roku has no lever** |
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
| Storage for a profile | `localStorage` ✅ | `UserDefaults` ✅ — `DeviceProfileStore.swift`, phase 2A | `SharedPreferences` *(verify)* | `roRegistrySection` *(verify)* |
| Dropped frames | `getVideoPlaybackQuality` ✅ | `accessLog().events[].numberOfDroppedVideoFrames` — **already collected and thrown away** (`StreamProbe.swift:113`) | `AnalyticsListener.onDroppedVideoFrames` *(verify)* | nothing per-rendition (**measured**, Roku Express 4K: `streamInfo` fires once, carries `measuredBitrate` and `streamBitrate` only) |
| Which rendition those frames belong to | the rep being played ✅ | **`indicatedBitrate`, verified in the tvOS SDK header 2026-12-28** — same event as the drop count, so a drop IS attributable | `onVideoSizeChanged` / format in the analytics event *(verify)* | — |
| Stalls | gap jumper ✅ | `numberOfStalls`, **already collected** (`StreamProbe.swift:112`) | `onPlaybackStateChanged` → BUFFERING *(verify)* | playback state field *(verify)* |
| Throughput | the estimator ✅ | `observedBitrate`, **already collected** | the bandwidth meter *(verify)* | `measuredBitrate` ✅ (measured) |
| Apply a ceiling | restrictions ✅ | **`preferredPeakBitRate`, verified tvOS 9.0+** — and the header is explicit that it is an attempt: *"if network bandwidth consumption cannot be lowered to meet the preferredPeakBitRate, it will be reduced as much as possible while continuing to play the item"* | `setMaxVideoBitrate` / `setMaxVideoSize` *(verify)* | *(verify — no lever found in this client)* |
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

**Two answered, 2026-12-28, by reading the tvOS SDK header on the build
machine — which is evidence about the API and not about a television.** Three
remain.

1. ~~**Does `AVPlayerItemAccessLogEvent` carry `indicatedBitrate` alongside
   `numberOfDroppedVideoFrames`?**~~ **YES.** Both are properties of the same
   event, so a drop is attributable to a rendition on this stack and phase 2A
   was viable. This was the one that could have killed it.

   The same event also carries three things the scope did not know about:

   - **`numberOfStalls`** — the stall observation, free.
   - **`observedBitrate`** — the throughput observation, free.
   - **`indicatedAverageBitrate` and `averageVideoBitrate`** (tvOS 10+) — the
     rendition's *declared* average and the *observed* average, in one
     record. **That is a direct measurement of the advertised-versus-actual
     bitrate ratio**, which [contracts/abr](../../contracts/abr/SKILL.md)
     records as a stated assumption (`PEAK_FACTOR = 1.5`) and not a
     measurement. Nothing uses it yet; it is the cheapest way this repository
     could turn that assumption into a number, and it would be measured on an
     Apple TV rather than in a browser.

   And one thing it does **not** carry: **a decoded-frame count.** There is no
   denominator for the drop ratio, so one is derived from
   `durationWatched × nominalFrameRate` — a measured duration and a declared
   frame rate. Where the frame rate is unknown, **no decode observation is
   produced at all**, because a guessed denominator becomes a ceiling nothing
   can raise again. The web client needs none of this: `getVideoPlaybackQuality`
   reports the total directly.

2. ~~Does `preferredPeakBitRate` bind on tvOS, or is it advisory?~~ **It exists
   on tvOS 9.0+ and the header says it is an attempt**: *"If network bandwidth
   consumption cannot be lowered to meet the preferredPeakBitRate, it will be
   reduced as much as possible while continuing to play the item."* So phase 3
   can apply a learned ceiling here, and must treat it as a request rather
   than a guarantee — which is a real divergence from the `mse` restrictions
   and belongs in contracts/abr when phase 3 lands.
2. Does `preferredPeakBitRate` actually bind on tvOS, or is it advisory?
3. ~~**Does Media3's analytics event carry the `Format` the drops belong to?**~~
   **NO, and that is the answer rather than a blocker.**
   `onDroppedVideoFrames(EventTime, count, elapsedMs)` carries no `Format`, so
   **the client has to attribute the drop itself** — hold what
   `onVideoInputFormatChanged` last reported and close the span when it
   changes. The same thing the web client does by resetting its baseline at a
   switch, in a different idiom. AVFoundation is the odd one out here: it is
   the only stack that attributes for you.

   The consequence is worth stating rather than discovering: **on Media3 the
   attribution is only as good as the listener.** A span left open across a
   format change credits one rendition's drops to another, which is the
   mistake a sum makes by a different route.

   What Media3 knows *better*: `Format` carries `frameRate`, `height` and
   `bitrate`, so a span names its own frame rate rather than borrowing the
   session's. And `setMaxVideoBitrate`/`setMaxVideoSize` are both on
   `TrackSelectionParameters.Builder` (media3-common 1.11.0), so the
   application end was ready before the collection end existed.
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
| BrightScript | [`KissDeviceProfile.brs`](../../src/roku/KissDeviceProfile.brs) | `profile-cases.brs` | **30 cases, 10 translation cases, 8 invariants, green** — landed 2026-12-28 once §7 was answered |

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
| BrightScript | [`KissRetryPolicy.brs`](../../src/roku/KissRetryPolicy.brs) | `retry-cases.brs` | **25 cases, 5 properties, green** — landed 2026-12-29 |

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

#### 2A — Apple — **DONE, 2026-12-28**

| | |
|---|---|
| Translation | [`DeviceProfileObserver.swift`](../../src/apple/KissPlayerKit/DeviceProfileObserver.swift) — pure over plain values, **8 fixtures in `cases.json`** |
| Storage | [`DeviceProfileStore.swift`](../../platforms/apple/Shared/DeviceProfileStore.swift) — `UserDefaults`, one key per device-and-firmware |
| Wiring | `StreamProbe.finish()` folds the session and stores it, and logs what was learned |

**The summing was the bug.** `StreamProbe` reported
`events.reduce(0) { $0 + $1.numberOfDroppedVideoFrames }` — the right number
for *"did this device drop frames"*, and the wrong one for a ceiling, because
**each event names its own rendition**. Summing turns *"1080p dropped 400
frames and 720p dropped none"* into *"400 frames dropped"*, which cannot be
acted on and would retire whichever rendition happened to be playing last. The
report still shows the sums; the profile now gets the events individually.

The translation is **pure over plain values**, with the AVFoundation types
mapped into an `Event` struct at the boundary — which is the only reason
`cases.json` can hold it to anything. The rules it encodes:

- one observation per event, never a sum
- an event that does not name its rendition is not decode evidence
- no declared frame rate, no decode observation
- a stall count becomes that many observations, because the fold counts calls
- the last event's observed bitrate is the session's throughput
- the frame floor is applied by the fold, not by the translation, so it lives
  in one place

**Nothing applies the result yet.** The profile is learned, stored and logged;
the ceiling is not fed to `preferredPeakBitRate`. That is phase 3, and
`contracts/client-parity` says so against `abr.decodeCeiling`.

#### 2B — Media3 — **DONE, 2026-12-28**

| | |
|---|---|
| Translation | [`DeviceProfileObserver.java`](../../src/exoplayer/com/kissplayer/player/DeviceProfileObserver.java) — **the same ten fixtures as the Swift one** |
| Storage | [`DeviceProfileStore.java`](../../platforms/exoplayer/app/src/main/java/com/kissplayer/exo/DeviceProfileStore.java) — `SharedPreferences`, flat keys, no JSON library |
| Collection | an `AnalyticsListener` in `KissPlayer.java`, one span per rendition |
| Wiring | `MainActivity` hands the profile in before load and folds the spans on teardown |

**One `Event` shape, two frameworks that know different amounts.** The shared
struct carries per-event `frameRate` and `height` that default to the
session-level arguments: Media3 fills them from `Format`, AVFoundation leaves
them zero because an access-log event has neither. That is the whole reason
**ten fixtures hold both translations** rather than two sets drifting apart,
and two of the ten exist specifically to check the override.

**The storage adapter writes flat preference keys rather than a document**,
because the repo has no JSON library and the fold's shape is small and fixed.
A field added to `DeviceProfile` and forgotten here reads back as zero — which
is the safe direction: *unknown* rather than *wrong*.

**A startup buffer is not a stall.** `STATE_BUFFERING` before anything has
played is every stream filling up for the first time; the listener only counts
it once the span has media in it.

#### 2C — Roku — **DONE, 2026-12-28**

| | |
|---|---|
| Translation | [`KissDeviceProfileObserver.brs`](../../src/roku/KissDeviceProfileObserver.brs) — the same ten fixtures |
| Storage | [`KissDeviceProfileStore.brs`](../../platforms/roku/source/KissDeviceProfileStore.brs) — `roRegistrySection`, flat keys |
| Collection | `onStreamInfo` for throughput, `onState` for stalls, in `MainScene.brs` |

**Throughput and stalls, and a decode ceiling that is absent rather than
deferred.** `streamInfo` fires once per title with `measuredBitrate` and
`streamBitrate` and names no rendition (measured, Roku Express 4K), so there is
no evidence to build a ceiling from. `measuredBitrate` was being read, printed
in the meta line and discarded every run — the fourth instance of the same loop.

**The Event shape is shared anyway, with the decode fields left at zero**, and
the fold then discards the decode observation for want of a denominator — by
the same rule that discards one on Apple when the frame rate is unknown. So the
omission is enforced by a rule all four stacks obey rather than by one file
remembering to leave something out.

**A rebuffer is not a startup buffer** here either: `buffering` before anything
has played is every stream filling up, so it is counted only once something has
played. Written independently of the Media3 listener because the two frameworks
report state differently and the *rule* is what they share.

The registry is 16KB for a whole channel, so the store writes one short string
per field — a JSON document of the profile would be most of a kilobyte for no
gain.

### Phase 3 — applying what was learned — **Apple DONE, 2026-12-28**

**A learned number is worth nothing until something acts on it.** Until this,
the Apple client learned a decode ceiling, stored it, and then asked the
television the same question again next time.

| | |
|---|---|
| Conversion | `decodePeakBitRate` and `decodeMaxHeight` in `facts()`, **all three implementations, 6 shared fixtures** |
| Application | `KissPlayer.applyDecodeCeiling(to:)` → `preferredPeakBitRate` **and** `preferredMaximumResolution` |
| Hook | `KissPlayer.deviceProfile`, set by the host — now a rule in [contracts/player-api](../../contracts/player-api/SKILL.md) |

#### The scope was wrong about one thing, and it matters

It said *"a ceiling is not a filter"* as though a bitrate limit were all a
framework offered. **AVFoundation has two ceilings**:
`preferredPeakBitRate` *and* `preferredMaximumResolution` (tvOS 11+, verified
in the SDK header). Applying both gets much closer to the exact rule than a
bitrate limit alone — **a 2016 set does not fail at 3Mbps, it fails at
1080p50**, and the two only correlate on a well-behaved ladder.

It is still not a filter: it cannot admit a 3Mbps 720p rendition while
refusing a 3Mbps 1080p one. That divergence is now written into
[contracts/abr](../../contracts/abr/SKILL.md) with a table, rather than left
to be discovered by someone comparing two televisions.

#### Three decisions worth keeping

- **The conversion happens once.** An exclusive *"drops at or above here"*
  becomes an inclusive *"allow up to here"* in `facts()`, identically in
  JavaScript, Swift and Java. Three clients each doing that arithmetic is
  three chances to be subtly wrong, and the fixtures make it one.
- **The probe deliberately does not apply the ceiling.** `StreamProbe` learns
  and does not limit itself: a probe that limits itself to what the set
  managed last time measures the limit rather than the device. It is also
  consistent with the fold, where a success may never raise a cap.
- **The hook is a rule now, not a convenience.** `hostHoldsStorage` is in
  `contracts/player-api` and answered by all four clients — two conform, two
  record why not yet. The shape of the hook is worth deciding *before* three
  clients invent three of them, which is the same argument this whole document
  is built on.

#### Media3 too, once 2B filled in the middle

`KissPlayer.applyDecodeCeiling()` sets `setMaxVideoBitrate` and
`setMaxVideoSize` from the same `facts()` numbers, at both player-construction
sites — the plain one and the client-side-ads one, because a ceiling that
applies to only one of two load paths is a ceiling nobody can reason about.

**So three of four stacks now learn, store and apply**, by three different
mechanisms held to one set of rules. `roku` has no lever anybody has found,
which is Phase 0 Q5 and the last open question in §3's table.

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

- ~~**How does a BrightScript port get checked?**~~ **ANSWERED: an off-Roku
  interpreter.** None of the three options this document listed — a Node
  reimplementation driving `roku-deploy`, a test channel on a real device, or
  accepting an unchecked port — was the answer. `brs` runs BrightScript on a
  build machine, which makes it **the same kind of external tool this gate
  already relies on for `swiftc` and `javac`**: used where present, skipped
  with a message where not, vendored no more than those are.

  Deliberately **not** `npx -y`, which would install from the network the first
  time somebody ran a test. A gate that reaches for the internet fails on an
  aeroplane and succeeds for the wrong reason in CI.

  **It paid for itself on the first run.** `Cdbl()` truncated —
  `KissProfileNum(1.2)` returned `1` — and because the runner compares both
  sides through that helper, every fixture with a fractional expectation was
  passing against itself. The suite was green and was checking nothing about
  the byte ceiling scaled to a bitrate, which is the whole point of the
  module. It surfaced because the runner printed `cap 1s` where the other
  three print `cap 1.2s`: **a gate whose output disagrees with its siblings is
  worth chasing even when it says ok.** Three other BrightScript facts came out
  of the same session — `next` is reserved, a bare decimal literal is a Float,
  and comparing `Invalid` to a number is a runtime error rather than a false.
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
