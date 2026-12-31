# Mid-period rendition switching — what MSE actually permits

**First-party measurement, 2026-12-31. Chrome on macOS, two real DASH ladders.
Reproducible: the experiment is below and runs in the harness page.**

> First-party, like `2026-12-29-segment-size-variance.md` and unlike the two
> vendor articles beside them. Every result here came from appending real
> segments to a real `SourceBuffer` and watching what the decoder did.
>
> **It is one browser on a desktop.** That is enough to settle what MSE
> *permits* and nothing at all about what a 2016 television does. The device
> half is at the bottom, and it is why this did not become a feature on the
> strength of these numbers alone.

## The question

[`contracts/abr`](../../contracts/abr/SKILL.md) switches rendition **at period
boundaries only**, because a period boundary is already an init-segment
boundary. Mid-period switching was recorded as *not done*:

> It needs `changeType` or a fresh init segment append mid-flight, on hardware
> nobody has measured. Recorded rather than attempted blind.

Two things in that sentence turn out to be worth separating: **whether
`changeType` is needed at all**, and **whether the init append is optional**.
The answers are *usually not* and *absolutely not*.

## 1. A rendition switch is often not a codec change

The repo's own ad-test stream, `nomor 5_1c` — three rungs, every period:

| Rung | Bitrate | Resolution | Codec string |
|---|---|---|---|
| 0 | 980 kbps | 1280×720 | `avc1.4d401f` |
| 1 | 1950 kbps | 1280×720 | `avc1.4d401f` |
| 2 | 3893 kbps | 1280×720 | `avc1.4d401f` |

**Identical codec strings, identical resolution.** `changeType` exists to
re-configure a decoder for a *different* codec; there is no difference here to
re-configure for.

The Akamai `bbb_30fps` ladder is the opposite, and it is the interesting one:

| Rung | Resolution | Codec string | H.264 level |
|---|---|---|---|
| 3,4 | 320×180 | `avc1.64000d` | 1.3 |
| 5 | 480×270 | `avc1.640015` | 2.1 |
| 6,7,8 | 640×360, 768×432 | `avc1.64001e` | 3.0 |
| 0,1 | 1024×576, 1280×720 | `avc1.64001f` | 3.1 |
| 2 | 1920×1080 | `avc1.640028` | 4.0 |
| 9 | 3840×2160 | `avc1.640033` | 5.1 |

Same profile (`64`, High), **different level per rung**. So on this ladder a
climb from 360p to 720p *is* a codec-string change, and on the nomor ladder it
is not. **A player cannot assume either.**

## 2. What Chrome permits

Appending rendition A's init + two segments, then B's init + two segments, into
one `SourceBuffer`, with no period boundary anywhere:

| Switch | `changeType`? | Appends | Buffer |
|---|---|---|---|
| nomor 980 → 3893 kbps (same codec string) | **not called** | all ok | contiguous, 8.08s |
| akamai 360p → 720p (level change) | **not called** | all ok | contiguous, 16.0s |
| akamai 360p → 720p (level change) | called | all ok | contiguous, 16.0s |

**`changeType` made no difference to either, and was unnecessary for both.** A
fresh init segment appended mid-buffer was sufficient, including across a level
change.

Playing across the splice rather than only appending — 360p → 720p, no
`changeType`:

```
t=0.5   640x360   20 frames   0 dropped
t=6.5   640x360   200 frames  0 dropped
t=8.5   1280x720  261 frames  0 dropped   <- splice at 8.000s
t=15.6  1280x720  471 frames  0 dropped
```

**471 frames, zero dropped, resolution switching cleanly at the splice point.**

## 3. The finding that matters: the append succeeds and the decoder dies

The obvious shortcut is to skip the init segment and just fetch the new
rendition's media. Chrome **accepts** that:

| Switch | B init appended? | `appendBuffer` | `buffered` advanced |
|---|---|---|---|
| nomor, same codec string | **no** | **succeeded** | 2.08 → 4.08s |
| akamai, level change | **no** | **succeeded** | 4.00 → 8.00s |

No exception, no `error` event, no `video.error`, buffered range extended. By
every signal available at append time it worked.

Then play it:

```
WITH B init:     crossed the splice, 464 frames, 0 dropped, ends 1280x720 @15.56s
WITHOUT B init:  FROZE AT 8.05s - exactly the splice point - stuck at 640x360
                 error 3  PIPELINE_ERROR_DECODE
                 NSOSStatusErrorDomain -12909  VTDecompressionOutputCallback
```

> **`appendBuffer` resolving is not the decoder accepting it.**

A fragmented-MP4 media segment carries no SPS/PPS of its own — it relies on the
`moov` from the init segment for its sample description. Feed 720p samples
against a 360p init and the parser is satisfied, the buffer grows, and
VideoToolbox fails at the first frame past the splice.

This repository has been caught by the same shape twice already — a decoder
running ahead of the clock, and `readyState` reporting `HAVE_ENOUGH_DATA` over
an unreachable hole. **Append-time success is not evidence of anything.** The
init re-append is mandatory, and it is mandatory for a reason a test that only
checked `appendBuffer` would never have found.

## 4. What this does *not* establish

**Everything above is desktop Chrome.** The devices this feature exists for say
something different, and the device evidence is already committed:

| Device | `changeTypePresent` | `changeTypeCallable` |
|---|---|---|
| LG webOS, Chrome 53 (two runs) | **false** | — |
| Samsung Tizen 3.0, Chromium 47 | **false** | — |
| Fire TV `AFTT`, Silk/Chrome 156 | true | true |
| Fire TV Vega `AFTCA002`, Kepler 2.1 | true | true |
| macOS Safari 26.6.2 | true | true |
| tvOS / `avplayer`, Android TV / `exoplayer` | *(no block — no MSE)* | — |

So on the two sets that most need a working ABR, **`changeType` does not
exist**. Which makes the result in §2 the important one: the fresh-init path
needs no `changeType`, so it is the *only* path with any prospect on those
sets — and it is the path that works here.

**And `changeTypeCallable: true` is weaker than it looks.** The tier-3 probe
calls `sb.changeType(probeMime)` with **the same mime string the buffer was
created with**, on an **empty buffer, before any append**. That is the most
permissive state the call can be made in — per spec close to a no-op. It
answers *"does this method tolerate its own argument"*, not *"can this decoder
be reconfigured mid-stream"*. Every `true` in the table above should be read
that way.

A probe strong enough to gate a feature would have to: append real media,
*then* call `changeType` to a genuinely different profile, *then* append that
profile's init, *then* confirm `buffered` advanced **and frames decoded past
the splice**. Nothing in the repo does that yet — and §3 is exactly why the
"frames decoded past the splice" clause cannot be dropped from that list.

## 5. Reproducing it

In the harness page (`./build.sh serve`), with `dash-min.js` loaded:

```js
// Append A, then B mid-buffer. Set appendBInit=false to reproduce the
// decode failure in §3 - note that every append still SUCCEEDS.
async function midSwitch(mpdUrl, fromRung, toRung, appendBInit, useChangeType) {
  const text = await fetch(mpdUrl).then(r => r.text());
  const mpd = await new Promise(r => KissDashProbe.parseMpd(text, mpdUrl, (e, m) => r(m)));
  const [A, B] = [mpd.periods[0].video.ladder[fromRung],
                  mpd.periods[0].video.ladder[toRung]];
  const mime = `${A.mime}; codecs="${A.codecs}"`;
  const v = document.createElement('video'); v.muted = true;
  const ms = new MediaSource(); v.src = URL.createObjectURL(ms);
  await new Promise(r => ms.addEventListener('sourceopen', r));
  const sb = ms.addSourceBuffer(mime);
  const get = u => fetch(u).then(r => r.arrayBuffer());
  const put = b => new Promise((res, rej) => {
    sb.addEventListener('updateend', res, { once: true });
    sb.addEventListener('error', rej, { once: true });
    sb.appendBuffer(b);
  });
  const seg  = (rep, n) => rep.base + rep.tmpl.subst(rep.tmpl.mediaTpl,
                              rep.tmpl.startNumber + n, n * (rep.tmpl.duration || 0));
  const init = rep => rep.base + rep.tmpl.subst(rep.tmpl.initTpl, rep.tmpl.startNumber, 0);

  await put(await get(init(A)));
  await put(await get(seg(A, 0)));
  await put(await get(seg(A, 1)));
  if (useChangeType) sb.changeType(mime);
  if (appendBInit) await put(await get(init(B)));   // omit -> decode dies at the splice
  await put(await get(seg(B, 2)));
  await put(await get(seg(B, 3)));
  ms.endOfStream();
  await v.play();
  return { buffered: sb.buffered.end(sb.buffered.length - 1) };
}
```

Then watch `v.currentTime`, `v.videoWidth` and `v.error` past the splice —
**not** the return value of the appends.

## 6. What was built on this

The fresh-init path, gated on codec-string identity, because that is the half
the evidence supports on every stack rather than only on Chrome. See
[`contracts/abr`](../../contracts/abr/SKILL.md). A switch between rungs whose
codec strings differ is left at the period boundary where it already works:
that case provably needs `changeType` per spec, `changeType` is provably absent
on webOS and Tizen, and §4 says the probe is not yet strong enough to tell us
which of the remaining sets could be trusted with it.
