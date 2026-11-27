# Internal Data Model

The model every parser produces and every downstream component consumes. It is
the mechanism behind [Decision 1](README.md#decision-1--protocol-knowledge-stops-at-the-parser):
if this model is right, nothing downstream needs protocol knowledge.

---

## 1. Shape

```
Timeline
 └── Period[]                 one per DASH Period / HLS discontinuity sequence
      ├── start, duration
      ├── Track[]             one per selectable audio/video/text rendition
      │    ├── kind, language, role, label
      │    ├── Representation[]   quality variants of that track
      │    │    ├── codec, bandwidth, width/height, frameRate, hdr
      │    │    ├── init: InitRef
      │    │    └── index: SegmentIndex   ← lazy, see §3
      │    └── encryption?: EncryptionInfo
      └── events: TimedEvent[]  SCTE-35, EventStream, DATERANGE
```

```ts
interface Timeline {
  readonly live: boolean
  readonly periods: readonly Period[]
  readonly duration: number | null        // seconds; null for live
  readonly dvrWindow: number | null       // seconds; null for VOD
  /** Wall-clock anchor. DASH availabilityStartTime, HLS EXT-X-PROGRAM-DATE-TIME. */
  readonly anchor: number | null          // epoch ms
  /** Set when HLS variants have inconsistent discontinuity placement. */
  readonly unalignedVariants: boolean

  periodAt(time: number): Period | null
  /** Live update. Returns a new Timeline; never mutates. */
  extend(next: Timeline): Timeline
}

interface Period {
  readonly id: string
  readonly start: number                  // presentation seconds
  readonly duration: number | null        // null = until next period / live edge
  readonly tracks: readonly Track[]
  readonly events: readonly TimedEvent[]
  /** True when this period is an SSAI ad break. Set from markers, not guessed. */
  readonly ad: boolean
}

interface Track {
  readonly id: string
  readonly kind: 'video' | 'audio' | 'text'
  readonly language: string | null        // BCP-47
  readonly role: TrackRole                // 'main' | 'alternate' | 'commentary'
                                          // | 'description' | 'subtitle'
                                          // | 'caption' | 'forced' | 'sign'
  readonly label: string | null
  readonly representations: readonly Representation[]
  readonly encryption: EncryptionInfo | null
}

interface Representation {
  readonly id: string
  readonly bandwidth: number              // bits per second
  readonly codec: string                  // RFC 6381, e.g. 'avc1.640028'
  readonly mimeType: string               // 'video/mp4' | 'audio/mp4' | ...
  readonly width: number | null
  readonly height: number | null
  readonly frameRate: number | null
  readonly hdr: 'sdr' | 'hdr10' | 'hlg' | 'dolby-vision'
  readonly channels: number | null        // audio
  readonly init: InitRef | null
  readonly index: SegmentIndex
}
```

### Why this exact shape

**`Period` unifies DASH periods and HLS discontinuities.** Both mean: a span
with its own initialisation, codec, timestamp base and encryption. Modelling
them once means multi-period DASH, HLS discontinuities and SSAI ad insertion
are the same code path — a Phase 1 capability rather than three later features.

**`Track` separates *selectable* from *adaptive*.** A `Track` is what a user
picks (English audio, forced subtitles). A `Representation` is what ABR picks
(the 3 Mbps rendition). Conflating them is why track and quality selection are
tangled in some players: `TrackSelector` owns tracks, `AbrController` owns
representations within the selected track, and they never need to negotiate.

**`bandwidth` is bits per second, always.** Named with its unit. The prototype
compared mebibits against megabits in its ABR decision function and was
silently 4.9% wrong; a unit in the field name is the cheapest possible fix.

**`Timeline.extend()` returns a new timeline.** Live manifest refresh is a
pure function, so it is testable with two fixture manifests and no player. The
prototype mutated trackers in place from the refresh path, which is why its
refresh code drifted out of sync with the class it called.

---

## 2. Time

One rule, because timeline confusion is the most expensive class of bug in
streaming players:

> **Every time value in the model and the public API is presentation seconds
> on the `HTMLMediaElement` timeline.**

Conversion from protocol time to presentation time happens in exactly two
places and nowhere else:

| Conversion | Where | Why there |
|---|---|---|
| timescale ticks → seconds | the parser | The only component that has seen a timescale |
| presentation seconds → SourceBuffer time | `media/pipeline.ts`, via `timestampOffset` | The only component that touches a SourceBuffer |

So: no component except the parser sees a timescale, and no component except
the pipeline sees a `timestampOffset`. Segment references carry period-relative
times; the pipeline adds `period.start` as the offset at a period boundary.

Wall-clock conversion (`Timeline.anchor`) is used only by `LiveEdge`, for
latency targets, `availabilityTimeOffset` and `UTCTiming`. It never enters
scheduling or buffering, which operate purely in presentation seconds.

---

## 3. SegmentIndex — the memory decision

Addressing is deliberately an **interface with lazy implementations**, not an
array. This is the most consequential decision for Smart TV memory.

```ts
interface SegmentIndex {
  readonly first: number                     // lowest valid index
  readonly last: number                      // highest; grows for live
  find(time: number): number | null          // presentation seconds → index
  get(index: number): SegmentRef | null      // constructed on demand
  /** Live DVR: drop addressing below `time`. Bounded memory. */
  evictBefore(time: number): void
}

interface SegmentRef {
  readonly index: number
  readonly start: number                     // period-relative seconds
  readonly end: number
  readonly url: string
  readonly byteRange: readonly [number, number] | null
  readonly partial: boolean                  // LL-HLS part / CMAF chunk
  readonly independent: boolean              // safe to start/switch here
}
```

`SegmentRef` objects are **constructed on demand and not retained**. The index
stores addressing *rules*; it does not store segments.

### Three implementations, each matching a real manifest form

| Implementation | Source | Storage | `get()` |
|---|---|---|---|
| `TemplateIndex` | DASH `SegmentTemplate` + `SegmentTimeline` or `@duration` | the `S` runs: `{t, d, r}[]` | O(log runs) |
| `ListIndex` | HLS media playlist, DASH `SegmentList` | one array of refs | O(1) |
| `RangeIndex` | single-file fMP4 + `sidx`, HLS byte-range | the parsed `sidx` | O(log n) |

### The number that justifies it

An 8-hour DASH stream, 2-second segments, 5 video representations:

| | Segment objects retained |
|---|---|
| Materialised list (what the prototype does via `buildList`) | 72,000 |
| `TemplateIndex` | **the `S` runs — typically 1–3 per representation** |

A typical encoder emits one `S` element with `@r` for the whole programme, so
the index is a handful of objects regardless of duration. At roughly 120 bytes
per retained object, that is ~8.6 MB versus a few hundred bytes — on a device
with 200–500 MB of total application memory, with slow GC.

HLS is less fortunate: its playlist *is* a list, so `ListIndex` is unavoidable
for the active variant. Two mitigations: variant playlists are fetched lazily
(only the playing variant is held, which is also how HLS is designed to work),
and for live, `evictBefore()` bounds the list to the DVR window.

---

## 4. Encryption

Parsed, normalised, and carried on the track — but never interpreted by the
core. If `drm/` is not imported, this data is simply unused, which is what
makes DRM honestly tree-shakable.

```ts
interface EncryptionInfo {
  readonly scheme: 'cenc' | 'cbcs' | 'cbc1' | 'cens'
  readonly keyIds: readonly string[]            // hex
  readonly systems: readonly {
    readonly systemId: string                   // UUID, lowercase, no dashes
    readonly initData: Uint8Array | null        // PSSH box
    readonly initDataType: 'cenc' | 'keyids' | 'webm'
    readonly licenceUrl: string | null          // manifest-supplied default
  }[]
}
```

Normalising the UUID matters: DASH `ContentProtection@schemeIdUri` and an HLS
`#EXT-X-KEY` reach this field in different formats, and comparing them
inconsistently is a classic source of "DRM works on one protocol only".

---

## 5. Timed events

One type for every marker format, because consumers care about *when something
happens*, not which specification spelled it.

```ts
interface TimedEvent {
  readonly source: 'scte35' | 'emsg' | 'eventstream' | 'daterange' | 'id3'
  readonly id: string
  readonly start: number                  // presentation seconds
  readonly duration: number | null
  readonly schemeId: string | null
  readonly payload: Uint8Array | string | null   // raw; never interpreted
}
```

The core emits these and does nothing else with them. Ad decisioning,
SCTE-35 splice parsing and IMA integration live in `ads/` or in application
code. This is the boundary that keeps advertising — the most
vendor-churning part of the industry — out of the playback engine.

---

## 6. What this model deliberately omits

Checked against the brief, these were considered and left out:

- **No `codecs` string on `Track`.** It lives on `Representation`, because a
  track's representations can differ in codec (AVC and HEVC in one track).
- **No `bitrate` ranges or averages on `Track`.** Derivable; storing it creates
  a second source of truth to keep in sync.
- **No parent pointers** (`representation.track`, `period.timeline`). Cycles
  defeat structured cloning and make the model awkward to snapshot for
  diagnostics. Consumers pass context down.
- **No mutable fields.** Everything is `readonly`; live updates produce a new
  `Timeline` via `extend()`. This is what makes "who owns this state" answerable
  — the session owns exactly one `Timeline` reference, and replaces it.
- **No protocol remnants**: no `@timescale`, no `EXT-X-` fields, no
  `availabilityStartTime` in raw form. If a downstream component needs one, that
  is evidence the normalisation is incomplete, and the fix is to normalise it
  rather than to pass it through.
