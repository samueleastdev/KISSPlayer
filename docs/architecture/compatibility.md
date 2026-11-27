# Device Compatibility Strategy

The brief's hardest constraint, and the one most likely to invalidate design
assumptions late. Core rule:

> **Never trust an API's presence as evidence that it works.**

Smart TVs routinely expose `MediaSource.isTypeSupported` returning `true` for
codecs the hardware cannot decode, `changeType` methods that throw when called,
and `requestMediaKeySystemAccess` that resolves for key systems with no working
CDM. Feature *detection* is necessary and insufficient.

---

## 1. Three-tier probing

| Tier | Method | Cost | Trusted? |
|---|---|---|---|
| **1. Presence** | `'MediaSource' in window` | free | Yes — absence is reliable; presence is not |
| **2. Assertion** | `MediaSource.isTypeSupported(mime)`, `navigator.mediaCapabilities.decodingInfo()` | ~1 ms | Only when cross-checked against tier 3 |
| **3. Behaviour** | Actually construct a `MediaSource`, add a SourceBuffer, call the method | ~10–50 ms, once per page | Yes |

Tier 3 runs **once per page load**, before the first `load()`, and the result
is cached in memory for the page's lifetime. It is ~30 ms at startup, paid
once, and it is the only tier that catches a method which exists and throws.

```ts
interface Capabilities {
  mse: boolean
  managedMediaSource: boolean
  changeType: boolean            // tier 3: constructed and called
  sourceBufferRemove: boolean
  setLiveSeekableRange: boolean
  eme: boolean
  keySystems: Record<string, { supported: boolean; robustness: string[]
                               persistentState: boolean; hdcp: string | null }>
  nativeHls: boolean
  streamingResponses: boolean    // ReadableStream on a fetch body — gates low latency
  abortController: boolean
  mediaCapabilities: boolean
  codecs: Record<string, CodecSupport>
  hdr: { hdr10: boolean; hlg: boolean; dolbyVision: boolean }
  platform: { name: string; version: string | null; model: string | null }
  quirksApplied: string[]
  memoryBudgetMb: number | null  // deviceMemory where exposed, else inferred
}

interface CodecSupport {
  asserted: boolean              // what the device claims
  verified: boolean | null       // tier 3 result; null = not probed
  hardware: boolean | null       // from MediaCapabilities, where available
  excludedBy: string | null      // quirk id or config key that overrode it
}
```

Keeping `asserted` and `verified` as separate fields is deliberate: when they
disagree, that is a device bug worth reporting from the field, and collapsing
them to one boolean destroys the evidence.

## 2. When probing is still wrong

Three layered fallbacks, in order of preference:

1. **Quirks table** — a known device gets a known correction
   ([README §7](README.md#7-quirks-policy)). Carries device, firmware and date.
2. **`compatibility.codecDenylist`** — the integrator's escape hatch, usable
   without a player release. This matters: a broadcaster discovering a broken
   model on a Friday needs a config change, not a dependency bump.
3. **Runtime exclusion** — a representation that produces `MEDIA_DECODE_ERROR`
   or breaches `abr.droppedFrameThreshold` is excluded for the session and ABR
   never offers it again. This is the backstop for devices nobody has tested,
   and it means an unknown-bad device degrades to a lower quality rather than
   failing.

## 3. Build targets

| Build | Syntax | Polyfills | Target |
|---|---|---|---|
| `modern` (ESM) | ES2020 | none | Browsers with native ESM; Tizen ≥ 6, webOS ≥ 6 |
| `legacy` (ESM + UMD) | ES5 | `Promise` only | Tizen 2.4–5, webOS 3–5, old Chromium |
| `legacy-iife` | ES5 | `Promise` only | Script-tag embedding, HbbTV |

Polyfill policy — only what the player cannot work without:

| API | Policy |
|---|---|
| `Promise` | Polyfilled in legacy builds. The player is promise-shaped; unavoidable |
| `fetch` | **Not** polyfilled. `net/client.ts` has a real XHR path, which is smaller than a `fetch` polyfill and better tested on these devices |
| `AbortController` | **Not** polyfilled. XHR has `abort()`; the client abstracts over both |
| `Map` / `Set` | **Not** polyfilled. Used only where an object or array is equivalent |
| `async/await` | **Not downlevelled in hot paths.** The TypeScript state-machine helper allocates per call; the scheduler and append queue are written with explicit promise chains instead |

That last row is the one with teeth: it constrains how the hot paths are
*written*, and it is checked by a bundle-inspection test asserting no
`__awaiter` in `core/`, `stream/` or `media/`.

## 3a. How a row gets verified

The mechanism exists: `platforms/` holds a device probe that implements the
three tiers above and reports what each device actually does. See
[`platforms/README.md`](../../platforms/README.md) and
[`platforms/docs/README.md`](../../platforms/docs/README.md).

```bash
./build.sh tizen run      # Samsung
./build.sh lg run         # LG
./build.sh androidtv run  # Android TV / Fire TV
./build.sh vidaa          # Hisense, via the TV browser
```

**A row below may only be marked Verified when there is a dated report in
`platforms/reports/` for that device.** Nothing else counts.

The probe's desktop control result (macOS, Chrome 158, 2026-11-27) is recorded
in [`platforms/docs/web.md`](../../platforms/docs/web.md). Every TV finding is
"different from desktop", so that column has to exist first. Note this control
says nothing about the matrix below — it verifies what the *device* does, not
what the player does, and the player does not exist yet.

## 4. Compatibility matrix

**Verified** means a human ran the conformance suite on that physical device
and recorded the result. **Theoretical** means the capability probe says it
should work and nobody has confirmed it. The distinction is absolute: a device
is never promoted to Verified without a dated test record.

Pre-implementation, every row is Theoretical. This table is the honest state as
of this proposal, and the Phase 1 exit criteria require the first four rows to
become Verified.

| Platform | Versions | Status | Notes / known risks |
|---|---|---|---|
| Chrome / Edge | ≥ 90 | Theoretical | Reference platform; CI target |
| Firefox | ≥ 90 | Theoretical | MSE behaves differently around `remove()` timing |
| Safari | ≥ 15 | Theoretical | MMS on 17+; FairPlay via modern EME |
| Safari (iOS) | ≥ 15 | Theoretical | MSE absent on iPhone < 17 → native HLS path |
| Samsung Tizen | 6.0+ (2021+) | Theoretical | Expected to behave close to modern Chromium |
| Samsung Tizen | 4.0–5.5 (2018–20) | Theoretical | `changeType` unreliable; buffer caps suspected |
| Samsung Tizen | 2.4–3.0 (2016–17) | Theoretical | ES5 only; no `Promise`; lowest-confidence tier |
| LG webOS | 6.0+ (2021+) | Theoretical | Chromium 79+ |
| LG webOS | 4.0–5.0 (2018–20) | Theoretical | Chromium 53/68 |
| LG webOS | 3.0 (2016) | Theoretical | Chromium 38. ES5, no `Promise` |
| Hisense VIDAA | U4+ | Theoretical | Least documented of the TV platforms |
| Android TV / Google TV | ≥ 9 | Theoretical | Chromium-based; widely varying hardware |
| Fire TV | ≥ 6 | Theoretical | Older Chromium than the Android version suggests |
| HbbTV | 2.0.1+ | Theoretical | IIFE build; player only, no broadcast APIs |

Device testing is **not** deferred to Phase 5. Phase 1 requires one legacy
Tizen and one legacy webOS device in the loop, because that is where a design
assumption would break, and the cost of discovering it in Phase 5 is a rewrite.

## 5. Platform behaviours anticipated

Flagged as hypotheses to verify, not as facts. Each becomes a quirk entry with
evidence, or is deleted. The probe in `platforms/` settles the first four
directly — `changeType` callability and buffer capacity in its Capabilities and
Conformance panels, `remove()` timing in Conformance, concurrency by
observation:

| Platform | Expected behaviour | Design accommodation |
|---|---|---|
| **Tizen 3.0** | **Chromium 47 behind a `Safari/538.1` user agent.** No `const`/`let`/destructuring/default params (Chrome 49), no `Object.getOwnPropertyDescriptors` (54), no `URLSearchParams` (49), no `Proxy` (49), no `createImageBitmap` (50), and `video.play()` returns `undefined` rather than a promise (50) | Confirmed, not expected — observed on a 2017 Samsung and documented in [`platforms/docs/tizen.md`](../../platforms/docs/tizen.md). Drives the ES5 legacy build, and the `play()` exception in [api.md](api.md) §3. Trust the Tizen version, never the UA shape |
| Tizen ≤ 5 | `changeType` present but unreliable | `recovery.onCodecSwitch: 'reload-buffer'` |
| Tizen ≤ 5 | Total SourceBuffer capacity well below desktop | `lowMemoryTv` preset; quota recovery ladder |
| **webOS 4** | **`SourceBuffer.changeType` is absent entirely** — not present-and-throwing, simply not implemented. Observed 2026-11-27 on an LG reporting `Chrome/53.0.2785.34`, via the device probe | Confirmed, not expected. Seamless codec switching is impossible on this set, so `recovery.onCodecSwitch` must default to `reload-buffer` wherever `capabilities.changeType` is false. Not a quirk — tier 1 detection is correct and sufficient |
| webOS ≤ 5 | `remove()` resolves before memory is actually released | Eviction waits for `updateend` plus a verified `buffered` read |
| webOS 3 | No `Promise`, Chromium 38 | Legacy build, `Promise` polyfill |
| All legacy TV | Few concurrent sockets; parallel requests reduce throughput | `network.maxConcurrent: 1` |
| All legacy TV | App suspend/resume without unload | `MEDIA_SOURCE_CLOSED` recovery, rung 5 |
| iOS Safari < 17 | No MSE on iPhone | `nativeHlsPreference: 'fallback'` |
| Fire TV | HEVC asserted but sometimes undecodable | Tier 3 probe plus dropped-frame exclusion |

## 6. Native playback fallback

Where MSE is absent but the platform plays the format natively, the player sets
`video.src` directly and degrades honestly:

- `getVideoQualities()` returns `[]` — the platform is adapting, and reporting
  a quality we do not control would be a lie.
- `abrdecision` never fires.
- Tracks come from `video.audioTracks` / `video.textTracks` where exposed.
- `getStats()` reports `mode: 'native'`, so telemetry can separate these
  sessions rather than treating absent metrics as zeroes.

This keeps one API across both paths without pretending the capabilities are
equivalent.
