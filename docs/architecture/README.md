# KissPlayer — Architecture Proposal

> Status: **proposal**, not yet implemented. Nothing in this document describes
> working code. The current `src/` is a prototype that this proposal replaces.
> See [roadmap.md](roadmap.md) for what gets built, in what order, and how each
> phase proves itself.

A production-grade adaptive streaming player, designed around the premise that
most of the complexity in existing players is **accidental** rather than
inherent to the problem.

| Document | Contents |
|---|---|
| **README.md** (this file) | Thesis, the decisions, component map, repo structure, lifecycle, state machine, critical self-review, risks |
| [data-model.md](data-model.md) | Internal manifest / timeline / segment-index model, time bases |
| [api.md](api.md) | Public API specification |
| [configuration.md](configuration.md) | Complete configuration schema, defaults, units, presets |
| [errors.md](errors.md) | Error model, code table, recovery strategy |
| [compatibility.md](compatibility.md) | Capability detection, quirks policy, device matrix |
| [testing.md](testing.md) | Test strategy and cross-player benchmark harness |
| [roadmap.md](roadmap.md) | Phased implementation plan with definitions of done |
| [playground.md](playground.md) | Development playground, usable on a TV via remote control |

---

## 1. Thesis

Shaka Player, dash.js and hls.js are all reliable, well-engineered software.
They are also hard to understand, and the reason is not that they are badly
written. It is that each of them accumulated three structural properties that
multiply complexity:

1. **Protocol knowledge leaks past the parser.** In hls.js, HLS concepts reach
   the buffering layer. In dash.js, DASH concepts reach everywhere. Shaka
   normalises further than either, but period/discontinuity handling still
   differs by protocol in the streaming engine.
2. **Cancellation is a discipline rather than a structure.** Every player has
   had a class of bug where a response from a previous source arrives after a
   new source has loaded. The fix is always "check a flag" — which works only
   as long as every author remembers to check it.
3. **Per-stream concurrent loops.** Audio, video and text each run their own
   async fetch/append loop, and the interesting bugs live in the interactions
   between them.

This design makes three corresponding decisions, and almost everything else
follows from them.

### Decision 1 — Protocol knowledge stops at the parser

A parser's only job is `(bytes, url) → Timeline`. The `Timeline` is one
internal model ([data-model.md](data-model.md)). Downstream of the parser,
**no component can tell DASH from HLS**, and no component has a code path
conditioned on protocol.

The unification that makes this work is recognising that **a DASH Period and an
HLS discontinuity sequence are the same concept**: a span of the presentation
with its own initialisation, its own codec, its own timestamp base and its own
encryption. Most players model these separately. We model them once, as
`Period`. SSAI ad breaks, multi-period DASH and HLS discontinuities then all
reduce to "a timeline with more than one period" — a case Phase 1 handles
rather than a feature bolted on in Phase 7.

The test for this decision: `grep -ri "dash\|hls" src/core src/stream src/media
src/abr` returns nothing. It is enforced in CI as an import-boundary lint rule,
not left to review.

### Decision 2 — Cancellation is structural, not a convention

Every asynchronous operation belongs to a `Session`. A session is created by
`load()` and destroyed by `unload()`, `destroy()` or the next `load()`.

The enforcement mechanism is the type system: **`NetworkClient.request()`
requires a `Session`**, and a session that is no longer current rejects
immediately. There is no way to start a network request that outlives its
source, because there is no overload that lets you try. The same applies to
appends, timers and DRM sessions — all are acquired from the session, and all
are released when it ends.

This directly targets the hardest real-world requirement in the brief: rapid
channel switching. It is also the single defect the existing prototype
demonstrates most clearly — `load()` there awaits a 60-segment loop with no way
to learn it has been superseded, and `unload()` concurrently tears down the
buffers it is appending into.

### Decision 3 — One scheduler loop

There is exactly one streaming loop. Each tick it asks a single question:

> Of the streams that need data, which is furthest from its buffer target?
> Fetch that one's next segment.

Audio, video and text share one priority queue and one in-flight budget.

**The trade-off, stated honestly:** serial fetching achieves lower throughput
than parallel fetching on a high-bandwidth link with a high-latency CDN. The
mitigation is that concurrency becomes a *number*, not an architecture:
`network.maxConcurrent` defaults to 1 on the legacy-TV preset (where TVs cap
concurrent sockets anyway and parallel requests actively hurt), 3 on desktop.
The scheduler issues up to N requests; the decision logic is unchanged.

What this buys: there is one place where "what do we fetch next" is decided, one
place to put a breakpoint, and no cross-stream race conditions, because there is
no cross-stream concurrency to race. Request prioritisation (brief §12) becomes
trivial — it is the comparator of a sort, roughly ten lines.

---

## 2. Why the previous attempt failed, and what changes

The existing prototype is evidence, so it is worth being precise rather than
polite. The failure is not code quality. The parser handles `BaseURL` inheritance and nested
`SegmentTemplate` correctly; the SourceBuffer promise queue is the right
solution to MSE serialisation and is better than most hand-written players
manage. Those are not the parts that failed.

What failed was **sequencing**:

- `load()` became a 120-line method owning construction, DASH live-edge timing
  and playback start, because each feature was added where it was convenient.
- ~20% of the source (`PeriodFilter`, `ManifestFlattener`, `FastSeekController`,
  300 lines) is scaffolding for features that were begun and abandoned. Live
  manifest refresh is commented out and has already drifted out of sync with the
  class it calls.
- There is no cancellation, no error model in use, and no tests — so there was
  no way to tell whether adding live broke VOD.

The lesson is not "try harder". It is that **breadth was attempted before the
lifecycle was correct**, and without tests there was no ratchet to stop
regression. So:

- Phase 1 delivers *only* clear fMP4 DASH VOD — and is not done until the
  rapid-switch, leak and 8-hour tests pass. Lifecycle correctness is the
  deliverable; playback is how we observe it.
- No phase may begin while the previous phase's tests are red.
- Dead code is a build failure, not a review comment (`ts-prune` in CI).

### What carries over from the prototype

Deliberately keeping, with credit:

| From | What | Why |
|---|---|---|
| `BufferManager` | The serialised `queue = queue.then(...)` pattern over `updateend` | Correct answer to MSE's one-operation-at-a-time constraint, and non-obvious |
| `ManifestParser` | Namespace-aware direct-child traversal; `BaseURL` inheritance chain | Correct DASH semantics; avoids the nested-`SegmentTemplate` bug |
| `BufferMonitor` | Buffer level as a semantic event, not something to poll | Right boundary; keeps the scheduler small |
| Tracker split | Separate VOD and live segment addressing | Genuinely different data structures |
| `Logger` | Level-gated, prefixed, per-component | Better than most players ship |

Not carrying over: the four-owner lifecycle, the nine hand-rolled
fetch-and-append sites, the unused interfaces, the multi-period scaffolding.

---

## 3. Component map

Fourteen components. For each: what it owns, and — more usefully — what it is
**not** allowed to know. The second column is the one that keeps the design
honest.

| Component | Owns | Must not know about |
|---|---|---|
| `Player` | Public API surface, config, wiring | Segments, buffers, protocols. It delegates and emits; it contains no playback logic |
| `Session` | Lifecycle scope: abort signal, timers, disposables, generation id | Anything domain-specific. It is a cancellation scope, not a coordinator |
| `StateMachine` | Legal states and transitions | What any state *does* |
| `Capabilities` | Probed device facts (codecs, EME, MSE, quirks) | Playback, manifests |
| `Parser` (per protocol) | `bytes → Timeline` | MSE, buffers, ABR, the video element. Pure function, trivially testable |
| `Timeline` | Periods, tracks, segment indexes, period lookup by time | Protocols, networking |
| `SegmentIndex` | Addressing: `time → segment ref`, lazily | Fetching, appending |
| `Scheduler` | **The** loop: what to fetch next, in-flight budget | Protocols; how to append; how to parse |
| `NetworkClient` | Requests, retry, timeout, abort, throughput samples | What it is fetching |
| `MediaPipeline` | `MediaSource`, SourceBuffers, `timestampOffset`, append windows, `changeType`, EOS | Protocols, ABR, manifests |
| `BufferController` | Targets, eviction, gap detection and jumping, stall detection | How data arrives |
| `AbrController` | Given eligible representations + signals → chosen quality + reason | Networking, MSE, protocols |
| `TrackSelector` | Eligibility: codec support, language, role, user selection, config limits | Bitrate adaptation |
| `LiveEdge` | Edge, latency target, DVR window, refresh schedule, clock sync | Fetching, appending (it advises; the scheduler acts) |

Optional, separate entry points, excluded from the core bundle: `drm/`,
`text/`, `ts/` (transmux), `diag/`, `ads/`.

### Consolidations against the brief's suggested list

The brief offered a component list and invited consolidation. Taking it up:

- **`PlaybackSession` is internal only.** Developers never see it. Exposing it
  would be a second API surface for no gain.
- **No `Diagnostics` component.** Diagnostics is the typed event emitter. An
  optional `diag/` module *accumulates* events into a stats object; the core
  only emits.
- **No `PlatformAdapter` class.** It is a `CapabilityProfile` (data) plus a
  small quirks table. Adapter *code* is written only when a quirk needs
  behaviour, and then under the policy in §6.
- **`SegmentScheduler` and `SegmentIndex` stay separate** — addressing and
  fetching are genuinely different concerns, and `SegmentIndex` is the component
  with the hard memory constraint.
- **No factories, no registry, no DI container.** Optional modules are passed
  to the constructor as values (§5).
- **`LiveController` → `LiveEdge`**, demoted to advisory. It computes targets;
  it does not drive playback. This keeps live out of the scheduler's control
  flow, so live cannot break VOD.

That is 14 components for a player targeting the brief's full feature set.
For reference, Shaka has roughly 80 classes in its core.

---

## 4. Repository structure

```
src/
  core/
    player.ts              # public API; thin, delegating
    session.ts             # abort scope, generation, disposables
    state.ts               # state machine
    events.ts              # typed event map + emitter
    errors.ts              # KissError + code table
    config.ts              # schema, defaults, validation, presets
  model/
    timeline.ts            # Period[], lookup by time
    track.ts               # Track, Representation
    segment-index.ts       # TemplateIndex | ListIndex | RangeIndex
    types.ts
  net/
    client.ts              # fetch + XHR fallback, abort, timeout
    retry.ts               # bounded backoff + jitter, per-category policy
  media/
    pipeline.ts            # MediaSource + SourceBuffer lifecycle
    buffer-queue.ts        # serialised append/remove per SourceBuffer
    buffer-controller.ts   # targets, eviction, gaps, stalls
  stream/
    scheduler.ts           # the one loop
  abr/
    controller.ts
    estimator.ts           # fast + slow EWMA
  platform/
    capabilities.ts        # probing
    quirks.ts              # documented device quirks table
  parse/
    dash/                  # entry: kiss/dash
    hls/                   # entry: kiss/hls
  drm/                     # entry: kiss/drm   (widevine, playready, fairplay, clearkey adapters)
  text/                    # entry: kiss/text  (vtt, ttml/imsc1, cea)
  ts/                      # entry: kiss/ts    (MPEG-TS → fMP4, AVC+AAC only)
  diag/                    # entry: kiss/diag  (stats accumulator, debug overlay)
  ads/                     # entry: kiss/ads   (SCTE-35, DATERANGE, EventStream, EMSG)
  cai/                     # entry: kiss/cai   (client-side insertion: ad tag, VMAP/VAST, IMA)
  index.ts                 # entry: kiss       (everything, convenience)

test/
  unit/                    # per-module
  fixtures/manifests/      # real-world MPDs and playlists, committed
  conformance/             # golden-file parser tests
  integration/             # headless browser, mock network
  bench/                   # cross-player harness (see testing.md)

playground/                # separate package, not published with the library
docs/
```

Entry points are **real package exports**, not a plugin registry:

```ts
import { Player } from 'kissplayer/core'
import { dash }   from 'kissplayer/dash'
import { widevine } from 'kissplayer/drm'

const player = new Player(video, {
  parsers: [dash],
  drm: { systems: [widevine], servers: { 'com.widevine.alpha': url } },
})
```

Passing modules as values is simpler than a registry, honestly tree-shakable
(a bundler can see the module is unused), and makes the dependency visible at
the call site. If a parser for the requested type is not registered, the error
names the exact import to add.

Bundle **budgets**, enforced in CI (`size-limit`), stated as targets rather
than claims — §9 of [testing.md](testing.md) covers how they are measured:

| Build | Budget (min+gzip) |
|---|---|
| `core` + `dash` | 30 kB |
| `core` + `hls` | 32 kB |
| `core` + `dash` + `hls` + `drm` | 48 kB |
| everything | 75 kB |

---

## 5. Playback lifecycle

```mermaid
flowchart TD
    A["load(source)"] --> B["new Session<br/>(abort scope, generation++)"]
    B --> C["Capabilities.probe()<br/>cached per page"]
    C --> D["NetworkClient.request(manifest, session)"]
    D --> E["Parser: bytes → Timeline"]
    E --> F["TrackSelector: drop unsupported<br/>codecs, apply config limits"]
    F --> G{"encrypted?"}
    G -->|yes| H["DrmController.init()<br/>keys before first append"]
    G -->|no| I
    H --> I["MediaPipeline.open()<br/>MediaSource + SourceBuffers"]
    I --> J["AbrController.selectStartup()"]
    J --> K["Scheduler: init segments"]
    K --> L["Scheduler: first media segments"]
    L --> M["state → LOADED<br/>emit 'loaded'"]
    M --> N["Scheduler loop:<br/>fill to buffer.target"]
    N --> O["BufferController:<br/>evict behind, jump gaps"]
    N --> P["AbrController:<br/>adapt, emit reasoning"]
    N --> Q["LiveEdge:<br/>refresh manifest, hold latency"]
    O --> N
    P --> N
    Q --> N
    N --> R["unload() / destroy()"]
    R --> S["Session.dispose():<br/>abort in-flight, clear timers,<br/>close DRM, detach MSE,<br/>revoke object URL"]
```

Every arrow after `new Session` is inside that session's scope. Step `S` is
the only teardown path — there is exactly one, which is what the prototype's
four competing stop paths got wrong.

---

## 6. Playback state machine

Explicit, with validated transitions. An illegal transition throws in
development builds and is logged-and-ignored in production, so a state bug
surfaces in tests rather than becoming a silent wedge in the field.

```mermaid
stateDiagram-v2
    [*] --> IDLE
    IDLE --> LOADING: load()
    LOADING --> LOADED: manifest + init + first segments
    LOADING --> IDLE: unload()
    LOADING --> ERROR: fatal
    LOADED --> PLAYING: play()
    LOADED --> PAUSED: autoplay blocked
    PLAYING --> PAUSED: pause()
    PAUSED --> PLAYING: play()
    PLAYING --> BUFFERING: starvation
    BUFFERING --> PLAYING: target met
    PLAYING --> SEEKING: seek()
    PAUSED --> SEEKING: seek()
    SEEKING --> PLAYING: seek complete
    SEEKING --> PAUSED: seek complete, was paused
    PLAYING --> ENDED: end of stream
    ENDED --> SEEKING: seek()
    LOADED --> IDLE: unload()
    PLAYING --> IDLE: unload()
    PAUSED --> IDLE: unload()
    BUFFERING --> IDLE: unload()
    SEEKING --> IDLE: unload()
    ENDED --> IDLE: unload()
    ERROR --> IDLE: unload()
    ERROR --> LOADING: load()
    IDLE --> DESTROYED: destroy()
    ERROR --> DESTROYED: destroy()
    DESTROYED --> [*]
```

Two rules that remove whole bug classes:

- **`unload()` is legal from every state** and always reaches `IDLE`. A
  player that cannot be torn down from an unexpected state is a player that
  leaks on channel switch.
- **`DESTROYED` is terminal.** Every public method throws after it. No
  resurrection, no half-dead player holding a DRM session.

Recovery is modelled as transitions, not as a side channel: a recoverable error
re-enters `BUFFERING`, is counted against a bounded budget, and only escalates
to `ERROR` when the budget is spent ([errors.md](errors.md) §4).

---

## 7. Quirks policy

Old TVs need workarounds. Undocumented workarounds are how players become
unmaintainable, because nobody can ever tell whether one is still needed.

So every quirk entry carries its evidence, and a quirk without evidence is
deleted on sight:

```ts
{
  id: 'tizen-2017-no-changetype',
  match: (c) => c.platform === 'tizen' && c.version < 4,
  observed: '2024-11-14, Samsung UE49MU6220, Tizen 3.0',
  symptom: 'changeType() present but throws InvalidStateError on call',
  workaround: 'recovery.codecSwitch = "reload-buffer"',
  retest: '2026-01-01',
}
```

Three rules:

1. A quirk must name a **device, firmware and date**. "Some old TVs" is not an
   entry.
2. A quirk **sets configuration**; it does not branch playback code. The code
   path it selects must already exist and be reachable deliberately on any
   device, which means it is testable on a desktop.
3. A quirk past its `retest` date fails CI until someone re-tests it or extends
   it with a reason. Quirks expire; this is the mechanism that stops a 2016
   workaround from still firing in 2030.

Where a quirk genuinely needs behaviour rather than configuration, it goes in
`platform/quirks.ts` behind a named capability flag — never inline in a
component. `grep -r "tizen\|webos\|vidaa" src/` outside `platform/` is a CI
failure.

---

## 8. Critical self-review

The brief asks for this step explicitly, so here are the places this design is
most likely wrong, and what would change my mind.

**The single scheduler loop may not hold for low-latency.** Chunked CMAF and
LL-HLS want a long-lived streaming response being appended as bytes arrive,
which does not fit "fetch a segment, append it, pick the next". Resolution: the
scheduler gains the concept of a *subscription* — an in-flight request that
yields multiple appends — rather than parallel loops. This is a real extension
of the model and the main architectural risk in Phase 6. If it turns out to need
a second loop, Decision 3 is wrong for low-latency and should be scoped to
standard latency.

**`Timeline` could become a god object.** It owns periods, tracks and indexes.
The guard is that it has no behaviour beyond lookup: no fetching, no mutation
except live extension through one `extend(timeline)` method. If it grows a
third responsibility, split the period list from the track set.

**Normalising HLS into a period model has a cost.** HLS does not have periods;
it has discontinuity sequences, which are weaker — no guaranteed common
timeline across variants. Mapping them onto `Period` means the HLS parser must
synthesise period boundaries and may get it wrong on streams with inconsistent
discontinuity placement across variants. This is the main risk in Decision 1,
and it lands in Phase 2. The fallback is an explicit "unaligned variants" flag
on the timeline that disables mid-stream variant switching across a
discontinuity — correct, if suboptimal.

**Zero runtime dependencies is a constraint with a real cost**, mainly in
MPEG-TS transmuxing, where `mux.js` already solves the problem well. Accepting
the cost, scoped: our transmuxer targets AVC + AAC only, is an optional entry
point, and if it proves unreliable the honest move is to document
`mux.js` as a supported external option rather than ship a bad one.

**Where I would cut further if forced:** `ads/` and `ts/` are the two modules
whose absence would hurt least in a v1, and both are large. SSAI is largely
free once multi-period works (Decision 1), so the ads module is really just
marker parsing and events — keep it. MPEG-TS is the genuine candidate for
deferral or delegation.

#### Amendment, 2026-12-08: `ads/` covers server-side insertion only

The sentence above — "SSAI is largely free once multi-period works, so the
ads module is really just marker parsing and events" — is true and is also
the whole of what `ads/` was scoped to: SCTE-35, `EXT-X-DATERANGE`,
`EventStream`, `emsg`. **Client-side insertion was not in scope and is not
free.**

CAI is a second ad path, not a configuration of the first, and it inverts the
assumption the rest of the design leans on. Under SSAI the breaks are periods
in the manifest, so the playhead is stitched time and every indexed sidecar —
a BIF, a chapter list — needs converting. Under CAI the content manifest is
untouched, the playhead *is* source time, and the correct conversion is the
identity. A client that does both has to know which it is holding, and
choosing wrong fails by the accumulated ad duration rather than at once.

What that means for this layout:

- **It stays out of `core/`, `stream/`, `media/` and `abr/`,** by Decision 1.
  An ad tag is protocol-adjacent source resolution and the scheduler never
  learns what an ad is.
- **It is its own optional entry point, `kiss/cai`,** not a flag on
  `kiss/ads`. The two modules share an event family and nothing else: one
  parses markers out of media the player already has, the other fetches
  VMAP/VAST and plays media the content manifest never mentions.
- **It is the first module that is a third-party SDK rather than code here.**
  Client-side insertion in practice means Google IMA, native per platform —
  which sits against *zero runtime dependencies*. Defensible as an optional,
  natively linked module on the stacks that have a real SDK; not defensible
  on `mse`, where IMA is a script fetched from Google at runtime. That stack
  is a deliberate hold rather than a to-do.
- **One stack cannot have it at all.** Google ships IMA DAI for Roku and no
  client-side IMA SDK, and DAI *is* server-side insertion. Client-side ads on
  Roku are the Roku Advertising Framework, which is separate work.

Recorded as an amendment rather than an edit to the original text, because
the original was right about SSAI and the mistake would be reading it as a
claim about ads in general. The rules are in
[`contracts/client-side-ads`](../../contracts/client-side-ads/SKILL.md) and
the capabilities are gated as `cai.*` in
[`parity.json`](../../contracts/client-parity/parity.json).

**What this design does *not* improve on versus Shaka:** nothing about this
architecture makes decoding, DRM or HDR work better. Those are platform
capabilities. The claim is understandability, bundle size, memory and
lifecycle robustness — not playback quality on a device where Shaka already
works. Benchmarks will say which of those claims survive
([testing.md](testing.md)); none are asserted until they do.


#### Amendment, 2026-12-14: what the player is allowed to learn — a proposal

**Updated 2026-12-28: part of this amendment is now built, in ES5 rather than
in the module layout above.** `abr/controller.ts`, `abr/estimator.ts`,
`platform/capabilities.ts` and `platform/quirks.ts` are still entries in the
component map and nothing else. But the *shape* this amendment argues for
exists in `src/web/`: an estimator and a controller split apart
([`abr.js`](../../src/web/abr.js)), a replaceable strategy behind a registry
([`abr-hybrid.js`](../../src/web/abr-hybrid.js)), and the device-facts tier
below as a persisted profile ([`profile.js`](../../src/web/profile.js)) whose
contents now choose which strategy a television gets. See
[`docs/abr.md`](../abr.md) and [`contracts/abr`](../../contracts/abr/SKILL.md).

The amendment's own claim — *"the highest-value intelligence here is probably
not ABR at all; it is not making the same mistake twice on the same
television"* — is the part that was built first, and it is what the ABR reads
rather than the other way round.

What follows is the original record of the shape a learning player should have
*before* four stacks invent four answers, which is the only cheap moment to
decide it.

The motivating case is live channel switching, where every millisecond is a
manifest fetch, an init segment, a decoder negotiation and three upshifts the
viewer watches.

##### Three tiers, by how fast the evidence changes

| Tier | Lifetime | Examples |
|---|---|---|
| **Device facts** | once per firmware | the real decode ceiling, where `isTypeSupported` lied, whether `changeType` works, time-to-first-frame floor, the buffer level at which this set starts evicting |
| **Manifest facts** | per stream, free at parse | segment duration, ladder shape, init segment size, chunked CMAF or not, DVR window, segment availability ahead of the edge |
| **Network history** | continuous, decaying | a throughput *distribution* per network rather than one estimate, and a **startup prior** so the second session does not begin as blind as the first |

Conflating these is the failure. They have different lifetimes, different
storage, and different consequences when wrong: a bad device fact is wrong
forever, a bad network estimate is wrong for eight seconds.

**The device-fact corpus already exists.** `platforms/reports/` is a
committed, dated, schema-validated record of what each real device does -
built for the compatibility matrix, but it is a training set. Risk 1 below
("devices misreport `isTypeSupported`") is precisely the kind of fact that
should be *learned and persisted* rather than maintained by hand in a quirks
table that goes stale between releases.

##### The policy is a pure function. This is not negotiable

```
decide(deviceProfile, manifestFacts, networkHistory, bufferState) -> rendition
```

Evidence is persisted and messy; the decision taken from it is deterministic
and has no memory of its own. Three reasons, all of them this repository's
rather than general principle:

1. **Four stacks hand port every decision.** A policy that lives inside each
   implementation diverges silently - the failure
   [`contracts/`](../../contracts/README.md) exists to prevent.
2. **No performance claim without a committed benchmark report.** A player
   whose behaviour depends on unrecorded history cannot be benchmarked; two
   runs are not the same experiment.
3. **Decision 1.** Manifest facts reach `abr/` as a neutral struct. The moment
   the policy knows what a Period is, protocol knowledge has escaped the
   parser.

And it buys the test for free, in a shape already used here:
[`contracts/thumbnail-scrubbing/cases.json`](../../contracts/thumbnail-scrubbing/cases.json)
gates arithmetic with fixtures. **Given this evidence, every client must
choose this rendition** is the same gate, and it turns "the player learns"
from an assertion into something `./build.sh` can fail on.

##### Channel switching: preload the invariants, never the live media

A preloaded live segment is stale before the viewer presses the button. What
does not go stale is the manifest *shape*, the init segment, the decoder
configuration, and the rendition this device sustained on this network last
time. Cache those per channel and a switch skips two round trips and a
decoder negotiation.

- **Start at the learned rendition, not the ladder floor.** Most zap-time
  misery is three upshifts in the first eight seconds, every one of them a
  decision the device had already made correctly yesterday.
- **Prefetch one neighbour, not N.** Viewers zap sequentially, but a 2016
  Tizen set will not hold several warm pipelines. The number is one until a
  device report says otherwise.
- **Prefetch is strictly lower priority and strictly cancellable.** Otherwise
  zap time is bought with rebuffering on the channel they are actually
  watching, which is a worse trade in both directions. This is safe only
  because of Decision 2 - cancellation is structural - and attempting it
  before the scheduler exists would be the clearest way to prove that
  decision right the hard way.

##### Sequencing, and what is most valuable

Scheduler, then ABR controller, then the persisted device profile, then
preload. Learning is last because every tier above it is where the decisions
actually live, and because whether a learned policy helped is unanswerable
without the benchmark harness to compare against.

**The highest-value intelligence here is probably not ABR at all.** It is not
making the same mistake twice on the same television: a persisted device
profile, learned once, deterministic, cheap to test. ABR is where the
attention goes and the quirks table is where the field failures are.

**Not claimed:** that any of this is faster than Shaka, or than a fixed
policy. A learned startup rendition can be worse than a conservative constant
on a network whose history is unrepresentative - the second viewer on a shared
connection at 8pm is not the first viewer at 3am. Until
[testing.md](testing.md) has numbers, this is a design, and an adaptive design
is exactly the kind that reads as obviously correct and measures as neutral.

---

## 9. Known limitations and technical risks

Ordered by how likely they are to hurt.

| # | Risk | Impact | Mitigation |
|---|---|---|---|
| 1 | **Old Tizen/webOS MSE behaviour is undocumented and inconsistent.** Buffer caps, `changeType` support and append behaviour vary by firmware, and devices misreport `isTypeSupported` | Can invalidate design assumptions late | Physical device testing from Phase 1, not Phase 5. Quirks policy (§7). Compatibility matrix separates verified from theoretical |
| 2 | **FairPlay is not standard EME on older Safari/iOS.** Needs `webkitneedkey` + a different key/cert flow | DRM module is not uniform across systems | Isolate per-system adapters behind one interface. Accept that FairPlay's adapter is larger. Target modern EME FairPlay first; legacy flow is explicitly out of scope for v1 |
| 3 | **Low-latency needs `ReadableStream` on the fetch response**, absent on most target TVs | LL support will be desktop/modern-TV only | Capability-gated. Documented fallback to standard latency. Never a hard failure |
| 4 | **The HLS-to-period mapping may be wrong on real streams** (§8) | Phase 2 rework | Build the conformance corpus from real-world playlists before writing the parser; golden-file tests |
| 5 | **8-hour playback** accumulates `timestampOffset` drift, eviction edge cases and GC pressure | Field failures that no unit test catches | Long-duration soak test in CI from Phase 1, on a real device per release |
| 6 | **MPEG-TS transmuxing is a large body of fiddly work** | Schedule risk in Phase 7 | Scoped to AVC+AAC, optional, deferrable without affecting anything else |
| 7 | **CEA-608/708 requires SEI NAL parsing** inside media segments | Couples text extraction to codec bitstream details | Optional module; only module permitted to parse elementary streams; absence degrades to "no captions", never an error |
| 8 | **Benchmark harness could become a maintenance burden** larger than the player | Effort sink | Four fixed scenarios, pinned competitor versions, run on release not on commit |
| 9 | **ES5 legacy build needs `Promise`** and the player is promise-shaped throughout | Polyfill weight on the most constrained devices | Single small `Promise` polyfill in the legacy bundle only; measured against the budget. No `async/await` downlevel helpers in hot paths |
| 10 | **A learned policy is non-deterministic unless the evidence is separated from the decision** (§8 amendment, 2026-12-14) | Unreproducible bugs, unbenchmarkable claims, four stacks drifting | Policy is a pure function over persisted evidence; fixture-gated the way `cases.json` gates the time-base arithmetic. Evidence may be messy; the decision may not |

**Explicitly out of scope for v1**, so the roadmap does not pretend otherwise:
software video decoding; a UI layer or skin; MSS (Smooth Streaming); RTMP or
WebRTC; client-side ad stitching; DRM proxying; offline/persistent download
(persistent *licences* are in scope where the platform supports them, storage
is not); HbbTV's broadcast-side APIs (the brief's HbbTV target is read as "the
HbbTV browser runs the player", not "we implement HbbTV").

---

## 10. The questions, answered

The brief asks these be applied continuously. Applied to this proposal:

**Is this abstraction necessary?** The ones removed: factories, registry, DI
container, `PlatformAdapter` class, `Diagnostics` class, public session, and a
tracker interface hierarchy. The ones kept each have a named second
implementation or a named test seam: `Parser` (DASH, HLS), `SegmentIndex`
(template, list, range), DRM system adapter (Widevine, PlayReady, FairPlay,
ClearKey), `NetworkClient` (fetch, XHR, and mock in tests), ABR strategy (user
override is an explicit requirement).

**Can this be simpler?** 14 components, one loop, one teardown path, one time
base, one error type. The honest answer is that `drm/` and `ts/` are
irreducibly complex because the specifications are, and §8 says where I would
cut.

**Does this improve playback reliability?** Decision 2 removes the
stale-response bug class structurally. The bounded-recovery model
([errors.md](errors.md) §4) removes recovery loops. Neither is a guess; both
target failures the prototype demonstrates.

**What happens on a low-powered Smart TV?** `TemplateIndex` keeps an 8-hour
DASH stream as a handful of timeline runs rather than ~14,400 segment objects
([data-model.md](data-model.md) §3). One in-flight request. No polling — events
only. `legacy-tv` preset caps buffer and concurrency. Measured, not assumed:
memory is a benchmark metric, not a design claim.

**What happens after eight hours?** Bounded queues everywhere, eviction behind
the playhead by `buffer.behind`, no retained `ArrayBuffer` after append, and a
soak test that fails CI on heap growth beyond a threshold.

**What happens when the network fails?** Per-category retry policy with bounded
backoff and jitter; manifests and segments differ. Permanent failures (404,
410) are not retried. CDN failover through content steering or a configured
fallback list. The player emits a recoverable error and keeps playing from
buffer; it only escalates when the budget is spent.

**What happens when the user switches channels rapidly?** Decision 2, and it is
a Phase 1 test: 50 `load()` calls 100 ms apart must end with exactly one live
session, zero leaked listeners, timers or object URLs, and playing video.

**Are we introducing complexity for a hypothetical future requirement?** The
multi-period model is the one place this could be argued, since Phase 1 only
needs single-period VOD. It is justified because it is not speculative — it is
how Phase 2 (HLS discontinuities), Phase 3 (live) and Phase 7 (SSAI) all work,
and retrofitting a period concept later is exactly what the prototype tried and
abandoned. Everything else is built in the phase that needs it.
