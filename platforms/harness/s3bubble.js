/* S3Bubble source wrapper for the harness. ES5 only, XHR only, zero dependencies.
 *
 * One job: turn an S3Bubble embed code into a manifest URL plus the facts that
 * come with it (protocol, DRM, ad breaks). Entitlement, analytics beacons and
 * the publisher's own membership checks are deliberately absent, exactly as in
 * otnet.js: the harness answers "can this device play this" and nothing else.
 *
 * Contract, verified against a live tenant on 2026-12-08:
 *
 *   GET {baseUrl}/v1/playback/{code}
 *   -> 200, the playback document:
 *        v                 always 1, and only ever extended additively
 *        sources[]         { protocol, type, url, expiresAt } - BOTH protocols
 *        drm[]             [] for clear, else { system, keySystem, licenceUrl,
 *                          headers, certificateUrl }
 *        ads               { inserted, reportingMode, trackingUrl, breaks[] }
 *        token             { value, expiresAt } - per viewer, short lived
 *        live              true for a channel; the timeline has no fixed end
 *        audioTracks[] textTracks[] trickPlay presentation analytics
 *
 * ## How this differs from OTNet, which matters to a caller
 *
 * **The client picks the protocol, not the server.** OTNet mints one protocol
 * and may downgrade, so `resolve()` there must report what the server chose.
 * S3Bubble returns every protocol it has in `sources[]` and leaves the choice
 * to the device - so `preferredProtocol()` is not a hint sent upstream, it is
 * the decision. The same platform rule applies either way, and for the same
 * reason: see platforms/docs/otnet.md on the LG that claims `com.apple.fps`.
 *
 * **The licence URL arrives complete.** OTNet withholds it so the publisher's
 * API key can stay server-side, and the client synthesises it from a session
 * token. S3Bubble puts `licenceUrl` and any required `headers` in the DRM
 * block directly, because the licence endpoint is the publisher's own and the
 * playback token - not an API key - is what authorises the exchange. Nothing
 * has to be synthesised, and there is no key in this path to leak.
 *
 * **There is no API key today.** Access to the document is controlled by an
 * origin allowlist compiled into the asset, evaluated with no lookup. An empty
 * list means any origin. A key, kept server-side behind the publisher's own
 * proxy, is designed but not built - so nothing here sends one, rather than
 * sending a header the API ignores.
 *
 * ## The limitation that decides what can be measured here
 *
 * Signed delivery uses **CloudFront signed cookies**, which this response sets
 * as `Secure; SameSite=None` for the delivery host. A harness page on a plain
 * http LAN origin cannot receive them: Secure cookies need a secure context,
 * and they are for another registrable domain in any case. So on a signed
 * tenant this wrapper resolves a document whose media 403s, and it says so
 * rather than reporting a decode failure that blames the device.
 *
 * **This is a setting, not a property of the API.** Signing is per tenant -
 * "Who can fetch your video files" in the publisher's delivery settings - and
 * with it off the media is fetchable by address and this harness plays it,
 * which is the configuration it was verified against. Three states exist and
 * only the middle one is both protected and browser-playable:
 *
 *   signed, no custom domain  apps and televisions play, browsers do not
 *   signed + own domain       everything plays, cookies are same-site
 *   unsigned                  everything plays, the address is public
 *
 * So signing is not what breaks a browser - the absence of a delivery domain
 * is. The delivery stack says so itself in its BrowserPlaybackReady output.
 * Running playback in the publisher's own account fixes it a third way, by
 * putting the API on the same origin as the media. See
 * contracts/playback-in-account in the S3Bubble repo.
 *
 * Nothing here logs the token, a licence URL or any query string: the token is
 * a credential and a signed URL carries one. Sizes and statuses only.
 */
(function (w) {
  'use strict';

  var DEFAULT_BASE = 'http://localhost:8801';
  var PLAYBACK_PATH = '/v1/playback/';

  /* Query strings carry tokens and signatures. Nothing that leaves this file
     keeps one - docs/architecture/errors.md section 3, same rule as otnet.js. */
  function safeUrl(u) {
    return String(u || '').split('?')[0];
  }

  function cfg(path) {
    var parts = path.split('.'), o = w.KISS_LOCAL || {}, i;
    for (i = 0; i < parts.length; i++) {
      if (!o || typeof o !== 'object') return null;
      o = o[parts[i]];
    }
    return o || null;
  }

  /* Which protocol this device should play.
   *
   * Identical rule to otnet.js and for the identical reason - Apple needs HLS
   * because FairPlay only ships in cbcs, everything else takes DASH because
   * cenc is what its key systems decrypt - but applied at a different moment.
   * Here the document already contains both, so this selects rather than
   * requests, and a wrong answer is a stream the device cannot decrypt rather
   * than a server-side downgrade that reports itself.
   *
   * Keyed on the platform, never on a key-system probe: this LG answers yes to
   * `com.apple.fps` and cannot honour it. macOS is the one split case. */
  function preferredProtocol(platformName) {
    var p = String(platformName || '').toLowerCase();
    if (p === 'ios' || p === 'tvos') return 'hls';
    if (p === 'macos') {
      var ua = navigator.userAgent || '';
      var isSafari = /Safari/i.test(ua) && !/Chrome|Chromium|Edg/i.test(ua);
      return isSafari ? 'hls' : 'dash';
    }
    return 'dash';
  }

  /* Pick a source for a protocol, or null when the asset has no such variant.
     Null is a real answer: a ladder that produces HLS only has no DASH, and a
     caller must handle that rather than assume both exist. */
  function sourceFor(sources, protocol) {
    var i;
    for (i = 0; i < (sources || []).length; i++) {
      if (sources[i] && sources[i].protocol === protocol) return sources[i];
    }
    return null;
  }

  /* Fetch a playback document and reduce it to what a player needs to start.
     opts: { code, protocol, baseUrl }
     cb(err, resolved) */
  function resolve(opts, cb) {
    opts = opts || {};
    var code = opts.code || cfg('s3bubble.code');
    var baseUrl = opts.baseUrl || cfg('s3bubble.baseUrl') || DEFAULT_BASE;
    var want = opts.protocol || 'dash';

    if (!code) { cb('no code: pass one, or set s3bubble.code in local-config.js'); return; }

    var x = new XMLHttpRequest();
    x.open('GET', baseUrl.replace(/\/+$/, '') + PLAYBACK_PATH + encodeURIComponent(code), true);
    /* The API reflects the Origin and allows credentials, and the signed
       cookies are the point of the request on a signed tenant. Sending them is
       correct even where the browser will refuse to store them. */
    x.withCredentials = true;
    x.timeout = 25000;

    x.onload = function () {
      if (x.status < 200 || x.status >= 300) {
        /* The body names the refusal far better than the status: 403 is an
           origin that is not on the asset's allowlist, 404 an unknown code,
           503 a config document that could not be read. */
        var detail = '';
        try {
          var e = JSON.parse(x.responseText);
          detail = ' ' + (e.error || '') + (e.message ? ' (' + e.message + ')' : '');
        } catch (ignored) {}
        cb('playback HTTP ' + x.status + detail);
        return;
      }

      var doc;
      try { doc = JSON.parse(x.responseText); }
      catch (e) { cb('playback returned unparseable JSON: ' + e.message); return; }

      if (doc.v !== 1) { cb('playback document version ' + doc.v + ' is not supported'); return; }

      var sources = doc.sources || [];
      var chosen = sourceFor(sources, want);
      var fellBack = false;
      if (!chosen) {
        /* Take whatever exists rather than failing: an HLS-only ladder on a
           DASH device still answers "does the manifest parse", and the caller
           is told the protocol is not the one it asked for. */
        chosen = sources[0] || null;
        fellBack = !!chosen;
      }
      if (!chosen) { cb('playback document has no sources'); return; }

      var ads = doc.ads || null;
      cb(null, {
        code: doc.code || code,
        title: doc.title || null,
        /* What was actually selected, which a caller must read rather than
           assume. Same discipline as OTNet's server-side downgrade. */
        protocol: chosen.protocol,
        url: chosen.url,
        requestedProtocol: want,
        fellBack: fellBack,
        /* Every protocol the asset has, so a cross-check can measure the
           other one's manifest even where it could never be decrypted. */
        sources: sources,
        live: !!doc.live,
        dvrWindowSeconds: doc.dvrWindowSeconds || 0,
        /* Non-empty means encrypted and a licence exchange is required. The
           harness has DRM for Widevine only; a caller must treat anything
           else as not playable here rather than reporting a decode failure
           that says nothing about the device. */
        drm: doc.drm && doc.drm.length ? doc.drm : null,
        adBreaks: (ads && ads.breaks) || [],
        adsInserted: !!(ads && ads.inserted),
        /* `server` means the stitcher fires the beacons and a player must
           not: double-counted impressions are somebody's money. */
        adReportingMode: (ads && ads.reportingMode) || null,
        audioTracks: doc.audioTracks || [],
        textTracks: doc.textTracks || [],
        trickPlay: doc.trickPlay || null,
        /* Per viewer and short lived. Gates the licence exchange. Never
           logged and never put in a report. */
        token: (doc.token && doc.token.value) || null,
        tokenExpiresAt: (doc.token && doc.token.expiresAt) || null,
        expiresAt: chosen.expiresAt || null
      });
    };
    x.onerror = function () { cb('playback network error (CORS, DNS or offline)'); };
    x.ontimeout = function () { cb('playback timed out after 25s'); };

    try { x.send(); } catch (e) { cb('playback send threw: ' + e.message); }
  }

  /* The DRM system block for an EME key system, or null.
   *
   * Unlike OTNet nothing is synthesised: the publisher's own licence endpoint
   * and the headers it needs are in the document. The returned object may
   * carry the playback token in `headers`, so it is a credential - hand it to
   * the DRM module and nowhere else. */
  function drmFor(resolved, keySystem) {
    var i, list = (resolved && resolved.drm) || [];
    for (i = 0; i < list.length; i++) {
      if (list[i] && list[i].keySystem === keySystem) return list[i];
    }
    return null;
  }

  /* Count the ad-insertion structure in a stitched manifest.
   *
   * Deliberately text counting, not parsing: a count is all that is claimed,
   * and a real parser in the harness would be a second implementation to keep
   * honest.
   *
   * NOTE: this duplicates the counting in otnet.js. Left duplicated rather
   * than refactored, because otnet.js is a measured, reported integration and
   * rewriting it as a side effect of adding a second source is how a verified
   * result quietly stops being verified. Extract both into one helper when a
   * third source arrives - which is the point at which the drift this repo
   * worries about becomes real. */
  function countShape(url, text, protocol) {
    function count(re) { var m = text.match(re); return m ? m.length : 0; }
    return {
      protocol: protocol,
      inspected: safeUrl(url),
      bytes: text.length,
      periods: count(/<Period[\s>]/g),
      xlinkPeriods: count(/xlink:href/g),
      discontinuities: count(/#EXT-X-DISCONTINUITY[\r\n]/g),
      dateRanges: count(/#EXT-X-DATERANGE/g),
      scte35: count(/SCTE35-OUT|scte35/gi),
      encryptionTags: count(/ContentProtection|#EXT-X-KEY/g)
    };
  }

  function relativeTo(base, uri) {
    if (/^https?:\/\//.test(uri)) return uri;
    if (uri.charAt(0) === '/') return base.replace(/^(https?:\/\/[^\/]+).*$/, '$1') + uri;
    return base.replace(/[^\/]*$/, '') + uri;
  }

  function firstVariant(text) {
    var lines = text.split(/\r?\n/), i, j;
    for (i = 0; i < lines.length; i++) {
      if (lines[i].indexOf('#EXT-X-STREAM-INF') !== 0) continue;
      for (j = i + 1; j < lines.length; j++) {
        var l = lines[j].replace(/^\s+|\s+$/g, '');
        if (l && l.charAt(0) !== '#') return l;
      }
    }
    return null;
  }

  function fetchText(url, cb) {
    var x = new XMLHttpRequest();
    x.open('GET', url, true);
    x.timeout = 25000;
    x.onload = function () {
      if (x.status < 200 || x.status >= 300) { cb('HTTP ' + x.status); return; }
      cb(null, x.responseText);
    };
    x.onerror = function () { cb('fetch failed (CORS or offline)'); };
    x.ontimeout = function () { cb('fetch timed out'); };
    try { x.send(); } catch (e) { cb('send threw: ' + e.message); }
  }

  /* Measure the stitched manifest. On a signed tenant this is where the cookie
     limitation shows up as an honest HTTP 403 rather than a decode failure. */
  function inspectManifest(resolved, cb) {
    fetchText(resolved.url, function (err, text) {
      if (err) { cb('manifest ' + err); return; }

      /* An HLS master carries no ad markers - they are in the media playlist
         it points at - so follow one variant. A DASH MPD is self-contained.
         Resolve the variant against the EFFECTIVE url: a stitched HLS master
         answers from a session path, and building the variant url from the
         requested one drops the session and returns an unstitched playlist. */
      var variantUri = firstVariant(text);
      if (!variantUri) {
        cb(null, countShape(resolved.url, text, resolved.protocol));
        return;
      }

      var variantUrl = relativeTo(resolved.url, variantUri);
      fetchText(variantUrl, function (verr, vtext) {
        if (verr) {
          var shape = countShape(resolved.url, text, resolved.protocol);
          shape.variantError = verr;
          cb(null, shape);
          return;
        }
        var vshape = countShape(variantUrl, vtext, resolved.protocol);
        vshape.variantOf = safeUrl(resolved.url);
        vshape.variants = (text.match(/#EXT-X-STREAM-INF/g) || []).length;
        cb(null, vshape);
      });
    });
  }

  w.KissS3Bubble = {
    resolve: resolve,
    drmFor: drmFor,
    sourceFor: sourceFor,
    preferredProtocol: preferredProtocol,
    inspectManifest: inspectManifest,
    safeUrl: safeUrl,
    /* A code is an asset identifier, not a credential, so this asks only
       whether one is set - unlike otnet.js, which asks for an API key. */
    configured: function () { return !!cfg('s3bubble.code'); }
  };
})(window);
