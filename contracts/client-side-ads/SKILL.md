---
name: client-side-ads
description: >
  Client-side ad insertion (CAI) with Google IMA, and the rule it inverts.
  Read this before touching an ad tag url, a VMAP or VAST response, IMAAdsLoader,
  ImaAdsLoader, AdsMediaSource, the Roku Advertising Framework, a cue point, or
  anything named adBreak outside the OTNet path. Also read it when a scrub
  preview is wrong on an ad-supported title, when a seek bar shows ad blocks
  that are not in the content duration, and before writing "ads work on this
  platform".
---

# Client-side ad insertion

**The terms.** **SSAI** is server-side ad insertion, which Google sells as
**DAI**; **CSAI** is client-side. "CAI" is not the industry word and this
contract used it at first — renamed while only one client claimed the
capabilities, because a wrong term in a capability name is expensive to
correct once four clients and a gate depend on it.

> **Under SSAI the ads are inside the content timeline and every indexed
> sidecar needs converting. Under CAI the content timeline is untouched, the
> ads live beside it, and the conversion is the identity. They are not two
> configurations of one feature — they are opposite, and the same client has
> to do both without mixing them up.**

This repository already does SSAI, from OTNet: a stitched manifest whose
periods *are* the ad breaks. CAI is the other half of the market — the player
is handed a content URL and an **ad tag**, fetches VMAP/VAST itself, and plays
ad media the content manifest knows nothing about.

## The inversion, which is the whole reason this contract exists

| | SSAI (OTNet) | CAI (IMA) |
|---|---|---|
| Where the ads are | periods **inside** the manifest | separate media, **beside** the content |
| Content duration | includes every break (978s) | excludes them (662s) |
| Playhead reads | stitched time | **source time** |
| `stitchedToSource` | subtract preceding breaks | **identity** |
| Ad breaks known from | the manifest, at load | the **ad tag**, resolved separately |
| Ad events come from | markers the client parses | the **SDK** |
| Drawn as | blocks sized by duration | **cue points** on the content bar |
| Who decrypts | the content CDM | ad media is normally **clear** |

[thumbnail-scrubbing](../thumbnail-scrubbing/SKILL.md) says a BIF is indexed
by source time while the playhead is in stitched time, so a client converts
before every lookup. **That rule is SSAI-only.** Under CAI the playhead is
already source time, and converting would push every preview later by the ad
load — the same failure that contract documents, in the opposite direction
and just as invisible on a clear test asset.

So the conversion is not a property of the client. **It is a property of how
this title's ads were inserted**, and a client that does both must know which
it is holding.

### The corollary that costs the most to get wrong

**Never draw CAI breaks as blocks on the timeline.** A cue point at 15s on a
662s programme is a mark at 15s. Drawing it as a 30s block would make the bar
longer than the content and move every chapter mark and every thumbnail
position after it — the bar would stop agreeing with the playhead it is drawn
from. [demo-layout](../demo-layout/SKILL.md)'s segmented timeline is the right
picture for a stitched stream and the wrong one here.

## Other rules

- **The ad tag is a request, not an answer.** VMAP gives break *positions* and
  a `AdTagURI` per break; the VAST behind each one is resolved later and may
  return nothing. A break that yields no ad is normal, not an error.
- **`start` and `end` are legal time offsets**, alongside `hh:mm:ss.mmm` and
  percentages. The Google sample VMAP uses all three. A parser that assumes a
  clock value drops the preroll and the postroll.
- **An ad pod is several ads in one break.** "Ad 1 of 3" within break 2 of 4;
  both counters are needed and they are not the same number. **The wire does
  not say it that way, and the SDK does.** Measured against Google's live
  sample tags 2026-12-14: `sample_ar=premidpostpod` returns **five**
  `vmap:AdBreak` elements, **three of them sharing the offset
  `00:00:15.000`** — a pod expressed as several breaks at one position.
  Measured again on the `csai-pod` item the same day, this time through IMA
  on `avplayer`, the SDK **normalises that away**:

  ```
  ads: 3 cue point(s): 0s, 15s, end     <- five breaks, three cue points
  ads: break 2, ad 1 of 3, 10s
  ads: break 2, ad 2 of 3, 10s
  ads: break 2, ad 3 of 3, 10s          <- one pause and one resume, not three
  ```

  So the rule as originally written is right where it matters. **A prediction
  recorded here between those two measurements said the break counter was at
  risk — that `place(of:)` could not tell three breaks apart by an offset
  they share. It was wrong**, because the three never reach the client
  separately: IMA collapses them into one break and reports the pod through
  `adPodInfo`. Kept rather than deleted, because the lesson is the one this
  file keeps teaching — **the wire shape and the SDK shape are different
  things, and reasoning from a VMAP about what a client will see is a guess
  until a client has seen it.** Whether `exoplayer` and `mse` normalise
  identically is still unverified, and they are the ones that would drift.
- **Content must be told when it ends.** IMA will not play a postroll unless
  the client signals content completion, so a postroll silently never fires —
  and nothing logs an error.
- **Never log an ad tag's query string.** It carries `cust_params`, a
  `correlator` and, in production, identifiers. The same rule as a licence URL
  in [CLAUDE.md](../../CLAUDE.md#non-negotiables).
- **Hold the picture dark until content actually starts.** A video framework
  renders the first frame of an attached item *while paused*, so a client that
  loads content and waits for a preroll shows a frame of the programme, then
  the advert, then the programme again. Measured on an Apple TV 4K,
  2026-12-08. It is not cosmetic: that is a frame of content delivered before
  the ad that paid for it. Hide the surface rather than detaching it, so
  nothing re-buffers when it returns — and **restore it if the ad tag fails**,
  or a dead ad server leaves a black screen over a stream that plays
  perfectly well.
- **Do not start content before the ads are requested.** The SDK decides when
  content begins — after a preroll, or at once when the tag has none — and it
  tracks cue points against the content playhead it was given. A player that
  autoplays races past the first midroll: measured, content resumed at 10s and
  the 15s cue point never fired. Every client therefore needs a way to load
  without playing, which is a change to the player's own API rather than
  something the ad module can do for it.
- **Ad media is separate media.** It has its own codecs, and a device that
  plays the content ladder may refuse the ad creative. An ad that cannot
  decode must not take the content down with it.

## Platforms, and the one that cannot

Verified against Google's own platform list, 2026-12-08:

| Stack | Client-side IMA | Route |
|---|---|---|
| `avplayer` (iOS, tvOS) | yes, both targets | **Two packages, one module.** Google ships iOS and tvOS as separate repositories on separate trains (tvOS 4.x, iOS 3.x) and the tvOS package declares `platforms: [.tvOS]`, so it will not link into an iOS target. Both vend a module named `GoogleInteractiveMediaAds`, which is why `#if canImport` is the right guard for the shared sources and why each target links exactly one |
| `exoplayer` (Android, Fire TV) | **yes** | media3 `exoplayer_ima` — `ImaAdsLoader` into `AdsMediaSource` |
| `mse` (browsers, TVs) | yes, HTML5 | a **remote script** from `imasdk.googleapis.com` |
| `roku` | **no** | IMA ships **DAI only** for Roku, which is SSAI. Client-side ads on Roku are the **Roku Advertising Framework** |

**One client, two targets, and only one of them had ads.**
`avplayer` covers iOS and tvOS from one source tree, but the packages are
per-target: `KissProbeTV` linked the tvOS SDK and `KissProbeiOS` linked
nothing, so every `canImport(GoogleInteractiveMediaAds)` in `src/apple`
compiled out on a phone. The iOS package
(`swift-package-manager-google-interactive-media-ads-ios`) is now linked
too - 2026-12-14, both targets build.

**Measured on an iPhone, 2026-12-14.** System82, iPhone 15 Pro Max, the
`csai-demo` item, unattended via `-kissPlay 2` so the run has no thumb in it:

```
 1.07s  ads: 3 cue point(s): 0s, 15s, end
 1.16s  ads: content paused for an ad
 1.23s  ads: break 1, ad 1 of 1, 10s
11.52s  ads: content resumed (ad still on screen: false)
21.65s  at 10.0s / 119s playing
26.67s  ads: content paused for an ad          <- the 15s cue, at content 15s
26.75s  ads: break 2, ad 1 of 1, 10s
36.95s  ads: content resumed (ad still on screen: false)
53.51s  at 20.3s / 119s playing
```

Preroll and the 15s midroll both play, both pause content for the duration,
and both resume it only after the ad ends - each resume lands one ad-length
after its break started, with no ad on screen.

**The postroll fires too**, same device, same day, a later run:

```
46.68s  at 117.1s / 119s waiting
48.74s  ads: content complete, postroll may follow
48.84s  ads: content paused for an ad
49.13s  ads: break 3, ad 1 of 1, 10s
59.36s  ads: content resumed (ad still on screen: false)
59.36s  ads: all ads completed
```

**How the end of the content was reached matters, so it is recorded.** That
run did not play through: the playhead went 20.3s -> 117.1s in 3.7s of wall
time, which is a seek, not playback - somebody scrubbed to the end while the
run was going. So what this measures is that
`AVPlayerItemDidPlayToEndTime` fires after a seek to the end, that
`contentComplete()` is called off it, and that IMA then plays the postroll.
That is the rule this contract states - **content must be told when it
ends** - and it holds on the path a viewer actually takes. What is NOT yet
measured on this stack is a postroll after an unassisted play-through, and
the two are not the same test: an end reached by seeking has no preceding
buffering, no ABR switch, and no chance for the item to finish while the
observer is elsewhere.

Note what makes it a measurement rather than an anecdote: `-kissPlay <n>`
launches straight into an item, so the whole sequence above is reproducible by
one command. On a device `devicectl` needs `--` before it, or it reads
`-kissPlay` as combined short flags and refuses the launch.

**What that gap actually broke was not the ads.** A client-side title is
loaded paused, because the rule below says the SDK owns the decision to start
content. With no SDK linked, nothing owned it: the app set a status string
saying it would play without ads, and then left the content paused at 0:00 on
a black screen forever. Observed on an iPhone, 2026-12-14. The status line was
honest and the behaviour was not, which is the dangerous shape - a capability
that degrades to a *worse* failure than the one it announces.

> **A build with no ad SDK must hand the start decision back to the player.**
> `KissPlayer.enableAds(tag:)` is therefore deliberately NOT behind
> `canImport`: it returns whether ads were armed, and its no-SDK branch plays
> the content. Any client that loads paused for ads needs the same fallback,
> and an app must not be the thing that decides - the same reason playback
> decisions live in `src/<stack>`.

**Measured, not just listed.** `avplayer` on an Apple TV 4K, `mse` in Chrome
and `exoplayer` on a Galaxy A15 (Android 16) have each played the preroll and
the 15s midroll from the sample VMAP below, 2026-12-08. The postroll has not
been watched fire anywhere but `avplayer` and `mse`, and is recorded as
unverified on `exoplayer` rather than assumed from the extension's docs.

**Both counters, on every client.** media3 gives them on one object:
`getAdPodInfo().getAdPosition()` of `getTotalAds()` is the ad within the pod,
and `getPodIndex()` is the break within the programme — **0-based, and -1 for
a postroll**, which is IMA saying "after the end" rather than a missing value.
A client that logs only the first cannot say which break it is in.

**Roku is a `cannot`, not a to-do.** Google does not ship a client-side IMA
SDK for it; the DAI SDK it does ship is server-side insertion, which is the
OTNet path this repo already has. RAF is separate work, and Roku requires RAF
for certified ad-supported channels in any case.

**`mse` is a deliberate hold.** The HTML5 IMA SDK is a script loaded from
Google at runtime, which breaks
[zero runtime dependencies](../../CLAUDE.md#non-negotiables) outright, and its
support on the Chrome 38–53 engines this repo targets is unverified. Not
attempted is the honest state.

## On ExoPlayer, use the extension

media3 ships `ImaAdsLoader`, and it is the chosen route: it is a handful of
lines against the thousand-odd a hand-written VMAP parser, VAST parser, ad
pods, icons and tracker layer comes to.

What matters is knowing what the extension gives **away** rather than what it
costs, because that is the only reason to leave it:

- control over **VAST macro substitution**. A player with a privacy position
  may need to withhold specific macros rather than let an SDK fill them in,
  and no SDK will make that decision for you
- control over which **trackers** fire and when

Neither matters for a demo whose job is to show the device. Both matter in
production. **Start with the extension; the reason to leave it is a macro
policy, not a feature gap** — and if that day comes, write the reason here
before writing the parser.

## Size the ad slot from the video element, and nothing else

Measured the hard way, 2026-12-08. The rule is one line from
[Google's own guide](https://developers.google.com/interactive-media-ads/docs/sdks/html5/client-side/get-started):
get the width and height of **the video element** and pass those to
`adsManager.init()`.

A container shaped by hand - a centred 16:9 box, in this case - makes the SDK
lay its creative out against dimensions that are not the player's, and the ad
then draws at a fraction of the frame in one corner. Everything tried to
correct that from outside made it worse, because the SDK's wrapper is
absolutely positioned with hard-coded pixels and the creative itself is inside
a **cross-origin iframe** that no stylesheet here can reach:

- forcing the injected elements to fill: no effect, the frame was already right
- scaling by `devicePixelRatio`: wrong, the frame already matched the container
- flex-centring the output: impossible, an absolutely positioned child is out
  of flow

Matching these dimensions does not by itself prove that the ad picture fills
the slot. The harness previously had a global `video` rule in `style.css`
with `max-width: 860px`, a fixed height and a border. That rule could also
affect a video inserted by the SDK in the page, even when its wrapper and
iframe measured correctly. It is now scoped to the probe's `#player-wrap`.
Check the actual ad video and its computed styles where accessible; a video
inside a cross-origin iframe cannot be inspected or styled by the page.
The effect of this change on the reported sizing issue still needs a live ad
playback check.

**Check your own global CSS before blaming the SDK.** The ad plays in a
`<video>` the SDK creates, so any element-level rule in the page applies to
it. A `video { max-width: 860px }` meant for a stat panel capped every
client-side ad at 860px inside a correctly sized frame, and looked exactly
like the SDK refusing to scale — including a plausible wrong answer, since
the VAST happened to offer an 854x480 rendition. `width: 100%` on the ad
container does not fix it, because width does not override max-width. Scope
the rule to the element that needs it rather than overriding it per consumer.

**The other real gotcha is a hidden container.** The SDK cannot be initialised
in one - `display: none` means zero dimensions and it keeps whatever it
measures at construction
([googleads/videojs-ima#724](https://github.com/googleads/videojs-ima/issues/724)).
So log the container's size at that moment: it is one line, and it is the line
that tells you whether the problem is yours or the SDK's.

## Test tags, which need no account

Google publishes sample ad tags that any client can hit. Verified responding
2026-12-08 — the VMAP below returns three breaks, `preroll` at `start`,
`midroll-1` at `00:00:15.000` and `postroll` at `end`, with six `AdTagURI`s
behind them:

```
https://pubads.g.doubleclick.net/gampad/ads?sz=640x480&iu=/124319096/external/ad_rule_samples
  &ciu_szs=300x250&ad_rule=1&impl=s&gdfp_req=1&env=vp&output=vmap
  &unviewed_position_start=1&cust_params=deployment%3Ddevsite%26sample_ar%3Dpremidpost
  &cmsid=496&vid=short_onecue&correlator=
```

Swap `sample_ar` for the case under test. The useful ones:

| `sample_ar` | What it exercises |
|---|---|
| `premidpost` | one ad per break, the baseline |
| `premidpostpod` | **pods** — 5 breaks, three of them at 15s (see the pod rule above) |
| `premidpostlongpod` | a long pod, for the two counters |
| `preonly` / `postonly` | the `start` and `end` offsets in isolation |
| `premidpostoptimizedpod` | server-optimised pod durations |

And with `output=vast` instead, `sample_ct` gives single-ad cases including
`skippablelinear`, `redirectlinear` and `redirecterror` — a ready-made
failure matrix for the rule that a break yielding no ad is normal.

**The `correlator` must be fresh per request** and the tag's query string is
never logged.

## Enforcement

| Check | Enforces | Command |
|---|---|---|
| Capability coverage per client | the table above, as `csai.*` | `./build.sh parity` |
| Which conversion a title needs | **nothing yet** | — |

That second row is the gap worth closing first. The arithmetic is already
gated for SSAI by
[`cases.json`](../thumbnail-scrubbing/cases.json); what is *not* gated is a
client picking the wrong time base for the insertion mode, which is this
contract's central failure and currently rests on prose.
