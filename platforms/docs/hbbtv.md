# HbbTV devices

Target `hbbtv`. Serves the harness and prints the URL to point the device's
application at.

```bash
./build.sh hbbtv
```

## Scope

The brief's HbbTV target is read as **"the HbbTV browser runs the player"**,
not "we implement HbbTV". So there is no broadcast-side work here: no
`oipfApplicationManager`, no AIT, no DSM-CC, no tuning. Those are a
broadcaster's concern and explicitly out of scope
([architecture README §9](../../docs/architecture/README.md)).

What this target tests is the one thing we care about: can the device's browser
run the player, and what does it support.

## Getting the harness onto the device

Depends entirely on the device and how it is set up. In rough order of how
often it works:

1. **A test harness / developer mode** that accepts an application URL
   directly. Easiest when the device has one.
2. **A local broadcast stream carrying an AIT** pointing at the URL. Realistic
   but needs a modulator.
3. **The device's own browser**, if it exposes one.

The harness itself needs nothing from HbbTV — it is plain HTML, CSS and ES5,
with no `<object>` elements and no OIPF APIs.

## What to look for

HbbTV devices are usually the **most constrained** in the set, so they are the
real test of the ES5 build target and the `lowMemoryTv` preset. Expect:

- No `fetch`, so the XHR path in
  [compatibility.md §3](../../docs/architecture/compatibility.md) earns its
  keep. The harness already uses XHR throughout for this reason.
- No `Promise` on older devices. The harness is callback-only, deliberately,
  so it runs where the player would need a polyfill.
- Very low buffer capacity. The capacity number from here is probably the floor
  for the whole matrix.

## When it fails

- **Nothing loads.** Confirm the device can reach any LAN http URL at all
  before debugging the harness.
- **Loads, immediately blank.** An ES5 violation would do this. If it happens,
  it is a harness bug worth fixing — the harness is supposed to be the thing
  that runs everywhere.
