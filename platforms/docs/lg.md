# LG TV (webOS)

Target `lg`. Stages the harness, packages an `.ipk`, installs and launches it.
App id `com.kissplayer.probe`.

## Install once

1. **webOS CLI**: `npm i -g @webosose/ares-cli`, or the webOS TV SDK.
2. **Node 20.** The `ares` CLI breaks on modern Node with
   `isDate is not a function`. `build.sh` runs it under
   `~/.nvm/versions/node/v20.20.1` when that exists, so you only hit this if
   it does not:

```bash
nvm install 20.20.1
```

Nothing else needs Node 20 — there is no bundler here, the harness is plain
files.

## Pair the TV once

1. On the TV, install **Developer Mode** from the LG Content Store, sign in
   with an LG developer account, switch Dev Mode on. The TV reboots and shows
   a passphrase.
2. Register it:

```bash
ares-setup-device                      # add the device, give it a name
ares-novacom --device <name> --getkey  # prompts for the passphrase
ares-setup-device -F                   # confirm what is actually registered
```

Trust `ares-setup-device -F` over any document, including this one.

**Developer Mode expires after about 50 hours** and the TV then silently
refuses installs. That is the single most common "it worked yesterday".

## Run it

```bash
./build.sh lg run
./build.sh lg                      # build only
./build.sh lg run --target=blah    # a specific registered device
```

By hand:

```bash
export PATH="$HOME/.nvm/versions/node/v20.20.1/bin:$PATH"
ares-install --remove com.kissplayer.probe
ares-install deployments/lg/com.kissplayer.probe_1.0.0_all.ipk
ares-launch  com.kissplayer.probe
```

### Let ares pick the device

**Pass no `-d` unless you mean a specific set.** `ares` has its own default
device, set by `ares-setup-device`, and it resolves it correctly.

Resolving it ourselves was a mistake worth recording: stale registrations
accumulate — old addresses, CI fixtures with names like `e2e_tv` — and picking
the first non-emulator entry installs nowhere and reports

```
ares-install ERR! [Tips]: Connection timed out. Please check the device IP address
```

which reads like a dead television and is not. Audibase passes no device on
this same machine and lands on `blah` every time. `--target=<name>` is there
for when more than one set is genuinely in play.

## What to look for

webOS has one specific hypothesis to settle
([compatibility.md §5](../../docs/architecture/compatibility.md)):

- **`remove() shrinks buffered by updateend`** (Conformance). The hypothesis is
  that webOS ≤ 5 resolves `remove()` before the memory is actually released.
  If `buffered` has not shrunk by `updateend` on this device, eviction must
  **verify** rather than trust the event — which changes
  `BufferController`, so it is worth knowing before it is written.
- **Buffer capacity**, as on Tizen.
- **`dash-vod-multiperiod-ads`**, as on Tizen.

webOS 3 (Chrome 38) is also the build-target canary: if the harness runs there
at all, the ES5 constraint in
[compatibility.md §3](../../docs/architecture/compatibility.md) is holding.

## Debugging — the good bit

The LG gives you a real debugger over CDP, which Tizen does not:

```bash
ares-inspect -d blah --app com.kissplayer.probe
```

That prints a URL. Open it in Chrome and you get the console, network panel and
the video element — on a Chrome 53 page, from a modern Chrome. This is the
easiest TV in the set to diagnose on, so when something is wrong on several
devices, debug it here first.

## When it fails

- **`isDate is not a function`.** Node. Install 20.20.1.
- **Install refused, no detail.** Developer Mode expired on the TV.
- **Blank screen.** Check `disableBackHistoryAPI` in
  `platforms/lg/appinfo.json` is still `true`; without it the Back key exits
  the app, which looks like a crash.
- **`ares-install` cannot reach the device.** The TV's IP changed. Re-run
  `ares-setup-device -F`, then `ares-setup-device` to update it.
