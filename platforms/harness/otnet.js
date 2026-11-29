/* OTNet source wrapper for the harness. ES5 only, XHR only, zero dependencies.
 *
 * One job: turn an OTNet content id into a manifest URL plus the facts that
 * come with it (protocol, DRM, ad breaks). Everything else about OTNet —
 * entitlement, viewer tokens, paywalls, analytics — is deliberately absent.
 * The harness answers "can this device play this" and nothing else.
 *
 * Contract, verified against https://otnet.io on 2026-11-27:
 *
 *   POST {baseUrl}/api/v1/playback/vod/mint
 *   X-Api-Key: <publisher key>
 *   { "contentId": "<id>", "protocol": "dash" | "hls" }
 *   -> 200, the content document with a `playback` sub-object:
 *        playback.masterUrl      already SSAI-stitched, no query string
 *        playback.protocol       what the server actually chose
 *        playback.decision       why it chose it
 *        playback.drm            null, or a session-DRM block
 *        playback.adbreaks       { breaks: [...] }
 *        playback.resources      { bif, metadata, poster, waveform }
 *        playback.sessionToken   gates DRM licence calls
 *
 * The mint answers CORS `*` and allows the X-Api-Key header, so this works
 * from the LAN http origin and from a packaged widget's file:// origin. That
 * is why the harness can call it directly rather than through the publisher
 * session proxy a production player would use.
 *
 * The API key is a credential. It lives in local-config.js, which is
 * gitignored, and must never be logged, reported or committed. Nothing in
 * here puts it anywhere but the request header.
 */
(function (w) {
  'use strict';

  var DEFAULT_BASE = 'https://otnet.io';
  var MINT_PATH = '/api/v1/playback/vod/mint';

  /* Query strings carry session tokens. Nothing that leaves this file keeps
     one — the rule from docs/architecture/errors.md §3, applied here so an
     OTNet probe stays as safe to commit as every other report. */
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

  /* Which protocol this device should ask for.
   *
   * The mint will negotiate if you hand it a full capability declaration,
   * but in practice one fact decides the answer: Apple needs HLS because
   * FairPlay only comes in cbcs, and everything else takes DASH because
   * cenc is what its key systems decrypt. OTNet's own per-platform table
   * says the same thing (webOS -> dash/Widevine, Apple -> hls/FairPlay).
   *
   * Deliberately keyed on the *platform*, not on a key-system probe. This
   * LG answers `requestMediaKeySystemAccess('com.apple.fps')` with yes,
   * which it cannot possibly honour — choosing a protocol from that lie
   * would pick HLS/cbcs on a set that cannot decrypt it. The platform name
   * is the trustworthy signal, so it is the one used.
   *
   * macOS is the only split case: Safari is FairPlay, Chrome on the same
   * OS is Widevine. That is the single user-agent sniff in this file. */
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

  /* Mint a playback session and reduce the response to the few things a
     player actually needs to start.
     opts: { contentId, protocol, apiKey, baseUrl }
     cb(err, resolved) */
  function resolve(opts, cb) {
    opts = opts || {};
    var contentId = opts.contentId || cfg('otnet.contentId');
    var apiKey = opts.apiKey || cfg('otnet.apiKey');
    var baseUrl = opts.baseUrl || cfg('otnet.baseUrl') || DEFAULT_BASE;
    var protocol = opts.protocol || 'dash';

    if (!contentId) { cb('no contentId: pass one, or set otnet.contentId in local-config.js'); return; }
    if (!apiKey) { cb('no API key: set otnet.apiKey in local-config.js (gitignored)'); return; }

    var x = new XMLHttpRequest();
    x.open('POST', baseUrl + MINT_PATH, true);
    x.setRequestHeader('Content-Type', 'application/json');
    x.setRequestHeader('X-Api-Key', apiKey);
    x.timeout = 25000;

    x.onload = function () {
      if (x.status < 200 || x.status >= 300) {
        /* The body explains a refusal far better than the status does:
           402 paywall, 403 rating, 404 wrong publisher for this key,
           422 playback-unsupported. Carry it, minus anything sensitive. */
        var detail = '';
        try {
          var e = JSON.parse(x.responseText);
          detail = ' ' + (e.error || '') + (e.reason ? ' (' + e.reason + ')' : '');
        } catch (ignored) {}
        cb('mint HTTP ' + x.status + detail);
        return;
      }
      var doc;
      try { doc = JSON.parse(x.responseText); }
      catch (e) { cb('mint returned unparseable JSON: ' + e.message); return; }

      var pb = doc.playback;
      if (!pb) { cb('mint response has no playback block'); return; }
      if (!pb.masterUrl) { cb('mint response has no masterUrl'); return; }

      var breaks = (pb.adbreaks && pb.adbreaks.breaks) || [];
      cb(null, {
        contentId: contentId,
        title: doc.title || null,
        protocol: pb.protocol || protocol,
        url: pb.masterUrl,
        /* Present means the stream is encrypted and needs a licence
           exchange. The harness has no DRM, so callers must treat this as
           "not playable here" rather than trying and reporting a decode
           failure that says nothing about the device. */
        drm: pb.drm || null,
        adBreaks: breaks,
        /* Sidecars, both keyed by SOURCE time. The BIF is scrub thumbnails;
           the metadata holds sections[].items[], which are the chapters.
           See contracts/thumbnail-scrubbing for which converts which way. */
        bifUrl: (pb.resources && pb.resources.bif) || null,
        metadataUrl: (pb.resources && pb.resources.metadata) || null,
        decision: pb.decision || null,
        expiresAt: pb.expiresAt || null,
        /* Kept so a DRM-capable caller can do the licence exchange. Never
           logged and never put in a report. */
        sessionToken: pb.sessionToken || null
      });
    };
    x.onerror = function () { cb('mint network error (CORS, DNS or offline)'); };
    x.ontimeout = function () { cb('mint timed out after 25s'); };

    try {
      x.send(JSON.stringify({ contentId: contentId, protocol: protocol }));
    } catch (e) {
      cb('mint send threw: ' + e.message);
    }
  }

  /* Count the ad-insertion structure in a stitched manifest.
   *
   * This exists because the structure is the answer the catalogue is missing.
   * streams.json records two gaps — DASH with *inline* (not xlink) ad periods,
   * and HLS with EXT-X-DISCONTINUITY ad breaks — and an OTNet stitch is both.
   * Counting them on the device settles the manifest shape even when the
   * stream itself cannot be decoded here for want of DRM.
   *
   * Deliberately text counting, not parsing: a count is all that is claimed,
   * and a real parser in the harness would be a second implementation to keep
   * honest. cb(err, { protocol, periods, discontinuities, dateRanges, scte35 }) */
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

  /* Resolve a playlist URI against the playlist that referenced it. */
  function relativeTo(base, uri) {
    if (/^https?:\/\//.test(uri)) return uri;
    if (uri.charAt(0) === '/') return base.replace(/^(https?:\/\/[^\/]+).*$/, '$1') + uri;
    return base.replace(/[^\/]*$/, '') + uri;
  }

  /* First variant URI in an HLS master playlist: the line after a
     #EXT-X-STREAM-INF that is not itself a tag. */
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

  function inspectManifest(resolved, cb) {
    fetchText(resolved.url, function (err, text) {
      if (err) { cb('manifest ' + err); return; }

      /* An HLS master playlist carries no ad markers at all — the
         EXT-X-DISCONTINUITY and EXT-X-DATERANGE tags are in the media
         playlist it points at. Counting the master and reporting zero would
         be a false negative on the exact gap this is here to measure, so
         follow one variant. A DASH MPD is self-contained and needs no hop. */
      var variantUri = firstVariant(text);
      if (!variantUri) {
        cb(null, countShape(resolved.url, text, resolved.protocol));
        return;
      }

      var variantUrl = relativeTo(resolved.url, variantUri);
      fetchText(variantUrl, function (verr, vtext) {
        if (verr) {
          /* Say which half failed rather than reporting the master's zeros
             as if they were the answer. */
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

  /* The per-system licence endpoint.
   *
   * OTNet's session DRM does not ship a licence URL in the mint response:
   * the client synthesises it from the session token, which is what keeps the
   * publisher's API key server-side. Shape taken from
   * player/src/drm/OtnetDrm.js:
   *
   *   <proxyBase>/license?token=<sessionToken>&system=widevine|playready
   *
   * The returned string contains a session token in its query string, so it
   * is a credential: pass it to the DRM module and nowhere else. Never log
   * it, never put it in a report. */
  function licenceUrl(resolved, system) {
    if (!resolved || !resolved.sessionToken) return null;
    var base = cfg('otnet.drmProxyBase') ||
               ((cfg('otnet.baseUrl') || DEFAULT_BASE) + '/api/v1/playback/drm');
    return base + '/license?token=' + encodeURIComponent(resolved.sessionToken) +
           '&system=' + (system || 'widevine');
  }

  w.KissOtnet = {
    resolve: resolve,
    licenceUrl: licenceUrl,
    preferredProtocol: preferredProtocol,
    inspectManifest: inspectManifest,
    safeUrl: safeUrl,
    configured: function () { return !!cfg('otnet.apiKey'); }
  };
})(window);
