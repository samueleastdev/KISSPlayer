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
curl -s http://<roku>/../query/device-info      # developer-enabled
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

## Status

The channel mints, acquires a Widevine licence and plays — measured
2026-11-28 on a Roku Express 4K, Roku OS 16.0.4:

```
status: Jamiroquai - Love Foolosophy — 4 ad break(s), encrypted
play: DRM requesting widevine
play: state buffering → playing
play: ready, duration 542s
beat t=0.066 → 60.566, 10s per 10s
ad break started: preroll 1/4 at 0s for 79s
```

It is **not ticked on the support list**. Playback is proven from the
console, but the channel was never watched through an ad boundary on the
screen, and the run that produced those lines also left the television on a
black screen with no way out — which is the thing this page now documents
how to avoid. Tick it after a clean run that somebody actually watches.
