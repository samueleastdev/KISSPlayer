# Phased Implementation Roadmap

Two rules, both learned from the prototype's failure
([README §2](README.md#2-why-the-previous-attempt-failed-and-what-changes)):

1. **Every phase ends with a player that genuinely works** for its scope. Not a
   skeleton with stubs, not "works except". If a capability is not in the
   phase's scope, the player reports it as unsupported with a clear error rather
   than half-implementing it.
2. **A phase cannot begin while the previous phase's gates are red.** This is
   the ratchet. Without it, breadth outruns correctness, which is exactly what
   happened before.

Effort is given in relative weight, not dates — dates on an unstaffed
open-source project are fiction.

---

## Phase 1 — Lifecycle correctness (weight: 4)

**Scope:** clear fMP4/CMAF DASH VOD, single and multi-period, fixed quality.
No ABR, no HLS, no live, no DRM.

ABR is deliberately absent. Phase 1's deliverable is not playback — it is a
**provably correct lifecycle**, and adding adaptation would obscure whether
teardown is clean.

Built: `core/` (player, session, state, events, errors, config), `model/`,
`net/client.ts` + `retry.ts`, `media/` (pipeline, buffer-queue,
buffer-controller), `stream/scheduler.ts`, `platform/capabilities.ts`,
`parse/dash/`.

Multi-period is in Phase 1, not deferred. It is the period model from
[Decision 1](README.md#decision-1--protocol-knowledge-stops-at-the-parser), and
retrofitting periods later is precisely what the prototype attempted and
abandoned.

**Gates:**
- Rapid channel switching (50 loads) — all seven assertions
- Load/unload cycling (200 cycles) — heap growth < 5 MB
- 8-hour soak on VOD loop
- Multi-period transition including a codec change
- `QuotaExceededError`, `MediaSource` closed, append-during-seek
- Conformance: 10+ real DASH VOD manifests
- Bundle: `core` + `dash` ≤ 30 kB gzip
- **One legacy Tizen and one legacy webOS device playing, with recorded results**

That last gate is the one most likely to be argued away under time pressure.
It is where a design assumption would break, and discovering that in Phase 5
means a rewrite — so it is a Phase 1 gate.

## Phase 2 — HLS, ABR, seeking, tracks (weight: 4)

**Scope:** HLS VOD (incl. discontinuities), adaptive bitrate, seeking, audio
and video track selection, the benchmark harness.

Built: `parse/hls/`, `abr/`, seek handling in the scheduler, `TrackSelector`,
`test/bench/`.

The benchmark harness lands here rather than in Phase 8 so its results can
still change the design. Built last, it can only grade what was already
decided.

The HLS discontinuity → `Period` mapping is the phase's main risk
([README §8](README.md#8-critical-self-review)). Mitigation: build the
real-world playlist corpus **before** writing the parser.

**Gates:**
- ABR simulation across all four bandwidth traces: no oscillation (< 1 switch
  per 10 s at steady bandwidth), downswitch within 2 segments on the cliff trace
- Seek accuracy within 100 ms across 100 random seeks, VOD, both protocols
- HLS discontinuity with timestamp reset plays through
- Mid-playback audio track switch with no video interruption
- Conformance: 10+ real HLS playlists
- Benchmark baseline recorded against Shaka, hls.js, dash.js
- Phase 1 gates still green

## Phase 3 — Live, DVR, time-shift (weight: 3)

**Scope:** DASH and HLS live, DVR, seek-to-live, manifest refresh, clock sync,
catch-up, live window expiry.

Built: `LiveEdge`, `Timeline.extend()`, refresh scheduling, DVR eviction in
`SegmentIndex`, `UTCTiming` / program-date-time.

Live is where the prototype stopped. The structural difference: `LiveEdge` is
**advisory** — it computes targets, the scheduler acts. So the live code path
cannot break VOD, and that is testable by keeping every Phase 1 and 2 gate
green.

**Gates:**
- 8-hour live soak: latency held, bounded memory, no drift
- Manifest refresh failure then recovery, playback continuous
- Live window expiry → seek to edge
- DVR seek to window start and back to edge
- Clock drift injection (±60 s) handled
- Phase 1 and 2 gates still green

## Phase 4 — DRM (weight: 3)

**Scope:** Widevine, PlayReady, ClearKey, modern-EME FairPlay. CENC and CBCS,
multi-DRM manifests, key rotation, persistent licences where supported.

Built: `drm/` — one interface, one adapter per key system.

Legacy FairPlay (`webkitneedkey`) is **out of scope**
([README §9 risk 2](README.md#9-known-limitations-and-technical-risks)) and
documented as such rather than half-built.

**Gates:**
- Playback on each of Widevine, PlayReady, ClearKey against public test vectors
- CBCS and CENC
- Multi-DRM manifest selects per `drm.preferredSystems`
- Key rotation through a rotation boundary
- Licence failure is bounded and not retried when permanent
- **Security test: no key, challenge, licence, token or header appears in any
  error, event or log at any level** — automated over every construction site
- Bundle: clear-content build contains zero DRM code (asserted by inspection)
- Phases 1–3 gates still green

## Phase 5 — Legacy TV hardening (weight: 3)

**Scope:** the full device matrix, quirks, legacy builds, platform recovery.

Built: `platform/quirks.ts` populated with dated evidence, legacy/IIFE builds,
`Promise` polyfill, presets finalised against measurements.

Phase 5 is where the quirks table *fills up*, not where device testing begins —
that started in Phase 1. The work here is breadth across models.

**Gates:**
- Matrix rows for Tizen 4–5, webOS 4–5 promoted to Verified with dated records
- Legacy IIFE build runs on webOS 3 / Tizen 2.4
- App suspend/resume recovers
- `lowMemoryTv` preset validated on a real entry-level TV
- Every quirk carries device, firmware, date and a `retest` date
- Phases 1–4 gates still green

## Phase 6 — Low latency and modern codecs (weight: 3)

**Scope:** LL-HLS (parts, blocking reload, delta playlists, preload hints),
LL-DASH (chunked CMAF, `availabilityTimeOffset`, Producer Reference Time),
AV1 / VP9 / HEVC selection, HDR10 / HLG / Dolby Vision.

This phase tests the scheduler's **subscription** extension
([README §8](README.md#8-critical-self-review)) — one request yielding multiple
appends. If that proves to need a second loop, Decision 3 is wrong for low
latency, and the honest outcome is to scope low latency to a distinct path and
say so here.

**Gates:**
- LL-DASH sustains < 3 s latency on a capable device
- LL-HLS with parts sustains < 3 s
- Device without streaming responses falls back to standard latency **silently
  and correctly** — capability, never error
- HDR selection correct on a capable device; graceful SDR exclusion elsewhere
- Phases 1–5 gates still green

## Phase 7 — Subtitles, ads, transmux, diagnostics (weight: 4)

**Scope:** `text/` (WebVTT, TTML/IMSC1, segmented, CEA-608/708), `ads/`
(SCTE-35, DATERANGE, EventStream, EMSG, ID3), `ts/` (MPEG-TS → fMP4), `diag/`
(stats accumulator, debug overlay), the playground.

Four independent modules, parallelisable, none blocking the others. SSAI needs
almost nothing new — multi-period has worked since Phase 1, so the ads module
is marker parsing and event emission.

`ts/` is the deferral candidate
([README §8](README.md#8-critical-self-review)): AVC + AAC only, and if it
cannot be made reliable the honest move is to document `mux.js` as a supported
external option.

**Gates:**
- WebVTT and IMSC1 render, including segmented delivery
- CEA-608 extracted from a real stream
- SSAI break emits `event` with correct timing; ad period flagged
- MPEG-TS HLS plays (AVC+AAC)
- Debug overlay usable on a TV via remote control
- Phases 1–6 gates still green

## Phase 8 — Hardening and benchmarking (weight: 2)

**Scope:** optimisation against measurements, full cross-player benchmark
report, API freeze, 1.0.

Built: nothing new. Profile-guided optimisation, documentation completion,
published benchmark report.

**Gates:**
- Full benchmark report published for all four scenarios, win or lose
- All bundle budgets met
- Every public API documented with an example
- Configuration reference matches the implementation (generated from source, so
  it cannot drift)
- Full matrix status recorded, Verified vs Theoretical honest
- API reviewed for 1.0 stability

---

## What ships when

| | 1 | 2 | 3 | 4 | 5 | 6 | 7 | 8 |
|---|---|---|---|---|---|---|---|---|
| DASH VOD | ✅ | | | | | | | |
| Multi-period / SSAI timeline | ✅ | | | | | | | |
| HLS VOD | | ✅ | | | | | | |
| ABR | | ✅ | | | | | | |
| Seeking, track selection | | ✅ | | | | | | |
| Live, DVR | | | ✅ | | | | | |
| DRM | | | | ✅ | | | | |
| Legacy TV verified | | | | | ✅ | | | |
| Low latency, HDR | | | | | | ✅ | | |
| Subtitles, ads, TS | | | | | | | ✅ | |
| Benchmarked 1.0 | | | | | | | | ✅ |

**Usable earlier than 1.0:** Phase 2 is already a real player for clear VOD on
modern browsers — the commonest integration there is. Phase 4 covers most
commercial OTT VOD. Phase 5 is the point of commercial deployment on TVs.

## Honesty commitments

Written here so they are checkable, since this is the part of a roadmap that
usually quietly erodes:

1. **No phase is marked complete with failing gates.** Not "complete with known
   issues".
2. **No placeholder claimed as working.** Out of scope returns a clear
   unsupported error.
3. **No performance claim without a committed benchmark report.**
4. **No matrix row Verified without a dated device test record.**
5. **Dead code fails the build.** `ts-prune`, every commit. The prototype's 300
   lines of abandoned scaffolding is the precedent being guarded against.
6. **A phase that reveals the architecture is wrong updates these documents
   first.** A design doc that no longer describes the code is worse than none,
   because it misleads with authority.
