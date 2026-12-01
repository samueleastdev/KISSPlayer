---
name: client-parity
description: >
  What the product does, and which clients do it. Read this before adding a
  feature to one client, before deleting one from another, before adding a
  platform, and when a device seems to be missing something the others have.
  Also read it when ./build.sh parity fails, when editing parity.json, or when
  you are about to write "not supported on this platform" anywhere.
---

# Client parity

> **Every capability is either implemented by a client or explicitly recorded
> as something that client cannot do, with the reason. There is no third
> state. A capability that is simply absent is a bug, not a decision.**

## Corollaries

- **Never let a client quietly lack a capability.** If it cannot do it, say so
  in `parity.json` with the reason, and the gate will stop asking.
- **A reason is a property of the platform, not of the schedule.** "No MPD
  parser in AVFoundation" is a reason. "Not got round to it" is a TODO, and
  belongs in an issue.
- **Adding a capability means adding it to every client or justifying each
  omission.** The gate exists so that this is a decision rather than an
  oversight.

## Audio and subtitles, per client

Audited from the code on 2026-12-01, not from this file's own claims. Both
are *selection* questions and they are not the same question, which is why
they are separate capabilities.

| Client | Subtitles | How | Audio selection |
|---|---|---|---|
| `mse` | yes | **own** parser and painter | **no** |
| `avplayer` | yes | **own** parser and painter | **no** |
| `exoplayer` | yes | ExoPlayer's text pipeline | **no** |
| `roku` | yes | Roku's text pipeline | **yes** |

### Every client can pick a subtitle language. Only one can pick an audio one.

`roku` is the only client with `audio.discover` and `audio.select`. The other
three take whichever audio the manifest lists first and give the viewer no
way to change it — on a title carrying six audio languages, five are
unreachable. That is a gap in three clients, recorded as a `cannot` on each
with the same reason, not a platform limitation.

The capability came from building it on Roku, which is the usual direction:
one client implements a thing, the matrix makes its absence elsewhere
visible, and nobody has to remember.

### The two pipelines are a real split, and both answers are defensible

`mse` and `avplayer` parse and paint cues themselves (`text.ownPipeline`)
because their frameworks **re-anchor cue times across an SSAI splice** —
caught on device in both cases. `exoplayer` and `roku` use their framework's
pipeline and have **not** been measured across a splice, so both record
`text.ownPipeline` as a `cannot` saying exactly that.

So "subtitles work" means something different on each half of that table, and
the difference is the thing to measure next on the two that delegate. See
[subtitles](../subtitles/SKILL.md) for the rule the payload already satisfies
— cues arrive pre-shifted, so a framework that applies no shift is correct by
doing nothing, and one that re-anchors is wrong by a growing amount.

### Selection has to survive a discontinuity

`playback.stableSelection` is the capability for this, and it is weaker
everywhere than it looks:

- a framework that re-runs automatic selection per item loses the viewer's
  audio rendition at the first ad splice
- on `roku` a **seek is a reload**, which re-announces both track lists as
  empty and re-runs that automatic selection, so both choices are re-applied
  rather than merely remembered
- whether either choice survives an ad break *mid-playback* is unmeasured on
  every client

## The gate

```sh
./build.sh parity
```

Reads [`parity.json`](parity.json) and fails when a client neither implements
a capability nor records why it cannot. **This is the enforced part of this
contract.** Everything else here is on trust.

What it deliberately does *not* check: whether a client's claim is true. A
client can list `demo.adBadge` and not draw one. Catching that needs the demo
conformance suite that does not exist yet, and pretending otherwise would be
the "numerically perfect clients missing half the product" failure this
contract is for.

## Why the naive version fails

The obvious approach is to let each client implement what makes sense for it
and keep the differences in people's heads. It survives two clients and fails
at three, because the differences stop being memorable and start being
discoveries.

The failure is specifically *silent*. Nothing errors when the Apple TV demo
has no ad badge. It just looks slightly worse than the web one, on a
television, in another room, and nobody compares them side by side because
comparing them is exactly the work this file exists to avoid.

## Reading it

`capabilities` names every thing the product does. Each client lists what it
`implements` and what it `cannot`, with a reason per entry. The two Apple
entries are worth reading as examples of real platform limits rather than
excuses:

| Client | Cannot | Why |
|---|---|---|
| `avplayer` | `probe.conformance` | No MediaSource, so no MSE behaviour to conform to |
| `avplayer` | `stream.dash` | AVFoundation has no MPD parser, and there is no WebKit on tvOS to fall back to |
| `mse` | `stream.hls` | The harness has no HLS loader; it hands HLS to the platform's native player, which measures something else |
