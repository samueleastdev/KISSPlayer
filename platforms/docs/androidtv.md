# Android TV, Google TV and Fire TV

Target `androidtv`. Builds an APK — a single Activity hosting a WebView — and
installs it over adb.

```bash
./build.sh androidtv                                  # APK only
./build.sh androidtv run                              # install and launch
KISS_START='player.html?play=otnet-demo' ./build.sh androidtv run
KISS_ANDROID_DEVICE=192.0.2.30:5555 ./build.sh androidtv run
```

## Why an APK, and not a URL pushed at a browser

This page used to say the opposite, on the reasoning that a WebView wrapper
"adds a variable without answering a question" and that the device's browser
is the same Chromium anyway. Both halves were wrong, and the measurements are
on 2026-11-28:

**There is no browser.** Android TV ships a Chromium WebView and nothing that
can open a URL. Ask the system who would:

```
cmd package resolve-activity -a android.intent.action.VIEW -d http://example.com
  name=com.android.tv.frameworkpackagestubs.Stubs$BrowserStub
```

`FrameworkPackageStubs` is the polite "nothing here can do that". An intent
fires and nothing opens, every time, on a perfectly capable box.

**A URL could not have tested DRM even with a browser.** EME needs a secure
context, and `http://` on the LAN is not one — the reason the Fire TV row sat
at `[~]` for a day with a device that has a real CDM behind it.

So the APK is not a variable added, it is the only way in. It serves the
harness from `https://appassets.androidplatform.net/` through
`WebViewAssetLoader`: a secure context, so EME exists, and a real origin, so
the harness's own fetches are not blocked the way they are from `file://`.
OTNet's own Android TV app is built the same way for the same reason.

## Pair once

```bash
# On the device: Settings → Device Preferences → About → tap Build 7×
# then Developer options → ADB debugging / Apps from Unknown Sources
adb connect 192.0.2.30:5555
adb devices
```

Fire TV: Settings → My Fire TV → Developer Options → ADB Debugging.

## Wake the television before believing anything

The single most expensive mistake on this target. With the display off, a
launched app is still the *resumed* activity but its window is not visible,
so the page lays out zero wide and Chromium suspends a video with no area:

```
dumpsys window windows | grep -A3 kissplayer
  isVisible=false
  mLastReportedConfiguration={... mBounds=Rect(0, 0 - 0, 0) ...}
```

From the page that reads as `window.innerWidth === 0`, a `0x0` `<video>`, four
frames decoded and a frozen clock — indistinguishable from a decoder fault.

```bash
adb -s <device> shell input keyevent KEYCODE_WAKEUP
adb -s <device> shell "dumpsys power | grep -iE 'mWakefulness|Display Power'"
```

## Logs

There is no beacon here: the page is `https` and the collector is plain
`http`, so a beacon is mixed content and blocked — the price of the secure
origin that buys the CDM. The harness's reporting is routed to logcat
instead, wired through `local-config.js` at stage time.

```bash
adb -s <device> logcat -s KissPlayer
```

## A real debugger

`WebView.setWebContentsDebuggingEnabled(true)` is on, which makes this the
best-instrumented target here — the Android equivalent of `ares-inspect` on
webOS, with the actual DevTools protocol behind it.

```bash
SOCK=$(adb -s <device> shell cat /proc/net/unix | grep -oE 'webview_devtools_remote_[0-9]+' | head -1)
adb -s <device> forward tcp:9222 localabstract:$SOCK
curl -s http://localhost:9222/json/list
# then chrome://inspect, or drive it over the websocket
```

That is how the Fire TV result below was pinned down; nothing in logcat would
have shown it.

## What to look for

- **Which WebView is installed**, before anything else. It is the variable
  that decided this whole target:

  ```bash
  adb -s <device> shell "dumpsys webviewupdate | grep -i 'Current WebView package'"
  ```

  A Nokia Streaming Box 8000 reports `com.google.android.webview
  157.0.8103.50` and plays the OTNet SSAI stream through this APK. A Fire TV
  `AFTMA08C15` reports `com.amazon.webview.chromium 152.amazon-webview-…`,
  gets a real CDM and a real licence, then decodes **four frames** and stops
  with ten minutes buffered, no error and nothing paused. Same APK, same
  harness, same stream.

- **Fire TV asserts HEVC it cannot decode.** Watch for highlighted
  disagreement rows in the codec table, and check dropped frames on a real
  HEVC stream rather than trusting the assertion.

- **Buffer capacity** is usually generous here, which makes these devices a
  poor proxy for the Samsung and LG sets. Do not let a green Fire TV result
  stand in for a TV test.

## When it fails

- **`adb connect` refuses.** ADB debugging switched itself off after an
  update, or the device wants the on-screen authorisation prompt accepted.
- **Clock stuck at 0, nothing paused, no error.** Check the display is awake
  first. If it is awake and the window has a size, check the WebView vendor:
  on Amazon's fork this is reproducible and is not your code.
- **Gradle cannot find a JDK.** The build uses Android Studio's bundled one
  at `/Applications/Android Studio.app/Contents/jbr/Contents/Home`, or
  `JAVA_HOME` if that is absent.
