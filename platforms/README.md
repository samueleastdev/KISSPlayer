# platforms/

The device harness: a probe app, the packaging to get it onto each TV, and a
verified catalogue of test streams.

**Nothing in here is the player.** The player lives in
[`src/<stack>/`](../src) — [`src/apple/`](../src/apple),
[`src/web/`](../src/web), [`src/exoplayer/`](../src/exoplayer) and
[`src/roku/`](../src/roku) — and these are the apps that embed it:
packaging, probe UI and measurement. A playback fix belongs in the stack
implementation, never here. The full player the
[architecture proposal](../docs/architecture/README.md) describes, with ABR
and a scheduler, is still a proposal; what `src/web/` holds today is a
deliberately dumb sequential loader.

```
platforms/
  SUPPORT.md          every target, and how far each has got
  demo-items.json     the demo catalogue, one list for every platform
  streams.json        test stream catalogue, every URL verified
  apple/              iOS + tvOS probe. Shared/, iOS/, tvOS/, one Xcode project
  harness/            the web probe app: plain HTML + ES5, zero dependencies
  harness/otnet.js    OTNet source: content id -> stitched manifest URL
  harness/player.html the demo page: a viewing surface with real controls
  androidtv/          Android TV / Fire TV WebView wrapper
  exoplayer/          Android app shell; the player is src/exoplayer
  roku/               Roku channel shell; the player is src/roku
  vega/               Amazon Vega React Native host
  tizen/              config.xml + icon for the .wgt
  lg/                 appinfo.json + icons for the .ipk
  docs/               one page per device
  reports/            committed probe reports, one per device
  build/              staged output, gitignored
```

Everything runs through `./build.sh` at the repo root. Start at
[docs/README.md](docs/README.md).

## What the probe answers

[`docs/architecture/compatibility.md`](../docs/architecture/compatibility.md)
§5 lists eight things old TVs are *expected* to do. Every one is currently a
hypothesis, and a design built on an unverified hypothesis is how the last
attempt ended up rewriting itself. The probe turns each into a fact or deletes
it:

| Panel | Settles |
|---|---|
| **Capabilities** | Three-tier probing. Tier 2 asks the device what it supports; tier 3 builds a real `MediaSource` and calls it. **Where they disagree, the device lies** — and that disagreement is the quirks table's reason to exist |
| **Conformance** | MSE behaviour: does `buffered` update at `updateend`, does `remove()` actually shrink it, does `appendBuffer` while updating throw, **how many seconds will this device hold before `QuotaExceededError`** |
| **Streams** | Plays the catalogue with a deliberately dumb sequential loader — including the multi-period ad cases |
| **Report** | Sanitised JSON, safe to commit and to attach to a public issue |

There is also a **demo page** (`player.html`, linked from the probe's nav). The
probe answers "does this device do X"; the demo answers "does this look right
to a person" -- full-width picture, play/pause, seek, the ad breaks drawn on the
timeline and a badge while one is playing. It drives the same loader, so it
cannot show anything the probe could not measure, but it is the thing to open
when the question is whether playback is actually acceptable.

![The demo page on an LG webOS TV, playing an OTNet server-stitched stream with
DRM. The timeline is split into one block per period -- amber for the four ad
breaks, grey for the content between them -- and the badge reads "Ad · before
1 of 4 · 70s left · skippable".](docs/images/lg-otnet-ssai-demo.png)

Photographed off the set on 2026-11-27: `Jamiroquai - Love Foolosophy` via
OTNet, Widevine licence acquired on the device, seven periods on the real
timeline, 0 dropped frames. **This is the harness app, driving the `mse`
player in `src/web/`** -- which is a deliberately dumb sequential loader with
just enough EME to fetch one licence, not the player the proposal describes. It is here because
it is the first evidence that the hard parts of this target are reachable on a
2016-era TV, not because it is the thing being built.

A photograph rather than a screen capture, because webOS composites video on a
hardware overlay: a CDP screenshot of this same page returns the interface over
a black rectangle, every time.

The capacity number is the single most useful output. `buffer.targetSeconds`
and the `lowMemoryTv` preset are currently guesses; this replaces them with
measurements.

## The ad tests

Both DASH ad-insertion mechanisms are covered by public streams, verified
working end to end on 2026-11-27:

**Period-based (xlink)** — `dash-vod-multiperiod-ads`, the DASH-IF 5c test
case. Three periods where the middle one is a remote `xlink` period resolved at
load: content → ad → content. Confirmed on LG webOS 2026-11-27: the xlink
period resolved, all three periods appended, and playback ran straight
through content → ad → content across both boundaries.

> **A frame count used to be quoted here and has been removed.** It claimed
> "687 frames decoded, none dropped", and no committed report in
> [`reports/`](reports/) contains it — which the repo's own rule forbids. It
> would also have been the wrong number to quote. Measured 2026-11-28,
> `getVideoPlaybackQuality().totalVideoFrames` counts frames **decoded**, and
> a decoder legitimately runs ahead of the clock: on the LG it reached 2370,
> which is the whole 79s preroll at 30fps, while the playhead read 74.2. On
> Tizen 3.0 the same counter returns 0 for ever. It measures neither what was
> displayed nor whether anything stalled. See
> [`SUPPORT.md`](SUPPORT.md) for what a frozen picture actually takes to
> measure.

> **Corrected 2026-11-27.** This section used to cite buffered ranges of
> `0–8s`, `250–270s` and `560–568s` as the proof. Two things were wrong
> with that, and both were bugs in the harness rather than findings about any
> device:
>
> - **`560–568s` was the wrong place.** Period 2 declares `start=310` *and*
>   `presentationTimeOffset=250.083`, so a player's `timestampOffset` is
>   `310 - 250.083 = 59.917` and the period belongs at ~`310s`. The loader used
>   `period.start` alone, adding the offset twice. The number in the old text
>   was the bug's output, recorded as a pass.
> - **Nothing played.** Those three ranges are islands with a 242-second hole
>   after the first. Playback reached `8s`, found the gap and stalled there. The
>   periods were appended and no device ever decoded across a boundary — the
>   one thing this test exists to prove.
>
> The loader now derives each period's position from the segment's own
> `tfdt.baseMediaDecodeTime` and appends periods back to back, so the appended
> media is contiguous and the transition is really exercised. The true
> timeline offset is still computed and logged beside the compacted one.

**In-band SCTE-35 (emsg)** — `dash-live-multiperiod-scte35`, DASH-IF livesim2.
A new period every 60s *and* `emsg` boxes carrying
`urn:scte:scte35:2013:bin`. Confirmed: 2 periods, and the harness's box walker
found a real SCTE-35 emsg in a live segment.

So period transitions, `timestampOffset`, xlink resolution and in-band ad
markers are all exercised by committed, public streams. Two gaps are recorded
honestly in `streams.json`:

- **No public HLS stream with `EXT-X-DISCONTINUITY` ad breaks.** This blocks
  verifying the HLS side of Decision 1, which the proposal already flags as the
  main Phase 2 risk. It needs a packaged fixture.
- **Both DASH ad cases use xlink over `http://`**, so the harness must be
  served over http. See below.

## Serve over http, not https

The xlink ad period's `href` is `http://`. Over https the browser blocks it as
mixed content and **the ad period silently resolves empty** — the test looks
like it passed while testing nothing. Every browser target therefore serves
plain http on the LAN.

The harness detects this case and says so rather than failing quietly, but the
better answer is not to put it in that position.

### One target cannot be served at all

Amazon Vega refuses cleartext http outright — every request dies with
`net::ERR_CLEARTEXT_NOT_PERMITTED` — so `./build.sh vega` **bundles** the
harness into the package at `file:///pkg/assets` instead of serving it. It is
the only target that does. The consequences, and why the WebView reports a
successful page load while fetching nothing, are in
[`SUPPORT.md`](SUPPORT.md).

Two knobs exist for driving a bundled build, since there is no URL to edit and
no remote in the loop:

```bash
KISS_START='player.html#play=otnet-demo' ./build.sh vega run
KISS_START='index.html#report'           ./build.sh vega run
```

`#play=<demo item id>` starts that item from
[`demo-items.json`](demo-items.json); `#report` runs the probe and ships the
report. Both work on every target, not just Vega — they are what makes a
device run repeatable rather than a sequence of button presses somebody has to
remember. On Vega the report leaves over `postMessage` to the native side,
because the beacon is http and therefore refused; `__kissReport` and
`__kissReportBlob` chain to an embedder's hook rather than replacing it, which
is what makes that possible.

## Secrets: none

No `.env` files anywhere in here, and no committed tokens — not even "public"
vendor test tokens, because committing one teaches the next reader that it is
fine to commit the next one.

| What | Where | Tracked? |
|---|---|---|
| Licence tokens, collector endpoint | `harness/local-config.js` | no, gitignored |
| OTNet API key | `harness/local-config.js` | no, gitignored |
| Template showing what goes in it | `harness/local-config.example.js` | yes |
| Tizen signing password | `KISS_TIZEN_AUTHOR_PW` env var | no; unset, the CLI prompts |
| Probe reports | `reports/*.json` | yes — sanitised by construction |

Reports contain no query strings, no headers and no licence payloads. The
sanitisation rule is the one in
[`docs/architecture/errors.md`](../docs/architecture/errors.md) §3, applied
here so that a report can be attached to a public GitHub issue. A report nobody
can share has no value on an open-source project.

## The harness is deliberately primitive

Plain HTML, plain CSS, ES5, `XMLHttpRequest`, callbacks, no `Promise`, no
bundler, no dependencies, no build step. Because:

- It must run on webOS 3 (Chrome 38) and Tizen 2.4, which are the devices whose
  answers matter most.
- A build step is one more thing that can be wrong when a TV shows a blank
  screen.
- The stream loader is intentionally dumb — lowest representation, strictly
  sequential, no ABR, no retry — so that when a stream fails on a TV you learn
  something about the device, not about the harness.

`src/web/dash-min.js` does do five things on purpose, because they are what
the ad tests need: it resolves `xlink` periods, places each period from the
segment's own `tfdt` rather than trusting the manifest, appends periods
contiguously so playback actually crosses each boundary, walks appended
segments for `emsg` boxes, and loads audio alongside video.

Audio was the last of those and it is worth saying why it is not optional. A
demo with no sound is not a demo. It also has to be **interleaved** with video
rather than loaded after it: with two SourceBuffers the element stays at
`HAVE_NOTHING` until both have data at the playhead, so filling video first
means `canplay` never fires, playback never starts, and a buffer-ahead
throttle measuring from `currentTime` waits forever on a drain that cannot
happen. That deadlock is in the code comments so nobody reinvents it.

`src/web/drm-min.js` is the one further exception, and it is loaded only by the
OTNet source: enough EME to fetch one Widevine licence and play one encrypted
stream. Every clear stream still goes through the dumb loader untouched, so a
clear-stream failure still tells you about the device rather than about the
harness. See [docs/otnet.md](docs/otnet.md).

## Promoting a device to Verified

A device row in [`compatibility.md`](../docs/architecture/compatibility.md) §4
stays **Theoretical** until there is a dated report in `reports/`. That rule is
in the roadmap's honesty commitments, and this folder is the mechanism that
makes it keepable rather than aspirational.
