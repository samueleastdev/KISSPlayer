import {WebView} from '@amazon-devices/webview';
import {HARNESS_URL} from './config';
import * as React from 'react';
import {useRef} from 'react';
import {View, StyleSheet} from 'react-native';
import {
  useHideSplashScreenCallback,
  usePreventHideSplashScreen,
} from '@amazon-devices/react-native-kepler';
import {
  SslErrorData,
  WebViewErrorEvent,
  WebViewHttpErrorEvent,
  WebViewNavigationEvent,
} from '@amazon-devices/webview/dist/types/WebViewTypes';

// Vega blocks cleartext http, and there is no app-side way round it.
//
// Every http request from this WebView dies with
// net::ERR_CLEARTEXT_NOT_PERMITTED. Measured, 2026-11-27: the WebView module
// calls its own setCheckCleartextPermitted(true) at import time - the
// parameter is named `restrictHTTPTraffic`, so true means restrict - and
// calling it again with false afterwards changes nothing. The restriction is
// platform policy, not an app setting.
//
// It fails silently and convincingly: `onLoadStart` fires, `onError` reports
// the block, and then `onLoad` fires anyway because the error page finished
// loading. An app that only watches onLoad reports a successful load having
// fetched nothing at all. That is what cost the time here.
//
// Two consequences, both load-bearing:
//
//   1. The harness is BUNDLED at file:///pkg/assets, not served over the LAN
//      like every other target. See build_vega in build.sh.
//   2. Media must be https. The http-only DASH ad-period stream in the
//      catalogue cannot run on Vega at all - see platforms/SUPPORT.md. OTNet
//      mints https, so the SSAI path is the one that works here.
//
// There is no compensation. file:// IS a secure context in Chromium, so the
// EME interface is present here where an http browser target has none - but
// it is an interface with no CDM behind it. createMediaKeys() rejects
// NotSupportedError for Widevine, PlayReady and even clearkey, across every
// configuration tried. DRM on Vega needs the React Native layer and
// @amazon-devices/react-native-w3cmedia, not a WebView. See
// platforms/SUPPORT.md.

// Forward the PAGE's console to the device log.
//
// Needed because nothing else can see it. The harness normally reports over
// http to the collector, which Vega blocks; there is no devtools connection
// here; and the WebView's own console output does not reach
// `kepler device start-log-stream` - the [kiss] lines in that log come from
// this KeplerScript layer, not from the page. Without this bridge a page
// that throws on load is indistinguishable from one that works.
const CONSOLE_BRIDGE = `
(function () {
  var post = function (level, args) {
    try {
      var parts = [];
      for (var i = 0; i < args.length; i++) {
        var a = args[i];
        parts.push(typeof a === 'string' ? a
          : (a instanceof Error ? (a.message + ' ' + a.stack)
          : (function () { try { return JSON.stringify(a); } catch (e) { return String(a); } })()));
      }
      window.ReactNativeWebView.postMessage(level + ' ' + parts.join(' '));
    } catch (e) { /* a broken bridge must not break the page */ }
  };
  ['log', 'info', 'warn', 'error'].forEach(function (level) {
    var orig = console[level];
    console[level] = function () { post(level, arguments); if (orig) orig.apply(console, arguments); };
  });
  window.addEventListener('error', function (e) {
    post('error', ['uncaught: ' + e.message + ' @ ' + e.filename + ':' + e.lineno]);
  });
  window.addEventListener('unhandledrejection', function (e) {
    post('error', ['unhandled rejection: ' + (e.reason && e.reason.message || e.reason)]);
  });
  // The harness's own reporting hook, which it calls for every status change
  // and playback event. This is the interesting half: the page's console is
  // almost silent, but __kissReport carries the running commentary.
  window.__kissReport = function (m) { post('harness', [m]); };
  // The probe report, in small pieces. The device log truncates long lines,
  // so these are deliberately short: a corrupted report is worse than none,
  // and this is the only way one gets off a Vega device at all - the beacon
  // is http, which this WebView refuses.
  window.__kissReportBlob = function (id, text) {
    var size = 180, total = Math.ceil(text.length / size), i;
    post('blobstart', [id + ' ' + total + ' ' + text.length]);
    for (i = 0; i < total; i++) {
      post('blob', [id + ' ' + i + ' ' + total + ' ' +
        encodeURIComponent(text.substr(i * size, size))]);
    }
    return total;
  };
  // Announce, so silence from the page can be told apart from a bridge that
  // never installed. Posted twice: once now, once after the document is up,
  // because ReactNativeWebView may not be injected at this point.
  post('info', ['bridge installed at ' + location.href]);
  // Heartbeat. Distinguishes "the page is quiet" from "postMessage stopped
  // working", which the two single posts above cannot.
  var beat = 0;
  setInterval(function () {
    beat++;
    var st = document.getElementById('demo-status');
    var v = document.getElementById('v');
    post('beat', [beat +
      ' status=' + (st ? JSON.stringify(st.textContent) : 'no-element') +
      ' video=' + (v ? ('ready=' + v.readyState + ' t=' + v.currentTime.toFixed(1) +
                        ' paused=' + v.paused + ' err=' + (v.error ? v.error.code : 'none')) : 'no-element')]);
  }, 4000);
  document.addEventListener('DOMContentLoaded', function () {
    post('info', ['DOMContentLoaded ' + location.href +
      ' hash=' + location.hash +
      ' otnetConfigured=' + !!(window.KissOtnet && window.KissOtnet.configured && window.KissOtnet.configured()) +
      ' demoItems=' + ((window.KISS_DEMO && window.KISS_DEMO.items || []).length)]);
  });
})();
`;

export const App = () => {
  const webRef = useRef(null);
  // By default splash screen is shown in app launch, as the splash
  // screen images are bundled in this app (assets/raw/ folder)
  // Declare that application wants to extend splash screen lifecycle
  usePreventHideSplashScreen();
  const hideSplashScreenCallback = useHideSplashScreenCallback();
  // Diagnostic. The first build loaded, reported onLoad, and fetched
  // nothing - no onLoadStart, no onError. That is what a WebView handed
  // no URL looks like, so say out loud what it was handed.
  console.info(`[kiss] HARNESS_URL=${HARNESS_URL} typeof=${typeof HARNESS_URL}`);
  return (
    <View style={styles.container}>
      <WebView
        ref={webRef}
        style={styles.webview}
        allowSystemKeyEvents
        allowsDefaultMediaControl
        domStorageEnabled
        hasTVPreferredFocus
        javaScriptEnabled
        mediaPlaybackRequiresUserAction={false}
        mixedContentMode="compatibility"
        // thirdPartyCookiesEnabled
        // userAgent={''}
        source={{
          // headers: {},
          uri: HARNESS_URL,
        }}
        onLoad={(event: WebViewNavigationEvent) => {
          console.info(`[kiss] onLoad url=${event?.nativeEvent?.url}`);
          // Hide the splash screen
          hideSplashScreenCallback();
        }}
        injectedJavaScriptBeforeContentLoaded={CONSOLE_BRIDGE}
        onMessage={(event: any) => {
          console.info(`[web] ${event?.nativeEvent?.data}`);
        }}
        onLoadStart={(event: WebViewNavigationEvent) => {
          console.info(`[kiss] onLoadStart url=${event?.nativeEvent?.url}`);
        }}
        onShouldStartLoadWithRequest={(req: any) => {
          // Returning false here stops a load silently, so prove what this
          // returns rather than assuming the template's default.
          console.info(`[kiss] shouldStart url=${req?.url} -> true`);
          return true;
        }}
        onError={({
          nativeEvent: {code, url, description},
        }: WebViewErrorEvent) => {
          console.error(`[kiss][onError]: (${code}: ${url}) ${description}`);
        }}
        onHttpError={({
          nativeEvent: {url, statusCode: code, description, isMainFrame},
        }: WebViewHttpErrorEvent) => {
          console.error(`[kiss][onHttpError]: (${code}: ${url}) ${description}`);
          console.error(`[kiss][onHttpError]: isMainFrame: ${isMainFrame}`);
        }}
        onSslError={({code, url, description}: SslErrorData) => {
          console.error(`[kiss][onSslError]: (${code}: ${url}) ${description}`);
        }}
      />
    </View>
  );
};

// Styles for layout, which are necessary for proper focus behavior
const styles = StyleSheet.create({
  container: {flex: 1},
  // flex, not just a colour. The template ships this with a background
  // and no dimensions, and a RN view with no dimensions is zero by zero.
  webview: {flex: 1, backgroundColor: '#000000'},
});
