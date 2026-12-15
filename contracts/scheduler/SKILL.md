---
name: scheduler
description: >
  The one streaming loop, and the session that owns every request it starts.
  Read this before writing a fetch loop, before adding a second place that
  decides what to download next, before walking segments by index, and before
  adding a `cancelled` flag. Also read it when two tracks drift apart, when a
  superseded load keeps appending, when channel switching is slow or leaks,
  and when `./build.sh scheduler` fails.
---

# The scheduler

> **Of the streams that need data, which is furthest from its buffer target?
> Fetch that one's next segment.**

That is the whole loop. Audio, video and text share one priority queue and
one in-flight budget.
[Decision 3](../../docs/architecture/README.md#decision-3--one-scheduler-loop)
argues why; this contract is what every client has to match, and
[`cases.json`](cases.json) is what checks it.

The reference implementation is [`src/web/scheduler.js`](../../src/web/scheduler.js):
ES5, no dependencies, and **no knowledge of DASH, HLS, MSE or the DOM**. It is
handed numbers and returns an id. That is not tidiness — it is what makes the
decision checkable without a television, and it is Decision 1 enforced by the
module having no way to express a Period.

## What replaced what, and why it was wrong

The web loader used to march one segment **index** at a time across every
track. That keeps buffers level only while every track's segments are the same
length, and they are not:

- a 1.92s audio segment against a 2s video segment drifts by 4% of the
  programme
- on a stitched stream the audio and video of one period routinely have
  **different segment counts entirely**

So the index walk either runs audio dry or buffers it minutes ahead of video.
Neither is visible until a television runs out of memory, which is the worst
way to find out. A buffer-target comparison has no equivalent failure: the
track that is behind is the track that gets fetched, whatever its segment
duration.

## The rules, in the order they are applied

1. **The in-flight budget is shared**, checked once per tick, not per stream.
   `inFlight >= maxConcurrent` means do nothing.
2. **No next segment is not a candidate.** End of a period, or a track that
   has run out. Starvation the scheduler cannot fix by fetching is not the
   scheduler's problem.
3. **A segment that does not exist yet is not a candidate.** At the live edge,
   fetching early returns a 404 the client then has to tell apart from a real
   failure.
4. **A stream at its target is not a candidate.** A buffer target is a target,
   not a floor to exceed — exceeding it is how a player fills a set's buffer
   until it evicts the data it is about to play.
5. **Largest deficit wins**, in seconds, measured against **that stream's own
   target**. Audio and video do not want the same number of seconds.
6. **Ties break by kind, then by id**: `video`, then `audio`, then `text`.

`null` is an ordinary answer and a frequent one. A loop that cannot say
"nothing to do" spins at the live edge.

### The tie-break is a judgement, and it is written down for that reason

Deficit decides first and almost always decides alone. The tie-break matters
at **startup**, where every buffer is empty and every deficit is identical,
and there it is the order of the first frame.

`video` first because video is the long pole — the bigger segment, and the one
the decoder needs before anything appears. `audio` second. `text` last and
always: a late cue is invisible for a moment, a late frame is a stall.

**This is not a measurement.** It is written here so four clients make the
*same* judgement rather than three different defaults. The case that would
change it is a device where a starved audio buffer stalls the element sooner
than a starved video one — likely enough on a set with a small audio buffer.
When someone measures that, change this line and the fixtures together.

### The comparison must be total

Two clients handed the same numbers in a different array order must choose the
same stream, or a parity failure looks like a timing bug and nobody finds it.
That is why the tie-break ends at the id, and why the gate runs **every case
twice, forwards and reversed**, and fails if the two disagree.

## Cancellation is structural

Every asynchronous operation belongs to a `Session`, created by `load()` and
ended by the next `load()`, `unload()` or `destroy()`.

In TypeScript the enforcement is the type system: `NetworkClient.request()`
*requires* a `Session` and there is no overload that lets you omit one, so a
request outliving its source cannot be written down. **ES5 has no such thing**,
so the enforcement in the reference implementation is cruder and deliberately
loud:

| | |
|---|---|
| `session.guard(fn)` | a continuation that cannot run after the session ends |
| `session.claim(what)` | **throws** on a dead session — a caller that ignores a `false` is exactly the caller this exists to stop |
| `session.setTimeout` | timers end with the session; a timer that outlives one is the same bug and harder to see |
| `session.onEnd(fn)` | teardown registered at construction, released newest first |

The failure this targets is the one the prototype shows most clearly:
`load()` awaiting a segment loop with no way to learn it has been superseded,
while `unload()` tears down the buffers it is appending into. **Rapid channel
switching is that race, on purpose, repeatedly** — which is why this is a
Decision and not a style preference.

## Measured in a browser, 2026-12-14

Chrome, the harness at `127.0.0.1:8080`, `dash-vod-clear` (4s segments),
`pick()` instrumented to record every decision and the state it saw:

```
video:4.00 | audio:4.01 -> video        sequence: v,a,v,a,v,a,v,a ...
video:8.00 | audio:4.01 -> audio        max skew: 3.99s
video:8.00 | audio:8.02 -> video        48s appended, 0 errors, playing
```

Strict alternation, and the worst skew is 3.99s - **one video segment**,
which is the bound the gate asserts.

**That run also found a bug the gate could not.** On the first attempt the
loop ran `video,video,video,...` for eleven ticks and then `audio` eleven
times: all of one track before any of the other, a ~44s skew, and precisely
the failure this contract says the scheduler prevents. Every state it logged
read `video:0.00 | audio:0.00`.

The cause was one argument - `trackAhead(ctx[i])` where the source buffer
lives at `ctx[i].track.sb`. Every buffer read threw, a `catch` turned each
throw into `0`, and with both deficits equal the tie-break decided every tick.
**The scheduler was blind and the playback looked perfect**: 48s appended,
first frame in 155ms, no errors.

Two things worth keeping from that:

- **`./build.sh scheduler` could not have caught it.** The gate checks the
  decision, and the decision was correct for the numbers it was given. A
  fixture suite cannot test whether a caller measures the right thing.
- **The silent `catch` was the real defect.** `trackAhead` now throws when a
  track has no source buffer, because that is a wiring error rather than a
  buffer state, and a wiring error that degrades a scheduler to round-robin
  while playback stays healthy is the kind that lives for years.

## Enforcement

| Check | Enforces | Command |
|---|---|---|
| Decision fixtures, both orders | rules 1-6 and totality | `./build.sh scheduler` |
| Session semantics | guards, releases, claims, timers | same command |
| That a client *uses* it | **nothing yet** | — |

That last row is the real gap. The gate proves the decision logic is right; it
cannot prove a client asks it. `mse` does, as of 2026-12-14. The others do not.

## What is NOT done

Recorded plainly, because a scheduler that looks finished is worse than one
that admits it is not:

- **`avplayer`, `exoplayer` and `roku` do not use this.** They hand playback
  to a framework that owns its own fetching, so for them the question is
  whether this contract applies at all rather than whether they match it.
  Unanswered either way.
- **`mse` uses it for ordering, not rationing.** The loader passes an
  effectively unbounded target, so rules 4 and 5 order the fetches and never
  withhold one. Real buffer targets arrive with the buffer controller.
- ~~**The migration inside `dash-min.js` is partial.**~~ Finished
  2026-12-15. The `cancelled` boolean is gone and all fourteen hand-written
  checks are `session.alive`. It could not disagree with the session, which
  is exactly why it was worth removing rather than leaving: **a second
  mechanism that never disagrees is a second mechanism somebody eventually
  forgets to set.**

  Measured in Chrome: six loads started one second apart against one video
  element — the channel-switch race, on purpose. All five superseded loads
  stopped fetching the instant they were replaced (8, 16, 8, 16, 8 segments,
  unchanged after six further seconds) while the live one carried on, with no
  errors. That is the failure this Decision exists for, demonstrated rather
  than asserted.
- **There is no ABR.** `pick()` chooses a *stream*, never a *rendition*. The
  estimator and controller in the component map are still unwritten, and the
  learning amendment (2026-12-14) describes what they must not become.
- ~~**`availableIn` is accepted and never supplied.**~~ Supplied as of
  2026-12-15: `dash-min.js` parses `availabilityStartTime` and computes
  `availabilityStartTime + periodStart + segmentTime + segmentDuration`. The
  computation lives in the parser and never in the scheduler, by Decision 1 -
  the scheduler is handed a number of seconds and has never heard of a Period.

  It forced a second rule out into the open: **there are two different
  `null`s**. Every track out of segments means the period is done; every
  track merely *waiting* for its next segment means the player has caught up
  with live, which is the healthiest possible state. Treating them the same
  ends a live stream the moment it catches the edge.

  **A real live manifest also found a parsing bug**: livesim2 publishes
  `availabilityStartTime="1970-01-01T00:00:00Z"`, and the parser treated the
  resulting `0` as "not stated". Zero is the epoch and a perfectly ordinary
  choice for an epoch-numbered deployment, so the live rule was silently
  disabled for exactly the streams most likely to need it — and the stream
  played anyway, so nothing complained. Absent is `null` now; zero is an
  answer.

- **Live now JOINS at the edge, on single-period streams.** A `$Number$`
  stream started at `startNumber` — segment zero, the first the channel ever
  produced — and livesim2 correctly answers **HTTP 410 Gone**, so the player
  reported a broken stream that was working perfectly. `SegmentTimeline`
  streams never showed it, because their manifests only list segments that
  still exist. Fixed by starting at
  `now - availabilityStartTime - periodStart`, pulled back by
  `suggestedPresentationDelay` or three segments.

  Scoped to **single-period** live deliberately. A multi-period live manifest
  needs the period *containing* the edge chosen first; applying an offset
  inside period zero just seeks into a period that ended. Tried on
  `dash-live-multiperiod-scte35`: eight segments fetched and no frame, where
  before the change it played. Scoped back rather than shipped — a stream
  that worked yesterday matters more than one that did not. **Period
  selection at the edge is the missing piece.**

  Measured 2026-12-15, all four live streams in the catalogue:

  | | before | after |
  |---|---|---|
  | `dash-live-scte35` | 0 segments, 410 | **plays** |
  | `dash-live-lowlatency` | 0 segments | **plays** |
  | `dash-live-multiperiod-scte35` | plays | plays |
  | `dash-live-segtimeline` | plays | plays |

- **Live does not continue past the manifest snapshot.** `availableIn`
  answers *"is this listed segment published yet"*. It does not answer *"are
  there more segments than the manifest listed"* — for a live
  `SegmentTimeline` those appear only when the MPD is refetched, and
  **manifest refresh is not implemented**. Measured on
  `dash-live-segtimeline` 2026-12-15: plays cleanly, holds the buffer target,
  and stops after 62s with "all periods appended" because the snapshot ran
  out. The edge rule is correct and necessary; it is not sufficient, and
  `minimumUpdatePeriod` is parsed and unused.
