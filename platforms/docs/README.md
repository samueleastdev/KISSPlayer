# Running the probe on each device

One page per device. Each is the same shape: what to install once, how to pair
the device once, the command, and where to look when it fails.

**Everything goes through `./build.sh` from the repo root.** Don't hand-roll
`tizen`, `ares-*` or `adb` for these — the script resolves SDK paths, picks the
connected device rather than a hardcoded one, and stages the same files for
every target.

```
./build.sh <target> [run]
```

`run` means install and launch on the device (packaged targets), or push the
URL to it (`androidtv`). Without it you get a build only.

| Device | Doc | Target | How it gets there |
|---|---|---|---|
| Samsung TV | [tizen.md](tizen.md) | `tizen` | signed `.wgt`, installed |
| LG TV | [lg.md](lg.md) | `lg` | `.ipk`, installed |
| Hisense VIDAA | [vidaa.md](vidaa.md) | `vidaa` | TV browser → LAN URL |
| Android TV / Google TV | [androidtv.md](androidtv.md) | `androidtv` | APK, installed over adb |
| Fire TV | [androidtv.md](androidtv.md) | `androidtv` | same APK. `firetv` is the old browser target |
| HbbTV device | [hbbtv.md](hbbtv.md) | `hbbtv` | app URL → LAN URL |
| Desktop / mobile browser | [web.md](web.md) | `web` | LAN URL |

## Stream sources

Beyond the public catalogue in [`streams.json`](../streams.json):

| Source | Doc | What it adds |
|---|---|---|
| OTNet | [otnet.md](otnet.md) | Server-stitched SSAI: a content id becomes a manifest with ads already spliced in. Covers the inline-ad-period and `EXT-X-DISCONTINUITY` shapes the public catalogue is missing. Needs an API key in `local-config.js`; encrypted, so the harness inspects rather than plays |

## Utilities

```
./build.sh serve        # serve the harness on the LAN, nothing else
./build.sh collect      # report collector; the harness POST button targets it
./build.sh streams      # re-verify every URL in platforms/streams.json
./build.sh icons        # regenerate the app icons
```

Run `./build.sh streams` first if a device test fails confusingly. A moved or
expired test stream looks exactly like a device bug, and it is the cheaper
thing to rule out.

## Why plain http, not https

The DASH ad-period test stream (`dash-vod-multiperiod-ads`) carries its middle
period as an `xlink:href` over `http://`. Served over https, the browser blocks
it as mixed content and the **ad period silently resolves empty** — the test
appears to pass while testing nothing.

So every browser target serves over plain http on the LAN. The harness detects
the mixed-content case and says so rather than failing quietly, but the right
answer is not to put it in that position.

## The hardware in this office

Fill in as devices are paired. Addresses move when a DHCP lease changes; each
page says how to reconnect.

| Device | Target | Address / id | Probe report |
|---|---|---|---|
| Samsung `UE43TU7020KXXU` | `tizen` | `192.0.2.20:26101` | not yet run |
| LG | `lg` | registered as `blah` | not yet run |
| Fire TV `AFTMA08C15` | `firetv` | `192.0.2.30:5555` | not yet run |
| Hisense VIDAA | `vidaa` | browser | not yet run |

Those first three are carried over from the OTNetAI device table, so verify
them before trusting them. The last column is what matters: until a device has
a committed report in `platforms/reports/`, its row in
[`docs/architecture/compatibility.md`](../../docs/architecture/compatibility.md)
§4 stays **Theoretical**.

## What to do with a report

1. Run Capabilities, then Conformance, then at minimum the
   `dash-vod-multiperiod-ads` stream.
2. POST it (`./build.sh collect` prints the endpoint) or download it.
3. Commit it to `platforms/reports/`. These are sanitised by construction — no
   tokens, no licence payloads, no URL query strings — so they are safe in a
   public repo.
4. Promote the device's row in `compatibility.md` §4 from Theoretical to
   Verified, with the date.
5. Anything the device got wrong becomes a quirk entry, with device, firmware
   and date, per [`docs/architecture/README.md`](../../docs/architecture/README.md) §7.

## Secrets

None, anywhere in `platforms/`. No `.env`, no committed tokens — not even
"public" vendor test tokens, because committing one teaches the next reader
that it is fine to commit the next one.

Device-specific config goes in `platforms/harness/local-config.js`, which is
gitignored. Copy `local-config.example.js` to start. The harness loads it with
`onerror → {}`, so its absence is normal and every clear stream works without
it.

The one environment variable the build reads is `KISS_TIZEN_AUTHOR_PW`, for the
Tizen signing password. Unset, the CLI simply prompts.
