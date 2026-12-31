# Segment size against advertised bitrate — measured

**First-party measurement, 2026-12-29. Chrome on macOS, four distinct DASH
sources over the public internet. Reproducible: the method is below and runs in
the harness page.**

> Unlike the two vendor articles beside it in this directory, **nothing here is
> somebody else's number.** Every figure was produced by downloading real
> segments and dividing. It is cited as evidence by
> [`contracts/abr`](../../contracts/abr/SKILL.md), which is what the repository's
> rule requires of a claim like this.

## What was under test

`contracts/abr`'s hybrid strategy refuses a climb unless the buffer could
absorb a segment **larger than the manifest advertises**:

```
predicted = bitrate × PEAK_FACTOR × segmentSeconds / throughput
```

`PEAK_FACTOR` was **1.5, a stated assumption and not a measurement** — written
down as such, with a note that it should move to whatever a measurement said.
This is that measurement.

The question is narrow and worth stating precisely: **for a real rendition, how
much can one segment's actual bitrate exceed the `@bandwidth` its manifest
declares?** Not the average over a session — the *peak over single segments*,
because the segment that stalls a player is never the average one.

### Why the Apple access log is the wrong instrument

It was the obvious candidate — `AVPlayerItemAccessLogEvent` carries
`indicatedAverageBitrate` and `averageVideoBitrate` in one record, declared
against observed. But both are **averages over an access-log event**, and an
average cannot contain a peak. It would answer a different question well and
this one not at all.

The `mse` stack is the right instrument precisely because it does its own
loading: it knows each segment's exact `byteLength` and duration, and the
`@bandwidth` the manifest claimed. That is the ratio, directly, per segment.

## Method

For each source: parse the MPD with `KissDashProbe.parseMpd`, expand each video
rendition's `SegmentTemplate`, download 25 consecutive segments per rendition
serially, and record

```
ratio = (byteLength × 8 / segmentDuration) / representation.bandwidth
```

Serial within a rendition and parallel across them — enough concurrency to
finish, not enough to make the CDN the thing being measured. Ratios are
per-segment; `median`, `p95` and `max` are over the 25.

## What it found

| Source | Rungs | Segments | median | p95 | **max** | over 1.0 |
|---|---|---|---|---|---|---|
| Akamai `bbb_30fps` | 10 | 250 | 0.79 | 0.94 | **0.98** | **0 of 250** |
| Akamai `bbb_30fps`, from segment 90 | 10 | 250 | 0.77 | 0.95 | **1.00** | 3 of 250 |
| Axinom MultiDRM 1080p | 5 | 125 | 0.99 | 1.19 | **1.22** | 59 of 125 |
| nomor `5_1c` | 3 | 75 | 1.05 | 1.40 | **1.69** | 45 of 75 |
| livesim2 `testpic_2s` | 1 | 25 | 0.54 | 0.54 | **0.55** | 0 of 25 |

**Worst observed: 1.69.**

### `@bandwidth` is not a ceiling, and it is not an average either

That is the headline, and it is the thing an ABR has to live with: **the same
attribute means different things to different packagers.**

- On the **Akamai** ladder it is a genuine ceiling. Ten renditions, 500
  segments across two windows of the film including a high-motion one, and
  **three segments exceeded it, all by less than 1%**. A player could treat
  `@bandwidth` as a hard cap here and never be wrong.
- On **Axinom** it is approximately the mean: the median ratio is 0.99 and
  nearly half of all segments exceed the declared rate, by up to 22%.
- On **nomor** it is optimistic: the median *exceeds* it, 60% of segments are
  over, and one segment was **69% larger than advertised**.

So a player cannot read `@bandwidth` and know which of those it is holding.
Designing for the Akamai case means stalling on the nomor case; designing for
nomor costs an occasional missed upshift on Akamai. That asymmetry is what
picks the number below.

### The cheapest rung overshoots most

On the nomor asset the overshoot falls monotonically as the rung gets more
expensive:

| Rendition | median | max |
|---|---|---|
| 980 kbps | 1.12 | **1.69** |
| 1950 kbps | 1.05 | 1.51 |
| 3893 kbps | 1.02 | 1.29 |

This is the finding with teeth, and it is intuitive once seen: **a low bitrate
target is the hardest one for an encoder to hold.** The rate-control overshoot
is roughly a fixed number of bits for a given scene, so as a fraction of the
budget it grows as the budget shrinks.

Which means **the rung an ABR drops to in an emergency is the rung most likely
to exceed its advertised rate** — exactly where the buffer is thinnest and the
margin for a surprise is smallest. Axinom's ladder does not show the pattern
(it is flat near 1.2), so this is one asset and not a law; it is recorded
because if it generalises it argues for a *rung-dependent* factor rather than
one constant, which nothing here currently supports well enough to build.

## What changed as a result

`PEAK_FACTOR` **1.5 → 1.7**, which covers the worst segment observed across
every source.

The trade, stated: a factor below the real peak costs a stall, a factor above
it costs a missed upshift. **Those are not the same size** — a stall is
seconds of black and an upshift deferred is a few seconds of softer picture
that most viewers never notice — so the number covers the maximum rather than
the 95th percentile. 1.5 covered every p95 here and would have been under the
worst case on two of four sources.

It remains a *measurement of four public test streams*, not of a production
encoder ladder. A fifth source that overshoots by more should move it again,
and the figure should be re-measured against whatever ladder a deployment
actually serves — the point of writing this down is that the next person
changing it has something to argue with.

## Reproducing it

In the harness page (`./build.sh serve`, then the browser console), with
`dash-min.js` already loaded:

```js
// 25 consecutive segments per video rendition; ratio = actual / advertised.
async function measure(url, perRendition, skip) {
  const text = await fetch(url).then(r => r.text());
  const mpd = await new Promise(res =>
    KissDashProbe.parseMpd(text, url, (e, m) => res(m)));
  const reps = (mpd.periods[0].video.ladder || [mpd.periods[0].video])
    .filter(r => r && r.tmpl && r.tmpl.mediaTpl);
  const out = [];
  for (const rep of reps) {
    const t = rep.tmpl, ratios = [];
    const segDur = t.duration ? t.duration / t.timescale : null;
    for (let k = 0; k < perRendition; k++) {
      const idx = (skip || 0) + k;
      const number = t.startNumber + idx;
      const url2 = rep.base + t.subst(t.mediaTpl, number, idx * (t.duration || 0));
      const buf = await fetch(url2).then(r => r.ok ? r.arrayBuffer() : null);
      if (buf && segDur) ratios.push((buf.byteLength * 8 / segDur) / rep.bandwidth);
    }
    ratios.sort((a, b) => a - b);
    out.push({ bwKbps: Math.round(rep.bandwidth / 1000), h: rep.height,
               median: ratios[ratios.length >> 1], max: ratios[ratios.length - 1] });
  }
  return out;
}
await measure('https://dash.akamaized.net/dash264/TestCases/5c/nomor/5_1c.mpd', 25, 0);
```

`SegmentTimeline` streams need the timeline walked instead of
`startNumber + k`; the version used for the table above handles both and is
otherwise identical.

## One thing this nearly got wrong

Two of the five URLs first measured — `dash264/TestCases/5c/nomor/5_1c.mpd`
and `dash264/TestCases/5b/nomor/6.mpd` — returned **identical ladders and
identical ratios to two decimal places**. They are the same asset behind two
test-case paths. Counting them as two sources would have turned one encoder
into corroborating evidence for itself, which is how a sample of four becomes
a sample of three without anybody noticing. They are one row in the table
above.
