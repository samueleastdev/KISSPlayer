# Desktop and mobile browsers

Target `web`. Serves the harness on the LAN.

```bash
./build.sh web
```

Open it on this machine, or on a phone on the same network.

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
| `dash-vod-multiperiod-ads` | 3 periods, xlink ad period resolved, ranges at 0s / 250s / 560s |
| `dash-live-multiperiod-scte35` | 2 periods, 1 in-band SCTE-35 emsg box detected |

Any TV result that differs from this column is a finding. Re-run this on your
own machine before a device session so you are comparing against today's
browser, not this table.

## Mobile

Phones reach the same LAN URL. Worth capturing:

- **iOS Safari**: whether MSE exists at all, and whether native HLS picks up
  `hls-vod-fmp4`.
- **Android Chrome**: generally matches desktop; useful as a second control.

## Autoplay

The harness calls `play()` once the first frame is ready. Browsers block that
without a user gesture, so the video may sit paused with a full buffer. That
is not a failure — the buffered ranges are the result, not whether it is
playing. Click the video to start it if you want to watch.
