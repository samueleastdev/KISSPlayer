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

**The copies are build output and must never be edited.** `./build.sh`
stages the file into `platforms/apple/Shared/Resources/`,
`platforms/exoplayer/app/src/main/assets/` and the Roku channel; all three
are untracked. Edit a copy and the change is either thrown away by the next
build or kept on one machine while the other three clients move on — which
is what "the clients are not aligned" looks like from the outside, even
though there has only ever been one list.

```bash
./build.sh catalogue    # every staged copy, diffed against platforms/
```

A client is only as aligned as its last build, and that check says which one
is stale. **It is not a check that the clients show the same rows** — they
deliberately do not, see below — only that they are all reading the same
file.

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

### It has to be a player somebody would ship

This is the bar, and it is not "the demo proves the device decodes". A
publisher embedding `src/<stack>/` gets the player and its controls, so both
are product, not instrumentation. A drawn read-out of the playhead with no
way to touch it is a **diagnostic overlay**, and shipping one as the player
is the failure this rule exists to name.

Concretely, on every stack and in the input idiom that stack actually has:

| | |
|---|---|
| **Transport** | play/pause and ±10s as things you can *press*, not only keys a remote sends |
| **Seeking** | drag or scrub the bar to a position and land there. A bar that only reports is not a seek bar |
| **Scrub preview** | the frame under the finger or cursor, from the BIF, with the time-base conversion in [thumbnail-scrubbing](../thumbnail-scrubbing/SKILL.md) |
| **Subtitles** | selectable, labelled with the current state |
| **Audio** | selectable where the stream carries more than one |
| **Chapters** | listed, and selecting one seeks to it |
| **Insets** | the real ones. A television's 5% overscan is not a phone's system bars, and a phone in landscape has them down the *side* |

**A touch device needs touch.** A D-pad handler is not a substitute: a phone
build whose only input is `onKeyDown` has no controls at all, however
complete the drawing code looks. Measured on a Galaxy A15, 2026-12-08: the
ExoPlayer client drew a timeline, ad blocks, chapter marks and a clock, and
responded to nothing — no play/pause, no drag, no preview, no menus — because
every control it had was a key event a handset never sends.

**And the reverse.** A 10-foot layout on a handset is as wrong as a touch
layout on a television: the same client put the title at a television's type
scale and inset, which ran it off the edge of the phone and put the bar under
the navigation bar.

**Full screen on a handset means landscape.** Hiding the system bars is half
of it. In portrait a 16:9 programme is a band across the middle of a 20:9
panel with the controls stranded at the bottom of the screen, nowhere near the
picture — which is what "it's not full screen either" describes. The player
turns the screen on its side and the list leaves it as the device is held.
Measured on a Galaxy A15, 2026-12-08. A television has no sensor and no
portrait, so the rule does nothing there.

**The chrome fades, and the input idiom brings it back.** The picture is the
thing. A bar permanently across the bottom of it is the diagnostic overlay
again, wearing the player's clothes.

What differs between stacks is the gesture that restores it, not whether it
fades. On a handset a tap raises it and a second tap dismisses it — and
those are one gesture, so a tap that *raises* the chrome must not also
dismiss it on release, or the picture is untappable. On a remote **any key**
raises it, and unlike a tap that key also **acts**: there is no stray-finger
problem on a D-pad, and a seek press that only woke the bar up reads as a
dropped keypress.

This rule first said a television must *not* fade its chrome, on the grounds
that nothing could bring it back. That was a conclusion drawn from one
client's limitation rather than from the platform: the ExoPlayer controls
were a `View` that saw no key events, so on a television they genuinely had
no way back. Where the player's own surface receives the keys — the Roku
scene does — a television fades like everything else.

**What does not fade is the ad badge.** It says *why* an advert is on
screen, which is information rather than a control, so it survives the
chrome going down on every stack.

**Every offset is in density units.** A pixel constant is right on exactly one
panel. The ExoPlayer client's control block was laid out in raw pixels, which
is a 10-foot layout on a television and a sixth of one in the hand: on a
2.75-density handset its "110px" title gap was 40dp and its "260px" scrub
frame was 95dp wide — the tiny thumbnail reported on this stack.

**Ad blocks are drawn OVER the played portion, not under it.** Drawn first
they are painted over as the playhead passes, so a bar an hour into a stitched
stream shows no ads at all — and which parts of the timeline are adverts is
the one thing it exists to show. Draw the break again on top of the progress
fill, in a darker shade where it has already been watched.

**Back must actually go back.** With `targetSdk` 33 and up Android dispatches
back to an `OnBackInvokedCallback` and **skips `onBackPressed` entirely**, so
an override of it compiles, reads correctly and is never called. Measured on
Android 16: back from the player left the app and the list never came back.
Register the callback while the player is up and unregister it on the list,
so back on the list still leaves.

**The player shows the title the viewer chose.** The row they tapped, not the
one the mint returns. A list that says "KISSPlayer SSAI Demo Video" opening a
player that says "KISSPlayer Demo Video" reads as having played the wrong
thing — and on this repo that exact mismatch was reported as one. The
server's own title is evidence and belongs in the log.

**A dialog over a film is dark.** The platform's default alert is a white
sheet, and on every stack it is one argument to change. The same goes for a
list's focus state: Roku's `LabelList` draws a white slab across the row
with the title knocked out of it, which is the same "horrible selected
state" reported on the Apple client. Turn the platform feedback off
(`drawFocusFeedback="false"`) and draw the row — a lighter ground and a bar
down the leading edge reads across a room without the title having to change
colour to stay legible.

**The scrub frame goes above the TITLE, not merely above the bar.** Put it
"a little above the bar" and it lands on top of the title and the meta line
and hides both, at the one moment the viewer is reading them.

**Do not print a number the framework did not give you.** Roku's
`streamInfo` carries `streamBitrate: 128000` on a 1080p ladder over a
39 Mbit/s link, which is either the audio rendition or a bits-per-second
value — and in neither case the video rendition in kbps, which is what the
meta line claimed when it printed "128000 kbps". Measured on a Roku Express
4K, 2026-12-08. Show what the framework actually defines (there,
`measuredBitrate`, which agrees with ECP's own bandwidth report, labelled as
throughput) and record the rest as a `cannot`.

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

Over the picture, top left, only while an advert is on screen:

```
Ad 1:19 · before · break 1 of 4
Ad 0:53 · break 2 of 4
Ad 0:12 · 2 of 3 in break 2 of 3 · skippable
```

One line, segments joined by ` · `, in this order and no other:

| Segment | When | Form |
|---|---|---|
| `Ad <clock>` | always | **mm:ss**, counting down, rounded **up** |
| `before` / `after` | preroll / postroll only | nothing for a midroll |
| break position | whenever the break index is known | `break B of C`, or `N of M in break B of C` when the pod holds more than one ad, or `break B` when the total is unknown |
| `skippable` | the ad says so | — |

**The countdown is mm:ss, not `53s left`.** It used to be the latter;
`Ad 1:19` is what a viewer reads on a television without parsing a sentence,
and it is the shape every large service uses. Changing it was a contract
change precisely because four clients draw it and the words have to match.

**Both counters, always.**
[client-side-ads](../client-side-ads/SKILL.md) is explicit that "2 of 3"
inside a pod is not the same number as which break this is. A badge that
prints one of them and calls it the position is wrong in the case the
contract exists to cover, so the pod counter is spelled `N of M in break B`
— the preposition is what stops the two numbers reading as one.

**A client-side title gets its badge from the SDK and nowhere else.** The
SSAI badge is derived from the break list on the content timeline, and a
CSAI title deliberately has none — the mint returns the asset clear. That
path can therefore **never** produce a badge for it, and a client that only
has it shows no badge at all on its client-side item, which is what
happened here. The two sources need distinguishable names in the code, or
one quietly shadows the other.

**The gate.** [`badge-cases.json`](badge-cases.json) holds the wording as
data, and `./build.sh conformance` runs it against the JavaScript and the
Java reference. A port in another language must reproduce it case for case;
the Roku port checks itself on the device at channel start, for the same
reason its time base does. This exists because "update the badge" had
previously meant "update one client".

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
