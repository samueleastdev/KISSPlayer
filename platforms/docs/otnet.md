# OTNet as a stream source

OTNet hands out server-stitched streams: you give it a content id, it gives
back a manifest with the ads already spliced in. `platforms/harness/otnet.js`
is the whole integration — one mint call, one manifest inspection, no more.

**It is a source, not a player feature.** The DASH stitch plays on the device,
DRM and ads included — see [DRM: it plays](#drm-it-plays). HLS does not, and
[What it still cannot do](#what-it-still-cannot-do) says why.

## The point of it here

[`streams.json`](../streams.json) records two gaps in the public test
catalogue, and an OTNet stitch is both of them:

| Gap | What OTNet gives | Measured on LG `blah`, 2026-11-27 |
|---|---|---|
| `dash-inline-ad-periods` — DASH multi-period with **inline** ad periods, not xlink | 7 periods, `xlink=0`: `preroll → content → midroll → content → midroll → content → postroll` | periods 7, xlinkPeriods 0 |
| `hls-discontinuity-ads` — HLS VOD with `EXT-X-DISCONTINUITY` ad breaks | 6 × `EXT-X-DISCONTINUITY`, 4 × `EXT-X-DATERANGE` carrying `SCTE35-OUT` | discontinuities 6, dateRanges 4 |

That second one is the gap `streams.json` says *"blocks verifying the HLS side
of Decision 1, which the proposal already flags as the main Phase 2 risk"*.

**The DASH gap is answered in practice, not formally closed.** The inline
ad-period shape is now parsed *and played* on a real TV, through all seven
periods. The gap entry asks for a clear fixture and this is not one, so it
stays open as written — but nothing about inline ad periods is unverified any
more. The HLS gap is genuinely still open: that stitch is `cbcs`/FairPlay and
only its manifest shape has been measured.

## Setup

The API key is a credential. It goes in
`platforms/harness/local-config.js`, which is gitignored:

```js
window.KISS_LOCAL = {
  otnet: {
    apiKey: 'otn_...',                       // never committed
    baseUrl: 'https://otnet.io',
    contentId: '6a70656a40f957eb6b2e16ed'
  }
};
```

Copy [`local-config.example.js`](../harness/local-config.example.js) to start.
Without a key the two OTNet rows still appear in the Streams panel, marked
`[needs local-config]`, and do nothing.

There is no `.env` here, deliberately — see
[platforms/README.md](../README.md#secrets-none). The content id is not a
credential, just an asset identifier, so the sample one lives in the committed
example file.

## The contract

Verified against `https://otnet.io` on 2026-11-27:

```
POST /api/v1/playback/vod/mint
X-Api-Key: <publisher key>
{ "contentId": "<id>", "protocol": "dash" | "hls" }
```

→ `200` with the content document, carrying a `playback` block:

| Field | What it is |
|---|---|
| `masterUrl` | The stitched manifest. No query string; the session is in the path |
| `protocol` | What the server actually chose |
| `decision` | Why: container, encryption scheme, key systems, whether it downgraded |
| `drm` | `null` for clear content, otherwise a session-DRM block |
| `adbreaks.breaks[]` | Type, start, duration per break |
| `sessionToken` | Gates the DRM licence exchange |

Two things make calling this directly from a TV possible: the mint answers
`Access-Control-Allow-Origin: *` and allows the `X-Api-Key` header, so it works
from the LAN http origin *and* from a packaged widget's `file://` origin. A
production player does **not** do this — it keeps the key server-side behind a
session proxy (`/api/otnet/session`) and sends a short-lived JWT instead. The
harness calls it directly because it is a test harness on a LAN, and that
trade is worth stating rather than copying into a player.

## The API

```js
KissOtnet.resolve({ contentId, protocol }, function (err, r) {
  // r.url        the stitched manifest
  // r.protocol   what the server chose
  // r.drm        null, or { provider, kids, ... }
  // r.adBreaks   [{ type, startTime, duration, ... }]
  // r.decision   { container, scheme, keySystems, downgraded, reason }
});

KissOtnet.inspectManifest(r, function (err, shape) {
  // shape.periods / xlinkPeriods            DASH
  // shape.discontinuities / dateRanges      HLS
  // shape.encryptionTags                    either
});

KissOtnet.preferredProtocol('webos');   // 'dash'
KissOtnet.configured();                 // is a key set?
```

Both arguments default from `local-config.js`, so `resolve({}, cb)` works once
configured. That is the "options are just the content id" shape: everything
else is either negotiated by the server or read from local config.

### Protocol choice

`preferredProtocol()` is keyed on the **platform**:

- Apple (`ios`, `tvos`, Safari on `macos`) → **HLS**, because FairPlay only
  ships in `cbcs`.
- Everything else, webOS and Tizen included → **DASH**, because `cenc` is what
  Widevine and PlayReady decrypt.

It is deliberately **not** driven off a key-system probe, and the harness now
proves why rather than asserting it. See
[the encryption-scheme control](#the-encryption-scheme-control) below: this LG
reports `com.apple.fps` supported and *cannot be asked* whether it does `cbcs`,
so a probe-driven choice would hand it an HLS/cbcs stream it cannot decrypt.

This matches what OTNet itself does. Its own protocol pick is asset-driven —
prefer DASH, fall back to HLS only when the asset has no DASH variant
(`player/src/mint/pickProtocol.js` in the OTNet repo):

```js
// prefer DASH; fall back to HLS only when the asset is HLS-only
// -- the classic BuyDRM pattern: variants: [{protocol:'hls', container:'fmp4'}]
```

So the full production rule has **two** inputs, and this wrapper implements
only the first:

| Input | Rule | Here? |
|---|---|---|
| Platform | Apple → HLS, everything else → DASH | yes |
| Asset variants | DASH if the asset has a DASH variant, else HLS | no — the server downgrades instead |

The second is safe to omit because the mint downgrades server-side when the
requested protocol has no variant, and `resolve()` reports back what the server
actually chose (`r.protocol`, `r.decision`) rather than what was asked for. A
caller must read the answer, not assume it. That is not hypothetical: minting a
live channel with `protocol: 'dash'` returns `hls`, because that channel has no
DASH variant.

The modern path is to send a `client` capability declaration
(`{ protocols, keySystems, platform }`) and let the mint decide, which is what
the OTNet players do via `detectCapabilities()`. This wrapper sends only the
legacy `protocol` hint. That is a considered omission: building a declaration
from this harness's key-system probe would feed the mint the FairPlay lie and
could get an LG refused, or worse, served cbcs.

The harness lists the device's own protocol first and the other as a
cross-check, because the other protocol's manifest is still worth counting
even where it could never be decrypted.

### The encryption-scheme control

Asking `requestMediaKeySystemAccess` which key systems exist is nearly
useless on these engines. The harness now asks a sharper question, and the
answer changed what this integration could claim.

For every supported key system it probes three `encryptionScheme` values:
`cenc`, `cbcs`, and **a deliberately invalid one**. `encryptionScheme` was
added to EME long after these engines shipped, and an unknown dictionary
member is silently ignored rather than rejected — so:

| Control | Meaning |
|---|---|
| rejected | the field is honoured; `cenc`/`cbcs` are real answers |
| **accepted** | the field is ignored; every scheme it claims is meaningless |

**Measured on LG webOS (Chrome 53), 2026-11-27: the control was accepted.**
Widevine, PlayReady, FairPlay and ClearKey all report `unknowable`, and the
Capabilities panel says so in those words rather than printing a `yes` it
cannot stand behind.

That is the finding that justifies the platform-keyed rule above. The device's
inability to answer is why OTNet picks from the platform and the asset, and why
the `com.apple.fps: yes` row is a lie this probe can now *explain* instead of
merely reporting. It is the tier-2-versus-tier-3 principle applied to DRM: ask
a question the device must get wrong, and calibrate the rest from the wrong
answer.

## What `com.apple.fps: yes` on this LG actually means

The Capabilities panel reports `com.apple.fps` supported on a webOS set, which
is obviously false. Probing it properly, on the device, settles what it is:

| key system | initDataTypes | distinctiveIdentifier / persistentState | result |
|---|---|---|---|
| `com.apple.fps` | `['cenc']` | optional / optional | **resolves** (negotiates di=required ps=required) |
| `com.apple.fps` | `['skd']` | optional / optional | rejected |
| `com.apple.fps` | `['sinf']` | optional / optional | rejected |
| `com.apple.fps` | `['sinf','skd']` | not-allowed / not-allowed | rejected |

webOS exposes a key system **named** `com.apple.fps` that will not accept
FairPlay init data at all — only `cenc`. It is an alias onto a cenc CDM. Ask it
the FairPlay question (`skd`/`sinf`) and it answers correctly; ask it a cenc
question and it says yes to a name it cannot honour.

So the lie is narrower than "this device lies about FairPlay": **the probe has
to ask in the key system's own init data type**, or the answer is meaningless.
The harness's probe uses `['cenc','keyids']` for every system, which is why it
gets a false positive here. Worth fixing when the probe is next touched.

### And a second finding, which is the one that matters

Isolating the fields for **Widevine**, which this set demonstrably plays:

| initDataTypes | distinctiveIdentifier | persistentState | result |
|---|---|---|---|
| `['cenc']` | optional | optional | resolves (negotiates di=not-allowed **ps=required**) |
| `['cenc']` | not-allowed | optional | resolves |
| `['cenc']` | optional | **not-allowed** | **rejected** |
| `['cenc']` | required | required | resolves |

**`persistentState: 'not-allowed'` is the sole discriminator.** webOS Widevine
negotiates `persistentState: required` and refuses any configuration that
forbids it; `distinctiveIdentifier: 'not-allowed'` is fine on its own.

That is a real device quirk for [compatibility.md](../../docs/architecture/compatibility.md)
§5, and a trap for any capability probe: a prober that asks with
`persistentState: 'not-allowed'` concludes this LG supports **no key systems at
all**, Widevine included. Measured 2026-11-27 on `blah`, webOS Chrome 53.

## DRM: it plays

The DASH stitch is `cenc`/Widevine and **the harness plays it**, ads included.
`src/web/drm-min.js` is the whole of it: get a CDM, hand it the init
data the media carries, post the challenge, feed the licence back. One key, one
session, no persistence, no renewal, no rotation, no FairPlay.

The licence endpoint is not in the mint response — the client synthesises it
from the session token, which is how the publisher's API key stays server-side.
The client synthesises it from the session token and the key system, which is
how the publisher's API key stays server-side (`player/src/drm/OtnetDrm.js` in
the OTNet repo):

```
<baseUrl>/api/v1/playback/drm/license?token=<sessionToken>&system=widevine
```

**Measured on LG webOS (Chrome 53), 2026-11-27:**

| | |
|---|---|
| Widevine licence | 629 bytes, session updated, key status `usable` |
| First frame | 2850 ms |
| Periods appended | 7 of 7, contiguous, 28 s |
| Segments | 14, 2.9 MB |
| Decode | 336+ frames, **0 dropped**, 640×360 |
| Errors | none |

Playback runs `preroll → content → midroll → content → midroll → content →
postroll` straight through, so every one of the six period transitions is
decoded rather than merely appended.

`drm-min.js` is loaded only by the OTNet path. Every clear stream still goes
through the dumb loader untouched, so the promise that a clear-stream failure
tells you about the device and not about the harness still holds.

### Nothing from the licence path is ever logged

Not the licence URL (its query string carries the session token), not the
challenge, not the licence, not a key id. Sizes and statuses only:

```
DRM requesting com.widevine.alpha
DRM encrypted: cenc, 632 bytes init data
DRM challenge 2059 bytes -> licence server
DRM licence 629 bytes, updating session
DRM key status: usable
```

In the report the DRM block is reduced to provider, container and a key
**count**. Verified against the committed reports: no token, no JWT, no key
ids, no query strings.

## Watching it: the demo page

`player.html` is where to look if the question is "does this play properly",
rather than "did the bytes arrive". It plays the OTNet stitch on the real
timeline with the ad breaks drawn on the seek bar, an **Ad 1 of 4 · 53s left
· skippable** badge while one is on screen, play/pause and ±10s seeking, all
D-pad operable.

![The demo running on the LG: segmented timeline with four amber ad blocks, and
an "Ad · before 1 of 4 · 70s left · skippable" badge over the
picture.](images/lg-otnet-ssai-demo.png)

Measured on the LG, 2026-11-27: `Jamiroquai - Love Foolosophy`, duration 9:02,
4 ad breaks, Widevine. Played from the preroll through the boundary into
content unattended — 98s in, 3086 frames decoded, 0 dropped, buffer held flat
at ~95s.

Two deliberate limits, both visible rather than hidden:

- **Seeking only works inside the buffered window.** The loader has no segment
  index and does not refetch on seek, so scrubbing the whole programme is not
  something it can honestly offer. The bar draws what is buffered, and a seek
  outside it says so instead of freezing.
- **It feeds a sliding window**, 60s ahead and 30s behind, rather than
  buffering the whole 542s. The first version appended a flat 170s and called
  `endOfStream`, which played the preroll and the first content period and then
  stopped dead with `ended` true — indistinguishable from a crash, and
  reported as one.

## The 104ms hole, and why Shaka hid it

The stitch is contiguous on paper and is not contiguous in the buffer. Measured
on the device:

```
buffered range 0:  0.000000 -> 78.999999     (preroll-0)
buffered range 1: 79.104000 -> 171.103999    (content-0 onward)
                  ^^^^^^^^^ 104.001 ms hole
```

The cause is not the period duration, which is correct. Per-track media
lengths from the manifest:

| period | declared | audio | video | video short by |
|---|---|---|---|---|
| preroll-0 | 79.104 | 79.1040 | 79.0000 | **104ms** |
| content-0 | 76.000 | 76.0000 | 76.0000 | — |
| midroll-0 | 79.104 | 79.1040 | 79.0000 | **104ms** |
| content-1 | 74.000 | 74.0000 | 74.0000 | — |
| midroll-1 | 79.104 | 79.1040 | 79.0000 | **104ms** |
| content-2 | 75.856 | 75.8560 | 75.7667 | 89ms |
| postroll-0 | 79.104 | 79.1040 | 79.0000 | **104ms** |

Each period declares the **audio** length, which is the longer track and the
right choice. The video track is shorter, because audio is encoded in a
separate pass with no duration pinned to the video frame grid: audio lands on
an AAC boundary, video truncates to the last whole frame. The same ad creative
is reused for all four breaks, so the same hole lands at all four — and
`content-2` has a smaller version of it, which is the part that matters below.

`element.buffered` is the intersection across SourceBuffers, so appending
audio as well as video does not paper over it: video is the limiter either way.
Confirmed with both tracks attached.

On the television this is a **freeze at the end of the preroll**: `readyState`
drops to 1, `currentTime` stops, and nothing restarts it. A seek that lands in
the hole is worse — it never completes and `seeking` stays true indefinitely,
which is why the first version of the fix did nothing (it skipped while
seeking).

`dash-min.js` now jumps any hole under 500ms, forward only, logged and counted:

```
gap jump 1: 78.600 -> 79.105 (104ms hole at a period boundary)
```

Holes bigger than that are left alone and reported, because a large gap is a
real failure and hiding it would be the opposite of the point.

**This is the design input, not the workaround.** Shaka's `smallGapLimit`
defaults to 0.5s, so a mainstream player jumps these holes without anyone
noticing they exist — which is exactly why the same stream plays there and
froze here.

For KissPlayer it means gap detection and jumping are not optional polish on
`BufferController`: **SSAI does not work without them.** And that holds even if
the encoder is fixed. Padding the ad creatives would remove four of the five
holes and cannot remove the fifth, because `content-2`'s is in the asset tail,
not the ad. Any client must survive sub-150ms holes in a stitched stream,
permanently — which is a better thing to write into a contract than a
packaging change.

## The other stack: FairPlay on Apple TV

The HLS stitch is `cbcs`/FairPlay, which this LG provably cannot decrypt — and
which an Apple TV can. So the same OTNet title reaches two devices through two
entirely different DRM systems, from one mint:

| | LG webOS | Apple TV 4K |
|---|---|---|
| Protocol | DASH | HLS |
| Scheme | `cenc` | `cbcs` |
| Key system | Widevine | FairPlay |
| Player | `dash-min.js` + `drm-min.js`, MSE | `AVPlayer` + `AVContentKeySession` |
| Licence | 629 bytes | 876 bytes |

Measured on `AppleTV14,1`, tvOS 27.2.1, 2026-11-27:

```
demo: DRM certificate 1253 bytes
demo: DRM key requested
demo: DRM challenge 6848 bytes -> licence server
demo: DRM licence 876 bytes (raw), key set
demo: ad break started: preroll 1/4 at 0s for 79s (skippable)
demo: ad break ended (preroll)        <- exactly 79s later
demo: at 0.0s / 542s playing
```

Duration resolves to 542s, matching the DASH stitch's 542.272s, and the
preroll ends precisely on its declared boundary.

Two things worth recording for anyone writing a FairPlay client against
OTNet:

- **The licence URL is synthesised exactly as it is for Widevine**, with
  `&system=fairplay` instead. The certificate comes from
  `playback.drm.fairplay.certificateUrl`.
- **The CKC comes back raw, not base64.** Servers differ, and the difference
  is invisible until playback silently fails, so
  [`FairPlayKeyLoader.swift`](../../src/apple/KissPlayerKit/FairPlayKeyLoader.swift) tries base64 and
  falls back to raw rather than assuming either.

Apple needs no gap jumping here: `AVPlayer` handles the 104ms holes itself,
the same way Shaka does.

## What it still cannot do

**HLS.** The harness has no HLS loader, and OTNet packages HLS as
`cbcs`/FairPlay, which this device could not decrypt even with one. That entry
mints and counts the manifest, then returns a clear unsupported error.

**Everything else about OTNet.** Entitlement, viewer tokens, paywalls, rating
gates, analytics, licence renewal, series queueing. The mint returns paywall
and rating bodies on 402/403 and the wrapper surfaces the reason, but it does
nothing with them.

## For the player, when it exists

The player does not exist yet, so nothing here is in `src/`. When it does, this
belongs as an optional module on its own entry point — `kiss/otnet` alongside
`kiss/drm` and `kiss/ads` in
[the proposal's §4 layout](../../docs/architecture/README.md) — because it is
protocol-adjacent source resolution, and
[Decision 1](../../docs/architecture/README.md) keeps that out of `core/`,
`stream/`, `media/` and `abr/`.

**Match the surface OTNet's own web player already exposes** rather than
inventing one. That player's entire public API is a content or channel id plus
optional endpoint overrides:

```html
<otnet-video-player content-ids="6a70656a40f957eb6b2e16ed"
                    session-endpoint="/api/otnet/session"></otnet-video-player>
```

Note `content-ids` is **plural**, with a `start-index` — a series resolves to
its episodes and the player queues them, minting each on arrival so every
episode keeps its own entitlement and DRM session. A single-id surface would
have to be widened later. So:

```js
player.load({ otnet: { contentIds: ['...'], startIndex: 0 } });
player.load({ otnet: { channelId: '...' } });     // linear
```

`resolve()` already returns everything such a call needs: URL, protocol, DRM
block and licence token.

### Ad events are a first-class requirement

Recorded here because this integration is what surfaced it. A player driving
SSAI has to **emit events at every ad boundary**, not merely play across it:
break start and end, ad start and end, progress quartiles, skippability and
skip, plus the ad's identity. OTNet's mint already supplies the material —
`adbreaks.breaks[]` carries type, `startTime`, `duration`, `advertiser`,
`adTitle`, `trackingId`, `skippable` and `skippableAfter`, and the stitched
manifests carry in-band markers (`EXT-X-DATERANGE` with `SCTE35-OUT` and
`X-OTNET-ADBREAK` on HLS, `EventStream`/`emsg` on DASH).

Two consequences for the proposal:

- The typed event map in `core/events.ts` needs an ad event family, so a host
  application can render a countdown, block seeking through a break, and report
  impressions without reaching into internals.
- `ads/` (entry `kiss/ads`) owns turning markers into that timeline. Decision 1
  keeps it out of `core/`, `stream/`, `media/` and `abr/`, so the scheduler
  never learns what an ad is.

This is a requirement captured from use, not yet a proposal change. It belongs
in the proposal before any of it is written.

Adding this to the proposal is a proposal change, with a reason — not something
to retrofit once code exists.

### Where the key goes in a real client

The harness sends `X-Api-Key` from the device because it is a test harness on a
LAN. **A player must not.** The production pattern keeps the key server-side
and gives the client a short-lived JWT:

```
browser → POST /api/otnet/session   (publisher's own origin, no key)
              → POST https://otnet.io/api/v1/viewer/session
                with X-Api-Key, server-side
              ← session JWT, entitlement, paywall body forwarded verbatim
browser → POST /api/v1/playback/vod/mint  with Authorization: Bearer <JWT>
```

The server-side key is read from **`OTNET_API_KEY`** — that is the established
name in the OTNet stack, so a future proxy here should use it and not invent a
variant. There is deliberately no `.env` in this repo yet: nothing reads one,
and a sample file for code that does not exist is the abandoned scaffolding the
[non-negotiables](../../CLAUDE.md#non-negotiables) forbid. It arrives with the
proxy that needs it.

### Linear channels: verified, not implemented

`POST /api/v1/playback/live/<channelId>/mint`, same key, **different response
shape** from VOD — worth knowing before anyone wires it up:

| | VOD mint | Live mint |
|---|---|---|
| Wrapper | content document with a `playback` block | `{ channelId, channel, playback }` |
| URLs | one `masterUrl` | `masterUrl` plus separate `hlsUrl` / `dashUrl`, either of which may be `null` |
| `decision` | present — the server negotiated | `null` on this deployment; it does not negotiate live |
| Extras | `adbreaks.breaks[]` | `renewAfterMs`, `expiresAt`, `nextTransitionAt`, `liveTitle` |

Checked on 2026-11-27: `GET /api/v1/catalog/channels` lists **105** channels,
and the one minted (`Live`) came back **clear — `drm: null`** and HLS-only
(`dashUrl: null`), which is why it answered `hls` despite a `dash` request.

Two consequences:

- **A clear live SSAI stream is reachable**, and the harness could genuinely
  *play* that — unlike the VOD stitches, there is no DRM in the way. This LG
  reports native HLS support, so the harness's existing `video.src` path would
  carry it. That is the one OTNet case that could produce a real playback
  measurement on a TV rather than a structural one.
- **Asking for a protocol is not enough on live.** A caller must read
  `dashUrl` / `hlsUrl` and handle `null`, because the protocol it receives may
  not be the one it asked for. A wrapper that assumed `masterUrl` matched the
  requested protocol would quietly hand an LG a cbcs HLS URL.

It is left unimplemented as a **scope decision**, not for want of a channel
id — the wrapper is deliberately one mint and one inspection. It is a small
addition when wanted, and the table above is what it has to account for.

### Catalogue metadata without a mint

`GET /api/v1/catalog/content/<id>` returns the title document, and
`GET /api/v1/catalog/channels` the channel list. Both are the cheap way to
label a stream in a UI without minting a playback session.

## Reports

OTNet probes land in the committed report under `streamProbes[].otnet`, and are
sanitised the same way as everything else: the manifest URL has its query
string stripped, the API key never leaves the request header, the session token
is never recorded, and the DRM block is reduced to provider, container and a
**key count** — never key ids. Verified on the report in
[`reports/`](../reports/).
