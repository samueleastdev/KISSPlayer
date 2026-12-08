---
name: subtitles
description: >
  How every client discovers, selects and renders text tracks, and the one
  rule that is the opposite of what audio and video do. Read this before
  touching a TextTrack, VTTCue, addTextTrack, AVMediaSelectionGroup,
  legibleMediaSelectionGroup, a text AdaptationSet, a WEBVTT parser, or
  anything named subs. Also read it when subtitles appear at the wrong time,
  drift further out as a stream goes on, vanish during an ad break, or show
  on one platform and not another.
---

# Subtitles

> **Text cues arrive in absolute presentation time, already shifted for ad
> breaks by the server. A client renders them where they are. It never
> applies a period offset to text, never re-times a cue, and never drops a
> track because one period's payload is empty.**

## The rule is inverted, and that is the whole point

Every client shifts audio and video per period — `timestampOffset` on MSE, the
equivalent elsewhere. **Text is the exception.** Apply the same shift to text
and every cue is wrong by the period start, and the error grows the further
into the programme you go.

This is not a quirk of one player. OTNet's subtitle slicer carries the finding
in its own source:

> Shaka does not apply the per-period `timestampOffset` to text streams in
> practice — verified against `.otnet-logs`: cues arrived at the displayer
> with `startTime` equal to the raw VTT time, not `raw + periodStart`. Trying
> SegmentTemplate with a `presentationTimeOffset` attribute had the same
> result. So we bake the shift into the payload instead of trusting the player
> to apply it.

So the server emits cues already at stitched-playhead time, and the client's
job is to not help.

### Measured, on an LG webOS set, 2026-11-27

The stitched demo title has a 79.104s preroll. If the payload were
period-relative, the first content cue would sit near zero and the client
would have to shift it. It does not:

```
en track, 81 cues
  first:  79.104 -> 83.254   "Okay, in this video, we're going to talk a…"
  last:  298.344 -> 303.604
```

`79.104` is exactly the preroll duration. The cue is already where it belongs
on the stitched playhead. A client that also applied `timestampOffset` would
place it at `158.208` — and the error compounds at every break.

## Corollaries

- **Never apply `timestampOffset`, or any period shift, to a text track.** The
  payload is already absolute.
- **Never drop a track because a period's payload is empty.** An ad period
  serves `data:text/vtt;base64,V0VCVlRUCgo=` — a bare `WEBVTT` header. That is
  deliberate: it keeps the track present across the break so the selection does
  not disappear and re-appear. A client that treats empty as absent makes the
  subtitle menu flicker mid-ad.
- **Never guess a language label.** Use the manifest's `lang`, and show the
  language, not the filename.
- **Selection survives a period boundary.** The viewer chose Spanish; crossing
  into an ad must not reset that.
- **Off is a state, not the absence of one.** It is a selectable option and it
  persists the same way.

## What the two sources look like

| | DASH | HLS |
|---|---|---|
| Where | one text `AdaptationSet` per language **per period** | `EXT-X-MEDIA TYPE=SUBTITLES` renditions on the master |
| Content period | `<BaseURL>` → `/api/v1/playback/vod/subs?src=…&start=…&dur=…&shift=…` | one wrapper playlist over a whole-video `/subs?…&breaks=…` |
| Ad period | `data:text/vtt;base64,V0VCVlRUCgo=`, an empty VTT | covered by the whole-video shift |
| Already shifted? | **yes**, by `shift` | **yes**, by `breaks` |

Both modes exist because Safari's native HLS could not be made to behave with
per-period subtitle segments. The HLS path therefore serves **one** VTT for
the entire stitched timeline rather than assembling per-period pieces.

## Sequence mode shifts the playhead, not the cues

The `mse` client now appends with `SourceBuffer.mode = 'sequence'`, because in
the default `'segments'` mode an ad period whose media is shorter than its
declared duration leaves a hole the element stops dead in — 104ms per break on
the OTNet stitch, and a measured fifteen-second freeze on a 2017 Samsung.

That changes which of the two numbers is authoritative. **Cues are still
absolute and still must not be shifted** — the rule above is unchanged — but
the playhead now counts the media rather than the manifest, so it runs short
by whatever the ad periods over-declare. On this stitch that is ~104ms per
break: about 0.4s of lateness by the end of a four-break programme.

So a cue that was exactly right in segments mode is now slightly early
relative to the picture, and the error grows at each break. It is the same
arithmetic as the period-offset mistake this contract exists to prevent, at a
hundredth of the size and in the opposite direction, and the fix is not in the
client: the server should declare the duration its media actually has. See
`~/Desktop/otnet-ad-period-104ms.md` for the measurement that was sent on.

**Do not "correct" for it by shifting cues.** The drift is a property of the
stream, it is not constant across titles, and a client that guesses at it will
be wrong on every stream that is packaged correctly.

## Why the naive version fails

The obvious implementation treats text like a third media stream: give it a
SourceBuffer, set `timestampOffset = periodStart` like the others, append.

It produces subtitles that are correct for the first period and then wrong by
a growing amount — 79s out after one ad, 158s after two. The failure looks like
a sync bug in the subtitle file, so the investigation starts in the wrong
place, which is exactly why this is written down rather than left to be
rediscovered.

The second failure is subtler. A client that skips a track whose payload is
`WEBVTT` with no cues will rebuild its subtitle menu at every ad boundary, and
the viewer's choice is lost each time.

## What each stack has to do

| Stack | Discovery | Selection | Rendering |
|---|---|---|---|
| `mse` | text `AdaptationSet`s from the MPD | own UI | fetch VTT, parse, `addTextTrack` + `VTTCue` at the times given |
| `avplayer` | parse the master's `EXT-X-MEDIA:TYPE=SUBTITLES` | own UI | fetch VTT, parse, paint the cue over the video |
| `exoplayer` | `TrackGroup` of `C.TRACK_TYPE_TEXT` | `TrackSelectionOverride` | ExoPlayer renders it — **drift unmeasured** |

## The native pipeline is not usable on a stitched stream

`avplayer` used to be the easy row in that table: hand AVFoundation the
legible group and let it render. **It does not survive SSAI.** AVPlayer
re-anchors cue times when a track is *enabled*, so cues on a server-stitched
stream come up progressively later at every ad boundary — correct at the
start of a programme, visibly wrong near the end. Confirmed on device by
OTNet's own iOS client, which bypasses the pipeline for this reason, and the
same bug exists in WebKit.

So two of the three stacks now parse VTT themselves, and the Apple rule is:

- **Deselect the legible group on load.** AVFoundation otherwise auto-picks a
  track from the system's language preferences, so a stream opens with
  subtitles nobody chose, in a language nobody chose, drifting.
- **Fetch and parse the VTT**, and paint the active cue yourself.

`exoplayer` now has subtitles and still uses the framework pipeline, so it
is the one stack where the question is open. Both others drifted; that is
two out of two, and it would be odd to assume the third is fine. What it
needs is somebody watching a cue across an ad boundary, which is a
measurement nobody has made — `text.ownPipeline` stays declared unbuilt in
[client-parity](../client-parity/parity.json) for that reason, and the row
above says "drift unmeasured" rather than leaving it blank.

## The viewer's caption setting can live above the app

**Measured on a Roku Express 4K, Roku OS 16.0.4, 2026-12-08.** With the box
set to captions On, cues were drawn over the picture while the channel's own
label said `Subtitles: off`. The platform renders captions whatever the app
believes, and Roku expects an app to *respect* the setting rather than fight
it — so the label was simply lying about what was on screen.

A client on such a platform reads the setting
(`roDeviceInfo.GetCaptionsMode()` here) and honours it: captions On selects a
track at discovery, and **in the box's own language**
(`GetCurrentLocale()`), not the first track in the manifest — which on the
demo title is German. If the viewer then turns subtitles off inside the app
while the platform still has them on, say so (`off here, On at the TV`)
rather than claiming a silence the app cannot deliver.

None of this applies to `mse`, `avplayer` or `exoplayer`, where the app owns
the caption surface outright. It is a platform property, so check for one
before assuming a client's own state is the truth.

## Enforcement

**Nothing here is gated.** `./build.sh parity` checks that each client claims
the `text.*` capabilities, which catches a client silently dropping subtitle
support — it does not check that the cues land at the right time.

What makes that gap sharper now: on `mse` and `avplayer` the drift came from
a *framework* re-timing cues, not from arithmetic a test could inspect. A
fixture is the only thing that would have caught either.

The gate worth building is a fixture: a stitched manifest with a known cue at
a known stitched time, and an assertion in each client that the cue fires
within a frame of it. Until that exists, the timing rule is on trust.
