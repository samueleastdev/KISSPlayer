# Error Model and Recovery Strategy

The goal is that a support engineer reading a single error from a TV in the
field can tell what failed, where, whether it was retried, and what to do —
without reproducing it.

---

## 1. One error type

No class hierarchy. A subclass per error would be ~60 classes to express what
two fields already express, and `instanceof` across a bundled library is
fragile anyway.

```ts
class KissError extends Error {
  readonly code: ErrorCode            // numeric, stable, documented
  readonly name: string               // 'NETWORK_SEGMENT_TIMEOUT'
  readonly category: ErrorCategory
  readonly severity: 'fatal' | 'recoverable' | 'warning'
  readonly recoverable: boolean
  readonly context: ErrorContext      // see §3
  readonly cause: unknown | null      // the original DOMException etc.
  readonly message: string            // human-readable, actionable
}

type ErrorCategory =
  | 'network' | 'manifest' | 'media' | 'buffer'
  | 'drm' | 'codec' | 'platform' | 'config'
```

Codes are **numeric and stable**. Once published, a code never changes meaning
— so a support database of "error 3102 on this TV model" stays valid across
versions. New errors take new numbers; retired ones are tombstoned, never
reused.

## 2. Code ranges

| Range | Category | Typical severity |
|---|---|---|
| 1000–1099 | config | fatal (it is a programming error) |
| 2000–2099 | network | recoverable |
| 3000–3099 | manifest | fatal, except refresh failures |
| 4000–4099 | media / MSE | mixed |
| 5000–5099 | codec | fatal for a representation, recoverable for the stream |
| 6000–6099 | drm | mixed |
| 7000–7099 | buffer | recoverable |
| 8000–8099 | platform | fatal |
| 9000–9099 | internal | fatal; a bug, and says so |

### The table

Abridged to the entries that carry a design decision; the implementation ships
the complete list, and the playground renders it.

| Code | Name | Sev | Recovery |
|---|---|---|---|
| 1001 | `CONFIG_UNKNOWN_OPTION` | fatal | none — throws at `configure()` with a suggestion |
| 1002 | `CONFIG_OUT_OF_RANGE` | fatal | none |
| 1003 | `CONFIG_CONFLICT` | fatal | none |
| 2001 | `NETWORK_TIMEOUT` | recoverable | retry with backoff |
| 2002 | `NETWORK_HTTP_ERROR` | recoverable | retry if 408/429/5xx; **no retry** on other 4xx |
| 2003 | `NETWORK_OFFLINE` | recoverable | wait for `online`, then retry |
| 2004 | `NETWORK_CORS` | fatal | none — configuration problem, retrying wastes time |
| 2005 | `NETWORK_ALL_CDNS_FAILED` | fatal | primary and every fallback exhausted |
| 3001 | `MANIFEST_PARSE_FAILED` | fatal | none |
| 3002 | `MANIFEST_UNSUPPORTED_TYPE` | fatal | none — message names the import to add |
| 3003 | `MANIFEST_NO_PLAYABLE_TRACKS` | fatal | none; `context.excluded` lists every rejected representation and why |
| 3004 | `MANIFEST_REFRESH_FAILED` | recoverable | retry; playback continues from buffer meanwhile |
| 3005 | `MANIFEST_TOO_LARGE` | fatal | resource limit, see §5 |
| 4001 | `MEDIA_SOURCE_CLOSED` | recoverable | rebuild pipeline at current position |
| 4002 | `MEDIA_APPEND_FAILED` | recoverable | retry once, then reload the buffer |
| 4003 | `MEDIA_QUOTA_EXCEEDED` | recoverable | evict, then reduce `buffer.targetSeconds` |
| 4004 | `MEDIA_INVALID_STATE` | recoverable | serialise and retry; fatal if repeated |
| 4005 | `MEDIA_DECODE_ERROR` | recoverable | downswitch, exclude the representation |
| 4006 | `MEDIA_CODEC_SWITCH_FAILED` | recoverable | fall back per `recovery.onCodecSwitch` |
| 5001 | `CODEC_UNSUPPORTED` | warning | exclude that representation and continue |
| 5002 | `CODEC_NONE_SUPPORTED` | fatal | nothing left to play |
| 6001 | `DRM_UNAVAILABLE` | fatal | no key system on this device |
| 6002 | `DRM_LICENCE_REQUEST_FAILED` | recoverable | bounded retry |
| 6003 | `DRM_LICENCE_REJECTED` | fatal | auth or entitlement; retrying will not help |
| 6004 | `DRM_KEY_EXPIRED` | recoverable | renew |
| 6005 | `DRM_OUTPUT_RESTRICTED` | fatal | HDCP. `context.keyStatus` carries the detail |
| 6006 | `DRM_SESSION_FAILED` | recoverable | recreate session once |
| 7001 | `BUFFER_STALLED` | recoverable | jump → nudge → reload, escalating |
| 7002 | `BUFFER_STARVED` | recoverable | enter `BUFFERING`, refill |
| 7003 | `BUFFER_GAP` | recoverable | jump if under the threshold |
| 7004 | `LIVE_WINDOW_EXPIRED` | recoverable | seek to edge |
| 8001 | `PLATFORM_NO_MSE` | fatal | unless native HLS applies |
| 8002 | `PLATFORM_DESTROYED` | fatal | method called after `destroy()` |
| 9001 | `INTERNAL_INVALID_STATE_TRANSITION` | fatal | a bug; message asks for a report |

Note the pattern in the Recovery column: **fatal is reserved for cases where
retrying is known not to help.** A 403 licence rejection is fatal not because it
is severe but because a second attempt has no path to a different outcome.
Burning the recovery budget on a hopeless retry is what makes players feel
broken.

## 3. Context

The reason an error is diagnosable without a reproduction:

```ts
interface ErrorContext {
  sessionId: string
  state: PlayerState
  currentTime: number | null
  bufferAhead: number | null
  url?: string                  // sanitised: query string stripped
  httpStatus?: number
  attempt?: number
  of?: number                   // attempt N of M
  representationId?: string
  periodId?: string
  segmentIndex?: number
  keySystem?: string
  keyStatus?: string
  bandwidthBps?: number
  platform?: string             // 'tizen 5.0'
  quirksApplied?: string[]
  metadata?: Record<string, unknown>   // from Source.metadata
}
```

Rules on what context may contain:

- **URLs are sanitised.** The query string is stripped before the URL enters an
  error, a log or an event, because segment and licence URLs routinely carry
  signed tokens, session ids and CDN credentials. The path is kept — it is what
  identifies the segment.
- **Licence payloads, challenges, responses, keys and key ids never appear.**
  Not in `context`, not in `cause`, not at `debug`. There is no log level that
  reveals them.
- **Headers are never included**, since `drm.headers` and
  `network.requestFilter` are where auth tokens live.
- `metadata` is application-supplied and echoed back untouched, which is how an
  integrator correlates a player error with their own session id.

These are enforced by a unit test over every error-construction site, not by
convention — the brief's §21 security requirement is only met if it is
mechanical.

## 4. Bounded recovery

The core rule, and the one that separates a player that recovers from one that
thrashes:

> **Recover the smallest affected component, and never exceed the budget.**

Escalation ladder, cheapest first. Each rung is attempted only after the
previous one fails:

| Rung | Scope | Example trigger | Cost |
|---|---|---|---|
| 1 | One request | Segment timeout | ~1 s, invisible |
| 2 | One representation | Repeated failure, decode error | Quality drop, no interruption |
| 3 | One buffer range | Append failure, gap, small stall | Sub-second glitch |
| 4 | One SourceBuffer | Quota exceeded, codec switch failure | Brief rebuffer |
| 5 | The media pipeline | `MediaSource` closed | ~1–2 s rebuffer, position kept |
| 6 | The session | Manifest unrecoverable, live window lost | Full reload, position kept where possible |
| 7 | Fatal | Budget spent, or nothing playable | `error` event, state `ERROR` |

Budget: `recovery.maxAttempts` (default 5) within `recovery.attemptWindowMs`
(default 60 s), sliding. The window matters — an 8-hour session should not be
condemned by two failures in its first minute, and without a window that is
exactly what a global counter does.

Two anti-loop guarantees:

1. **A rung may not re-trigger itself.** If rebuilding the pipeline triggers
   `MEDIA_SOURCE_CLOSED` again, that escalates to rung 6, never back to 5.
2. **Every recovery emits a `recovery` event** with `{ error, strategy,
   attempt, budget }`. A player that is quietly recovering ten times a minute is
   visible in telemetry rather than merely feeling unreliable.

### Worked example: `QuotaExceededError` on a TV

```
append fails → MEDIA_QUOTA_EXCEEDED (4003)
  rung 3: evict behind playhead to buffer.behindSeconds   → retry append
  still failing?
  rung 4: reduce buffer.targetSeconds by 25%, evict again → retry append
          emit `recovery` so telemetry records the reduced target
  still failing, 3 times within the window?
  rung 7: fatal — the device cannot hold even the reduced target
```

The reduced target **persists for the session**. Restoring it would simply
re-trigger the failure, which is a loop in slow motion.

## 5. Resource limits

Manifests are untrusted input. Limits are fixed, not
configurable — a configurable security limit is one an attacker can ask you to
raise, and no legitimate stream needs them changed:

| Limit | Value | Rationale |
|---|---|---|
| Manifest size | 10 MB | Largest plausible real multi-period MPD is well under 1 MB |
| XML nesting depth | 100 | Billion-laughs and stack-overflow protection |
| Periods per timeline | 1,000 | Ad-heavy streams reach dozens, not thousands |
| Representations per track | 50 | Encoder ladders are 3–10 |
| Segments per `ListIndex` | 100,000 | ~55 h at 2 s |
| Timeline `S` runs | 10,000 | Sparse-timeline abuse |
| Concurrent DRM sessions | 8 | Key rotation needs 2–3 |
| `TimedEvent`s retained | 1,000 | Bounded, FIFO eviction |

Exceeding one raises `MANIFEST_TOO_LARGE` (3005) and **fails the load** — it
does not truncate. Silently playing a truncated manifest is worse than a clear
failure, because the symptom appears later and somewhere else.

XML parsing uses `DOMParser` with no external entity resolution. We never
construct a parser that can fetch a DTD, so XXE is structurally unavailable
rather than mitigated.

## 6. What the application sees

```ts
player.on('error', (e: KissError) => {
  if (e.severity === 'fatal') {
    analytics.send({ code: e.code, name: e.name, ctx: e.context })
    showMessage(e.message)
  }
  // recoverable and warning: already handled, playback continues.
  // Worth logging — these are the early warning of a device-specific problem.
})
```

Design choice worth stating: **recoverable errors are emitted, not hidden.** A
player that only reports fatal errors gives an operations team no signal until
customers complain. The `severity` field is what lets an application route them
differently while still seeing them.
