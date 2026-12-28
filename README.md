<img src="brand/icons/repo/readme-header-1200x300.png" alt="KissPlayer" width="100%">

# KissPlayer

### One player to rule them all

**An adaptive streaming player built on the premise that most of the complexity in existing players is accidental, not inherent.**

DASH and HLS. Zero runtime dependencies. Designed to run on a 2016 television — and on the sixty-odd other things in the [support list](platforms/SUPPORT.md).

<img src="https://media.giphy.com/media/eKdAVlKkv1qSs/giphy.gif" alt="The One Ring" width="420">

---

![The device harness on an LG webOS TV, playing a server-stitched SSAI stream with Widevine DRM. The timeline is split into one block per period — amber for the four ad breaks, grey for the content between them — and a badge over the picture reads "Ad · before 1 of 4 · 70s left · skippable".](platforms/docs/images/lg-otnet-ssai-demo.png)

That is server-side ad insertion, Widevine-protected, seven periods, playing on an **LG webOS set running Chrome 53** — through roughly 1,500 lines of dependency-free ES5. Widevine licence acquired on the device, ad breaks in their real positions, **0 dropped frames**.

It is also **not the player**. Read on, because what that photograph actually proves is more interesting than a demo.

---

## What this repository is today

| | |
|---|---|
| **An architecture proposal** | [`docs/architecture/`](docs/architecture/README.md) — the design, in detail, with its own critical self-review and a list of what could sink it |
| **A modular ABR engine** | [`docs/abr.md`](docs/abr.md) — an estimator, four switchable restrictions, interchangeable strategies, and a device that picks its own algorithm from what it has taught the player |
| **A device harness** | [`platforms/`](platforms/README.md) — a probe that runs on real TVs and turns design assumptions into measurements |
| **Committed evidence** | [`platforms/reports/`](platforms/reports/) — dated JSON from real hardware, sanitised and safe to attach to a public issue |
| **Two player implementations** | [`src/apple/`](src/apple/) (Swift, AVPlayer) and [`src/web/`](src/web/) (MSE, ES5). Both play a DRM + server-stitched-ad stream on real hardware |

KissPlayer is **one API with a native implementation per playback stack**, not a web player — tvOS has no WebKit at all, so on an Apple TV a native implementation is the only option there is.

**What is and is not written, precisely.** `src/apple/` is real: it plays the OTNet DRM + SSAI stitch on an Apple TV and an iPhone, with FairPlay. `src/web/` started as a deliberately primitive loader — lowest representation, strictly sequential, no ABR, no retry — because a dumb loader tells you about the television rather than about itself. It is not that any more: it now has one scheduler loop, buffer targets from a device profile, a retry policy, and a **modular ABR** with two interchangeable strategies and a per-device choice between them ([`docs/abr.md`](docs/abr.md)). What is *built* is still not what is *verified*: the ABR is measured in a browser, and the signals written for old televisions have not fired on one. Neither is the player the proposal describes: the TypeScript module structure in [`docs/architecture/`](docs/architecture/README.md) is still a proposal, and what exists is its shape in ES5 rather than its layout. `src/exoplayer/` and `src/roku/` now hold the playback decisions for their stacks and little else; the apps that embed them still live under `platforms/`.

The sequencing is deliberate, and it is the lesson from the previous attempt: **the hard questions get answered on real hardware before the player is written, not after.** A design built on an unverified hypothesis is how the last attempt ended up rewriting itself.

---

## The thesis

Shaka Player, dash.js and hls.js are reliable, well-engineered software. They are also hard to understand, and not because they are badly written. Each accumulated three structural properties that multiply complexity:

1. **Protocol knowledge leaks past the parser.** DASH or HLS concepts reach the buffering layer.
2. **Cancellation is a discipline, not a structure.** Every player has had the bug where a response from a previous source lands after a new one loaded. The fix is always "check a flag" — which works only while every author remembers to.
3. **Per-stream concurrent loops.** Audio, video and text each run their own fetch/append loop, and the interesting bugs live in the interactions.

Three decisions follow, and almost everything else follows from them:

### 1. Protocol knowledge stops at the parser

A parser's only job is `(bytes, url) → Timeline`. Downstream, **no component can tell DASH from HLS.**

The unification that makes it work: **a DASH Period and an HLS discontinuity sequence are the same concept** — a span of the presentation with its own initialisation, codec, timestamp base and encryption. Most players model them separately. Model them once as `Period`, and SSAI ad breaks, multi-period DASH and HLS discontinuities all collapse into "a timeline with more than one period".

The test is mechanical, and becomes a CI lint rule as soon as there is code to lint: `grep -ri "dash\|hls" src/core src/stream src/media src/abr` must return nothing.

### 2. Cancellation is structural

Not a flag you remember to check. A load generation that makes stale work impossible to apply.

### 3. One scheduler loop

Not one per stream. The interesting bugs live between the loops, so there is only one.

**14 components.** Shaka has roughly 80 classes in its core.

---

## What has already been measured on real hardware

Not predictions — findings, with [committed reports](platforms/reports/) behind them. From an LG webOS set reporting `Chrome/53.0.2785.34`:

**A documented hypothesis was wrong.** [`compatibility.md`](docs/architecture/compatibility.md) §5 predicted that webOS ≤ 5 resolves `remove()` before memory is released, which would force buffer eviction to verify rather than trust the event. It does not reproduce: `8s → 0s in 2ms`, visible at `updateend`. That assumption is deleted rather than designed around.

**`SourceBuffer.changeType` is absent entirely** — not present-and-broken. Seamless codec switching is impossible on this set, so recovery must default to reloading the buffer wherever `changeType` is false.

**A key-system probe has to ask in the key system's own init data type.** This LG answers *yes* to `com.apple.fps` — but only for `cenc` init data; ask it with `skd` or `sinf` and it correctly refuses. It is an alias onto a cenc CDM, not FairPlay.

**`persistentState: 'not-allowed'` is refused by this set's Widevine.** A capability prober that asks that way concludes the device supports **no key systems at all** — on a device that plays Widevine content perfectly.

**Server-stitched streams are not contiguous.** Measured a **104ms hole** at every ad boundary, where the ad creative's video track runs shorter than its audio. The element freezes in it at `readyState 4` — reporting it has enough data while the playhead never moves. Mainstream players jump holes under 500ms silently, which is exactly why nobody notices they exist. For this design it settles an open question: **gap detection and jumping are not optional polish. SSAI does not work without them.**

**Buffer capacity is still unmeasured.** The test held 600s across 150 appends and stopped at its own ceiling, not the device's. Recorded as inconclusive rather than quietly rounded into a number — `buffer.targetSeconds` stays a guess until it is measured at a realistic bitrate.

---

## One player, sixty-odd targets, three stacks

The [support list](platforms/SUPPORT.md) is long — every TV OS, operator box, console, stick and browser worth shipping to. It is also less daunting than it looks, because almost all of it is the **same stack**:

| Stack | Covers | Probe |
|---|---|---|
| `mse` | nearly every smart TV, operator box, console and browser | [`harness/`](platforms/harness/) — ES5, runs on Chrome 38 |
| `avplayer` | Apple TV, iPhone, iPad, Safari on macOS | [`apple/`](platforms/apple/) — Swift |
| `exoplayer` | Android TV, Google TV, Fire TV, Android | [`exoplayer/`](platforms/exoplayer/) — Java, Media3 |

Vestel, Foxxum, NetRange, Zeasn, Vewd, Titan and the rest are all browsers with MSE. They differ in *which* MSE bugs they have — which is what the harness is for — not in needing new code. Only two are genuine ports: **Roku** (BrightScript) and **Apple tvOS** (no WebKit at all).

Every probe, on every stack, emits [one report shape](contracts/probe-contract/SKILL.md), so a webOS report and an Apple TV report read as one table. `./build.sh validate-reports` enforces it.

### Checked and supported

A tick means **the OTNet demo stream actually plays** on that hardware —
seven periods, four ad breaks, encrypted, subtitles — not a codec table.

| Device | Stack | Protocol | Key system | Crosses an ad boundary | Measured | Evidence |
|---|---|---|---|---|---|---|
| **LG webOS** (Chrome 53) | `mse` | DASH | Widevine | yes — all 7 periods | 2026-11-27 | [report](platforms/reports/) |
| **Samsung Tizen** (2017, Chromium 47) | `mse` | DASH | Widevine | not yet watched through | 2026-11-28 | [report](platforms/reports/) |
| **Apple TV 4K** (tvOS 27) | `avplayer` | HLS | **FairPlay** | yes — preroll, on its declared boundary | 2026-11-28 | [report](platforms/reports/) |
| **Roku Express 4K** (Roku OS 16.0.4) | `roku` | DASH | Widevine | yes — preroll, seeked through and played on | 2026-12-08 | **console only** — see below |
| **Amazon Fire TV** (AFTMA08C15) | `exoplayer` | DASH | Widevine | not yet watched through | 2026-11-29 | [report](platforms/reports/) |
| **Samsung Galaxy A15** (Android 16) | `exoplayer` | DASH | Widevine | yes — preroll, seeked through and played on | 2026-12-08 | **console only** — no collector reachable |
| **Android TV** (Nokia Streaming Box 8000) | `exoplayer` | DASH | Widevine | not yet watched through | 2026-11-28 | [report](platforms/reports/) |
| **Chrome 158** (macOS) | `mse` | DASH | Widevine | yes | 2026-11-28 | [report](platforms/reports/) |
| **Firefox 160** (macOS) | `mse` | DASH | Widevine | yes | 2026-11-28 | [report](platforms/reports/) |

**Two rows have no committed report.** The Galaxy A15 ran its probe and built
a 3418-byte `kiss-probe/2` report, and there was no collector on the LAN to
send it to, so the evidence is a dated console measurement and nothing more.

**Roku is the other**, and it is therefore
**not** ticked on [`SUPPORT.md`](platforms/SUPPORT.md). The channel is a demo
and emits no `kiss-probe/2` report at all — `probe.report` is a declared
`cannot` for that client — so the evidence is a dated console measurement in
[`platforms/docs/roku.md`](platforms/docs/roku.md) plus somebody watching the
boundary on the screen. Under the [non-negotiables](#non-negotiables) that is
not enough for a tick, and the row says so rather than borrowing credibility
from the rows that have one.

Eight devices, one stitched title, one mint, **two key systems and four
completely separate implementations** — and on the Apple and Roku sides not a
line of shared code, because tvOS has no WebKit and Roku has no JavaScript.
What they share is [`contracts/`](contracts/).

**Measured and *not* supported** is the column that matters more.
[`platforms/SUPPORT.md`](platforms/SUPPORT.md) marks a device `[~]` when it
was measured and cannot play that stream — an Amazon Vega WebView that
advertises EME and creates no CDM, a Fire TV with no EME at all over http, an
iPhone with no `MediaSource`, a Safari with FairPlay but no Widevine — with
the reason on the line. Three of those were ticked on the strength of codec
tables until somebody checked.

### What the demo does on each stack

Generated from [`parity.json`](contracts/client-parity/parity.json), which
`./build.sh parity` gates — so this table cannot drift from the code without
failing the build.

| | `mse` | `avplayer` | `exoplayer` | `roku` |
|---|---|---|---|---|
| A list, opening into a **full-screen player** | yes | yes | yes | yes |
| Subtitles: discover / select / render | yes | yes | yes | yes |
| Own cue pipeline (not the framework's) | yes | yes | **no** | **no** |
| Audio tracks: discover | **no** | **no** | yes | **yes** |
| Audio tracks: select | **no** | **no** | wired, unexercised | **yes** |
| Track menu on screen | **no** | **no** | yes | **yes** |
| Scrub thumbnails (BIF, source-indexed) | yes | yes | yes | yes |
| Chapters | yes | yes | yes | yes |
| Segmented timeline / ad badge / ad events | yes | yes | yes | yes |
| Exact seeking | **no** | yes | **no** | **no** |
| Client-side ads (IMA): tag, pods, source time base | yes | yes | yes | **cannot** |
| Client-side ads: cue points on the bar | yes | yes | **no** | **cannot** |
| Client-side ads: postroll | yes | yes | unverified | **cannot** |

The first row is the shape of the thing, and it is not a detail: every client
is **a list of what you can watch and a full-screen player you get to by
picking one** — what an app embedding this would actually ship, not a
test page with a video element under some instrumentation. Nothing plays
until something is chosen, and closing the player stops it.

Three rows are worth reading twice:

- **Only Roku has changed audio language on hardware.** `exoplayer` now
  enumerates the renditions and offers them in a menu, and every title in the
  demo catalogue it can reach carries one audio track, so the selection path
  has never actually run — which is why the row says "wired, unexercised"
  rather than yes. `mse` and `avplayer` take whichever audio the manifest
  lists first, so on a title carrying six languages five are unreachable. A
  gap in two clients, not a platform limit.
- **Half the clients cannot report the rendition, and one of them used to
  claim it.** `roku` was ticked for `demo.rendition` and printed
  "128000 kbps" — a number its framework never defined as the video
  rendition. It is now a `cannot` with the measurement attached, alongside
  `exoplayer`, which has no rendition UI at all. A capability is only as
  true as the last time somebody looked at the screen.
- **Roku cannot do client-side ads at all**, and that is a platform fact
  rather than a to-do: Google ships IMA **DAI** for Roku — which is
  server-side insertion, the OTNet path it already plays — and no client-side
  SDK. Client-side ads there are the Roku Advertising Framework.
- **`mse` and `avplayer` parse and paint cues themselves** because their
  frameworks re-anchor cue times across an SSAI splice — caught on device in
  both cases. `exoplayer` and `roku` delegate to their framework and have
  **not** been measured across a splice, so they record that honestly rather
  than claiming it works.

### Help validate this on a device we do not have

Sixty-odd targets, eight measured. If you have hardware on
[the list](platforms/SUPPORT.md) that is not ticked, a report is genuinely
useful — especially **Hisense VIDAA, Panasonic, Vestel, Vewd, Zeasn, Foxxum,
a PlayStation or Xbox, an older Roku, or any Android TV that is not a Fire
TV.**

```bash
git clone https://github.com/samueleastdev/KISSPlayer
cd KISSPlayer
./build.sh serve            # harness on your LAN, plain http
```

Open the address it prints on the television, run the probe, and open a pull
request or an issue with the generated report from `platforms/reports/`.
`./build.sh validate-reports` checks its shape before you send it.

A clear-stream failure tells us about the device; a DRM/SSAI failure needs a
key, so if you have no OTNet key the clear tests are still worth having.

**Please do not paste secrets into an issue.** Reports are sanitised by
design — query strings stripped, no keys, no key ids, no session tokens — and
device dev-mode passphrases, signing passwords and licence tokens are not
documentation. `validate-reports` enforces the report side; the rest is on
all of us.

Two stacks, same report shape:

| | LG webOS (Chrome 53) | Apple TV 4K (tvOS 27.2) |
|---|---|---|
| Stack | `mse` | `avplayer` |
| DASH | yes, via MSE | **no** — no MPD parser exists |
| MPEG-TS | **no** in MSE | yes, 0 stalls, 0 dropped |
| Dolby Vision | no | profile 5 |
| `changeType` | absent | not applicable |

---

## Run it on your own television

```bash
./build.sh                 # targets and options
./build.sh streams         # re-verify the test stream catalogue
./build.sh lg run          # LG webOS
./build.sh tizen run       # Samsung Tizen
./build.sh serve           # harness on the LAN, plain http
```

Samsung, LG, Hisense VIDAA, Android TV, Fire TV, HbbTV and desktop are all targets. One page per device in [`platforms/docs/`](platforms/docs/README.md).

The harness has two faces: a **probe** (capabilities, MSE conformance, stream catalogue, sanitised report) and a **demo page** with real controls — segmented timeline, play/pause, seek, D-pad operable — for when the question is "does this look right to a person" rather than "did the bytes append".

Plain http is deliberate. The DASH ad-period test stream resolves its middle period over `http://`; served over https the browser blocks it as mixed content and **the ad period silently resolves empty** — the test looks like it passed while testing nothing.

---

## Repository

```
docs/architecture/     the proposal: design, API, config, errors, compatibility, roadmap
docs/abr.md            the rendition engine: estimator, restrictions, strategies, selection
contracts/             the rules every client implements, and the gates that check them
src/apple/             the avplayer implementation — Swift, FairPlay, iOS + tvOS
src/web/               the mse implementation — ES5, no dependencies, runs on Chrome 38
src/core/ src/*.ts     earlier TypeScript prototype — being replaced, not the reference
platforms/             the apps that embed the player: packaging, probe UI, reports
```

Playback behaviour lives in `src/<stack>/`. An app under `platforms/` embeds a
player and never implements one — five AVPlayer defaults were once wrong in the
Apple probe for exactly that reason, and they are now written down in
[`contracts/playback-negotiation`](contracts/playback-negotiation/SKILL.md).

Planned shape of the player, optional modules on their own entry points so the core bundle stays small:

```
core/ model/ net/ media/ stream/ abr/ platform/ parse/{dash,hls}
drm/   text/   ts/   diag/   ads/
```

---

## Non-negotiables

These are enforced, not aspirational:

- **Zero runtime dependencies.** Optional modules are separate entry points.
- **No protocol knowledge** in `core/`, `stream/`, `media/` or `abr/`. To be CI-enforced as an import-boundary rule.
- **Dead code fails the build.** No abandoned scaffolding, no commented-out implementations.
- **No placeholder claimed as working.** Out of scope returns a clear unsupported error.
- **No performance claim without a committed benchmark report.**
- **No device marked Verified** without a dated report in `platforms/reports/`.
- **No secrets, ever** — not even "public" vendor test tokens.
- **Never log** licence payloads, keys, key ids, auth headers or URL query strings.

That list is why this README says the `mse` player is a dumb sequential loader
and the proposal's player is still a proposal, instead of something more
flattering.

---

## Keep it stupidly simple

The point of KissPlayer is a clear view of what an adaptive streaming player actually does, without large abstractions or accidental architecture. Avoid features that add complexity without earning it.

If a pull request can be understood in under ten seconds, it is probably perfect.

Contributions welcome — read [`docs/architecture/README.md`](docs/architecture/README.md) first. The three decisions above are load-bearing: changing them means updating the proposal, with a reason.

---

## License

MIT. Use it, break it, modify it, improve it.
