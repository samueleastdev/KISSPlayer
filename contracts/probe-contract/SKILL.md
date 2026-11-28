---
name: probe-contract
description: >
  The master contract. What every KissPlayer client must answer, in one shape,
  on every playback stack. Read this before touching buildReport, ProbeReport,
  Report.swift, probe-report.schema.json, anything under platforms/reports, the
  collector in build.sh, or validate-reports. Also read it before adding a
  capability field, before writing false where you mean "this platform cannot
  be asked", and when two devices produce reports that will not sit in the same
  table.
---

# The probe contract

> **A client answers only what its stack can actually be asked, in one shape,
> and says how it asked. `null` means the question is meaningless here;
> `false` means it was asked and the answer was no. Nothing may guess a
> plausible value to fill a field.**

## Corollaries

Each of these has been violated in this repo, which is why it is written down.

- **Never report `false` for a question the platform cannot answer.** An Apple
  TV has no `SourceBuffer`, so `changeType: false` would be a measurement
  nobody took. It is `null`.
- **Never report a capability without recording how you asked.** This webOS set
  answers *yes* to `com.apple.fps` — for `cenc` init data only. Ask with `skd`
  or `sinf` and it correctly refuses. The answer is only as good as the
  question, so `method` travels with it.
- **Never trust a platform's answer to a question it predates.** The same set
  accepts a deliberately invalid `encryptionScheme`, so every scheme it claims
  is meaningless. Probes carry a control and set `trustworthy: false` when the
  control passes.
- **Never let a URL into a report with its query string attached.** Session
  tokens live there and these files are committed to a public repository.
- **Never record a key id.** A DRM block is reduced to provider, container and
  a key *count*.

## Why the naive version fails

The shortest path is for each platform to emit whatever its stack makes easy,
and to reconcile later. It fails immediately and quietly.

It already did: the Swift client wrote `device.platform` while the collector
read `capabilities.platform`, so the first Apple TV report saved as
`device.json` with `platform None`. Nothing errored. A report existed, it
looked fine, and it was unreadable alongside every other report.

The deeper version of the same failure is `false`-where-you-mean-`null`. A
device matrix built from those reports will state, in a table, that an Apple TV
does not support `changeType` — which is true in the way that "this brick does
not support `changeType`" is true, and worthless. That is how a matrix starts
claiming things nobody measured.

## One report shape, three playback stacks. A probe on a Samsung, an Apple TV and
a Fire TV should produce reports you can put side by side and read as one
table — otherwise each platform drifts into answering its own questions and
the device matrix becomes a pile of anecdotes.

| Stack | Platforms | Probe | Status |
|---|---|---|---|
| `mse` | webOS, Tizen, VIDAA, HbbTV, desktop/mobile browsers | [`harness/`](../../platforms/harness/) — ES5, no dependencies | built |
| `avplayer` | tvOS, iOS, iPadOS, macOS native | [`appletv/`](../../platforms/appletv/) — Swift, AVFoundation | built for tvOS |
| `exoplayer` | Android TV, Fire TV, Android | not written yet | **planned** |

The three cannot share code. tvOS has no WebKit at all — verified against the
installed SDK, there is no `WebKit.framework` in `AppleTVOS27.0.sdk` — so the
web harness has nowhere to run there, and AVFoundation answers nothing about
MSE. What they share is this contract.

## The rule that makes reports comparable

**`null` means "this platform cannot be asked". `false` means "asked, and the
answer is no".**

That distinction is the whole point. An Apple TV reporting
`changeType: false` would be a lie — `SourceBuffer` does not exist there, so
the question is meaningless, and the honest answer is `null`. An LG reporting
`changeType: false` is a measurement. Collapsing the two is how a matrix
starts claiming things nobody measured.

Every field below is nullable for that reason, and a probe must leave a field
`null` rather than guess a plausible value.

## Envelope

```jsonc
{
  "schema": "kiss-probe/2",
  "generatedAt": "2026-11-27T13:37:05.123Z",
  "note": "…safe to attach to a public issue…",

  "device": {
    "platform": "webos|tizen|vidaa|hbbtv|tvos|ios|android|firetv|web",
    "stack":    "mse|avplayer|exoplayer",
    "osVersion": "17.0",        // null when the platform will not say
    "model":     "AppleTV14,1",
    "engine":    "chromium 53", // null off the web
    "userAgent": "…"            // null off the web
  },

  "capabilities": {
    "codecs":     [ { "codec", "label", "supported", "method" } ],
    "keySystems": [ { "system", "supported", "schemes", "trustworthy", "note" } ],
    "protocols":  { "hls": true, "dash": false },
    "hdr":        { "hdr10": null, "dolbyVision": null, "p3": null, "rec2020": null },
    "platformSpecific": { }     // free-form, never compared across stacks
  },

  "conformance":  [ { "name", "pass", "detail", "answers" } ],
  "streamProbes": [ { … see below … } ]
}
```

### `capabilities.codecs[]`

`supported` is `true`/`false`/`null`, and **`method` names how it was asked**,
because the answer is only as good as the question:

| stack | method |
|---|---|
| `mse` | `MediaSource.isTypeSupported` and `HTMLMediaElement.canPlayType` |
| `avplayer` | `AVURLAsset.isPlayableExtendedMIMEType` |
| `exoplayer` | `MediaCodecList` / `MediaCodecUtil.getDecoderInfo` |

None of these is proof of decode. Only playing the stream is, which is what
`streamProbes` is for.

### `capabilities.keySystems[]`

```jsonc
{
  "system": "widevine|playready|fairplay|clearkey",
  "supported": true,          // a CDM was actually created, see below
  "cdmCreated": true,
  "schemes": { "cenc": true, "cbcs": null },
  "trustworthy": false,
  "note": "control scheme accepted; this engine ignores encryptionScheme"
}
```

`trustworthy: false` means the probe caught the platform answering a question
it cannot actually answer, so `schemes` must be read as unknown regardless of
what it says. Two measured examples, both from one LG running Chrome 53:

- It accepts a **deliberately invalid** `encryptionScheme`, so every scheme it
  claims is meaningless.
- It resolves `com.apple.fps` — but only for `cenc` init data. Ask with `skd`
  or `sinf` and it correctly refuses. **A key-system probe must ask in that
  system's own init data type**, or it gets a false positive. The web harness
  currently asks every system with `['cenc','keyids']`, which is why its
  FairPlay row is wrong.

A third, for whoever writes the ExoPlayer probe: this LG's Widevine **refuses
any configuration with `persistentState: 'not-allowed'`**. A prober that asks
that way concludes the device supports nothing at all.

#### Identify init data by its key ids, not by its bytes

A fourth, and the most expensive one here. A stitched stream can carry the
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

#### `supported` means a CDM was created, not that access resolved

**Two calls, not one.** `requestMediaKeySystemAccess` resolving is not support;
the probe must then call `createMediaKeys()` and only report `supported: true`
if that succeeds. Where it does not, say so in `note` and set `cdmCreated:
false`.

This is not defensive coding, it is a measured device. On Amazon Vega
(Kepler 2.1, `AFTCA002`, 2026-11-27) the WebView resolves
`requestMediaKeySystemAccess` for Widevine *and* PlayReady — the native log
prints `requestMediaKeySystemAccess result=1` and offers hardware robustness —
and then rejects `createMediaKeys()` with `NotSupportedError` for all 32
combinations tried. `org.w3.clearkey` fails the same way, which is the proof:
that WebView has an EME interface and no CDM behind it. Re-measured on the
aarch64 package after finding that `uname -m` on that device reports `armv7l`
and lies — identical result, so an architecture mismatch is ruled out rather
than assumed away. On Vega the real
implementation is a polyfill in the React Native layer, unreachable from a page.

Before the second call, the report for that device read `supported: true,
trustworthy: true` for Widevine on hardware that cannot decrypt one frame —
precisely the overstatement this contract exists to prevent. The same check
returns `CDM OK` on the LG set over CDP, so it separates a real CDM from an
advertised one rather than simply reporting less.

Creating a CDM is still not proof of decode, and on this family it is not even
proof of the *resolution* claimed: Amazon's developer community has an open
report of a Fire TV Stick HD (2026) WebView answering
`mediaCapabilities.decodingInfo()` "supported, smooth and power-efficient" for
4K Widevine on an HD-only device, which then fails with
`OEMCrypto_DecryptCENC failed: status = 13`. **Do not source codec or
resolution claims from `decodingInfo()`.** `capabilities` is a record of what
the device said; `streamProbes` is the record of what it did, and only the
second one settles an argument.

### `streamProbes[]` — the genuinely comparable part

```jsonc
{
  "id": "otnet-vod-dash",
  "url": "https://…/master.mpd",   // query string stripped, always
  "protocol": "dash|hls",
  "stack": "mse|avplayer|exoplayer",

  "periods": 7,            // DASH periods, or HLS discontinuity count, or null
  "discontinuities": null,
  "segments": 54,          // null where the stack does not expose them (AVPlayer)
  "bytes": 13498448,       // null likewise

  "firstFrameMs": 3436,
  "playedSeconds": 104.9,
  "stalls": 0,
  "droppedFrames": 0,
  "gapJumps": 0,           // holes the player had to jump; null if it is not ours to see

  "adMarkers": [ { "period", "marker": { "where", "scheme" } } ],
  "errors": []
}
```

`firstFrameMs`, `playedSeconds`, `stalls` and `droppedFrames` are the four that
mean the same thing on every stack, so those are the columns a device matrix
should be built from. `segments` and `bytes` are MSE-shaped: AVPlayer and
ExoPlayer manage their own loading and will report `null`.

On Apple these come from `AVPlayerItemAccessLog`
(`numberOfStalls`, `numberOfDroppedVideoFrames`, `durationWatched`), which is
why they are real numbers rather than estimates.

## Sanitisation, on every platform

Non-negotiable, and it is what makes a report safe to commit to a public
repository and attach to a public issue:

- **URLs lose their query string** before they are recorded. Session tokens
  live there.
- **Never recorded:** licence payloads, licence URLs, keys, key ids, auth
  headers, API keys. A DRM block is reduced to provider, container and a key
  **count**.
- Logs carry sizes and status codes, never bodies.

## Adding a platform

1. Answer what your stack can answer; leave the rest `null`.
2. Put anything stack-specific in `capabilities.platformSpecific` — it is never
   compared across stacks, so it can be any shape.
3. Report to the same collector (`./build.sh collect`), which takes a JSON
   `POST` and writes to [`platforms/reports/`](../../platforms/reports/).
4. Validate before committing: `./build.sh validate-reports`.

The collector is deliberately dumb — an HTTP listener that accepts a POST body
or a sequence of `GET` beacons. Anything that can make an HTTP request can
report, which is the only integration requirement.
