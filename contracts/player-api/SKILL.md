---
name: player-api
description: >
  The surface an application sees. What KissPlayer is allowed to ask an
  embedder to know, and what it must work out for itself. Read this before
  adding a parameter to load(), before adding a second call an app has to make
  in the right order, before exposing a flag whose only correct value depends
  on another argument, and before hand porting a feature to a second stack.
  Also read it when one platform's app code looks nothing like another's for
  the same title.
---

# The player API

Every other contract here says what a client must **do**. This one says what a
client may **ask for**. They are different failures: a behaviour bug shows up
on one device, an API bug shows up in every application anyone ever writes
against the player, and it shows up as a correct-looking call that is silently
wrong.

> **The app says WHAT it is playing. The player decides HOW to play it.**
> An application supplies a URL, a licence, and how this title's ads were
> inserted. Everything that follows from those - whether to autoplay, which
> time base the sidecars are in, whether a break list or a cue point list is
> the right picture, when to request ads - is the player's to derive. If an
> embedder can get a combination wrong, the combination should not be
> expressible.

## The rule that produced this contract

[client-side-ads](../client-side-ads/SKILL.md) establishes that server-side
and client-side insertion are opposite, and that **a client that does both
must know which it is holding**. It does not say *who* knows. Three stacks
answered differently, and the answer leaked into the application on two of
them.

Measured 2026-12-14, the same title, the same operation:

| Stack | What the app had to write |
|---|---|
| `exoplayer` | `kiss.loadWithAds(url, adTag, view)` — one call |
| `avplayer` | `load(url:, breaks: [], autoplay: false)` **then** `enableAds(tag:)` |
| `mse` | `adBreaks = []; cuePoints = []; startDash({…, autoplay: false})`, then wire IMA |

ExoPlayer is the one that is right. On the other two the app has to already
know that client-side insertion means *pass no breaks* and *do not autoplay* -
and neither rule is checkable, because both wrong values are ordinary values.
Pass breaks for a client-side title and the seek bar draws blocks for ads that
are not in the duration. Autoplay it and the playhead races past the first
midroll: measured 2026-12-08, content resumed at 10s and the 15s cue point
never fired. **Nothing errors in either case.**

## Insertion mode is one argument, and it is data

```
load(url, drm, thumbnails, ads)

ads = none
    | serverStitched(breaks)      // ads are periods inside this manifest
    | clientSide(tag)             // ads are separate media, fetched by us
```

Everything else follows from it and **none of it is a parameter**:

| Derived | `none` | `serverStitched` | `clientSide` |
|---|---|---|---|
| Autoplay | yes | yes | **no** — the SDK starts content |
| `adBreaks` | empty | the supplied breaks | **empty, always** |
| `stitchedToSource` | identity | subtract preceding breaks | **identity** |
| Timeline picture | one block | blocks sized by duration | **cue marks** |
| Ad request | none | none | **on load** |

The empty break list for a client-side title is not an omission, it is the
correctness argument: with no breaks the shared conversion is the identity by
construction, so a BIF and a chapter list are right without anyone remembering
a rule. That argument only holds if the **player** sets it. An app that is
merely *asked* to pass `[]` is an app that can pass something else.

**No `autoplay` parameter.** It existed for exactly one caller and only ever
had one correct value there. A parameter whose correct value is a function of
another parameter is the player asking the app to do the player's thinking.

## What an app is allowed to be asked for

Allowed, because only the app can know it:

- the content URL, and a licence URL and certificate when the title is protected
- how this title's ads were inserted, as the one argument above
- a sidecar the packaging does not carry in band - a BIF, a chapter list
- which subtitle track the viewer chose
- **what this device has already taught the player, and somewhere to put what
  it teaches next** - see below

Not allowed, because the player can work it out:

- **ordering.** Two calls that must happen in a particular sequence are one
  call. `enableAds` after `load` was a sequence an app could get wrong
- **a flag whose only correct value depends on another argument**
- **a time base.** The player knows how the ads were inserted, so it knows
  which conversion a sidecar lookup needs. Ask an app to convert and every
  app converts, differently
- **whether a capability exists on this platform.** Expose it as a fact to
  read, never as something to be discovered by the behaviour being wrong.
  `KissPlayer.adsSupported` is a compile-time constant precisely so an
  application can draw an honest UI instead of waiting for ads that are not
  coming

## Storage is the host's, and that is a rule rather than a convenience

> **The player never touches storage. The host loads a profile, hands it over,
> and stores whatever comes back.**

Where a device keeps files is the one thing a player genuinely cannot derive -
`localStorage` in a browser, `UserDefaults` on Apple, `SharedPreferences` on
Android, a registry section on Roku. A player that reaches for one of those
has made a platform decision an application already owns.

**And it would make the learning untestable**, which is the half that matters
more. [contracts/device-profile](../device-profile/SKILL.md) is a pure fold -
a profile and one observation in, a new profile out - and that is the only
reason the same 30 fixtures can hold three implementations in three languages
to one definition of correct. A fold that read storage would be a fold nobody
could check.

So the hook is small and the same shape everywhere:

| | Hands over | Takes back |
|---|---|---|
| `mse` | `opts.profile` | `opts.onProfile` |
| `avplayer` | `KissPlayer.deviceProfile` | the host folds, via `DeviceProfileObserver` |

**Nil is a supported state, not an error.** A profile that cannot be read is
the same as a device nobody has tested, and every client treats it that way:
no decode ceiling is applied, and [contracts/buffer](../buffer/SKILL.md)
answers a cap of 0 with its own preference. A corrupt profile must never stop
playback.

## Capability facts are static, not inferred

A build without an ad SDK must say so as a value, not as silence. On Apple the
ad path is behind `#if canImport(GoogleInteractiveMediaAds)`, which compiles
the whole thing away when the package is missing - and an iPhone then played
a client-side title with no ads, no error, and a log line indistinguishable
from an ad server returning nothing. It cost an evening on 2026-12-14.

**Every stack exposes the same fact under the same name**, readable before
anything is loaded, so an application can show a viewer the truth.

## Events out, not state in

The app does not poll and does not compute. The player publishes:

- `cuePoints` - content-timeline positions, `-1` for a postroll
- `isPlayingAd` - so a host can refuse a seek during a break
- `sdkAd` - the badge's state, already reduced to what gets drawn
- `contentVisible` - the dark-until-content-starts rule, applied by the player

`sdkAd` is the shape to copy: the host draws a label, it does not work out
which of two counters is the pod and which is the break.

## Conformance

| Stack | One call per title | `ads` as data | Static capability fact |
|---|---|---|---|
| `exoplayer` | **yes** - `loadWithAds` | partly - a separate entry point rather than one argument | not exposed |
| `avplayer` | **yes** - as of 2026-12-14 | **yes** | **yes** - `KissPlayer.adsSupported` |
| `mse` | **no** - the app clears break state and passes `autoplay: false` | no | no |
| `roku` | n/a for client-side ads - see [client-side-ads](../client-side-ads/SKILL.md) | n/a | not exposed |

`mse`, `exoplayer` and `roku` are recorded as not yet conforming rather than
quietly exempted. `./build.sh parity` checks capabilities and **cannot see any
of this** - two clients can answer every capability identically through APIs
an application cannot share a line of code against.

**Gated.** [`api.json`](api.json) is the machine-readable form of the table
above and `./build.sh api-shape` checks it:

| Check | What fails the build |
|---|---|
| Every rule answered, per client | a rule listed under neither `conforms` nor `notYet` |
| Answered once | a rule listed under both |
| A conformance claim has evidence | `requires` tokens absent, or `forbids` tokens present in that client's surface file |
| Evidence is live | evidence recorded against a rule nobody claims, so nothing enforces it |

The evidence is deliberately coarse - tokens in a source file. **It cannot
prove an API is good.** What it proves is that a client has not quietly grown
back the parameter this contract removed, which is the regression that
actually happens: verified 2026-12-14 by putting `autoplay: Bool` back into
`load` and watching the gate fail. A `notYet` entry costs a sentence of
reason, which is the price of not conforming and is meant to be felt.
