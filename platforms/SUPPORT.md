# Support list

Everywhere KissPlayer intends to run, and how far each one has actually got.

```
[x]  measured on real hardware, report committed, dated
[ ]  on the list
```

`[x]` is the rule from the [non-negotiables](../CLAUDE.md#non-negotiables), not
a feeling: a box is only ticked when there is a dated report in
[`reports/`](reports/). Nothing is ticked because someone remembered it working.

## The list is shorter than it looks

Sixty-odd targets, but only **three playback stacks** — and the
[probe contract](../contracts/probe-contract/SKILL.md) is what lets one report shape cover all of
them:

| Stack | Covers | Probe |
|---|---|---|
| `mse` | nearly every smart TV, operator box, console and browser on this list | [`src/web/`](../src/web/) — ES5, no dependencies, runs on Chrome 38; app in [`harness/`](harness/) |
| `avplayer` | Apple TV, iPhone, iPad, Safari on macOS | [`src/apple/`](../src/apple/) — Swift; app in [`apple/`](apple/) |
| `exoplayer` | Android TV, Google TV, Fire TV, Android phones | [`src/exoplayer/`](../src/exoplayer/) — Media3, Java. Measured playing on 2026-11-28; app shell in [`exoplayer/`](exoplayer/) |

The long tail — Vestel, Foxxum, NetRange, Zeasn, Vewd, Titan — are all browsers
with MSE. They differ in *which* MSE bugs they have, which is exactly what the
harness is for, not in needing new code.

**Two genuine ports**, not builds:

- **Roku** is BrightScript with its own player. No MSE, no JavaScript. A port.
- **Apple tvOS** has no WebView at all — verified against the installed SDK,
  there is no `WebKit.framework` in `AppleTVOS27.0.sdk`. AVPlayer or nothing.

---

## What a tick means

**`[x]` means the OTNet DRM + SSAI demo stream plays.** That is the target —
server-stitched ads, multi-period DASH, Widevine or FairPlay, subtitles — and
it is the only mark that counts as support.

| | |
|---|---|
| `[x]` | the OTNet DRM + SSAI stream **plays** |
| `[~]` | measured, but not that stream — clear playback only, or blocked. The reason is on the line |
| `[ ]` | not attempted |

`[~]` exists because the alternative is worse. Three devices here play clear
DASH perfectly and cannot play the demo at all, and ticking them would say
this player works somewhere it does not.

## Television operating systems

```
[x] LG webOS                  OTNet SSAI + Widevine plays. 2026-11-27
[x] Samsung Tizen             OTNet SSAI + Widevine plays. 2017 set, 2026-11-28
[ ] Hisense VIDAA             VIDAA U2 onward
[ ] Panasonic My Home Screen  and the newer Fire TV sets
[ ] Philips Saphi
[ ] Titan OS                  Philips, 2024 onward
[ ] Vestel                    Toshiba, Bush, JVC, Hitachi, Polaroid
[ ] Zeasn WhaleOS
[ ] Foxxum OS
[ ] NetRange
[ ] Vewd OS                   formerly Opera TV
[ ] TiVo OS
[ ] Xumo TV
[ ] Roku OS                   BrightScript, so a port not a build
[x] Android TV and Google TV  OTNet SSAI + Widevine plays. Nokia Streaming
                              Box 8000, Android 14, via the WebView wrapper
                              in platforms/androidtv. 2026-11-28
[x] Amazon Fire TV            OTNet SSAI + Widevine plays, on exoplayer.
                              Fire OS 11, AFTMA08C15, 2026-11-29. Still
                              nothing through the WebView - see below
[~] Amazon Fire TV Vega       Kepler WebView. Clear DASH plays; createMediaKeys
                              refuses every key system, so no DRM at all
[x] Apple tvOS                OTNet SSAI + FairPlay plays. Apple TV 4K, 2026-11-28
```

`*` PlayReady stops at the 2027 Samsung sets.

### Serve a browser target on localhost, not the LAN address

A browser gets no EME over `http://192.0.2.10:8080` — an insecure context,
which is the structural limit above. **`http://localhost:8080` is a secure
context**, so the same server, the same files and the same stream give Chrome
a working Widevine CDM. That single change is the difference between "this
platform cannot test DRM" and a tick.

It costs the xlink ad test, which needs plain `http` to a non-local host, so a
browser still cannot do both at once — it just gets to choose, which a
television does not.

**Autoplay is the other difference, and it is not a bug.** Chrome refuses
`video.play()` without a user gesture, so `?play=` autostart loads the stream,
decodes and paints the first frame, and stops there with `paused=true`. A
scripted `click()` does not count; it takes a real one. Measured after a real
click: `t=60.83 → 71.08 → 81.08 → 91.08 → 101.08`, exactly 10.00s per 10s,
`ad break ended (preroll)` crossing cleanly, playing on into the content.

So the autostart hook is for televisions. On a browser it is a loader, and
somebody has to press Play.

### FairPlay on the Apple TV, measured

2026-11-28, Apple TV 4K (AppleTV14,1), tvOS 27, driven through the demo tab
which autostarts the first item:

```
demo: minting OTNet session…
demo: DRM certificate 1253 bytes
demo: ad break started: preroll 1/4 at 0s for 79s (skippable)
demo: DRM key requested
demo: DRM challenge 6240 bytes -> licence server
demo: DRM licence 796 bytes (raw), key set
demo: 6 subtitle track(s): it,pt,de,fr,es,en
demo: at 10.0s / 978s playing   ... 70.8s ... 
demo: ad break ended (preroll)
demo: at 80.8s / 978s playing   ... 141.8s playing
```

The full FairPlay exchange — certificate, SPC, CKC — on real hardware, the
same stitched title the web clients play, the same 978s timeline, the same
four breaks, and the preroll boundary crossed without a stall. The mint
serves HLS here and DASH to the MSE clients; the client sends a hint and
reads back what it was given, which is
[playback-negotiation](../contracts/playback-negotiation/SKILL.md) working as
designed.

It needed the television awake. tvOS refuses a foreground launch while the
set sleeps — `System is asleep - foreground app launch forbidden` — and there
is no `devicectl` verb to wake one. That is the only thing that blocked it
for a day; the code had been right the whole time and never been run.

### The third stack exists: `exoplayer`

[`platforms/exoplayer`](exoplayer/) is a Media3 client, Java, no WebView
anywhere. It mints an OTNet session, builds a `DashMediaSource` with a
Widevine `DefaultDrmSessionManager`, and plays. Measured on the Nokia
Streaming Box 8000, 2026-11-28:

```
status: KISSPlayer Demo Video — 4 ad break(s), encrypted
play: state READY   ready, duration 978s   isPlaying true
beat t=0.90 → 10.86 → 20.86 → 30.87 → 40.86 → 50.87   (10.00s per 10s)
```

It shares no code with the MSE harness, the same way `avplayer` shares none —
ExoPlayer parses DASH itself and owns its own buffering. What the three
clients share is [`contracts/`](../contracts/), and the log lines are
deliberately the same words in the same order so a Fire TV line and an LG
line can be read in one column.

It is honest about what it is not: `./build.sh parity` now covers three
clients, and this one declares **fourteen** capabilities it does not
implement, each with a reason. Most say "not written yet" rather than
"impossible", which is the distinction that contract exists to keep.

One of those is worth repeating here, because claiming it would have been
easy and wrong. `drm.keyIdentity` is **not** implemented: ExoPlayer owns
session management and never hands the client init data to identify. The
client sets `multiSession=false`, one session for the whole playback, which
is correct for this stitch's single key id and would be **wrong** for a
stream that genuinely rotates keys. The capability is delegated to the
framework, not satisfied by this code.

`KISS_STREAM_URL` points it at any DASH url and skips the mint entirely,
which is what separated "this device cannot play anything" from "this device
cannot play encrypted anything" on the Fire TV.

## Operator platforms

```
[ ] HbbTV 1.5 and 2.0.x       most of European broadcast
[ ] Freeview Play             UK
[ ] Freely                    UK, the IP successor
[ ] Sky Glass and Sky Stream  Entertainment OS
[ ] Virgin Media TV 360
[ ] Liberty Global Horizon
[ ] Humax, Netgem, Manhattan boxes
```

## Sticks and boxes

```
[ ] Roku Express, Streaming Stick, Ultra
[x] Fire TV Stick, Fire TV Cube   AFTMA08C15: plays on exoplayer, 2026-11-29.
                                  The mse WebView path still plays nothing
[ ] Chromecast with Google TV
[ ] Nvidia Shield
[x] Apple TV HD and 4K        AppleTV14,1. OTNet SSAI + FairPlay plays
[x] Onn, Xiaomi, Nokia boxes  Nokia Streaming Box 8000: OTNet SSAI + Widevine
```

### Android TV has no browser, which decides the client question

Nokia Streaming Box 8000 (SEI Robotics), Android 14, SDK 34, over ADB,
2026-11-28. Every installed package that could render a page:

```
com.google.android.webview
com.google.android.overlay.googlewebview
```

A WebView, and no browser wrapping it. Asking the system who would open a
URL confirms it:

```
cmd package resolve-activity -a android.intent.action.VIEW -d http://example.com
  name=com.android.tv.frameworkpackagestubs.Stubs$BrowserStub
```

`FrameworkPackageStubs` is Android TV's polite "nothing here can do that".

So the "it is all just MSE browsers" shortcut, which holds for the long tail
of television OSes, **stops at Android TV**. There is an engine but nothing to
point at a URL, and unlike Vega there is not even a packaged-WebView
convention to lean on. This row cannot be ticked by serving a page at it, in
the way LG, Tizen, Chrome and Firefox all were.

**Nothing is wrong with the box.** OTNet's own Android TV app is installed on
it and runs — three packages, `io.otnet.tvwrapper`, `.native` and
`.embedded` — so the hardware plays this content perfectly well. What is
missing is a KissPlayer *client*, and that is a gap in this repo, not a
limitation of the device. Worth stating plainly, because "cannot run the
harness" reads like a verdict on the television and is not one.

There are **two** routes, and the cheap one was missed first time:

1. **A packaged WebView wrapper**, exactly the shape of
   [`platforms/vega`](vega/). Android TV has a WebView; what it lacks is
   something to point at a URL. A wrapper supplies that and reuses the whole
   MSE harness unchanged. The naming of OTNet's own `.embedded` package
   suggests this is the route they took, though that is an inference from a
   package name and not something measured here.

   The detail that decides it is the origin. A wrapper must **not** load the
   harness over `http://` on the LAN — that is an insecure context and there
   is no EME, the same wall the Fire TV hit. Android's `WebViewAssetLoader`
   serves bundled files from `https://appassets.androidplatform.net/`, which
   **is** a secure context, so a wrapper can have both the harness and a CDM.
   That is the thing to try, and it is untested here.

2. **An `exoplayer` client**, a third native stack like `avplayer`: it will
   not use the MSE loader, it parses DASH itself, and it unlocks Android TV,
   Google TV, Fire TV, Chromecast and Shield together.

**Route 1 is built and it works.** [`platforms/androidtv`](androidtv/) is a
single Activity hosting a WebView, ~120 lines of Java, and the Nokia box
plays the OTNet SSAI stream through it: Widevine licence, `first frame ready
at 3326ms`, `readyState` 4, beats from 8.11 to 129.36 at 10s per 10s, and
`ad break ended (preroll)` crossing cleanly. The MSE harness is unchanged —
it did not need a line of Android-specific code, only a window to run in.

Three details make it work, and all three are the difference between this row
and the two Amazon rows:

- **The origin.** `WebViewAssetLoader` serves the bundled harness from
  `https://appassets.androidplatform.net/`, a secure context, so EME exists.
  `file://` would be secure but opaque, and modern Chromium blocks the
  harness's own fetches from it as cross-origin.
- **`onPermissionRequest`.** Widevine asks for
  `RESOURCE_PROTECTED_MEDIA_ID`, and the default is to deny. A denied
  permission here is a silent DRM failure, which is the failure mode this
  repo keeps being caught by.
- **No beacon.** The page is https and the collector is plain http, so a
  beacon is mixed content and blocked — the price of the secure origin. The
  harness's `__kissReport` is routed to logcat instead, installed through
  `local-config.js`, which both pages load first and chain to rather than
  replace. `adb logcat -s KissPlayer`.

Route 2, `exoplayer`, is still the bigger prize: a native stack parses DASH
itself and would not depend on a WebView's CDM at all. It is no longer the
only way in.

**The Widevine level is now measured, and it is L1.** It could not be read
through `dumpsys media.drm` without elevated permissions, which is why this
paragraph used to refuse to claim one. The `exoplayer` probe asks `MediaDrm`
directly — `getPropertyString("securityLevel")` — which no browser API
exposes at all:

| | Widevine | PlayReady |
|---|---|---|
| Nokia Streaming Box 8000 | **L1** | SL3000 |
| Fire TV `AFTMA08C15` | **L1** | L1 |

L1 means decode happens inside the trusted execution environment, which is
what a studio asks for first.

**A note on emulators.** Prefer real hardware for any DRM claim. A Google
Play system image gives Widevine **L3**, and an L3 pass says nothing about
whether a device plays a studio title. An emulator is fine for the report
plumbing and not for the verdict — the same rule that keeps the iOS row at
`[~]` behind a simulator.

### The Fire TV plays, on exoplayer — measured 2026-11-29

The heading below is kept because the investigation under it is sound and
the WebView half still stands. What changed is the conclusion in its title.

Measured on `AFTMA08C15`, Fire OS 11, through the native Media3 client:

```
status: KISSPlayer Demo Video — 4 ad break(s), encrypted
play: DRM requesting widevine
play: state READY   ready, duration 978s   isPlaying true
beat t=7.76 → 17.77 → 27.77 → 37.77     (10.01s per 10s)
```

Report: [`reports/20261129-105438-androidtv-Android_11_(SDK_30)-AFTMA08C15.json`](reports/20261129-105438-androidtv-Android_11_\(SDK\ 30\)-AFTMA08C15.json).
Photographed off the set: the preroll playing, full screen.

So "this one box plays nothing" was too broad. It plays nothing **in
Amazon's Chromium fork**, which is what every earlier attempt went through,
and the native stack on the same hardware plays the hardest title in the
catalogue. That is the distinction the three-stack table exists to make,
and it took having the third stack to see it.

### The Fire TV plays nothing through the WebView — and I blamed the wrong thing twice

Fire OS 11, `AFTMA08C15`. Four runs, two completely independent stacks:

| Stack | Stream | Result |
|---|---|---|
| WebView wrapper | OTNet, encrypted | real CDM, real licence, 4 frames, clock frozen at 0 |
| WebView wrapper | clear DASH | clock frozen at 0, 634s buffered |
| ExoPlayer | OTNet, encrypted | `READY`, `isPlaying true`, then `ERROR_CODE_TIMEOUT` |
| ExoPlayer | clear DASH | `READY`, `isPlaying true`, then `ERROR_CODE_TIMEOUT` |

ExoPlayer never touches a WebView: it parses DASH itself, manages its own
DRM sessions and decodes to its own surface. It fails anyway, on clear media,
with no CDM anywhere in the picture.

**So both earlier diagnoses were wrong.** First I recorded Widevine L1 and a
protected surface; the clear stream killed that. Then I recorded Amazon's
WebView fork, on the strength of a genuinely clean A/B against the Nokia —
and ExoPlayer killed that too. What is actually true is narrower and duller:
*this one box does not play video through anything we can build.*

The system log shows it getting closer than the symptoms suggest. It
instantiates a secure hardware decoder and reports a first frame:

```
11849.secure.HW.omx.video.avc.FirstFrameReadyMs = 40
```

and then the renderer stops responding, which is what `ERROR_CODE_TIMEOUT`
means in Media3 — an operation on the playback thread that never returned.

**The obvious next step has not been taken: reboot the stick.** A wedged
codec service survives app reinstalls and would produce exactly this, on
every stack, for clear and encrypted alike. It is somebody's living-room
hardware rather than a lab device, so it is flagged here rather than done.
Until then this row says what was measured and nothing about Fire OS in
general — a second Fire TV (`AFTT`) measured clean as a browser target on
2026-11-27.

The Nokia box runs the identical APKs, the identical streams and the
identical client, and plays all of them.

**And the two boxes declare identical capabilities**, which is the strongest
argument yet that this is a state rather than a limitation. From the
`exoplayer` probe, same report shape, same day:

```
Nokia Streaming Box 8000   Widevine L1   H.264, HEVC main+main10, VP9, AV1,
AFTMA08C15                 Widevine L1   AAC, AC-3, E-AC-3, Opus, FLAC
```

Codec for codec and level for level, the Fire TV says it can do everything
the Nokia can. It simply does not.

## Consoles

```
[ ] PlayStation 4 and 5
[ ] Xbox One, Series S, Series X
```

## Browsers

```
[x] Chrome on macOS           OTNet SSAI + Widevine plays. Chrome 158, 2026-11-28
[x] Firefox on macOS          OTNet SSAI + Widevine plays. Firefox 160, 2026-11-28
[ ] Edge                      Chromium, so Chrome's result should carry. Not installed here
[~] Safari on macOS           Real FairPlay CDM, no Widevine, so the DASH demo
                              cannot run. The HLS + FairPlay path is the route
```

## Pockets

```
[~] iOS Safari                ManagedMediaSource works: SourceBuffers, first
                              frame at 91ms, readyState 4. SIMULATOR, not a
                              device, and no Widevine so not the demo stream
[ ] iPadOS Safari
[ ] Android Chrome and Android WebView
[ ] Capacitor and React Native shells
```

### An iPhone has no MediaSource, and the player now knows it

Measured in the iOS 27 simulator, 2026-11-28:

```
mse                 false
managedMediaSource  true
```

Apple never shipped `MediaSource` to iPhone Safari. What it has is
`ManagedMediaSource`, added in iOS 17, and it is the only MSE there. Two
things in this repo named `MediaSource` directly and so could not work on a
phone at all:

- **The loader** failed on its first guard with "no MediaSource on this
  device" before it looked at anything.
- **The probe** asked `MediaSource.isTypeSupported` for every codec, got
  `null` each time, and produced a report with an **empty codec list** for a
  device that decodes H.264, HEVC, AV1 and Dolby Vision. A report that says
  nothing, in the shape of a report that says something.

Both now take whichever constructor exists, and the report's `method` field
names the one that answered — `ManagedMediaSource.isTypeSupported` — because
the contract says `method` records how it was asked and naming the wrong
object is a lie about the device.

After the change, same simulator, clear DASH: both SourceBuffers created,
sequence mode, first frame at 91ms, `readyState` 4, buffer filling past 160s,
and the first frame painted on screen.

**Two honest limits.** This is a simulator, which runs the Mac's frameworks —
it is evidence the code path works, not a device measurement, which is why
the row above is `[~]` and not a tick. And the loader does not yet honour
`startstreaming` / `endstreaming`, the events by which a
`ManagedMediaSource` tells a page when to fetch; on a phone it therefore
fetches more eagerly than Apple intends. That is a real gap and it is written
here rather than left to be discovered on a metered connection.

### A browser refusing autoplay is not a failure

`play()` is rejected with `NotAllowedError` without a user gesture — Chrome
158 and iOS Safari both — and a scripted `click()` does not count. The stream
is loaded, decoded and sitting on its first frame.

The demo now says so: *"loaded and ready — this browser will not autoplay,
press Play"*. Before that it looked identical to a stall, which is the whole
problem with silence. Televisions never do this, so the `?play=` autostart
behaves as intended there and is a loader everywhere else.

## Everywhere else

```
[ ] Electron
[ ] Meta Quest browser
[ ] Android Automotive
[ ] Signage players and Raspberry Pi kiosks
```

---

## What the two ticked boxes actually cost

Both were a day, and both found things no amount of reading would have:

**LG webOS** (Chrome 53) — a documented hypothesis disproved, `changeType`
absent entirely, `com.apple.fps` resolving for `cenc` init data, Widevine
refusing `persistentState: 'not-allowed'`, and a 104ms hole at every SSAI ad
boundary that freezes the element at `readyState 4`.

**Apple tvOS** (`AppleTV14,1`, tvOS 27.2.1) — 13 of 18 codecs playable
including HEVC main10 4K and Dolby Vision profile 5; `hls-vod-ts` played with
**0 stalls and 0 dropped frames**, which is MPEG-TS the LG cannot touch in MSE
at all. All eight DASH entries correctly refused rather than failed.

And the one that matters most: **the same OTNet title plays on both**, through
completely different DRM. The LG takes DASH/`cenc`/Widevine; the Apple TV takes
HLS/`cbcs`/FairPlay — which the LG provably cannot decrypt. One mint, one
`demo-items.json`, one layout, two stacks.

That contrast is the argument for the contract. Two completely different
stacks, one table.

## A browser target cannot test DRM, and that is structural

Found on the Fire TV, and it applies to **every** browser target — VIDAA,
JVC, Android TV, iPhone, Android, desktop:

```
origin:                       http://192.0.2.10:8080
isSecureContext:              false
requestMediaKeySystemAccess:  undefined
crypto.subtle:                undefined
MediaSource:                  function      <- not gated the same way
```

EME requires a secure context in every modern browser. The harness is served
over **plain http on purpose**: the DASH xlink ad period resolves over
`http://`, and under https the browser blocks it as mixed content and the ad
period silently resolves empty — a test that looks like it passed while
testing nothing.

So the two cannot both be had from one browser target:

| Served over | The xlink ad test | DRM |
|---|---|---|
| `http` | works | **impossible** — no EME |
| `https` | **silently empty** | works |
| packaged app | works | works |

That is why LG and Tizen are packaged apps rather than URLs, and it is the
strongest argument for packaging the long tail too rather than pushing a URL
at them. A browser target measures codecs, MSE conformance and clear
playback honestly. It cannot measure DRM at all, and a probe that says
otherwise is reporting the harness's own deployment choice as a property of
the television.

The probe now reports `eme: null` rather than `false` in an insecure
context, per [probe-contract](../contracts/probe-contract/SKILL.md) — "cannot
be asked" is not "asked, and no".

## Vega is a third kind of target, and it breaks both assumptions

Measured on a Fire TV Stick, Kepler 2.1, `AFTCA002`, 2026-11-27.
Report: [`reports/20261127-232900-vega-AFTCA002.json`](reports/20261127-232900-vega-AFTCA002.json).

Vega is not Fire OS and not a browser. It is OpenEmbedded Linux running React
Native, and a packaged app can host a Chromium WebView — so the harness runs
there unchanged. Two findings make it unlike every other target.

### Install the aarch64 package, and do not ask the device which it is

A build emits `armv7`, `aarch64` and `x86_64`. A Fire TV stick is **aarch64**;
`x86_64` is the virtual device. Two sources say otherwise and both are wrong:

- **`uname -m` on the stick reports `armv7l`.** Trusting it installs the armv7
  package, which **loads and runs**, so nothing appears to be wrong.
- **Amazon's own "Build an app" page** calls armv7 the Fire TV Stick and
  aarch64 the virtual device, which is backwards.

The Appstore settles it: an aarch64 `.vpkg` pre-selects all three Vega devices
there are — `AFTCA002`, `AFTCL001`, `AFTCR001`. Audibase's `tv/vega` reached
the same conclusion and hardcodes aarch64 for the same reason.

This mattered here because the no-CDM finding below was first measured on an
armv7 package, where an architecture mismatch was a live alternative
explanation. It was then re-measured on aarch64, on the same device, with
identical results — so the finding stands, and that is why it is worth saying
which build it was taken on.

### It refuses cleartext http, so it cannot be a served target

Every http request from the WebView fails with
`net::ERR_CLEARTEXT_NOT_PERMITTED`. There is no app-side override: the WebView
module calls its own `setCheckCleartextPermitted(true)` at import time — the
parameter is named `restrictHTTPTraffic`, so `true` means restrict — and
calling it again with `false` afterwards changes nothing.

It fails in the most expensive possible way. `onLoadStart` fires, `onError`
reports the block, and then **`onLoad` fires anyway**, because the error page
finished loading. An app that watches `onLoad` reports a completed page load
having fetched nothing at all. What settled it was the access log on the
harness server — zero requests from the device — while `wget` from the device
shell against the same URL succeeded. The network was never the problem.

So Vega is **bundled**, at `file:///pkg/assets`, and its media must be https.
The http-only xlink ad-period stream cannot run on Vega at all. Against the
table above, Vega is a fourth row:

| Served over | The xlink ad test | DRM |
|---|---|---|
| `file://` bundled, Vega | **impossible** — needs http | **impossible** — no CDM |

Which is the worst of both, for a reason that has nothing to do with the
television's abilities.

### Its WebView advertises EME with no CDM behind it

This is the one worth remembering. In the Vega WebView:

```
requestMediaKeySystemAccess('com.widevine.alpha')   -> RESOLVES
  native log: requestMediaKeySystemAccess result=1, hardware robustness offered
access.createMediaKeys()                            -> NotSupportedError
```

Eight configurations per key system — bare, with audio, `persistentState:
'required'`, `SW_SECURE_CRYPTO`, `SW_SECURE_DECODE`, `HW_SECURE_ALL`, PlayReady
`3000` and `2000` — across `com.widevine.alpha`, `com.microsoft.playready`,
`.recommendation` and `.hardware`. **Every one failed at `createMediaKeys`**,
on the armv7 package and again on the aarch64 one that ships.
So does `org.w3.clearkey`, which is the tell: there is no CDM in that WebView
at all. The three manifest entries the Vega docs require for DRM
(`com.amazon.drm.key`, `com.amazon.drm.crypto`, and the `file-sharing`
privilege) are declared and change nothing, because they are not what is
missing.

On Vega, MSE and EME for app use are a **polyfill in the React Native layer**,
`@amazon-devices/react-native-w3cmedia`, whose own README says it "implements
(polyfills) `HTMLMediaElement`, Media Source Extension, and Encrypted Media
Extension APIs". A page in a WebView cannot reach it.

**Scope this to the device, not to Vega.** On *this* stick the WebView has no
CDM at all. On another Vega stick it has one that lies differently: an
Amazon developer-community thread for the Fire TV Stick HD (2026) reports
`mediaCapabilities.decodingInfo()` answering "supported, smooth and
power-efficient" for 4K Widevine on an HD-only device, with playback then
failing on `OEMCrypto_DecryptCENC failed: status = 13` — and OEMCrypto is
Widevine, so that device plainly *has* a CDM. Amazon has acknowledged it as
under investigation with no workaround.

Two different devices, two different wrong answers, one rule: **on Vega the
API's answer is not evidence in either direction.** Ask, then try, and believe
the attempt. That is also an argument for `streamProbes` over `capabilities`
in any Vega comparison, and a reason not to let `decodingInfo()` near a codec
claim — the probe uses `MediaSource.isTypeSupported` for those.

**This cost the probe its honesty, and that is now fixed.** The probe used to
report `supported: true, trustworthy: true` for Widevine on this device purely
because the access request resolved. It now calls `createMediaKeys()` before
claiming support, and records `access granted but createMediaKeys rejected:
NotSupportedError`. Verified not to regress the device where Widevine is real:
over CDP against the LG set, the same check returns `CDM OK`.

### What works on Vega today

Clear DASH plays properly in the WebView — `readyState` 4, first frame at
1211ms, video and audio SourceBuffers, playhead advancing in real time
through 60s+ with no stalls. The MSE loader needs no Vega-specific code. The
OTNet mint also works over https from a `file://` origin, returning 7 periods
and 8 ad markers, so SSAI is reachable; only decryption is not.

### To get DRM and SSAI on Vega

A fourth client stack: a React Native app that drives
`@amazon-devices/react-native-w3cmedia` directly, with
`KeplerVideoSurfaceView` for output, instead of a WebView. The harness's
loaders are plain ES5 against standard `MediaSource`/`SourceBuffer`/EME
interfaces, which is exactly what that package polyfills, so `dash-min.js`,
`drm-min.js`, `text-min.js` and `timebase.js` should port rather than be
rewritten. Not started: it is a client, not a patch, and it wants the
`exoplayer` work decided first so the two native stacks are shaped the same way.

## The hardware in this office

What is actually to hand, and what each one needs. Ordered by return, not by
how interesting it is.

| Device | Stack | Needs | Effort |
|---|---|---|---|
| LG webOS | `mse` | — | **done** |
| Apple TV | `avplayer` | — | **done** |
| Samsung Tizen 2017 | `mse` | — | **done**, measured 2026-11-27 |
| Hisense VIDAA | `mse` | nothing new — `./build.sh vidaa` prints a URL for the TV browser | an hour |
| JVC (Vestel) | `mse` | same browser target | an hour |
| iPhone | `mse` | same, over the LAN. Tests Managed Media Source on iOS 17+ | an hour |
| Android phone | `mse` | same, Chrome over the LAN | an hour |
| Fire TV | `mse` today | **done** for codecs/MSE/clear playback. DRM needs a packaged app or `exoplayer` | measured 2026-11-27 |
| Android TV | `mse` today | same | an hour now, more later |
| Fire TV Vega | `mse` in a WebView | **done** for codecs, MSE and clear playback. DRM needs the React Native port below | measured 2026-11-27 |
| Roku | — | BrightScript port. No MSE, no JavaScript, its own player | **a project** |

Six of those eleven need **no new code at all** — they are MSE browsers and
the harness already runs on them. That is the argument for having done the
contract work first.

### Tizen, done 2026-11-27

A UE40MU6100, Tizen 3.0, Chromium 47 behind a Safari user-agent string.
Report: [`reports/20261127-230134-tizen.json`](reports/20261127-230134-tizen.json).

It was not off and the certificate was not wrong. Two things cost the time,
both worth knowing before anyone repeats them.

**The set had moved.** `sdb connect 192.0.2.20` failed because the lease had
changed; a scan of the subnet for port 26101 found it on `.209` in a few
seconds. Scan for the port rather than trusting a remembered address.

**`tizen install` fails silently on a space in the package name.** The widget
was called "KissPlayer Probe", so the package was `KissPlayer Probe.wgt`. The
CLI transfers it, never starts the install, and prints only:

```
Transferred the package: .../KissPlayer Probe.wgt -> /home/owner/share/tmp/...
Installing the package...
--------------------
Platform log view
--------------------

Failed to install Tizen application.
```

An empty platform log. No certificate error, no DUID complaint, no [118].
Every signing profile on this machine failed identically, which is what sent
the investigation at the certificate. What settled it was Audibase installing
on the same television, same DUID, same `devportal` profile, differing only in
having a one-word name. Every app display name in this repo is now
`KissPlayer`, with no space.

**What it does.** DASH and HLS both present. H.264 to high 4K and HEVC main
and main10; **no VP9 and no AV1**, which is the real difference from the newer
browser targets. Widevine and PlayReady both produce a CDM — `cdmCreated:
true` for both, so unlike Vega this set genuinely decrypts, and the OTNet SSAI
title plays with Widevine, six subtitle languages and a clean jump across the
preroll boundary. `changeType` is absent, so a codec switch mid-SourceBuffer
is not available here. FairPlay is correctly refused, which is worth noting
next to the LG in this office, where asking with `cenc` init data wrongly
resolves it.

**The fifteen-second freeze, and what fixed it.** A viewer counted roughly
fifteen seconds of still picture between the end of the preroll and the start
of the content, reproducibly, while every number said the transition was fine:
the content period and its licence in place well before the boundary (sequence
31–36 against a boundary at 41), 60s buffered past it, the 104ms hole jumped
in ~750ms. The picture itself was not measurable —
`requestVideoFrameCallback` is Chrome 83 and later, and this is Chromium 47.

The answer was the SourceBuffer mode. In the default `'segments'` mode the
buffer honours the timestamps inside each segment, so an ad period whose media
is 104ms shorter than its declared duration leaves a **real hole**, and the
element stops dead in it. Gap jumping is then a workaround for a hole the
client asked for.

In `'sequence'` mode the buffer lays each append immediately after the last,
so consecutive periods are one continuous timeline and the hole never exists.
OTNet's own TV app runs Shaka with `sequenceMode: true`, and its comment says
why without hedging: multi-period DASH "needs this or the boundary becomes a
stall". Measured here after the change, on both televisions: **no gap jumps at
all**, no stalls, and the boundary crossed with nothing to recover from.

Two things it costs, both bounded and both recorded rather than hidden:

- **The presentation timeline runs short of the manifest** by the media that
  is missing — 104ms per ad break. Subtitle cues are absolute (see
  [subtitles](../contracts/subtitles/SKILL.md)) so they drift by the same
  amount, about 0.4s by the end of a four-break programme.
- **Audio and video diverge slowly**, because their durations differ per
  period: 147ms apart after the preroll, 179ms after the next. Roughly 30ms
  per period on this stitch.

Both follow from the server declaring ad periods 104ms longer than their
media. Sequence mode is the client-side mitigation; the fix is on the server,
and the measurement is written up for OTNet.

### The thirty-second freeze: found and fixed

**Cause: the client asked the CDM to key up twice for the same key.**

All seven periods of the OTNet stitch declare the **same** `default_KID` —
checked against the manifest, one distinct key id for the whole programme,
audio and video. But their `pssh` blobs are not byte-identical: 632 bytes in
the preroll against 649 in the content. `drm-min` identified init data by a
digest of its bytes, so it saw two different keys, opened a second
`MediaKeySession` and fetched a second licence for a key it already held.

On the LG that was merely wasteful. On the 2017 Samsung the decoder took
about half a minute to come back, and it came back without ever telling
JavaScript anything was wrong.

The fix is to identify init data by **the key ids it asks for**, parsed out of
the `pssh` (v1's explicit list, or Widevine v0's protobuf field 2), falling
back to the byte digest when no key id can be read so a stream that genuinely
rotates keys still gets a session per key.

**Measured, same television, same stream:**

| | before | after |
|---|---|---|
| Licence exchanges | 2 | **1** |
| Screen at the boundary | **frozen 30.95s** | nothing — no freeze event at all |
| Playhead | perfect throughout | perfect throughout |

The camera ran 150s and its only events are at 0.2s, 2.8s and 6.9s, all app
startup. `ad break ended (preroll)` lands at camera t≈84s with nothing near
it. The LG drops from two licence exchanges to one as well.

### How it was found, because the method was the hard part

Every instrument built on `currentTime` said the stream was perfect, and it
was: the clock, `readyState`, the buffer and the error state were all healthy
through a boundary where the picture was dead. Three wrong diagnoses came out
of trusting them —

- **a gap jump taking 750ms**, measured off `currentTime`, which is not what
  a viewer is watching;
- **decoded frames "not rising"**, which is what a decoder legitimately does
  when it has run ahead of the clock — 2370 frames is 79.0s at 30fps, the
  whole preroll, reached while the clock read 74.2;
- **"the content period loads late"**, read off a beacon log that is ordered
  by arrival, not by event. Beacons are image GETs. Sort by the sequence
  number they already carry.

What settled it was a camera pointed at the television and `ffmpeg
freezedetect` on a crop of the screen, calibrated first against a static menu
so the threshold was known to flag a freeze and known not to trip on sensor
noise. On an engine older than Chrome 83 there is no
`requestVideoFrameCallback`, so the picture is not observable from JavaScript
at all, and a camera is not a gimmick — it is the only instrument there is.

One caveat worth the reader's time: the first period's group start must not be
negative. `trueOffset` is `period.start` minus `presentationTimeOffset`, which
is `-0.066` on this stitch, and setting that as the group start put the first
frames before zero. The element never reached `canplay`; and because the
ahead-throttle only arms once playback has started, the loader then buffered
the entire programme until the audio SourceBuffer threw `QuotaExceededError`.
It is clamped to zero, and sequence mode is skipped entirely on any engine
that will not take `SourceBuffer.mode`.

## What to do next, in order of what it teaches

1. **An ExoPlayer probe** — unlocks Android TV, Google TV, Fire TV, Chromecast,
   Shield and the Android boxes in one go. The biggest single return on the
   list.
2. **Safari on macOS and iPadOS** — cheapest of all, no hardware to source,
   and both rows in `compatibility.md` §4 are still marked Theoretical.
3. **One of the long-tail browser OSes** — Vestel or Foxxum — to find out
   whether "they are all just MSE browsers" survives contact.
4. **A Vega React Native client**, once ExoPlayer has settled how a native
   stack is shaped. It is the only route to DRM and SSAI on Vega, and the
   loaders should port rather than be rewritten — see the Vega section above.
5. **An instrument for a frozen picture on an old engine.** The open Tizen
   report above is unresolved only because `requestVideoFrameCallback` does
   not exist before Chrome 83, so on a 2017 Samsung and a 2016 LG the one
   thing the viewer is complaining about cannot be measured. Without it, every
   "it froze" on those sets is argued from the clock, which is exactly the
   mistake that produced two wrong diagnoses on 2026-11-27.
