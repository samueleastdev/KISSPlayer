# Testing and Benchmark Strategy

The prototype had no tests, which is why adding live silently broke VOD and why
nobody could tell. Tests here are the mechanism that makes the phased roadmap
possible at all: **a phase cannot begin while the previous phase's tests are
red.**

---

## 1. Layers

| Layer | Runner | Speed | Covers |
|---|---|---|---|
| Unit | Vitest, jsdom | < 5 s | Pure logic: parsers, segment indexes, ABR, state machine, config validation, retry policy |
| Conformance | Vitest + golden files | < 10 s | Real manifests → expected `Timeline`, as committed JSON |
| Integration | Playwright, headless Chrome | < 60 s | Real MSE, mock network, full lifecycle |
| Soak | Playwright, nightly | hours | 8-hour playback, leak detection |
| Device | Manual + harness | per release | Physical TVs |
| Benchmark | Playwright, per release | ~20 min | Against Shaka, hls.js, dash.js |

### What is deliberately *not* tested

Per the standard's §16 — no tests that assert a private method was called, and
no tests written to raise coverage. The target is **behaviour at the component
boundary**: given this manifest, this timeline; given this bandwidth trace,
these quality switches.

## 2. The parts that make this testable

Three design decisions exist substantially to make testing cheap. If testing
were not a requirement, the design would be different, and that is worth being
explicit about:

**Parsers are pure functions.** `(bytes, url) => Timeline`. No network, no
player, no DOM. A conformance test is a fixture file and a golden JSON file.
Adding a real-world manifest that broke in the field is a two-file commit,
which means the corpus actually grows.

**`NetworkClient` is one small interface.** The mock implementation serves
fixtures, injects latency, drops requests, returns 500s, and replays recorded
bandwidth traces. Everything downstream of it is testable without a server.

**ABR is a pure function.** `(candidates, bandwidth, buffer, …) => choice`
([configuration.md](configuration.md#custom-abr)). So ABR is tested by
simulation rather than by playing video: feed a recorded bandwidth trace, assert
on switch count, time at each quality, and rebuffer events. Thousands of
simulated minutes per second of CPU.

### Stats surface

`getStats()`, which is also the benchmark measurement surface:

```ts
interface Stats {
  mode: 'mse' | 'native'
  timeToFirstFrameMs: number | null
  startupDurationMs: number | null
  currentBitrateBps: number | null
  estimatedBandwidthBps: { fast: number; slow: number }
  width: number | null; height: number | null
  bufferAheadSeconds: number; bufferBehindSeconds: number
  rebufferCount: number; rebufferDurationMs: number
  qualitySwitchCount: number; qualitySwitchUpCount: number
  droppedFrames: number; totalFrames: number
  liveLatencySeconds: number | null
  segmentDownloadMs: { p50: number; p95: number; count: number }
  manifestDownloadMs: { p50: number; p95: number; count: number }
  drmAcquisitionMs: number | null
  errorCount: number; recoveryCount: number
  sessionDurationMs: number
  estimatedBufferBytes: number
}
```

Percentiles rather than averages, because p95 segment time is what predicts
rebuffering and an average hides it. Computed over a bounded reservoir (256
samples) so an 8-hour session does not accumulate.

## 3. Critical test scenarios

These exist because they are the failures that actually ship. Each is a Phase 1
exit criterion.

### Rapid channel switching
```
50 × load(differentSource) at 100 ms intervals, then assert:
  ✓ exactly one active session
  ✓ zero in-flight requests from prior sessions
  ✓ zero leaked event listeners (counted via a wrapped addEventListener)
  ✓ zero leaked timers
  ✓ zero un-revoked object URLs
  ✓ zero DRM sessions from prior loads
  ✓ video is playing the last-requested source
```
This is the single most valuable test in the suite: it is the direct check on
[Decision 2](README.md#decision-2--cancellation-is-structural-not-a-convention),
and it is the bug class the prototype demonstrates.

### Load / unload cycling
```
200 × (load → play 2 s → unload), then assert:
  ✓ heap growth < 5 MB over the run (after forced GC)
  ✓ listener count returns to baseline
  ✓ SourceBuffer count is zero
```

### Long-duration soak
```
8 hours of live playback:
  ✓ heap growth < 20 MB total
  ✓ segment index object count bounded (DVR eviction working)
  ✓ no timestampOffset drift: |currentTime − expected| < 100 ms
  ✓ latency held within live.catchUpToleranceSeconds
  ✓ rebuffer count < 3
```

### Network failure matrix
| Scenario | Expected |
|---|---|
| Segment 503, recovers on attempt 2 | No visible interruption |
| Segment 404, permanent | Not retried; representation excluded; playback continues |
| Manifest refresh fails 3× then recovers | Playback continues from buffer throughout |
| Primary CDN dies entirely | Failover to fallback, one brief rebuffer |
| Bandwidth 5 Mbps → 200 kbps instantly | Downswitch within 2 segments, no rebuffer |
| Offline 30 s, then online | Resumes without a fatal error |
| All CDNs fail | `NETWORK_ALL_CDNS_FAILED`, fatal, clean state |

### MSE edge cases
`QuotaExceededError` under a forced tiny buffer; `MediaSource` closed
externally mid-playback; append during an active seek; overlapping segments
after a representation switch; a gap between segments; codec change at a period
boundary both with and without `changeType`; end-of-stream exactly at a segment
boundary.

### Discontinuity and period transitions
AVC→HEVC at a period boundary; audio channel count change; HLS discontinuity
with a timestamp reset; multi-period with a mid-roll SSAI break; a zero-duration
period (which real packagers do emit).

## 4. Fixture corpus

Committed, not generated, and not fetched at test time — a test suite that needs
the internet is a test suite that fails on a train.

```
test/fixtures/manifests/
  dash/vod-single-period-cmaf.mpd
  dash/vod-multi-period-ssai.mpd
  dash/live-segmenttimeline.mpd
  dash/live-segmenttemplate-duration.mpd
  dash/live-low-latency.mpd
  dash/drm-widevine-playready-cenc.mpd
  dash/drm-cbcs.mpd
  dash/malformed-*.mpd            ← must fail predictably, never hang
  hls/vod-master.m3u8
  hls/live-discontinuity.m3u8
  hls/ll-hls-parts.m3u8
  hls/fairplay.m3u8
  traces/              ← recorded bandwidth traces for ABR simulation
    4g-mobile-commute.json
    wifi-congested-evening.json
    tv-ethernet-stable.json
    cliff-5mbps-to-200kbps.json
```

Every manifest that ever caused a field bug joins this corpus with a comment
naming the packager and date. That is how a parser stops regressing.

The `malformed-*` fixtures encode the brief's §21 requirement: each asserts a
specific `KissError` code and a bounded failure time. "Fails predictably" means
a named error, not a hang and not a crash.

## 5. Cross-player benchmark harness

The brief is explicit that superiority may not be claimed without reproducible
benchmarks. So the harness is built in Phase 2 — early enough to inform the
design, before any claim is made publicly.

```
test/bench/
  scenarios/          4 fixed scenarios (below)
  players/            adapters: kiss, shaka, hls.js, dash.js — pinned versions
  runner.ts           Playwright + CDP for CPU/memory/network
  report.ts           markdown + JSON output, committed per release
```

Four scenarios only, chosen to cover the behaviours that differ. More scenarios
would make the harness the larger project, which [README §9 risk 8](README.md#9-known-limitations-and-technical-risks) flags:

1. **VOD startup** — 10 min DASH, stable 10 Mbps. Measures startup, memory, bundle.
2. **Degrading network** — the `cliff` trace. Measures rebuffering, ABR stability, recovery.
3. **Live with DVR** — 30 min live, seeks and return-to-edge. Measures latency, seek time.
4. **Channel switching** — 20 switches across 4 sources. Measures switch time and leaks.

### Metrics

| Metric | Method |
|---|---|
| Time to first frame | `loadstart` → first `timeupdate` with `currentTime > 0` |
| Bundle size | `size-limit`, min+gzip, equivalent feature sets |
| Peak JS heap | CDP `Memory.getAllTimeSamplingProfile` |
| Heap after 8 h | Forced GC, then `performance.memory` |
| CPU | CDP `Profiler`, mean % over steady state |
| Rebuffer ratio | Stall time ÷ playback time |
| ABR stability | Switch count, plus time-weighted mean bitrate |
| Live latency | Mean and p95 deviation from target |
| Switch time | `load()` → first frame of the new source |

### Rules the harness enforces

1. **Equivalent feature sets.** Comparing our DASH-only bundle against full
   Shaka is dishonest; the adapter builds each competitor to the smallest
   configuration that supports the scenario, and the report states it.
2. **Pinned competitor versions**, recorded in the report. Competitors improve.
3. **Same network conditions**, via a recorded trace replayed through CDP — not
   a live CDN.
4. **Five runs, median reported**, with the spread shown.
5. **Published whether or not we win.** The report is committed per release. A
   benchmark harness that only publishes favourable results is marketing, and
   the repo is open source — anyone can run it.

## 6. CI gates

| Gate | Threshold | Runs |
|---|---|---|
| Unit + conformance | 100% pass | every commit |
| Integration | 100% pass | every commit |
| Bundle budget | per [README §4](README.md#4-repository-structure) | every commit |
| Dead code (`ts-prune`) | zero unused exports | every commit |
| Import boundaries | no protocol imports in `core`/`stream`/`media`/`abr`; no platform strings outside `platform/` | every commit |
| No `__awaiter` in hot paths | zero | every commit |
| Error-context sanitisation | every construction site | every commit |
| Quirk expiry | no entry past `retest` | every commit |
| Soak | thresholds in §3 | nightly |
| Benchmark | no regression > 10% vs previous release | per release |
| Device matrix | first four rows Verified | per release |

The import-boundary and dead-code gates are the two that enforce architecture
rather than correctness. They exist because [Decision 1](README.md#decision-1--protocol-knowledge-stops-at-the-parser)
and the dead-code lesson from the prototype are both things that erode silently
under deadline pressure, and a review comment is not a strong enough mechanism.
