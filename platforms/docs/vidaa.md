# Hisense VIDAA

Target `vidaa`. Serves the harness on the LAN and prints a URL to open in the
TV's browser.

## Why there is no package

VIDAA has no sideload path worth using for a test harness — app distribution
goes through Hisense, and the developer route is URL-hosted. For probing a
device that is fine, and arguably better: no signing, no install, and a reload
is a page refresh.

```bash
./build.sh vidaa
```

Then on the TV: open the browser and type the printed URL. Keep the port
short — you are typing it with a remote.

## Getting the URL in without typing it

Typing `http://192.168.8.126:8080/` on a TV remote is miserable. Two
alternatives:

- Put it behind a short hostname on your LAN DNS, so it is `http://kiss:8080/`.
- Use the TV browser's bookmark once, then never type it again.

## What to look for

VIDAA is the **least documented** platform in the set, so its value here is
mostly discovery rather than confirming a hypothesis. Capture a full report and
commit it — that report is the first real data this project has about VIDAA.

Particularly worth noting:

- Which Chromium version the UA reports, and whether it matches the behaviour.
- Whether `changeType` is present and callable.
- Buffer capacity.
- Whether `dash-vod-multiperiod-ads` plays all three periods.

## When it fails

- **Browser cannot reach the URL.** The TV is on a different subnet or a guest
  VLAN. Check with another device on the same SSID first.
- **Page loads, blank.** Likely a JS error on an older engine. There is no
  inspector, so use the POST collector: `./build.sh collect`, set
  `reportEndpoint`, and whatever the probe managed before failing still gets
  sent.
- **Only some streams play.** Expected. That is the finding, not the failure —
  record which.
