# Configuration Reference

Design rules, applied to every option below before it was admitted:

1. **Basic playback requires no configuration.** `new Player(video, { parsers: [dash] })` works.
2. **Units are in the name.** `targetSeconds`, `maxBitrateBps`, `timeoutMs`. Never a bare `target`.
3. **No option exposes an internal.** If an option only makes sense once you have read the source, it is not an option.
4. **No two options can conflict.** Where they could, one is derived instead.
5. **Every option earns its place.** The justification is in the Purpose column. An option with no stated purpose is deleted.

`Scope` column: **load** = read at `load()`, changing it mid-session emits
`config-deferred`; **live** = applies immediately via `configure()`.

---

## `playback`

| Option | Type | Default | Units | Scope | Purpose |
|---|---|---|---|---|---|
| `autoplay` | `boolean` | `false` | — | live | Call `play()` once loaded. Off by default because browser policy makes it unreliable and silent failure is worse than an explicit call |
| `startTimeSeconds` | `number \| null` | `null` | s | load | Start position. Negative counts back from the live edge. `null` = start of stream, or the live edge for live |
| `playbackRate` | `number` | `1` | × | live | Initial rate. Live catch-up adjusts this transiently when `live.catchUp` is on |
| `preferredAudioLanguage` | `string \| null` | `null` | BCP-47 | load | Audio track preference. Falls back to the manifest's default role |
| `preferredTextLanguage` | `string \| null` | `null` | BCP-47 | load | Text track preference |
| `preferForcedSubtitles` | `boolean` | `true` | — | load | Enable forced subtitles when the audio language differs from the preferred text language |

## `buffer`

| Option | Type | Default | Units | Scope | Purpose | Performance |
|---|---|---|---|---|---|---|
| `targetSeconds` | `number` | `20` | s | live | Buffer ahead target. The scheduler idles above it | Each extra second is memory; ~1–3 MB/s at 1080p |
| `behindSeconds` | `number` | `10` | s | live | Retained behind the playhead; the rest is evicted | Primary memory lever on constrained devices |
| `startupSeconds` | `number` | `2` | s | load | Buffered before `load()` resolves | Directly sets time-to-first-frame |
| `rebufferSeconds` | `number` | `4` | s | live | Buffered before leaving `BUFFERING`. Must exceed `startupSeconds` to avoid oscillation | Too low causes repeated short stalls |
| `maxQueuedAppends` | `number` | `3` | count | live | Bound on the append queue. Back-pressure, so a slow device cannot accumulate `ArrayBuffer`s | Hard memory bound. Do not raise on TVs |
| `evictionSafetyMs` | `number` | `500` | ms | live | Margin kept before the playhead when evicting, for decoder read-ahead | Too low risks a decoder underrun on seek |
| `gapJumpThresholdSeconds` | `number` | `0.5` | s | live | Gaps smaller than this are jumped rather than stalled on | Essential on streams with imprecise segment boundaries |

`targetSeconds` has **no** matching `maxSeconds`: the maximum is the target.
Having both invites the conflicting pair `target > max`.

## `abr`

| Option | Type | Default | Units | Scope | Purpose |
|---|---|---|---|---|---|
| `enabled` | `boolean` | `true` | — | live | Automatic quality selection |
| `startupBitrateBps` | `number` | `1_200_000` | bps | load | First-segment estimate, before any throughput sample exists |
| `minBitrateBps` | `number` | `0` | bps | live | Floor. Representations below are excluded |
| `maxBitrateBps` | `number` | `Infinity` | bps | live | Ceiling. For data-capped or contractual limits |
| `maxWidth` / `maxHeight` | `number` | `Infinity` | px | live | Resolution cap, independent of bitrate |
| `safetyFactor` | `number` | `0.9` | ratio | live | Fraction of estimated bandwidth considered usable when upswitching |
| `upswitchBufferSeconds` | `number` | `12` | s | live | Minimum buffer before any upswitch. Conservative by design |
| `downswitchBufferSeconds` | `number` | `6` | s | live | Buffer below which downswitching is considered |
| `emergencyBufferSeconds` | `number` | `2` | s | live | Buffer below which it drops straight to the lowest representation, skipping gradual steps |
| `switchIntervalMs` | `number` | `3000` | ms | live | Hysteresis: minimum time between switches. The main anti-oscillation control |
| `fastEwmaHalfLifeSeconds` | `number` | `3` | s | live | Fast estimator half-life. Reacts to congestion |
| `slowEwmaHalfLifeSeconds` | `number` | `12` | s | live | Slow estimator half-life. Resists transient spikes |
| `viewportAware` | `boolean` | `false` | — | live | Cap quality to the element's rendered size. Off by default: wrong for a player about to go fullscreen |
| `droppedFrameThreshold` | `number` | `0.1` | ratio | live | Dropped-frame ratio over a 5 s window that forces a downswitch, for devices that accept a stream they cannot decode |
| `strategy` | `AbrStrategy \| null` | `null` | — | load | Custom strategy. One function; see §Custom ABR |

The estimator uses **both** EWMAs. This section used to say it takes the
minimum when upswitching and the **maximum** when downswitching, calling that
"pessimistic in both directions". It is not: taking the maximum on the way
down makes a player *less* willing to drop, which is optimistic, and it is the
wrong half of the asymmetry to be optimistic about.

> **Corrected 2026-12-28, and the built behaviour is the correction.**
> [`contracts/abr`](../../contracts/abr/SKILL.md) takes the **lower of the two,
> always**. On a collapse the fast estimate is lower and governs; on a windfall
> the slow one is lower and governs — so the caution is structural rather than
> a rule anyone has to remember, and there is no "which estimate for which
> direction" left to get lost.

### What of this section is built

The ES5 implementation in [`src/web/abr.js`](../../src/web/abr.js) and
[`abr-hybrid.js`](../../src/web/abr-hybrid.js) is the reference for the `mse`
stack. It is **not** configured through this options object — the proposal's
config layer does not exist — so the mapping is:

| This option | Built as |
|---|---|
| `strategy` | `KissAbr.register()` / `use()` / `pick()`, a registry of named one-function strategies |
| `startupBitrateBps` | **learned per device** (`startupBps` in the profile), not a constant |
| `minBitrateBps` / `maxBitrateBps` | the `bitrateRange` restriction |
| `maxWidth` / `maxHeight` | the `resolution` restriction |
| `safetyFactor` | `UP_HEADROOM`, 0.80 rather than 0.90 |
| `upswitchBufferSeconds` | `UP_BUFFER_FRACTION` — **half the buffer target**, not a constant, because the target itself is learned |
| `emergencyBufferSeconds` | `EMERGENCY_SECONDS` in the hybrid strategy |
| `switchIntervalMs` | `SWITCH_INTERVAL`, 3s, **upward only** |
| `fastEwmaHalfLifeSeconds` / `slowEwmaHalfLifeSeconds` | 2s / **30s** — the slow one is longer than proposed, and `./build.sh abr` says why |
| `droppedFrameThreshold` | the hybrid's decoder rule, plus a **remembered** ceiling in the device profile |
| `enabled` | — not built; there is no manual pin yet |
| `viewportAware` | — not built |
| `downswitchBufferSeconds` | — not built as a separate number: down ignores the buffer entirely |

Two things the implementation added that this section did not describe: a
**memory-cliff restriction** (a byte ceiling learned from `QuotaExceededError`,
applied as a bitrate ceiling) and a **reason on every decision**. The second
one turned out to matter more than any constant in the table.
[`docs/abr.md`](../abr.md) is the long-form version.

## `network`

| Option | Type | Default | Units | Scope | Purpose |
|---|---|---|---|---|---|
| `maxConcurrent` | `number` | `3` | count | live | In-flight request budget. `1` on legacy TVs, where parallel requests hurt |
| `manifestTimeoutMs` | `number` | `10_000` | ms | live | Manifest request timeout |
| `segmentTimeoutMs` | `number` | `20_000` | ms | live | Segment request timeout. Higher: segments are larger |
| `licenceTimeoutMs` | `number` | `10_000` | ms | live | DRM licence timeout |
| `manifestRetries` | `number` | `3` | count | live | Manifest attempts. Manifest loss is fatal sooner than segment loss |
| `segmentRetries` | `number` | `4` | count | live | Segment attempts |
| `licenceRetries` | `number` | `2` | count | live | Licence attempts. Low: usually an auth problem, and retrying auth failures is pointless |
| `retryBaseMs` | `number` | `500` | ms | live | Backoff base; delay is `base × 2^attempt × jitter` |
| `retryMaxMs` | `number` | `8_000` | ms | live | Backoff ceiling |
| `retryJitter` | `number` | `0.3` | ratio | live | Randomisation, ±30%. Prevents a thundering herd after a CDN blip |
| `fallbackBaseUrls` | `string[]` | `[]` | — | live | CDN failover, tried in order after retries on the primary |
| `contentSteering` | `boolean` | `true` | — | load | Honour DASH/HLS content-steering directives when present |
| `requestFilter` | `(req) => req \| Promise<req>` | `null` | — | live | Mutate outgoing requests: auth, signing, URL rewriting |
| `responseFilter` | `(res) => res \| Promise<res>` | `null` | — | live | Mutate responses: decryption, repackaging |
| `withCredentials` | `boolean` | `false` | — | live | Send cookies cross-origin |
| `preferXhr` | `boolean` | `false` | — | load | Force XHR over fetch. Escape hatch for devices with a broken `fetch` |

HTTP 4xx other than 408 and 429 is **never retried** — a 404 segment will not
appear on attempt four, and retrying it only delays the recovery that could
work.

## `drm`

| Option | Type | Default | Units | Scope | Purpose |
|---|---|---|---|---|---|
| `systems` | `DrmSystem[]` | `[]` | — | load | Registered adapters. Empty = clear content only |
| `servers` | `Record<string, string>` | `{}` | — | load | Licence URL per key-system id |
| `headers` | `Record<string, string>` | `{}` | — | load | Licence request headers. Never logged |
| `certificates` | `Record<string, Uint8Array>` | `{}` | — | load | Server certificates. Required by FairPlay, optional for Widevine |
| `preferredSystems` | `string[]` | `['com.apple.fps', 'com.widevine.alpha', 'com.microsoft.playready']` | — | load | Preference order for multi-DRM manifests. FairPlay first because where it exists it is usually the only hardware-backed option |
| `robustness` | `Record<string, { audio, video }>` | per-system defaults | — | load | EME robustness levels. Wrong values are a common cause of HD content refusing to play |
| `persistentState` | `boolean` | `false` | — | load | Request persistent state. Needed for persistent licences |
| `licenceRequestFilter` | `(req) => req` | `null` | — | live | Wrap the challenge for proprietary licence proxies |
| `licenceResponseFilter` | `(res) => res` | `null` | — | live | Unwrap a proprietary licence response |
| `keyRotation` | `boolean` | `true` | — | load | Handle mid-stream key changes |

## `live`

| Option | Type | Default | Units | Scope | Purpose |
|---|---|---|---|---|---|
| `targetLatencySeconds` | `number \| null` | `null` | s | live | Desired latency. `null` = the manifest's suggested value, else `buffer.targetSeconds` |
| `lowLatency` | `boolean` | `false` | — | load | Enable LL-HLS / LL-DASH. Silently ignored where the device lacks streaming responses — capability, not error |
| `catchUp` | `boolean` | `true` | — | live | Nudge playback rate to hold the latency target |
| `catchUpRateMax` | `number` | `1.08` | × | live | Maximum rate during catch-up. Above ~1.1 is audible |
| `catchUpToleranceSeconds` | `number` | `1` | s | live | Deadband around the target, to avoid constant rate changes |
| `manifestRefreshMinMs` | `number` | `2_000` | ms | live | Floor on refresh interval, whatever the manifest requests. Protects the CDN and the device |
| `edgeSafetyFactor` | `number` | `0.5` | segments | live | How far back from the computed edge to start, as a fraction of segment duration. Guards against a not-yet-published segment |
| `clockSync` | `boolean` | `true` | — | load | Use DASH `UTCTiming` / HLS program date time for edge calculation. Falls back to the `Date` header, then local time |
| `maxClockDriftSeconds` | `number` | `30` | s | live | Drift beyond which the local clock is distrusted and the stream's own timing is used |

## `recovery`

Every strategy is **bounded**. There is no unlimited retry anywhere.

| Option | Type | Default | Units | Scope | Purpose |
|---|---|---|---|---|---|
| `enabled` | `boolean` | `true` | — | live | Master switch. Off = every error is fatal, useful in tests |
| `maxAttempts` | `number` | `5` | count | live | Total recovery attempts per session before escalating to fatal |
| `attemptWindowMs` | `number` | `60_000` | ms | live | Sliding window for the budget, so an 8-hour session is not condemned by two early failures |
| `onStall` | `'jump' \| 'nudge' \| 'reload-buffer'` | `'jump'` | — | live | Stall response, escalating in that order |
| `onQuotaExceeded` | `'evict' \| 'reduce-target'` | `'evict'` | — | live | `QuotaExceededError` response |
| `onCodecSwitch` | `'changetype' \| 'reload-buffer' \| 'reload-pipeline'` | auto | — | live | Codec transition strategy. Defaults from capability probing; quirks may override |
| `onMediaSourceClosed` | `'reload' \| 'fail'` | `'reload'` | — | live | Unexpected `MediaSource` closure: rebuild the pipeline at the current position |
| `onDecoderError` | `'downswitch' \| 'fail'` | `'downswitch'` | — | live | Decode failure. Downswitching often works, since the failure is usually a profile the device cannot handle |
| `liveWindowExpiry` | `'seek-to-edge' \| 'fail'` | `'seek-to-edge'` | — | live | Playhead has fallen out of the DVR window |

## `compatibility`

| Option | Type | Default | Scope | Purpose |
|---|---|---|---|---|
| `quirks` | `boolean` | `true` | load | Apply the device quirks table. Off for debugging whether a quirk is the cause |
| `forceQuirks` | `string[]` | `[]` | load | Force quirks by id. For testing a TV workaround on a desktop |
| `preferManagedMediaSource` | `boolean` | `true` | load | Use `ManagedMediaSource` where available; it lets the platform manage memory, which matters most on the constrained devices |
| `codecAllowlist` / `codecDenylist` | `string[]` | `[]` | load | Override codec probing for devices that misreport support — the single most common TV problem |
| `nativeHlsPreference` | `'never' \| 'fallback' \| 'always'` | `'fallback'` | load | When to hand HLS to the platform. `'fallback'` = only without MSE (older iOS Safari) |

## `diagnostics`

| Option | Type | Default | Scope | Purpose | Performance |
|---|---|---|---|---|---|
| `logLevel` | `'none' \| 'error' \| 'warn' \| 'info' \| 'debug'` | `'warn'` | live | Console verbosity. `debug` includes per-segment detail | `debug` is unusable on a TV console. Deliberately not the default |
| `logComponents` | `string[] \| null` | `null` | live | Restrict logging to named components, e.g. `['abr', 'scheduler']` | The way to get detail without drowning |
| `statsIntervalMs` | `number` | `1000` | live | Stats sampling period. `0` disables | Each sample reads `buffered`, which is not free on some TVs |
| `events` | `boolean` | `true` | live | Emit diagnostic events. Off removes all emission overhead | |

Default `warn`, not `info`, because the prototype at `info` emitted ~15 lines
per second in steady state — which defeats the purpose of logging on a device
whose console you can barely read.

---

## Presets

Presets are configuration values over the same schema. There is no second
engine, and no option exists only inside a preset.

```ts
import { legacyTv, lowMemoryTv, modernTv, desktop, mobile, lowLatencyLive }
  from 'kissplayer/presets'

new Player(video, { ...legacyTv, parsers: [dash] })
```

| Preset | Key deltas | For |
|---|---|---|
| `default` | as tabulated above | Unknown environment |
| `legacyTv` | `buffer.target 12`, `behind 6`, `maxQueuedAppends 2`, `network.maxConcurrent 1`, `abr.switchInterval 5000`, `preferXhr true`, `live.lowLatency false` | Tizen ≤ 4, webOS ≤ 4, 2016–2020 models |
| `lowMemoryTv` | `legacyTv` plus `buffer.target 8`, `behind 4`, `abr.maxHeight 1080` | Entry-level TVs, ~200 MB budget |
| `modernTv` | `buffer.target 24`, `maxConcurrent 2`, `preferManagedMediaSource true` | Tizen ≥ 6, webOS ≥ 6, Android TV |
| `desktop` | `buffer.target 30`, `maxConcurrent 6`, `viewportAware true` | Desktop browsers |
| `mobile` | `buffer.target 16`, `maxConcurrent 3`, `viewportAware true`, `abr.maxHeight 1080` | Phones; battery and data conscious |
| `lowLatencyLive` | `live.lowLatency true`, `targetLatency 3`, `buffer.target 6`, `rebuffer 1.5`, `abr.switchInterval 1500` | LL-DASH / LL-HLS on capable devices |

Presets are **composable with overrides**, and the override always wins:

```ts
{ ...legacyTv, abr: { ...legacyTv.abr, maxHeight: 720 } }
```

---

## Validation

`configure()` and the constructor validate at runtime, not only at compile
time, because configuration frequently arrives from a server as JSON.

- Unknown keys **throw**, naming the nearest valid key. A typo that silently
  does nothing is the worst outcome for a config system.
- Out-of-range values throw with the valid range.
- Contradictions throw (`minBitrateBps > maxBitrateBps`).
- A load-only option changed mid-session emits `config-deferred` and is applied
  at the next `load()`.

```
KissError CONFIG_UNKNOWN_OPTION
  Unknown option 'buffer.targetSecond'. Did you mean 'buffer.targetSeconds'?
```

## Custom ABR

One function, no class to extend, no base to inherit — which is what makes it
genuinely replaceable:

```ts
type AbrStrategy = (input: {
  candidates: readonly Representation[]   // already filtered for support + limits
  current: Representation
  bandwidthBps: { fast: number; slow: number }
  bufferSeconds: number
  droppedFrameRatio: number
  timeSinceSwitchMs: number
}) => { representation: Representation; reason: string }
```

`candidates` is pre-filtered, so a custom strategy cannot accidentally pick an
unplayable representation. The returned `reason` flows into the `abrdecision`
event, so third-party strategies are as explainable as the built-in one.
