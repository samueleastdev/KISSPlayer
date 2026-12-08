---
name: thumbnail-scrubbing
description: >
  How every client shows preview thumbnails while scrubbing, and the time-base
  conversion that makes them right under SSAI. Read this before touching a BIF
  file, a thumbnail strip, a scrub preview, resources.bif, getContentTime, or
  any seek-bar hover. Also read it when a preview shows the wrong frame, when
  previews drift further out the longer a programme runs, or when scrubbing
  over an ad shows a frame from the film.
---

# Thumbnail scrubbing

> **A BIF is indexed by source content time. The playhead is in stitched
> presentation time. Those are different numbers the moment an ad is
> inserted, and a client converts between them before every lookup. Over an
> ad break there is no frame to show, and showing none is the correct
> answer.**

**This whole contract is about SERVER-side insertion.** It holds whenever the
ads are periods inside the manifest, which is every stream this repo plays
today. Under **client-side** insertion the content timeline is untouched, the
playhead already *is* source time, and the correct conversion is the
identity — applying this one would push every preview later by the ad load.
Which conversion a title needs is a property of how its ads were inserted,
not of the client. See
[client-side-ads](../client-side-ads/SKILL.md).

## The two time bases

| | Counts | Where it comes from |
|---|---|---|
| **Source time** | the programme without ads | the BIF index, the original asset |
| **Stitched time** | what the playhead reads | the manifest the client is playing |

Scrubbing to `3:00` on a stitched stream with a 79s preroll is source time
`1:41`. Look the playhead value up in the BIF and you get a frame nearly a
minute and a half late — and the error grows at every break, so it looks fine
at the start of a programme and obviously broken near the end.

```
stitched -> source:  subtract the duration of every ad break that starts
                     at or before this point
inside a break:      there is no source frame. Show nothing.
```

## Corollaries

- **Never index a BIF with the playhead value.** Convert first. This is the
  same class of mistake as applying a period offset to a subtitle cue, in the
  opposite direction: text arrives pre-shifted and must not be shifted again,
  thumbnails arrive unshifted and must be.
- **Never show a frame while scrubbing over an ad.** A thumbnail from the
  feature during a break is worse than a blank, because it tells the viewer
  the ad is skippable when it is not.
- **Never fetch the whole BIF to show one frame** on a constrained device. It
  is an indexed format; read the index, then the frame.
- **Never assume a BIF exists.** `resources.bif` is absent on some titles.
  A seek bar with no previews is fine; a seek bar that errors is not.

## Where it comes from

The mint returns it alongside the manifest:

```jsonc
"resources": {
  "poster":   "…/master.jpg",
  "bif":      "…/master.bif",
  "waveform": "…/waveform.json"
}
```

All three are keyed by **source** time. The poster is a single frame so the
distinction does not bite; the BIF and the waveform are both indexed and both
need the conversion.

## The format, briefly

BIF is a flat index followed by JPEG frames. Header gives a magic number, a
version, the frame count and the interval between frames in milliseconds.
Then `count + 1` index entries of `(timestamp, absolute offset)`, and the
frames themselves. Finding frame *n* is two reads and no parsing of anything
else — which is why it is worth doing properly rather than pulling the lot
into memory on a television.

## Why the naive version fails

The obvious implementation hands the hover position straight to the BIF
lookup, because on a stream without ads those two numbers are identical. It
is correct in development, correct on every clear test asset, and wrong on
every stitched one — and wrong by an amount that grows, so the first report
will be "the thumbnails are a bit off near the end", which sounds like a
rounding bug rather than a missing conversion.

OTNet's own player routes every hover through its ad-break manager for
exactly this reason, and that is where the rule comes from.

## The platform that renders a BIF for you, and why not to let it

Roku is the one stack where BIF is native. Set `hdBifUrl` on the ContentNode
and its trick-play bar shows scrub previews with no code at all.

**Do not use it on a stitched stream.** Roku indexes that BIF by the
**playhead**, which is presentation time, and a BIF is indexed by **source**
time — so it makes exactly the mistake this contract exists to prevent, in
the platform's own implementation. On the demo stitch it is 79s out from the
first frame of content and drifts another 79s at every break, and inside a
break it shows a frame from the feature, which tells the viewer the ad is
skippable when it is not.

So on Roku the frame is fetched and placed by the client:
[`src/roku/components/KissBifTask.brs`](../../src/roku/components/KissBifTask.brs)
does three ranged GETs — header, index, one JPEG — and every lookup goes
through the conversion first.

This generalises, and it is the reason this contract is not simply "use the
platform feature where one exists": a framework that offers thumbnails
offers them in presentation time, because that is the only time base it
knows about. The conversion is the client's job on every stack, including the
ones that look like they have done it for you.

## Enforcement

**The arithmetic is gated, in both directions. The rendering is not.**

```sh
./build.sh conformance
```

runs [`cases.json`](cases.json) — 25 probes over six scenarios, including the
real demo stitch, back-to-back breaks, and positions inside a break — against
the reference implementation in
[`src/web/timebase.js`](../../src/web/timebase.js).

Two ports are now checked rather than trusted: the JavaScript reference and
the Java one in `src/exoplayer`, both run by `./build.sh conformance`. The
Swift port is still on trust, because this repo has no Swift test runner and
adding one is a decision about repo shape rather than a tidy-up.

**The BrightScript port is checked on the device instead.** There is no
BrightScript runtime on a Mac, so `./build.sh conformance` cannot reach it.
Rather than add it to the trusted list, `./build.sh roku` stages this
folder's `cases.json` into the channel and
[`KissTimeBase_conformance()`](../../src/roku/KissTimeBase.brs) runs all 25
probes at startup, printing the result in the same console column as
everything else.

It does **not** pass at the gate's 1e-6, and that is a property of the
language rather than of the port. Measured on a Roku Express 4K, Roku OS
16.0.4, 2026-12-01:

```
conformance: 25 probe(s): passed at 1e-3, 5 outside 1e-6
  (worst error 3.051758e-05s) - single-precision reals, not a wrong conversion
```

BrightScript's reals are 32-bit single precision, whose spacing at t≈300 is
3.05e-5 — which is exactly the worst error observed, so a value like
`179.104` is already degraded before the function sees it. The runner
therefore reports **both** tolerances and the worst error:

- **1e-3** is the assertion that matters on this stack, and it must pass. The
  mistake these cases exist to catch is a *missing* conversion, which fails
  by 79 seconds.
- **1e-6** is the gate's, reported so the gap is a number on the record
  rather than a widened tolerance nobody mentioned.

Declaring the type matters even so: the port is `Double` throughout, because
a single-precision one drifts far enough to pick the wrong BIF frame on a
long programme. The residual 30µs cannot.

A port in another language must reproduce those cases exactly. That is the
whole point of keeping the conversion in its own module with no knowledge of
BIFs or seek bars: the risky part is a pure function, so it can be checked
rather than trusted.

**`sourceToStitched` is gated by round trip, not by its own fixtures.**
Outside a break the two conversions are inverses, so every probe with a
source answer also asserts that converting back lands where it started. That
direction had no coverage at all until chapter marks needed it — and the
Swift port was missing the function entirely while the JavaScript reference
had it, which is exactly the silent drift this directory exists to catch.

### Which direction, and when

| | Arrives in | Needs |
|---|---|---|
| BIF frame | source time | `stitchedToSource` before lookup |
| Chapter mark | source time | `sourceToStitched` before drawing |
| Subtitle cue | **already stitched** | nothing — see [subtitles](../subtitles/SKILL.md) |

Three kinds of sidecar, two of them converted and one of them not. Getting
any of the three wrong fails by an amount that grows through the programme.

What is **not** checked: that a client actually calls it, that the frame
fetched is the right one, or that nothing is drawn over an ad.

`avplayer` builds it now. The conversion is inside the only lookup
`ThumbnailIndex` exposes — it takes stitched time and converts internally,
and there is no index-by-seconds entry point to forget. That is the rule
made structural rather than documentary, and it is worth copying: OTNet's
own BIF reader indexes by raw seconds and relies on every caller converting
first, which holds until one does not.
