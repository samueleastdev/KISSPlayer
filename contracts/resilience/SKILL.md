---
name: resilience
description: >
  What to do when a request fails, on every stack that can be asked. Read this
  before adding a retry, before writing a timeout, before treating a 404 as
  fatal, before abandoning playback over one bad segment, and before porting
  the policy anywhere. Also read it when a stream dies on a flaky network,
  when a live stream gives up at the edge, and when `./build.sh resilience`
  fails.
---

# Resilience

The loader's answer to any failure was to **abandon the rest of the period**.
One 503, one dropped connection on hotel wifi, and the stream stopped —
having done nothing to discover whether asking again would have worked. Its
own header said so: *"strictly sequential, no ABR, no recovery, no retry."*

Three decisions, and the first is the one that matters.

## Four implementations, one definition of correct

| | Implementation | Checked by |
|---|---|---|
| `mse` | [`src/web/retry.js`](../../src/web/retry.js) — **the reference, and the only one wired into a player** | the JavaScript gate |
| `avplayer` | [`RetryPolicy.swift`](../../src/apple/KissPlayerKit/RetryPolicy.swift) | `RetryPolicyCases.swift` |
| `exoplayer` | [`RetryPolicy.java`](../../src/exoplayer/com/kissplayer/player/RetryPolicy.java) | `RetryPolicyCases.java` |
| `roku` | [`KissRetryPolicy.brs`](../../src/roku/KissRetryPolicy.brs) | `retry-cases.brs`, via an off-Roku interpreter |

`./build.sh resilience` runs all three against **this directory's
`cases.json`**, and skips rather than passing where a toolchain is absent — a
gate that cannot run must say it did not run.

**What makes the policy portable is that it has no clock and no random
number.** `plan()` returns a jitter *range* and the caller applies it, which
was done so the function could be gated at all; the same decision is what let
it be ported without three implementations of a backoff loop. That is worth
noticing: *the property that made it testable made it portable.*

**NOTHING CALLS THE PORTS.** `AVPlayer` and Media3 retry inside their own
loaders on their own schedules, and neither schedule has been characterised
here, so on those stacks this is a checked definition rather than a working
loop. [`docs/architecture/portable-learning.md`](../../docs/architecture/portable-learning.md)
is where it gets wired, and
[contracts/client-parity](../client-parity/SKILL.md) records it as deferred
rather than impossible. **The Roku port landed 2026-12-29**, once an off-Roku
interpreter answered the question that had kept it out — the same external
tool the device-profile gate uses, skipped with a message where absent and
never installed from the network by a test run.

## 1. Classify — is this worth asking about at all

> **The same 404 is permanent on VOD and means "not published yet" at the
> live edge.**

Getting that backwards either gives up on a healthy live stream or hammers a
server for a segment that will never exist.

| Failure | | |
|---|---|---|
| `408` `429` `5xx` | **retry** | the server is busy or asking to be asked later |
| `404`, not live edge | fatal | it does not exist and never will |
| `404`, at the live edge | **retry** | the packager has not written it yet |
| `410` on live | fatal, `behindWindow` | it existed and is gone — a distinct cure |
| `401` `403` | fatal, `auth` | a token problem, not a network one |
| timeout | **retry** | the commonest transient failure on a living-room network |
| network / CORS | **retry** | see below |
| a local throw | fatal | this code being wrong, not the network |

**XHR cannot tell CORS from a dropped connection.** Both arrive as status 0
and they want opposite answers. Treated as retryable, because a dropped
connection is the common case and recovers, while a CORS misconfiguration
simply spends its two retries quickly and then reports itself. Guessing in
favour of the common case is cheaper than guessing against it.

## 2. Plan — how often, and how far apart

Budgets differ by what is being fetched, and not in the order one would guess:

| | Attempts | Why |
|---|---|---|
| manifest | 5 | one small request, and nothing else can proceed without it |
| segment | 3 | each attempt is latency the viewer sees |
| licence | 2 | **each attempt costs a decoder stall** on a constrained set — [drm-continuity](../drm-continuity/SKILL.md) |

**A live segment is never waited on longer than it lasts.** Waiting four
seconds for a two-second segment means the playhead has moved past wanting
it; the wait buys a stall and then a useless segment.

### Jitter is not a refinement, it is the point

Backoff alone spreads *one* client's attempts. It does nothing about three
million clients that all failed at the same instant — a kickoff, a halftime
whistle, a regional outage — and all back off by exactly 250ms, arriving
together again at exactly the same moment. **That is a retry storm, and the
player's policy is part of the licence service's capacity plan whether anyone
planned it that way or not.**

`plan()` returns a `jitterMs` **range** rather than applying it, because a
random number makes a function uncheckable and this one is gated. The caller
waits `delayMs + random() * jitterMs`, which is where the clock and the
randomness both belong.

### Timeouts are bounded by what is being fetched

The fetch primitive used **25 seconds for everything**. For a two-second live
segment that is waiting 25 seconds before even *considering* a retry, by
which time the segment has left the availability window and the answer no
longer matters.

```
live segment   2 × its duration, floor 3s
VOD segment    4 × its duration, ceiling 20s
licence        8s   — waiting longer does not make a saturated service answer
manifest       10s
```

A bounded timeout is what makes a controlled failure possible at all, and a
controlled failure with somewhere to go is less damaging than every request
waiting until the dependencies collapse together.

## 3. nextStep — what is left when retries are spent

Abandoning the period was the most destructive option available and was the
only one. There are cheaper ones, and **they already exist in this player**:

| Situation | Action | Using |
|---|---|---|
| a cheaper rendition exists | `downshift` | [abr](../abr/SKILL.md) |
| video, nothing cheaper | `skipSegment` | the gap jumper, which is measured |
| audio or text | `dropTrack` | the scheduler simply stops offering it a turn |
| behind the live window | `rejoinLive` | — |
| auth | `fail` | the host owns the renewal |
| **video init segment** | `fail` | without it nothing in the track decodes |
| audio init segment | `dropTrack` | same reasoning, survivable |

**A hole is survivable; a black screen is not.** One missing video segment is
a few seconds lost. The rest of the programme is not worth throwing away for
it, and this player already jumps holes.

**Audio or text failing must never kill video.** A programme with no
subtitles is a degraded programme.

## Measured in a browser, 2026-12-16

Against a real CDN with failures injected into the transport, not a mock:

**Transient — every media request whose URL hashed to one third, failing
twice with 503 before being allowed through:**

```
20 injected 503s  ->  20 retries, 0 recoveries needed
                      12 segments, playing at 17.6s, zero errors
waits observed:       300ms, 966ms, 484ms   (jitter, not a flat 250/500)
```

Before this change the **first** 503 ended the period.

**Permanent — one media segment 404ing forever, on VOD:**

```
asked ONCE          (not retried: 404 on VOD is fatal)
recover: downshift - retries spent; trying a cheaper rendition
13 segments, playing at 20.5s, zero errors
```

## Enforcement

| Check | Enforces | Command |
|---|---|---|
| 25 fixtures | classification, budgets, the ladder | `./build.sh resilience` |
| 5 properties | **jitter spreads a 3000-client fleet that failed together**, every sequence terminates, fatals are never retried at any attempt, timeouts are bounded and ordered, `nextStep` always answers | same |
| **The same 25 fixtures and 5 properties against the Swift port** | that `avplayer` classifies, backs off and degrades identically | same |
| **The same 25 fixtures and 5 properties against the Java port** | that `exoplayer` does | same |
| **The same 25 fixtures and 5 properties against the BrightScript port** | that `roku` does | same |

The first property is the retry storm, expressed as a number: without jitter
all 3000 clients land in one 25ms bucket; with it, no bucket holds more than
a quarter of them.

## What is NOT done

- ~~**No HTTP-level recovery for the licence request.**~~ Applied
  2026-12-16. `drm-min.js` now classifies, backs off with jitter and retries
  within the two-attempt budget, with the timeout cut from 20s to the
  bounded 8s. **The same challenge is re-sent** — it is the CDM's message for
  that session and does not expire between attempts; generating a fresh one
  would mean another `generateRequest` and the decoder stall this is avoiding.

  **Verified end to end 2026-12-16**, once manifest `cenc:pssh` reading
  landed and made a real licence exchange possible at all:

  ```
  DRM priming from the manifest (52 byte pssh for widevine)
  DRM challenge 2 bytes -> licence server
  DRM licence attempt 1 failed (HTTP 503 is transient); again in 476ms
  DRM licence failed: HTTP 503 after 2 attempt(s)
  ```

  Two real POSTs to a licence server made to answer 503, a jittered wait of
  476ms rather than a flat 250, and the budget respected exactly. The
  telemetry chain fired in full: `sessionCreating`, `sessionCreated`,
  `licenceRequested`, `licenceRetry #1`, `licenceFailed after 2`.
- **`rejoinLive` ends the period instead of rejoining.** Rejoining at the
  edge needs manifest refresh, which is not written — see
  [scheduler](../scheduler/SKILL.md).
- **`downshift` cannot take effect until the next period boundary**, because
  this loader switches rendition only there ([abr](../abr/SKILL.md)). The
  failure is recorded and spent at the boundary; the segment is skipped
  meanwhile.
- **No admission control or circuit breaker.** A client that has failed
  repeatedly still tries every segment. The per-request budgets bound each
  attempt and nothing bounds the sequence of them.
- **`avplayer`, `exoplayer` and `roku` are unreviewed against this.** They
  inherit their frameworks' policies — ExoPlayer retries with backoff,
  AVFoundation reloads on its own schedule, Roku's Video node has its own —
  which are **three different undocumented behaviours**, and that is exactly
  the drift this directory exists to prevent.
