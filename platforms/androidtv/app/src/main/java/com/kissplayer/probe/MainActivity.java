// KissPlayer harness on Android TV.
//
// A WebView and nothing else. Android TV ships a Chromium WebView but no
// browser — `resolve-activity` for a http URL returns
// FrameworkPackageStubs$BrowserStub, which is the system politely saying
// nothing can open that — so the harness needs a window, and this is it.
// Same arrangement as platforms/vega, and the same one OTNet's own Android TV
// app uses: a web build inside the package, content streaming at runtime.
//
// The origin is the whole design. The harness is served from
// https://appassets.androidplatform.net/ via WebViewAssetLoader, because:
//
//   - EME needs a SECURE CONTEXT. Over http:// on the LAN there is no CDM at
//     all, which is why the Fire TV row says "no EME over http" and sits at
//     [~] with a perfectly capable device behind it.
//   - file:// is a secure context but modern Chromium treats it as an opaque
//     origin and blocks the harness's own fetches as cross-origin.
//
// appassets.androidplatform.net is both secure and a real origin, so the
// harness gets a CDM and its own XHRs work. The cost is that every MEDIA url
// must be https too — mixed content is blocked — which the OTNet mint
// satisfies and the http-only xlink ad-period stream does not.

package com.kissplayer.probe;

import android.annotation.SuppressLint;
import android.app.Activity;
import android.os.Bundle;
import android.util.Log;
import android.view.ViewGroup;
import android.webkit.ConsoleMessage;
import android.webkit.JavascriptInterface;
import android.webkit.PermissionRequest;
import android.webkit.WebChromeClient;
import android.webkit.WebResourceRequest;
import android.webkit.WebResourceResponse;
import android.webkit.WebSettings;
import android.webkit.WebView;
import android.webkit.WebViewClient;

import androidx.webkit.WebViewAssetLoader;

public class MainActivity extends Activity {

    private static final String TAG = "KissPlayer";
    private static final String ORIGIN = "https://appassets.androidplatform.net/";

    private WebView web;

    /** Where the harness's reports go.
     *
     * There is no console on a television and the beacon cannot be used here:
     * the page is https and the collector is plain http, so a beacon would be
     * blocked as mixed content — the price of the secure origin that buys the
     * CDM. logcat is the way out, read with `adb logcat -s KissPlayer`.
     *
     * The harness calls window.__kissReport, and index.html / player.html
     * chain to one already installed rather than replacing it, so the bridge
     * is wired up in local-config.js at stage time. */
    private static final class Host {
        @JavascriptInterface
        public void report(String message) {
            Log.i(TAG, "harness: " + message);
        }
    }

    @SuppressLint("SetJavaScriptEnabled")
    @Override
    protected void onCreate(Bundle savedInstanceState) {
        super.onCreate(savedInstanceState);

        final WebViewAssetLoader loader = new WebViewAssetLoader.Builder()
                // Root-mounted, so "player.js" in the page resolves to the
                // asset "player.js" and the harness needs no path changes.
                .addPathHandler("/", new WebViewAssetLoader.AssetsPathHandler(this))
                .build();

        // Remote debugging. A television has no console, and this is the
        // Android equivalent of ares-inspect on webOS: chrome://inspect over
        // `adb forward`, with the real DevTools protocol behind it. Left on
        // because this whole target is a probe - it ships nothing to anyone.
        WebView.setWebContentsDebuggingEnabled(true);

        web = new WebView(this);
        WebSettings s = web.getSettings();
        s.setJavaScriptEnabled(true);
        s.setDomStorageEnabled(true);
        // A television autoplays. This is the one place the harness's ?play=
        // autostart behaves like a TV rather than needing somebody to press
        // Play, which is what a browser forces.
        s.setMediaPlaybackRequiresUserGesture(false);

        web.addJavascriptInterface(new Host(), "KissHost");

        web.setWebViewClient(new WebViewClient() {
            @Override
            public WebResourceResponse shouldInterceptRequest(WebView v, WebResourceRequest req) {
                return loader.shouldInterceptRequest(req.getUrl());
            }
        });

        web.setWebChromeClient(new WebChromeClient() {
            @Override
            public boolean onConsoleMessage(ConsoleMessage m) {
                Log.i(TAG, "console: " + m.message()
                        + " (" + m.sourceId() + ":" + m.lineNumber() + ")");
                return true;
            }

            @Override
            public void onPermissionRequest(PermissionRequest request) {
                // Widevine asks for this one. Denying it is a silent DRM
                // failure, and silent DRM failures are what this repo keeps
                // being caught by.
                for (String r : request.getResources()) {
                    if (PermissionRequest.RESOURCE_PROTECTED_MEDIA_ID.equals(r)) {
                        request.grant(new String[]{ r });
                        Log.i(TAG, "granted RESOURCE_PROTECTED_MEDIA_ID");
                        return;
                    }
                }
                request.deny();
            }
        });

        // MATCH_PARENT explicitly. Good practice rather than a fix: the
        // zero-width window that sent me looking here turned out to be the
        // television being ASLEEP, not wrap-content. With the display off,
        // dumpsys reports the window isVisible=false and
        // mBounds=Rect(0,0-0,0) even though the activity is resumed, the
        // page lays out 0 wide, and Chromium suspends a video with no area.
        // It looks exactly like a decoder fault. `adb shell input keyevent
        // KEYCODE_WAKEUP` first, always.
        setContentView(web, new ViewGroup.LayoutParams(
                ViewGroup.LayoutParams.MATCH_PARENT,
                ViewGroup.LayoutParams.MATCH_PARENT));

        String start = getString(R.string.start_page);
        Log.i(TAG, "loading " + ORIGIN + start);
        web.loadUrl(ORIGIN + start);
    }

    @Override
    protected void onDestroy() {
        if (web != null) {
            web.destroy();
            web = null;
        }
        super.onDestroy();
    }
}
