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
