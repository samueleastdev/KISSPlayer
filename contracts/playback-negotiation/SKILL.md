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

> **A client declares what it can play. The server decides what it gets. The
> client loads what the response says it loaded, and fails loudly when it
> cannot honour it. A client never re-derives the server's decision, and
> never derives anything from a capability probe it has not validated with a
> control.**

## Corollaries

- **Never choose a protocol from `requestMediaKeySystemAccess`.** It lies. See
  below.
- **Never assume the protocol you asked for is the protocol you got.** Read
  `playback.protocol` and `playback.decision` from the response. A live OTNet
  mint asked for `dash` returns `hls` with `dashUrl: null`, because that
  channel has no DASH variant.
- **Never record the pairing in client config either.** It is a property of
  the packaging and the device, and both are known to the server at request
  time. A `protocolByStack` table in a config file is the same mistake as a
  branch in code, one directory further away from the thing that knows.
- **Never give a device a stream it cannot decrypt and call it a failure.**
  An LG handed HLS/`cbcs` does not play, and the log will blame the stream.

## Two sources, and only two

**A server-resolved source decides for itself.** Post a capability
declaration, read `playback.protocol` and `playback.decision`, load that.
There is no client-side table, because the server holds both halves — the
device's declaration and the asset's variants — and the client holds only
one. The pairing below is what a correct server *will* decide, recorded so a
wrong answer is recognisable, **not** so a client can reproduce it:

| Stack | Protocol | Scheme | Key system | Why |
|---|---|---|---|---|
| `avplayer` | HLS | `cbcs` | FairPlay | FairPlay only ships in `cbcs`, and AVFoundation has no MPD parser |
| `mse` | DASH | `cenc` | Widevine, PlayReady | `cenc` is what these CDMs decrypt |
| `exoplayer` | DASH | `cenc` | Widevine | same, and ExoPlayer prefers DASH |

**A static source has no one to ask.** A plain URL from `streams.json` is a
fixed protocol, so the client filters it against what its own stack can play
— and that list already exists, per client, in
[`client-parity`](../client-parity/parity.json) as `stream.dash` and
`stream.hls`. An item its stack cannot play is **not offered**, rather than
offered and failing. A DASH item on Apple is not a test, it is a bug report
about the demo.

### Where a declaration cannot be trusted

Send the platform-derived hint instead, and still obey the response. On an
engine that predates `encryptionScheme`, a key-system probe produces a
confident wrong answer (below), and feeding that to the server as a
declaration is worse than declaring nothing. Declaring nothing is the honest
fallback and the server treats it as a legacy caller.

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

## Identify init data by its key ids, not by its bytes

A stitched stream can carry the
**same** `default_KID` in every period and still ship `pssh` blobs that are
not byte-identical — measured on the OTNet stitch, 632 bytes in the preroll
against 649 in the content, one key id across all seven periods.

A client that identifies init data by hashing its bytes therefore opens a
second `MediaKeySession` and fetches a second licence for a key it already
holds. On an LG that is waste. On a 2017 Samsung the picture froze for 31
seconds at every ad boundary while the clock, `readyState`, buffer and error
state all stayed perfectly healthy, so nothing in the report showed it.

Parse the key ids out of the `pssh` — v1 lists them explicitly, Widevine v0
keeps them in protobuf field 2 — and dedupe on those, falling back to a byte
digest only when none can be read, so genuine key rotation still gets a
session per key.

Both clients do this today, and until now by coincidence rather than by
agreement — which is exactly the drift this folder exists to stop:

| Client | Identifies a key request by |
|---|---|
| `mse` | the key ids parsed out of the `pssh`, in `drm-min.js` |
| `avplayer` | the `skd://<content-id>` identifier on the `AVContentKeyRequest`, in `FairPlay.swift` |

The Apple client got there first and for free: `AVContentKeySession` hands it
an identifier, not a blob, so there was never a blob to hash. The web client
had to be taught. A port that reaches for "have I seen these bytes before?"
is reintroducing the bug.

**Gated, and not merely claimed.**
[`key-identity-cases.json`](key-identity-cases.json) runs under
`./build.sh conformance`: eight cases, each a pair of synthetic init datas
with an expected relation. Reverting the reference implementation to byte
identity fails four of them and exits 1.

The cases assert the **relation** between two blobs — "same" or "different" —
never an identity value. That is deliberate. `fingerprint` returns the key
ids, so a file of expected values would be a file of key-id-shaped strings
that a build target prints on failure, which is the never-log rule in
`CLAUDE.md` broken by a fixture. Asserting the relation also tests the
property worth having rather than the format of a string.

`drm.keyIdentity` in [client-parity](../client-parity/parity.json) covers the
other half: the conformance suite checks the `mse` implementation, parity
checks that no client silently drops the capability. A port in another
language must reproduce the eight cases.

## A framework's defaults are not a design

Five playback decisions were wrong in the Apple client at once, and every one
of them was wrong by *omission* — the code never said anything, so AVFoundation
chose. Measured on an iPhone 15 Pro Max, 2026-11-29, against the OTNet stitch;
OTNet's own iOS client had all five right already, which is how long they can
sit undetected.

| Decision | The default, and what it costs | What a client must do |
|---|---|---|
| **Seek tolerance** | `seek(to:)` alone is the *approximate* variant. While a server-stitched timeline was being rewritten at an ad splice, "convenient" resolved to `0.0s` and the seek returned `finished=true` having restarted the programme | Seek with `toleranceBefore: .zero, toleranceAfter: .zero` |
| **Audio session** | Unset means `.soloAmbient` on iOS: obeys the Ring/Silent switch, surrenders audio to any other app and never takes it back. tvOS has neither, so this is invisible until a phone runs the same code | `.playback` / `.moviePlayback`, activated before playback |
| **Media selection** | `appliesMediaSelectionCriteriaAutomatically` defaults true, so selection re-runs from system preferences whenever an item loads. This stitch changes init segment at every splice (7 `EXT-X-MAP`, 2 distinct), so it re-ran mid-programme: audio played through the preroll and was silent for the rest | Set it `false`; let the manifest's `DEFAULT` rendition stand |
| **Subtitle track** | AVFoundation auto-picks a legible track from system language preferences, so a stream opens with subtitles nobody chose | Deselect the legible group on load; select only on request |
| **Key request options** | Pinning `AVContentKeyRequestProtocolVersionsKey: [1]` is the legacy FairPlay handshake | Pass `nil` unless there is a measured reason not to |

The generalisation, which is the part that ports: **a playback framework's
defaults are tuned for a single-asset video file, and server-stitched
multi-period content is not that.** Every default above is reasonable for a
plain MP4 and wrong across a discontinuity. Before trusting a default on any
stack, ask what it does when the timeline is rewritten underneath it.

The corollary for where code lives: none of these are app decisions, so none
of them belong in an app. They live in `src/<stack>/` — for Apple that is
`src/apple/KissPlayerKit/KissPlayer.swift` — and an app embeds the player.
Five clients each learning this separately is the drift this directory exists
to stop.

## Where this is decided today

| Client | Decides in | Status |
|---|---|---|
| `mse` | `platforms/harness/otnet.js` → `preferredProtocol()` | sends a platform hint, reads the answer back |
| `avplayer` | `platforms/apple/Shared/OTNet.swift` | sends a platform hint, reads the answer back |

Both send a hint rather than a capability declaration, because neither can
build a declaration it trusts: the MSE probe is the one that reports
`com.apple.fps` on an LG. Sending `client` is the better path and is open once
a probe carries the control described above.

**Nothing here is gated.** The check worth building is one that asserts no
client contains a protocol decision that the response could have given it —
grep-able, since the symptom is a hardcoded `"dash"` or `"hls"` that is never
compared against `playback.protocol`. Until that exists, this part is a
document.
