# Roku

Target `roku`. Builds a sideloadable channel zip and POSTs it to the box.

```bash
KISS_ROKU_PASSWORD='...' ./build.sh roku run
```

## What this port is

The second genuine **port**, after Apple tvOS. Roku has no JavaScript, no
MSE and no WebView: BrightScript and SceneGraph, with a `Video` node that
parses DASH and does Widevine itself through `drmParams`.

So there is no loader here at all — no SourceBuffer, no `timestampOffset`
arithmetic, no sequence mode, no gap jumping. Everything `dash-min.js` had
to learn the hard way is the platform's problem on this stack, which makes
it the sharpest test of [`contracts/`](../../contracts/): the same stitched
title plays with none of that code, so the contracts were describing the
**stream** rather than the web client's habits.

## One sideload slot

A Roku has exactly **one** dev channel, literally called `dev`. Installing
any sideloaded channel replaces whatever was there — there is no way to have
two at once, unlike the Android targets where two APKs coexist happily.
Re-sideloading the other one puts it back.

## Developer Mode and the password

Home ×3, Up ×2, Right, Left, Right, Left, Right on the remote, then set a
password. Check it is on without touching the remote:

```bash
curl -s http://<roku>:8060/query/device-info | grep developer-enabled
```

The password is a device credential. It is read from `KISS_ROKU_PASSWORD`
for a single command, never written to a file in this repo and never
echoed — the same rule as every other passphrase here.

## Reading the output

A sideloaded channel's only console is the debug port:

```bash
telnet <roku> 8085
```

The channel prefixes every line `KissRoku:` and uses the same words in the
same order as every other client, so a Roku run and an LG run read in one
column.

## BrightScript traps, each of which cost a deploy

The compiler's messages do not name the culprit, so these are worth knowing
before writing any:

- **There is no line-continuation character.** `_` at end of line is Visual
  Basic. BrightScript reports it as a bare `Syntax Error` on each affected
  line.
- **Do not chain a method onto a builtin's result.** `Str(n).Trim()` gives
  `Builtin function call expected`. Assign to a variable first.
- **Builtin names collide silently.** `pos` is `Pos()`, the print cursor —
  using it as a variable gives `Builtin function call expected` on every
  line that *mentions* it, never on the assignment. `log` is `Log()`, the
  natural logarithm — defining `sub log()` gives a runtime `Type Mismatch`
  pointing at the call site. Hence `playPos` and `say()`.
- **`to` and `from` are reserved words.** `to` belongs to `for i = 0 to n`.
  Either as a variable or a parameter name is a bare `Syntax Error` on the
  line, with nothing naming the word — and the channel then exits with
  `EXIT_APP_ERROR` before drawing anything, which looks like the black
  screen above rather than a typo. Hence `fromS`, `toS`, `startByte`.
- **A SceneGraph component cannot see `pkg:/source/`.** That is the channel
  scope, reachable from `main.brs` and nowhere else. A component sees only
  the functions in the `<script>` files *its own XML* attaches, so a shared
  file in `source/` must also be attached:

  ```xml
  <script type="text/brightscript" uri="pkg:/source/KissPlayer.brs" />
  ```

  Without it, every call fails at runtime with `Function is not defined in
  component's namespace (runtime error &h91)` — at the *call site*, so it
  survives every review that reads the definition and finds it present. This
  is what broke the channel for two days: the player moved from inline in
  the scene to `src/roku/KissPlayer.brs` and nothing re-ran on a device.
- **`enableTrickPlay = false` disables seeking, not just the bar.** Turning
  it off to hide Roku's own plain trick-play bar also makes `video.seek` do
  nothing, and the arrows then fall through to the `Video` node, which
  pauses on them — so the D-pad looks dead while the remote still "works".
  The field that hides Roku's on-screen furniture without touching seek is
  **`enableUI = false`**.
- **Measure the key names; do not look them up.** On a Roku Express 4K,
  Roku OS 16.0.4, the dedicated transport buttons arrive as **`rewind`** and
  **`fastforward`**. The short `rev` / `fwd` spellings are in circulation and
  match *nothing* on this device — and an unmatched key falls through to the
  `Video` node, which pauses, so a wrong name is indistinguishable from a
  dead button. Measured by logging every press and driving ECP:

  ```bash
  curl -d '' http://<roku>:8060/keypress/Fwd   # arrives as "fastforward"
  ```

  Handle both spellings, since the set varies across remotes and firmware,
  and **log every press** (`key: <name>`) while wiring a remote: a key that
  never arrives and a key that arrives and does nothing look identical from
  the outside, and telling those apart is most of the debugging. Guessing
  this cost a deploy in each direction.

## Declare `rsg_version`, or the scene is a 2014 scene

```
rsg_version=1.3
```

Leave it out and a Roku assumes **1.0** and holds the channel to behaviour
from 2014. It is the first thing to suspect when a scene renders black on a
device that is otherwise healthy, and it is invisible: nothing in the debug
console mentions it. The manifest here was missing it on the first run, and
Audibase's shipped Roku channel is where the fix came from.

Worth pairing with `splash_min_time`, so a channel that is slow to draw its
first frame still shows something rather than looking like it never started.

## Getting out of a channel, and getting it off the box

A channel with no `onKeyEvent` lets the `Video` node swallow Back, and a
scene that is only a `Video` node is a black screen until the first frame —
which together look exactly like a wedged television. Both are fixed here: a
background and a status line, and Back stops playback and exits.

If a channel does hang, ECP will not always rescue it. These will:

```bash
curl -d '' http://<roku>:8060/keypress/Home          # usually enough
curl --digest -u rokudev:<pw> -F mysubmit=Delete -F archive= \
     http://<roku>/plugin_install                     # always works
```

The delete removes the dev channel entirely and returns the box to its home
screen. Nothing on the device is harmed; the dev slot is simply emptied.

## What the demo does

A list and a full-screen player, the layout every client builds
([contracts/demo-layout](../../contracts/demo-layout/SKILL.md)):

- **Segmented timeline** — one block per period, so the OTNet stitch draws
  its nine blocks rather than a bar with markers. Ads amber, content grey,
  played fill per block, and the block being played brightened.
- **Ad badge** over the picture during a break, with a real countdown from
  the break's own duration.
- **Scrub thumbnails** from the BIF, and **chapter marks** from the metadata
  sidecar — the two converted in *opposite* directions, see below.
- **A track panel** on Up/Down: audio and subtitle selection, with language
  names, what is playing and what else exists.
- **Transport** on `OK` / `left` / `right` / `rewind` / `fastforward`.

### Seeking is a reload, because `video.seek` does not work here

Measured, Roku Express 4K / Roku OS 16.0.4, 2026-12-01:

```
play: seek 29s -> 39s
play: state error
play: FAIL -5 - no valid bitrates
play: state finished
```

Every `video.seek` on the OTNet stitch fails this way and takes the stream
down with it. **It is not the multi-period transition** — the same stream
plays straight through the 79s preroll boundary untouched. So a seek here is
a reload at `PlayStart`, which re-acquires the licence and re-buffers; a run
of presses is coalesced into one of those, 0.6s after the last press, with
the bar and clocks moving immediately so the control still feels live.

Two consequences worth knowing:

- **`playback.exactSeek` is a `cannot` on this stack.** `PlayStart` takes
  whole seconds.
- **A reload re-announces audio and text tracks, briefly as empty lists, and
  re-runs the framework's own automatic selection.** Taken at face value that
  wipes the track list and resets the viewer's language. Both are guarded:
  an empty announcement is ignored once a real one has been seen, and the
  selection is re-applied rather than merely remembered.

### Thumbnails: not Roku's own BIF support

Roku renders a BIF for you — set `hdBifUrl` and its trick-play bar shows
previews with no code. **That path is wrong on a stitched stream**, because
Roku indexes the BIF by the *playhead* while a BIF is indexed by *source*
time. On this stitch that is 79s out from the first frame of content and
drifts another 79s per break, and inside an ad it shows a frame from the
feature. So the frame is fetched here instead —
[`KissBifTask`](../../src/roku/components/KissBifTask.brs), three ranged GETs
(header, index, one JPEG), every lookup converted first.

Subtitles are the opposite call: the server emits cues already at
stitched-playhead time, so a framework that applies no shift is correct by
doing nothing, and Roku's native text pipeline is used as-is.
[contracts/subtitles](../../contracts/subtitles/SKILL.md).

### The time-base port is checked on the device

`./build.sh conformance` runs the shared cases with node and cannot reach
BrightScript, so `./build.sh roku` stages `cases.json` into the channel and
runs all 25 probes at startup:

```
conformance: 25 probe(s): passed at 1e-3, 5 outside 1e-6
  (worst error 3.051758e-05s) - single-precision reals, not a wrong conversion
```

3.05e-5 is single-precision spacing at t≈300, so the gate's 1e-6 cannot be
met in this language. 1e-3 is the assertion that matters: a *missing*
conversion fails by 79 seconds.

### A harness flag for unattended runs

```bash
curl -d '' "http://<roku>:8060/launch/dev?item=2"
```

`contracts/demo-layout` forbids autostarting a demo and allows exactly one
exception, "harness flags for unattended device runs". Driving the list over
ECP is a race against the channel drawing it, which silently plays the wrong
row and invalidates the measurement.

## Status

**The stitch plays, and it plays across an ad boundary.** Measured on a Roku
Express 4K, Roku OS 16.0.4, 2026-12-01, and watched on the screen rather than
only read from the console:

```
status: KISSPlayer Demo Video - 4 ad break(s), encrypted
play: DRM requesting widevine
play: BIF available, previews on
play: 9 chapter(s), converted to stitched time
play: 6 text track(s): de, en, es, fr, it, pt
play: state buffering -> playing
play: ready, duration 978s
beat t=0.066 -> 71.133, 10s per 10s
ad break ended (preroll)          <- the 79s preroll -> content transition
beat t=81.17 -> 111.17, still playing
```

That boundary is what the November run never reached, and it is the thing
this port exists to demonstrate: the same stitched title crosses a period
transition with no loader, no `timestampOffset` arithmetic and no gap
jumping, so the contracts were describing the **stream** rather than the web
client's habits.

**Still not ticked on the support list.** What is proven is the preroll
boundary; the three remaining breaks have not been watched through, and two
things the contracts turn on are unmeasured here:

- whether text cues stay anchored across a splice, which is why
  `text.ownPipeline` is a `cannot` — `mse` and `avplayer` both caught their
  framework re-anchoring
- whether a track survives an **ad period's** empty VTT payload, as distinct
  from the reload case above, which is fixed

The channel also emits no probe report, so every `probe.*` capability is a
`cannot`. Tick the device after a run that reaches the postroll.
