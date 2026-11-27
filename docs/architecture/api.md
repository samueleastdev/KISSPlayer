# Public API Specification

Design rule throughout: **do not duplicate `HTMLMediaElement`.** If the video
element already does it correctly, the player does not wrap it. That removes a
surprising amount of surface area, and it means developers' existing knowledge
of `<video>` transfers directly.

---

## 1. Construction

```ts
import { Player } from 'kissplayer/core'
import { dash }   from 'kissplayer/dash'

const player = new Player(videoElement, {
  parsers: [dash],
  buffer: { target: 20, behind: 10 },
})
```

The video element is required and is never created by the player — the
application owns the DOM. Modules are passed as values, not registered
globally ([README §4](README.md#4-repository-structure)).

---

## 2. Lifecycle

```ts
load(source: Source): Promise<void>
unload(): Promise<void>
destroy(): Promise<void>
```

```ts
type Source = string | {
  url: string
  /** Omitted: inferred from extension, then Content-Type. Explicit wins. */
  type?: 'dash' | 'hls' | 'mp4'
  /** Start position. Negative = from the live edge. */
  startTime?: number
  /** Per-load DRM overrides, merged over the constructor config. */
  drm?: DrmSource
  /** Opaque; attached to every diagnostic event from this load. */
  metadata?: Record<string, unknown>
}
```

| Behaviour | Guarantee |
|---|---|
| `load()` while loading | Previous session is aborted first. No "already loading" error — rapid channel switching is a supported action, not misuse |
| `load()` resolves | At `LOADED`: media pipeline open, init + first media segments appended, enough buffered to begin |
| `load()` rejects | With a `KissError`. The player is left at `IDLE`, fully torn down — never half-loaded |
| `unload()` | Legal from any state. Idempotent. Always reaches `IDLE` |
| `destroy()` | Terminal. Every subsequent call throws `PLAYER_DESTROYED` |

`load()` deliberately does **not** autoplay. Autoplay is policy-dependent and
belongs to the application:

```ts
await player.load(url)
await player.play()   // may reject with NotAllowedError — the browser's own error
```

## 3. Playback

```ts
play(): Promise<void>          // delegates to video.play()
pause(): void                  // delegates to video.pause()
seek(seconds: number): void    // sets video.currentTime
setPlaybackRate(rate: number): void
```

These are thin on purpose. `play()` returns the element's own promise, so
browser autoplay rejection surfaces unchanged rather than being wrapped in a
player error. `seek()` exists only so the scheduler learns about the seek in the
same tick; `video.currentTime = n` also works and is fully supported — the
player listens for `seeking` regardless.

> **`play()` cannot simply forward the element's return value.**
> `HTMLMediaElement.play()` only began returning a promise in Chrome 50, and
> Tizen 3.0 is Chromium 47 — there it returns `undefined`, so
> `player.play().then(…)` throws out of the very keypress that started
> playback. Confirmed behaviour on a 2017 Samsung, recorded in
> [`platforms/docs/tizen.md`](../../platforms/docs/tizen.md).
>
> So `play()` is specified as: call `video.play()`, and if it returned a
> promise, return that; otherwise return a promise resolved on the next
> `playing` event (or rejected on `error`). Callers get one contract on every
> device. This is the one place the player deliberately does **not** pass the
> element's behaviour straight through, and it is worth the exception because
> the alternative is an API that is only promise-shaped on modern browsers.

## 4. State

```ts
getState(): PlayerState        // 'idle' | 'loading' | 'loaded' | 'playing'
                               // | 'paused' | 'buffering' | 'seeking'
                               // | 'ended' | 'error' | 'destroyed'
getCurrentTime(): number
getDuration(): number          // Infinity for live
getBufferedRanges(): readonly { start: number; end: number }[]
getSeekableRange(): { start: number; end: number }
```

`getCurrentTime()` and `getDuration()` read through to the element — they
exist for symmetry and for the live case, where `getSeekableRange()` reflects
the DVR window rather than the raw `seekable`.

## 5. Tracks

```ts
getVideoTracks(): readonly Track[]
getAudioTracks(): readonly Track[]
getTextTracks(): readonly Track[]

selectVideoTrack(id: string): void
selectAudioTrack(id: string): void
selectTextTrack(id: string | null): void   // null disables text
```

Only tracks the device can actually play are returned — unsupported codecs are
filtered during load, so an application cannot offer a track that will fail.
`getCapabilities()` reports what was excluded and why.

### Quality, separate from tracks

Quality is distinct from track selection ([data-model.md §1](data-model.md#1-shape)):

```ts
getVideoQualities(): readonly Representation[]   // within the selected video track
selectVideoQuality(id: string | null): void      // null → automatic (ABR)
getActiveQuality(): Representation | null
setAutoQuality(enabled: boolean): void
isAutoQuality(): boolean
```

`selectVideoQuality(id)` implies `setAutoQuality(false)`; there is no state
where both a manual pin and ABR are active, so the two cannot disagree.

## 6. Live

```ts
getLiveLatency(): number | null      // seconds behind the live edge; null for VOD
seekToLive(): void
isLive(): boolean
```

## 7. Configuration

```ts
configure(patch: DeepPartial<Config>): void
getConfiguration(): Readonly<Config>   // fully resolved, including defaults
```

`configure()` is a deep merge, validated, and applies immediately for
dynamically configurable options. Options that can only take effect at load are
marked in [configuration.md](configuration.md) and, when changed mid-session,
emit a `config-deferred` warning event naming the option — rather than silently
doing nothing, which is how configuration systems lose their users' trust.

## 8. Diagnostics

```ts
getStats(): Stats                  // see testing.md §2 for the field list
getCapabilities(): Capabilities    // probed device facts
```

## 9. Events

Typed, with a payload per event name. The emitter is the whole diagnostics
system ([README §3](README.md#3-component-map)).

```ts
on<K extends keyof Events>(event: K, fn: (payload: Events[K]) => void): () => void
off<K extends keyof Events>(event: K, fn: (payload: Events[K]) => void): void
once<K extends keyof Events>(event: K, fn: (payload: Events[K]) => void): () => void
```

`on()` returns an unsubscribe function, so cleanup needs no bookkeeping:

```ts
const stop = player.on('qualitychange', console.log)
stop()
```

### Event map

| Event | Payload | Fires |
|---|---|---|
| `statechange` | `{ from, to }` | Every state machine transition |
| `loading` | `{ source }` | `load()` entered |
| `loaded` | `{ timeline, tracks, duration }` | Ready to play |
| `unloaded` | `{}` | Teardown complete |
| `trackchange` | `{ kind, track }` | Track selection changed |
| `qualitychange` | `{ from, to, reason, auto }` | Representation changed |
| `abrdecision` | `{ chosen, candidates, bandwidth, buffer, reason }` | Every ABR evaluation. The explainability requirement |
| `buffering` | `{ reason }` | Starvation began |
| `bufferingend` | `{ durationMs }` | Starvation ended |
| `seeking` / `seeked` | `{ time }` | Mirrors the element, after the scheduler has repositioned |
| `livelatency` | `{ latency, target }` | Throttled to 1 Hz while live |
| `event` | `TimedEvent` | SCTE-35, EMSG, DATERANGE, ID3, EventStream |
| `request` | `{ type, url, durationMs, bytes, status, attempt }` | Every completed network request |
| `error` | `KissError` | Any error, recoverable or not. Check `.severity` |
| `recovery` | `{ error, strategy, attempt, budget }` | A recovery was attempted |
| `capabilities` | `Capabilities` | Once, after probing |
| `config-deferred` | `{ option, reason }` | A load-only option was changed mid-session |

Two deliberate choices. **`error` fires for recoverable errors too** — a player
that hides recovered failures is a player nobody can diagnose in the field;
`severity` distinguishes them. And **`abrdecision` carries the rejected
candidates**, which is what makes an ABR decision explainable rather than
merely logged.

Standard media events (`play`, `pause`, `timeupdate`, `ended`, `volumechange`,
…) are **not** re-emitted. Listen to the video element; it is right there and
the application already has it. The prototype re-emitted twelve of them, which
created two sources of truth for the same fact.

---

## 10. Worked example

```ts
import { Player }   from 'kissplayer/core'
import { dash }     from 'kissplayer/dash'
import { hls }      from 'kissplayer/hls'
import { widevine, playready } from 'kissplayer/drm'
import { legacyTv } from 'kissplayer/presets'

const player = new Player(video, {
  ...legacyTv,
  parsers: [dash, hls],
  drm: {
    systems: [widevine, playready],
    servers: { 'com.widevine.alpha': 'https://licence.example/wv' },
    headers: { 'X-Auth': token },
  },
})

player.on('error', (e) => {
  if (e.severity === 'fatal') showErrorScreen(e.message)
  else console.warn(e.code, e.message)   // recovered; playback continues
})

player.on('abrdecision', (d) => console.log(d.reason, d.chosen.height))

await player.load({ url: manifestUrl, type: 'dash', startTime: -30 })
await player.play()

// later
await player.destroy()
```

## 11. API-level guarantees

1. **No method throws synchronously** except on a destroyed player. Failures
   arrive as rejected promises or `error` events.
2. **Every getter is safe in every state.** `getVideoTracks()` on an idle
   player returns `[]`, it does not throw. Pre-load UI needs no state guards.
3. **No getter allocates on the hot path.** `getStats()` returns a fresh object
   by design; `getBufferedRanges()` allocates and is documented as such, so it
   is not called per frame.
4. **`destroy()` always completes.** Even mid-load, mid-error or after a
   partial failure. A teardown that can fail is a memory leak with extra steps.
