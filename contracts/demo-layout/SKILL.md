---
name: demo-layout
description: >
  The demo surface every client builds, so the difference you notice is the
  device and not the app. Read this before touching player.html, player.js,
  DemoView.swift, SegmentedTimeline, AdBadge, demo-items.json or
  the demo catalogue. Also read it before drawing a progress bar, before adding
  a control, when an ad break needs to be visible on screen, and when one
  platform's demo looks different from another's.
---

# The demo contract

> **One layout, one catalogue, every platform. A client shows only the items
> its stack can actually play, draws the timeline as the blocks the stream is
> really made of, and says on screen when it is inside an ad break.**

The probe answers *"does this device do X"*. The demo answers *"would a person
accept this"* — and that second question only means anything if the demo looks
and behaves the same everywhere, so the difference you are seeing is the
device and not the app someone happened to write that week.

One layout. One catalogue. Every platform.

| Platform | Demo | Status |
|---|---|---|
| `mse` | [`platforms/harness/player.html`](../../platforms/harness/player.html) | list and player, thumbnails, chapters |
| `avplayer` | player [`src/apple/KissPlayerKit/KissPlayerView.swift`](../../src/apple/KissPlayerKit/KissPlayerView.swift), list [`platforms/apple/Shared/MediaLibraryView.swift`](../../platforms/apple/Shared/MediaLibraryView.swift) | built |
| `exoplayer` | [`platforms/exoplayer`](../../platforms/exoplayer) | list and player, thumbnails, chapters, subtitles |
| `roku` | [`platforms/roku`](../../platforms/roku) | list and player, thumbnails, chapters, subtitles, and the only **audio** selection; measured on a Roku Express 4K, 2026-12-01 |

## One catalogue

[`platforms/demo-items.json`](../../platforms/demo-items.json), copied into every build the
same way `streams.json` is. Not duplicated, not re-typed per platform: the
whole point is that the Apple TV and the LG are playing the same five things.

It is deliberately **not** `streams.json`. That one is the test catalogue the
probe walks, graded by phase and by what it exercises. This one is short and
curated, ordered by what is most worth showing a person, and led by the OTNet
SSAI item because that is the hardest thing the player does.

### Which items a client shows

The catalogue carries **identity and intent only** — what to play, and what it
is worth showing. Not protocol, not DRM, not durations. A client works out
availability for itself, and there are exactly two cases:

| Item | Shown when | Because |
|---|---|---|
| `source: otnet` | the source is configured | the mint decides the protocol and the client reads it back |
| `source: catalogue` | the stream's `type` is one this stack can play | a plain URL is a fixed protocol and there is nobody to ask |

What each stack can play is in
[`client-parity/parity.json`](../client-parity/parity.json) as `stream.dash`
and `stream.hls` — one list, already maintained, already gated.

An item a stack cannot play is **not offered**, rather than offered and
failing. A DASH item on Apple is not a test, it is a bug report about the
demo.

An earlier version of this contract put a `protocolByStack` table in the
catalogue. That was wrong: it re-derived, in a config file, a decision the
server already makes from strictly more information. See
[playback-negotiation](../playback-negotiation/SKILL.md).

## Two surfaces: a list, and a player

A demo is **a list of what you can watch, and a full-screen player you get
to by picking one.** Not a single screen with the catalogue at the bottom
under the instrumentation — that was the first shape here and it had the
priorities backwards: choosing what to watch is the first thing anyone does.

| Surface | Holds |
|---|---|
| **The list** | every item this stack can play, catalogue order, OTNet first. Title, what it is for, what it showcases |
| **The player** | full-bleed video, the segmented timeline, the ad badge, scrub thumbnails, subtitles, chapters |

Two rules about that split, both learned by getting them wrong:

- **Nothing plays until something is picked.** A demo that autostarts the
  first item means audio from a stream nobody chose, behind a list, with no
  player on screen to pause it. Harness flags for unattended device runs are
  the one exception.
- **Closing the player stops playback.** Otherwise it keeps playing behind
  the list.

The player is the thing an end project embeds, so it lives in
`src/<stack>/`, not in the demo app. The app supplies the catalogue and the
content source; it does not implement playback or draw a second timeline of
its own.

## The player layout

Five things, in this order down the screen:

```
┌─────────────────────────────────────────────┐
│                                             │
│                 VIDEO                       │   full bleed, 16:9
│   ┌──────────────┐                          │
│   │ Ad · 1 of 4  │  badge, top left,        │
│   │ 53s · skip   │  only during a break     │
│   └──────────────┘                          │
├─────────────────────────────────────────────┤
│ ▓▓▓▓▓▓░░ ░░░░ ▓▓▓▓ ░░░░ ▓▓▓▓ ░░░░ ▓▓▓▓      │   segmented timeline
│ 1:18                                   9:02 │
├─────────────────────────────────────────────┤
│ [Pause] [« 10s] [10s »] [Subtitles] [Chaps] │   controls
└─────────────────────────────────────────────┘
```

While scrubbing, the frame for the position under the finger sits above the
bar — see [thumbnail-scrubbing](../thumbnail-scrubbing/SKILL.md), and note
that a BIF is indexed by SOURCE time while the bar reads stitched.

Chapter marks sit on the bar and in a list that seeks to them. Chapter times
are **source** time too, so they convert the opposite way to the playhead.
Read them from wherever the stream actually carries them and show none when
it carries none; marks derived from the ad breaks and labelled "chapters"
are invented data.

### The timeline is segmented, not a bar with markers on it

**One block per period**, sized by its real duration, with a small gap between
blocks. Ads amber, content grey, played portion filled.

This is the part worth being strict about. A server-stitched stream genuinely
*is* a sequence of blocks — ad, content, ad, content — and drawing it as one
continuous bar with thin markers hides the thing you are trying to judge. On
the OTNet item the bar has seven blocks because the manifest has seven
periods. From across a room you can see the shape of the break pattern before
you can read any text.

Rules:

- **Ad blocks are amber before you reach them.** Knowing a break is coming is
  the point of drawing it.
- **The block being played lifts slightly.** Never changes the bar's height,
  so nothing reflows.
- **Buffered shows underneath the played fill**, per block.
- **Gaps between blocks are cut from each block's right edge**, never added
  between them, so block offsets stay true to the timeline.

### The ad badge

Over the picture, top left, only while inside a break:

```
Ad · before   1 of 4   53s left · skippable
```

`before` / `after` for preroll and postroll, nothing for midrolls. The
countdown is real, from the break's own duration.

The badge is the visible half of something larger: a player driving SSAI must
**emit events** at every boundary — break start and end, ad start and end,
quartiles, skippability — so a host application can render a countdown, block
seeking through a break, and report impressions. The badge is what that looks
like when nobody has wired anything to it yet.

### Controls

Play/pause, ±10s, stop. D-pad operable, because most of these platforms have
no pointer: left/right seek, OK toggles play.

**Button state changes on press, not on the next tick.** On a television a
control that does not respond instantly reads as a dropped keypress.

### Subtitles

A single **cycle** control — off, then each language, then off again — not a
menu. This is driven by a D-pad from across a room, and a list that needs
navigating is worse than a button pressed twice. Label it with the current
state (`Subtitles: es`), never an icon alone.

**That stops holding once audio is selectable too.** Revised 2026-12-01,
after building both on `roku`: a cycle works for one dimension and fails for
two. The demo title carries six audio languages and six subtitle languages,
so a cycle is twelve presses to return to where you started, with nothing on
screen saying what the options were or which is live. A viewer cannot answer
"what am I listening to" without pressing until it comes round again.

So a client that offers **audio** selection shows a **panel** instead
(`demo.trackMenu`): both lists, the language names rather than codes, what is
selected, and what else exists. A client that offers only subtitles may keep
the cycle — it is still the better control for one dimension.

Two rules the panel inherited from getting it wrong first:

- **Selected and focused are different states and need different colours.**
  They are usually on different rows, and with one colour it is impossible to
  tell what is playing while moving the cursor.
- **A panel that is open answers for every key.** An unhandled key falls
  through to the transport underneath, so the menu seeks the video while the
  menu is on screen.

See [`src/roku/components/KissTrackMenu.xml`](../../src/roku/components/KissTrackMenu.xml).

When cues appear is governed by [subtitles](../subtitles/SKILL.md), and one
of its rules bites here: the viewer's choice must survive an ad break.

### What is playing

One line under the controls: resolution, bitrate, how many subtitle tracks,
and **who chose the rendition**.

That last part matters more than it sounds. The `mse` harness deliberately
picks the lowest rendition and says `lowest rendition by design`; AVPlayer
picks its own and says `chosen by AVPlayer`. Without it, someone judges a
deliberate choice as bad picture quality — the most likely wrong conclusion
to draw from a demo.

### Thumbnails while scrubbing

Not implemented in any client yet. When it is, the time-base conversion in
[thumbnail-scrubbing](../thumbnail-scrubbing/SKILL.md) is not optional: a BIF
is indexed by source time while the playhead is in stitched time, and over an
ad break the correct preview is none at all.

### Seeking, honestly bounded

Where the player holds a window rather than the whole programme, **seeking
outside the buffered range says so** rather than appearing to work and
freezing. The bar draws what is buffered; that is the seekable part.

A stack that manages its own buffer (AVPlayer, ExoPlayer) has no such limit
and should allow normal seeking.

## What the demo must survive

These are not hypotheticals. Each one was found on a device and each one looks
like a crash to someone watching:

1. **Sub-150ms holes at period boundaries.** Measured 104ms at every ad
   boundary of an OTNet stitch, where the ad creative's video track runs
   shorter than its audio. On MSE the element freezes at `readyState 4`,
   reporting it has enough data while the playhead never moves. **Gap jumping
   is mandatory**; AVPlayer and ExoPlayer do it for you.
2. **Running out of buffer is not the end of the stream.** A demo that
   appends a fixed slab and calls `endOfStream` stops dead two thirds of the
   way through and is indistinguishable from a crash.
3. **Audio and video must be loaded together.** Filling video first deadlocks
   an MSE player: the element stays at `HAVE_NOTHING` until both buffers have
   data, so playback never starts.

## Adding a platform

1. Read `demo-items.json`; show an OTNet item when the source is configured,
   and a catalogue item when its `type` in `streams.json` is one your stack
   can play.
2. Build the layout above. Same order, same colours, same badge wording.
3. Resolve OTNet items through the mint; everything else is a plain URL from
   `streams.json`.
4. Never log or display a licence URL, session token or key id.
