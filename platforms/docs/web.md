# Desktop and mobile browsers

Target `web`. Serves the harness on the LAN.

```bash
./build.sh serve
```

Open it on this machine, or on a phone on the same network.

## Open it on `localhost`, not the LAN address

This is the difference between "a browser cannot test DRM" and three ticks on
the support list.

`http://192.0.2.10:8080` is an **insecure context**: no EME, no CDM, nothing
to test. `http://localhost:8080` is a **secure context** by definition, so the
same server, the same files and the same stream give Chrome and Firefox a
working Widevine CDM.

The cost is the xlink ad test, which needs plain `http` to a **non-local**
host to resolve its middle period. A browser cannot have both at once — but
unlike a television it gets to choose which one it is doing today.

## What this target is for

Not for finding device bugs — desktop Chrome will pass everything. It is for:

1. **Developing the harness.** A real console and a real debugger.
2. **Establishing the control result.** Every TV finding is "different from
   desktop", so you need desktop recorded first.
3. **Mobile Safari**, which is a genuine test: no MSE on iPhone before iOS 17,
   so it exercises the native-HLS fallback path described in
   [compatibility.md §6](../../docs/architecture/compatibility.md).

## The control result

Recorded on macOS, Chrome 158, 2026-11-27:

| | |
|---|---|
| `changeType` present and callable | yes |
| `appendBuffer` while updating | throws `InvalidStateError` |
| `buffered` populated at `updateend` | yes, immediately |
| `remove()` shrinks `buffered` by `updateend` | yes, 8s → 0s |
| `timestampOffset` + deliberate gap | two ranges, gap preserved |
| Buffer capacity (200 kbps fixture) | 600s+, hit the 150-append test ceiling |
| `dash-vod-multiperiod-ads` | 3 periods, xlink ad period resolved |
| `dash-live-multiperiod-scte35` | 2 periods, 1 in-band SCTE-35 emsg box detected |

> The xlink row used to quote "ranges at 0s / 250s / 560s". `560s` was a
> harness bug, not a browser result — the loader double-counted
> `presentationTimeOffset`, so the third period landed in the wrong place.
> Corrected in [`platforms/README.md`](../README.md); the number is gone
> rather than restated.

## The demo stream, measured 2026-11-28

Served on `localhost`, so EME is available:

| Browser | Result |
|---|---|
| **Chrome 158** (macOS) | OTNet SSAI + Widevine **plays**. `t=60.83 → 101.08` at 10.00s per 10s, preroll boundary crossed |
| **Firefox 160** (macOS) | OTNet SSAI + Widevine **plays**. `t=18.74 → 138.81`, same |
| **Safari** (macOS) | Real FairPlay CDM — `com.apple.fps`, `cdmCreated: true` — and no Widevine, so the DASH demo cannot run. The HLS + FairPlay path is the route |
| **iOS Safari** (iOS 27 simulator) | `MediaSource` absent, `ManagedMediaSource` present. Clear DASH plays through it: first frame 91ms, `readyState` 4 |

Firefox was run with a throwaway profile setting `media.autoplay.default=0`,
rather than changing the harness.

**An iPhone has no `MediaSource` at all.** Apple shipped only
`ManagedMediaSource`, from iOS 17. Both the loader and the probe named
`MediaSource` directly and so could not work there — the probe produced a
report with an empty codec list for a device that decodes H.264, HEVC, AV1
and Dolby Vision. Both now take whichever constructor exists. The loader does
not yet honour `startstreaming`/`endstreaming`, so on a phone it fetches more
eagerly than Apple intends.

Any TV result that differs from this column is a finding. Re-run this on your
own machine before a device session so you are comparing against today's
browser, not this table.

## Mobile

Phones reach the same LAN URL. Worth capturing:

- **iOS Safari**: whether MSE exists at all, and whether native HLS picks up
  `hls-vod-fmp4`.
- **Android Chrome**: generally matches desktop; useful as a second control.

## Autoplay

The harness calls `play()` once the first frame is ready. Browsers refuse
that without a user gesture — `NotAllowedError` on Chrome and iOS Safari
both — so the stream loads, decodes, paints its first frame and sits there.

That is not a failure, and the demo now says so rather than looking stalled:
*"loaded and ready — this browser will not autoplay, press Play"*. A
scripted `click()` does not satisfy the policy; it takes a real one.

Televisions never do this, which is why the `?play=` autostart behaves as
intended there and is only a loader here.
