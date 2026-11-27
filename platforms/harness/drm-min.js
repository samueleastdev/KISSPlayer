/* Minimal EME for the harness. ES5 only, XHR, callbacks, zero dependencies.
 *
 * Just enough to play one encrypted stream and prove the device can: get a
 * CDM, hand it the init data the media carries, post the challenge to a
 * licence server, feed the answer back. No persistence, no renewal, no key
 * rotation, no HDCP policy, no FairPlay. One key, one session, one licence.
 *
 * Loaded only by the OTNet path. The rest of the harness never touches it, so
 * the dumb-loader promise still holds for every clear stream: if a clear
 * stream breaks, it is not because of this file.
 *
 * NOTHING HERE IS EVER LOGGED OR REPORTED: not the licence URL (it carries a
 * session token in its query string), not the challenge, not the licence, not
 * a key id. Sizes and status codes only. That is the rule in
 * docs/architecture/errors.md §3 and the reason a probe report is safe to
 * attach to a public issue.
 */
(function (w) {
  'use strict';

  /* webOS and Tizen are Widevine/PlayReady; FairPlay is deliberately absent
     because it needs a certificate exchange and an Apple device, and this
     harness has neither. */
  var SYSTEMS = {
    widevine: 'com.widevine.alpha',
    playready: 'com.microsoft.playready'
  };

  function attach(opts, cb) {
    var video = opts.video;
    var licenceUrl = opts.licenceUrl;
    var log = opts.onLog || function () {};
    var systemName = opts.system || 'widevine';
    var keySystem = SYSTEMS[systemName] || systemName;
    var videoMime = opts.videoMime || 'video/mp4; codecs="avc1.4d401f"';
    var audioMime = opts.audioMime || 'audio/mp4; codecs="mp4a.40.2"';
    var settled = false;

    function done(err) {
      if (settled) return;
      settled = true;
      cb(err || null);
    }

    if (!navigator.requestMediaKeySystemAccess) {
      done('no EME: navigator.requestMediaKeySystemAccess is absent');
      return;
    }
    if (!licenceUrl) { done('no licence url'); return; }

    /* cenc only. The OTNet DASH stitch is cenc; cbcs is the HLS/FairPlay
       packaging and is not reachable from here. */
    var config = [{
      initDataTypes: ['cenc'],
      videoCapabilities: [{ contentType: videoMime }],
      audioCapabilities: [{ contentType: audioMime }],
      distinctiveIdentifier: 'optional',
      persistentState: 'optional',
      sessionTypes: ['temporary']
    }];

    var mediaKeys = null;
    var sessions = [];

    /* One session per distinct initData. A stitched manifest can repeat the
       same pssh in every period's init segment, and asking the CDM for a new
       session each time is both wasteful and, on some devices, fatal. */
    var seen = {};

    function fingerprint(buf) {
      /* Cheap identity for an ArrayBuffer: length plus a few sampled bytes.
         Deliberately not the bytes themselves -- this value is only ever
         compared, never logged, and a key id must not end up in a string
         that might be. */
      var u8 = new Uint8Array(buf), i, acc = u8.length + ':';
      for (i = 0; i < u8.length; i += Math.max(1, Math.floor(u8.length / 8))) acc += u8[i] + ',';
      return acc;
    }

    function licence(session, message) {
      var x = new XMLHttpRequest();
      x.open('POST', licenceUrl, true);
      x.responseType = 'arraybuffer';
      x.setRequestHeader('Content-Type', 'application/octet-stream');
      x.timeout = 20000;
      x.onload = function () {
        if (x.status < 200 || x.status >= 300) {
          log('DRM licence HTTP ' + x.status);
          done('licence HTTP ' + x.status);
          return;
        }
        log('DRM licence ' + x.response.byteLength + ' bytes, updating session');
        try {
          session.update(new Uint8Array(x.response)).then(function () {
            log('DRM session updated, keys usable');
          })['catch'](function (e) {
            log('DRM session.update rejected: ' + (e && e.name ? e.name : e));
          });
        } catch (e) {
          log('DRM session.update threw: ' + (e && e.name ? e.name : e));
        }
      };
      x.onerror = function () { log('DRM licence network error'); done('licence network error'); };
      x.ontimeout = function () { log('DRM licence timed out'); done('licence timeout'); };
      try { x.send(message); }
      catch (e) { log('DRM licence send threw: ' + e.message); done('licence send threw'); }
    }

    function onEncrypted(e) {
      if (!mediaKeys) { log('DRM encrypted event before keys were ready'); return; }
      if (!e.initData) { log('DRM encrypted event with no initData'); return; }

      var fp = fingerprint(e.initData);
      if (seen[fp]) return;
      seen[fp] = true;

      log('DRM encrypted: ' + e.initDataType + ', ' + e.initData.byteLength + ' bytes init data');

      var session;
      try { session = mediaKeys.createSession(); }
      catch (err) { log('DRM createSession threw: ' + (err && err.name ? err.name : err)); return; }
      sessions.push(session);

      session.addEventListener('message', function (ev) {
        log('DRM challenge ' + ev.message.byteLength + ' bytes -> licence server');
        licence(session, ev.message);
      }, false);
      session.addEventListener('keystatuseschange', function () {
        /* Statuses only. Never the key ids they are keyed by. */
        var states = [];
        try {
          session.keyStatuses.forEach(function (status) { states.push(status); });
        } catch (err2) {}
        if (states.length) log('DRM key status: ' + states.join(', '));
      }, false);

      try {
        session.generateRequest(e.initDataType, e.initData)['catch'](function (err3) {
          log('DRM generateRequest rejected: ' + (err3 && err3.name ? err3.name : err3));
        });
      } catch (err4) {
        log('DRM generateRequest threw: ' + (err4 && err4.name ? err4.name : err4));
      }
    }

    log('DRM requesting ' + keySystem);
    try {
      navigator.requestMediaKeySystemAccess(keySystem, config).then(function (access) {
        log('DRM access granted for ' + keySystem);
        return access.createMediaKeys();
      }).then(function (keys) {
        mediaKeys = keys;
        return video.setMediaKeys(keys);
      }).then(function () {
        log('DRM MediaKeys attached to the video element');
        video.addEventListener('encrypted', onEncrypted, false);
        done(null);
      })['catch'](function (e) {
        var name = e && e.name ? e.name : String(e);
        log('DRM setup failed: ' + name);
        done('DRM setup failed: ' + name);
      });
    } catch (e) {
      done('DRM threw synchronously: ' + (e && e.message ? e.message : e));
    }
  }

  w.KissDrm = { attach: attach, systems: SYSTEMS };
})(window);
