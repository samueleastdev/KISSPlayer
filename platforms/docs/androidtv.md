# Android TV, Google TV and Fire TV

Targets `androidtv` and `firetv` (identical; two names for muscle memory).
Serves the harness and, with `run`, pushes the URL to the device's browser
over adb.

## Why the browser and not an APK

For probing a device, a WebView wrapper adds a variable without answering a
question — and the browser on these devices is the same Chromium the WebView
uses. An APK only becomes worth building if you specifically need to test
*inside* a WebView, which is a different question from "what can this device
do".

## Pair once

```bash
# On the device: Settings → Device Preferences → About → tap Build 7×
# then Developer options → ADB debugging / Apps from Unknown Sources
adb connect 192.168.8.191:5555
adb devices
```

Fire TV: Settings → My Fire TV → Developer Options → ADB Debugging.

## Run it

```bash
./build.sh androidtv run
./build.sh firetv run --device=192.168.8.191:5555
./build.sh androidtv              # just print the URL
```

`run` fires an intent:

```bash
adb -s <device> shell am start -a android.intent.action.VIEW -d "http://<ip>:8080/"
```

If nothing opens, the device has no browser registered for `VIEW`. Install one
— Silk on Fire TV, Chrome on Google TV — and retry.

## What to look for

These devices are Chromium-based and generally capable, so the interesting
results are the ones that contradict that assumption:

- **Fire TV asserts HEVC it cannot decode.** Watch for highlighted
  disagreement rows in the codec table, and check the dropped-frame behaviour
  on a real HEVC stream rather than trusting the assertion.
- **Fire TV's Chromium is older than the Android version suggests.** The UA in
  the device line is the fact; the marketing version is not.
- **Buffer capacity** is usually generous here, which makes these devices a
  poor proxy for the Samsung and LG sets. Do not let a green Fire TV result
  stand in for a TV test.

## When it fails

- **`adb connect` refuses.** ADB debugging switched itself off after an update,
  or the device wants the on-screen authorisation prompt accepted.
- **Intent fires, nothing happens.** No default browser. See above.
- **Page loads but video is black with audio.** Usually a hardware decoder
  surface issue rather than MSE. Note it and move on; it is a device finding.

## Logs

```bash
adb -s <device> logcat | grep -iE 'chromium|console'
```

Which is a real console — making these devices the easiest place to debug a
harness bug before taking it to a TV that has none.
