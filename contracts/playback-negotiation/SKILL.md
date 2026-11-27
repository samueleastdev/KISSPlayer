---
name: playback-negotiation
description: >
  How a client decides which protocol to request and which key system to wire
  up. Read this before touching preferredProtocol, protocolByStack,
  pickMintProtocol, a mint request body, a user-agent sniff, a key system
  name, requestMediaKeySystemAccess, AVContentKeySession, drm-min.js or
  FairPlay.swift. Also read it when one platform plays a title and another
  cannot, when a licence request fails on one device only, or when a device
  claims a key system you do not believe.
---

# Playback negotiation

> **The protocol and the key system are chosen from the platform and the
> asset, never from a capability probe. A client asks for what its stack can
> decrypt, reads back what the server actually chose, and fails loudly when
> it cannot honour the answer.**

## Corollaries

- **Never choose a protocol from `requestMediaKeySystemAccess`.** It lies. See
  below.
- **Never assume the protocol you asked for is the protocol you got.** Read
  `playback.protocol` and `playback.decision` from the response. A live OTNet
  mint asked for `dash` returns `hls` with `dashUrl: null`, because that
  channel has no DASH variant.
- **Never hardcode a key system next to a protocol in client code.** The
  pairing is a property of the packaging, and it belongs in data
  (`demo-items.json`) or in the server's decision, not in a branch.
- **Never give a device a stream it cannot decrypt and call it a failure.**
  An LG handed HLS/`cbcs` does not play, and the log will blame the stream.

## The rule as a table

| Stack | Protocol | Scheme | Key system | Why |
|---|---|---|---|---|
| `avplayer` | HLS | `cbcs` | FairPlay | FairPlay only ships in `cbcs`, and AVFoundation has no MPD parser |
| `mse` | DASH | `cenc` | Widevine, PlayReady | `cenc` is what these CDMs decrypt |
| `exoplayer` | DASH | `cenc` | Widevine | same, and ExoPlayer prefers DASH |

Then the asset narrows it: **prefer DASH, fall back to HLS only when the asset
has no DASH variant.** The server already downgrades when the requested
protocol has no variant, so a client that reads the answer back is correct
without implementing this itself.

Where an item cannot work on a stack at all, it carries `null` in
`protocolByStack` and is **not offered**, rather than offered and failing. A
DASH item on Apple is not a test, it is a bug report about the demo.

## Why the naive version fails

The obvious approach is to ask the device what it supports and pick
accordingly. `navigator.requestMediaKeySystemAccess` exists precisely for
this, so a reasonable engineer uses it. It is the wrong answer on the devices
that matter most, and it fails silently.

Measured on an LG webOS set running Chrome 53:

```
fps  initDataTypes ['cenc','keyids']  di=optional  ps=optional  -> RESOLVED
fps  initDataTypes ['skd']            di=optional  ps=optional  -> rejected
fps  initDataTypes ['sinf']           di=optional  ps=optional  -> rejected
```

The set exposes a key system *named* `com.apple.fps` that will not accept
FairPlay init data at all. A probe that asks every system with `cenc` concludes
this television does FairPlay. Choosing a protocol from that conclusion hands
an LG an HLS/`cbcs` stream it cannot decrypt, and the symptom is a title that
will not play with no error that names the cause.

The same probe has a second trap in it:

```
widevine ['cenc']  di=optional  ps=optional     -> resolves
widevine ['cenc']  di=optional  ps=not-allowed  -> REJECTED
```

`persistentState: 'not-allowed'` is refused by this set's Widevine — on a
device that demonstrably plays Widevine content. A prober that asks that way
concludes the television supports **no key systems at all**.

So the probe is for *recording what the device claims*, which is a finding.
It is not for *deciding what to send*, which is what this contract governs.

## Where this is decided today

| Client | Decides in | Enforced? |
|---|---|---|
| `mse` | `platforms/harness/otnet.js` → `preferredProtocol()` | on trust |
| `avplayer` | `platforms/appletv/KissProbeTV/OTNet.swift`, asks `hls` | on trust |
| data | `platforms/demo-items.json` → `protocolByStack` | on trust |

**None of this is gated**, and it should be. The check that would catch a
violation is a parity test asserting that every item's `protocolByStack` entry
matches the table above for each stack, run in CI. Until that exists, this
contract is a document.
