# Samsung TV (Tizen)

Target `tizen`. Stages the harness, packages a signed `.wgt`, installs it and
launches it. App id `KPr0bE9xZq.KissProbe`.

Most of what follows was learned the expensive way on **Audibase**
(`~/VybeCoding/Audibase/televisions.md`), on this same television. It is
repeated here rather than referenced because the next person to hit it will be
in this repo, not that one.

---

## The set is Chromium 47, whatever the user agent says

A Tizen 3.0 (2017) set reports:

```
Mozilla/5.0 (SMART-TV; LINUX; Tizen 3.0) AppleWebKit/538.1 (KHTML, like Gecko)
Version/3.0 TV Safari/538.1
```

That reads like a 2014 Safari and is not one. It is **Chromium-efl 47**. Trust
the Tizen version, not the shape of the string — the probe records the real
engine in its report for exactly this reason, because chasing WebKit quirks
that are not there costs an afternoon.

Chrome 49 is where `const`, `let`, destructuring and default parameters land.
So **anything ES6 dies at parse time**, before a line of it runs, with
`Uncaught SyntaxError: Unexpected token =` and a screen that stays on the set's
own background.

**The harness needs no transpile step.** It is hand-written ES5 —
`XMLHttpRequest`, `var`, callbacks, no `Promise` in its own code, no
`addEventListener` options object, no `fetch`. Verified mechanically, not
assumed. Audibase needs Babel because it ships a framework bundle; this does
not, and that is the main reason to keep the harness primitive.

Other things Chromium 47 lacks, from Audibase's list — all avoided here, worth
knowing if you extend the harness:

| Missing | Added in | Bites because |
|---|---|---|
| `Object.getOwnPropertyDescriptors` | Chrome 54 | It is what object-spread helpers are built from, so the first `{...a}` anywhere throws with nothing of yours on the stack |
| `URLSearchParams`, `URL.searchParams` | Chrome 49 | Any router reads it on navigation |
| `Proxy` | Chrome 49 | Reactive frameworks assume it |
| `createImageBitmap` | Chrome 50 | **Nothing fails.** Code probes for it in an async function; the probe never settles, and textures silently never load |
| `HTMLMediaElement.play()` returning a promise | Chrome 50 | It returns `undefined`, so `play().then(...)` throws out of the keypress that started playback |

That last one matters for a *player*: `video.play()` here returns nothing.
KissPlayer's `play()` is specified to return the element's own promise
([api.md](../../docs/architecture/api.md) §3), so on this set it must return a
resolved promise of its own instead. That is a real design consequence, found
by reading someone else's scar tissue rather than by shipping.

## Install once

1. **Tizen Studio** with the TV extension. `tizen` and `sdb` must be
   reachable; `sdb` ships inside Tizen Studio and is usually not on `PATH`, so
   the build falls back to two known locations.
2. **A `devportal` security profile** holding an `author.p12`. Anything else
   reaches 22% and stops with `install failed[118]` and no other explanation.

```bash
export KISS_TIZEN_AUTHOR_PW='…'     # unset, the CLI prompts
export KISS_TIZEN_HOST=192.168.8.207
```

Neither is committed. The address is a house address and the password is a
password.

## Pair the TV once

1. On the TV: Apps, then `1 2 3 4 5` on the remote. Developer mode on.
2. Enter **this machine's** IP in the box it shows.
3. **Power cycle the set.** A soft restart does not take, and this is the usual
   reason pairing appears not to have worked.

```bash
sdb connect 192.168.8.207:26101
sdb devices        # expect the model, e.g. UE40MU6100
```

`sdb` forgets the television every time it sleeps, which is what
`KISS_TIZEN_HOST` is for.

## Run it

```bash
# First terminal — so the set has somewhere to talk.
./build.sh collect

# Second terminal.
KISS_BEACON=http://192.168.8.126:8099/ ./build.sh tizen run
```

Build only, or pick a set when more than one is connected:

```bash
./build.sh tizen
./build.sh tizen run --target=UE40MU6100
```

## There is no console. Use the beacon.

This is the single most important thing on this page.

A retail set has **no inspector**. `sdb shell` answers `closed`, so there is no
dlog. `sdb shell 0 debug <app id>` returns nothing. The only output is the
screen, read across a room.

So the harness reports to the network instead. `index.html` carries an inline
ES5 fault script — first in the body, so it survives a parse error in
everything after it — which sends its boot line, any error with its stack, and
every status line the app produces, **as image requests**. An image needs no
CORS and reads no response, so it works from a `file://` widget on a 2016
engine where an `XMLHttpRequest` POST does not.

`./build.sh collect` is the listener. It prints each line live, colour-coded,
and reassembles the probe report when you press **Send to collector** — which
tries an XHR POST first and falls back to beacon chunks when that is blocked.

The workflow, which is the one that works:

> Build with the beacon. Read what it says. Fix that. Repeat.

Audibase found every one of its Chromium 47 faults this way, four rounds in
about an hour. Reasoning about it took considerably longer.

## Packaging, and the two silent failures

- **The package id is exactly ten characters.** `KPr0bE9xZq`. Eleven fails with
  `install failed[118]` and nothing else. The application id is that package
  id, a dot, and a name.
- **Both the access list and the CSP must be open.** A widget runs from a file,
  so every request it makes is cross origin and is checked against *both*
  Tizen's `<access>` whitelist and the engine's content security policy.
  Naming hosts and leaving the policy unset is the combination that shows a
  loading screen and never moves:

  ```xml
  <access origin="*" subdomains="true"/>
  <tizen:content-security-policy>*</tizen:content-security-policy>
  ```

  The probe fetches from public CDNs that change, so narrowing either would
  mean editing the app to add a test stream.
- **`required_version="3.0"`.** A television older than this refuses the
  package outright rather than installing something it cannot run.
- **Do not load `$WEBAPIS/webapis/webapis.js`.** That path is meant to be
  resolved by the set and a 2017 Samsung does not: the script 404s. The
  harness does not reference it.
- **The icon is 512×423**, which is the shape Samsung draws an app icon in. A
  square icon gets letterboxed into it.
- **CORS was never the problem.** A packaged Tizen app sends **no `Origin`
  header at all**, so there is nothing for a bucket policy to match. If a
  stream fails here it is TLS, the CSP, or the stream — not CORS. Worth knowing
  because it looked like the answer twice on Audibase and was not, both times.

## What to look for in the results

Tizen ≤ 5 is where this project's riskiest assumptions live
([compatibility.md §5](../../docs/architecture/compatibility.md)). In order of
how much they would change the design:

1. **Buffer capacity** (Conformance). Desktop holds 600s+ of the 200 kbps
   fixture and stops at the test ceiling. A `QuotaExceededError` here gives the
   real number, and that number is what `buffer.targetSeconds` and the
   `lowMemoryTv` preset should be built from instead of a guess.
2. **`changeType` actually callable** (Capabilities, tier 3). Expected to be
   present and to throw. If so: `recovery.onCodecSwitch: "reload-buffer"`, plus
   a quirk entry naming this model and firmware.
3. **`dash-vod-multiperiod-ads`** (Streams). Three periods, the middle one an
   xlink ad period. Desktop gives buffered ranges near 0s, 250s and 560s. Fewer
   ranges means the period transition or the xlink resolution failed, and the
   beacon log says which.
4. **`appendBuffer` while updating** — whether the platform enforces MSE
   serialisation or tolerates overlap. Either answer is fine; knowing is not.

## When it fails

- **Nothing installs, no meaningful error.** The security profile: missing
  `devportal`, or an expired author certificate. Samsung author certs are time
  limited.
- **`install failed[118]`.** Package id length, or the signing profile. Those
  are the only two.
- **`sdb` cannot see the TV.** Reconnect. If that fails, developer mode has
  switched itself off — this happens after some firmware updates. Redo
  `1 2 3 4 5` and power cycle.
- **Blank screen, nothing anywhere.** Build with the beacon. That is what it is
  for, and guessing instead is the expensive path.
- **Loading screen forever.** The CSP. See above.
- **Harness loads, every stream fails.** TLS, most likely: old sets carry stale
  root certificates and some CDNs now serve chains they reject. Try several
  streams from the catalogue to tell a device problem from a CDN one.
