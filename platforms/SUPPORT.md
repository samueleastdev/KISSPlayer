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
| `mse` | nearly every smart TV, operator box, console and browser on this list | [`harness/`](harness/) — ES5, no dependencies, runs on Chrome 38 |
| `avplayer` | Apple TV, iPhone, iPad, Safari on macOS | [`appletv/`](appletv/) — Swift |
| `exoplayer` | Android TV, Google TV, Fire TV, Android phones | not written yet |

The long tail — Vestel, Foxxum, NetRange, Zeasn, Vewd, Titan — are all browsers
with MSE. They differ in *which* MSE bugs they have, which is exactly what the
harness is for, not in needing new code.

**Two genuine ports**, not builds:

- **Roku** is BrightScript with its own player. No MSE, no JavaScript. A port.
- **Apple tvOS** has no WebView at all — verified against the installed SDK,
  there is no `WebKit.framework` in `AppleTVOS27.0.sdk`. AVPlayer or nothing.

---

## Television operating systems

```
[x] LG webOS                  2016 onward   Widevine, PlayReady
[ ] Samsung Tizen             2016 onward   Widevine, PlayReady *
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
[ ] Android TV and Google TV
[ ] Amazon Fire TV            Fire OS
[ ] Amazon Fire TV Vega       the new one, not the old one
[x] Apple tvOS                no WebView, so AVPlayer or nothing
```

`*` PlayReady stops at the 2027 Samsung sets.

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
[ ] Fire TV Stick, Fire TV Cube
[ ] Chromecast with Google TV
[ ] Nvidia Shield
[x] Apple TV HD and 4K        AppleTV14,1 measured
[ ] Onn, Xiaomi, Nokia Android boxes
```

## Consoles

```
[ ] PlayStation 4 and 5
[ ] Xbox One, Series S, Series X
```

## Browsers

```
[ ] Chrome, Edge, Firefox     Windows, macOS, Linux, ChromeOS
[ ] Safari on macOS           HLS and FairPlay
```

## Pockets

```
[ ] iOS and iPadOS Safari
[ ] Android Chrome and Android WebView
[ ] Capacitor and React Native shells
```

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

## The hardware in this office

What is actually to hand, and what each one needs. Ordered by return, not by
how interesting it is.

| Device | Stack | Needs | Effort |
|---|---|---|---|
| LG webOS | `mse` | — | **done** |
| Apple TV | `avplayer` | — | **done** |
| Samsung Tizen 2016 | `mse` | nothing new — `./build.sh tizen run` already exists | an afternoon, mostly pairing |
| Hisense VIDAA | `mse` | nothing new — `./build.sh vidaa` prints a URL for the TV browser | an hour |
| JVC (Vestel) | `mse` | same browser target | an hour |
| iPhone | `mse` | same, over the LAN. Tests Managed Media Source on iOS 17+ | an hour |
| Android phone | `mse` | same, Chrome over the LAN | an hour |
| Fire TV | `mse` today | browser target via adb. `exoplayer` later | an hour now, more later |
| Android TV | `mse` today | same | an hour now, more later |
| Fire TV Vega | — | unknown. Amazon's new stack is not Fire OS and not a browser | **investigate first** |
| Roku | — | BrightScript port. No MSE, no JavaScript, its own player | **a project** |

Six of those eleven need **no new code at all** — they are MSE browsers and
the harness already runs on them. That is the argument for having done the
contract work first.

### Tizen, attempted 2026-11-27

`sdb connect 192.168.8.170:26101` → `failed to connect to remote target`. The
set is off, or on a new DHCP lease. Not chased further: it needs the
television physically, because Developer Mode has to be on and this machine's
address has to be in its dialog, and that lapses every ~50 hours. The tooling
is installed and the target works; this is a five-minute job in front of the TV.

## What to do next, in order of what it teaches

1. **Samsung Tizen** — the other half of the TV duopoly, already has a
   `build.sh` target, and `compatibility.md` §5 carries three unverified Tizen
   hypotheses waiting on it.
2. **An ExoPlayer probe** — unlocks Android TV, Google TV, Fire TV, Chromecast,
   Shield and the Android boxes in one go. The biggest single return on the
   list.
3. **Safari on macOS and iPadOS** — cheapest of all, no hardware to source,
   and both rows in `compatibility.md` §4 are still marked Theoretical.
4. **One of the long-tail browser OSes** — Vestel or Foxxum — to find out
   whether "they are all just MSE browsers" survives contact.
