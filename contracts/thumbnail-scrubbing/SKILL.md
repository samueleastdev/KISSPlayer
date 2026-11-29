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
