# Porting what the player learns to all four stacks — a proposal

> **Nothing in this document is built.** It is a scope: what it would take for
> every stack to learn what a television has taught it, which parts are
> genuinely shareable, which are impossible and on which device, and what must
> be verified before any of it is worth starting. Written 2026-12-28, after
> [`docs/abr.md`](../abr.md) landed on `mse` only.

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
| **Restrictions** | facts → which renditions are candidates | **Mostly.** Each framework has a ceiling, not a filter |
| **Strategies** | candidates → which one to play | **No.** Needs a seam only Media3 has |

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

### Phase 1 — the profile ports (the shareable core)

The deliverable is **three hand ports of one pure fold, each checked by the
fixtures the JavaScript reference already passes**.

| | Port | Case runner | Checked by |
|---|---|---|---|
| Java | `src/exoplayer/com/kissplayer/player/DeviceProfile.java` | `contracts/device-profile/DeviceProfileCases.java` | the existing `javac` pattern |
| Swift | `src/apple/KissPlayerKit/DeviceProfile.swift` | `contracts/device-profile/DeviceProfileCases.swift` | **the first Swift case runner in the repo** — `swiftc` is on this machine; skip-rather-than-fail where it is not, as the JDK gate already does |
| BrightScript | `src/roku/KissDeviceProfile.brs` | `contracts/device-profile/profile-cases.brs` | **no runner exists and there is no obvious host** — see the open question below |

All three run **the same 24 cases and 8 invariants** in
`contracts/device-profile/cases.json`. No new fixtures, no new rules, and the
JSON is parsed with a regex the way `TimeBaseCases.java` does — *"a conformance
gate is a poor place to introduce the first dependency"*.

Then one storage adapter per stack, each as small and as forgiving as
[`device-store.js`](../../platforms/harness/device-store.js): **a profile that
cannot be read is the same as a device nobody has tested**, which is a
supported state rather than an error.

**This phase alone is the one worth doing.** It ports the asymmetry — a failure
only lowers, a success never raises — to every stack, before four stacks invent
four answers to it.

### Phase 2 — the observation sources

- **2A, Apple.** `StreamProbe.swift` already sums dropped frames, stalls and
  observed bitrate **and discards them**. This is the identical loop
  [`contracts/device-profile`](../../contracts/device-profile/SKILL.md) closed
  for the memory cliff — *"printed for a human to read and thrown away every
  time"*. Gated on Phase 0 Q1.
- **2B, Media3.** New collection: an `AnalyticsListener` folded into
  `KissPlayer.java`.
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

- **How does a BrightScript port get checked?** There is no `brs` runner here
  and no obvious one to add. Options: a Node reimplementation of the fixture
  runner driving `roku-deploy`, which is a dependency and a device; or accept
  that the Roku profile is **unchecked and say so in the gate output**, as the
  JDK path already says *"the Java port is unchecked on this machine"*. The
  second is honest and cheap; it is also exactly the drift the contracts exist
  to prevent, so it should be a deliberate decision rather than a default.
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
