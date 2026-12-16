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

  /* Identity for init data: the KEY IDS it asks for, not its bytes.
   *
   * This is the difference between one licence per programme and one per
   * period. Measured on the OTNet stitch, 2026-11-28: all seven periods
   * declare the SAME default_KID, and yet their pssh blobs differ - 632
   * bytes in the preroll against 649 in the content - so a byte identity
   * sees two different keys, opens a second MediaKeySession and asks the
   * CDM to key up again for a key it already holds.
   *
   * On an LG that is merely wasteful. On the 2017 Samsung the picture
   * stops dead for about thirty seconds at the boundary while the clock
   * runs on, which is the bug this is trying to kill.
   *
   * Falls back to the byte identity when no key id can be parsed, so a
   * stream that really does rotate keys still gets a session per key.
   * Returns a string that is compared and never logged: a key id must not
   * end up anywhere it could be printed. */
  function keyIds(buf) {
    var u8 = new Uint8Array(buf), out = [], i = 0;
    function u32(o) {
      return ((u8[o] << 24) | (u8[o + 1] << 16) | (u8[o + 2] << 8) | u8[o + 3]) >>> 0;
    }
    function hex16(o) {
      var h = '', j;
      for (j = o; j < o + 16 && j < u8.length; j++) {
        h += (u8[j] < 16 ? '0' : '') + u8[j].toString(16);
      }
      return h;
    }
    /* cenc init data is a concatenation of pssh boxes. */
    while (i + 8 <= u8.length) {
      var size = u32(i);
      if (size < 8 || i + size > u8.length) break;
      var isPssh = u8[i + 4] === 0x70 && u8[i + 5] === 0x73 &&
                   u8[i + 6] === 0x73 && u8[i + 7] === 0x68;
      if (isPssh) {
        var version = u8[i + 8];
        if (version >= 1) {
          /* v1 lists its key ids: count at +28, then 16 bytes each. */
          var n = u32(i + 28), k;
          for (k = 0; k < n && i + 32 + 16 * k + 16 <= i + size; k++) {
            out.push(hex16(i + 32 + 16 * k));
          }
        } else {
          /* v0 Widevine keeps them in a protobuf. Field 2, wire type 2
             (0x12), length 16, is a key id; that is the only field of
             that exact shape, so scanning for it is reliable enough and
             far smaller than a protobuf reader. */
          var end = i + size, q;
          for (q = i + 32; q + 18 <= end; q++) {
            if (u8[q] === 0x12 && u8[q + 1] === 0x10) {
              out.push(hex16(q + 2));
              q += 17;
            }
          }
        }
      }
      i += size;
    }
    if (!out.length) return null;
    out.sort();
    return out;
  }

  /* The joined form, for identity comparisons. Compared, never logged. */
  function keyIdFingerprint(buf) {
    var list = keyIds(buf);
    return list ? 'kid:' + list.join('|') : null;
  }

  /* An ArrayBuffer key id as lower-case hex, to match keyIds() above so the
     two can be compared. Never logged. */
  function hexOf(buf) {
    var u8 = new Uint8Array(buf), h = '', i;
    for (i = 0; i < u8.length; i++) h += (u8[i] < 16 ? '0' : '') + u8[i].toString(16);
    return h;
  }

  function fingerprint(buf) {
    var byKey = keyIdFingerprint(buf);
    if (byKey) return byKey;
    /* Cheap identity for an ArrayBuffer: length plus a few sampled bytes.
       Deliberately not the bytes themselves -- this value is only ever
       compared, never logged, and a key id must not end up in a string
       that might be. */
    var u8 = new Uint8Array(buf), i, acc = u8.length + ':';
    for (i = 0; i < u8.length; i += Math.max(1, Math.floor(u8.length / 8))) acc += u8[i] + ',';
    return acc;
  }
  function attach(opts, cb) {
    var video = opts.video;
    var log = opts.onLog || function () {};

    /* Candidate key systems, tried in order, because "access granted" does
       not mean "usable". Measured on Amazon Vega, 2026-11-27:
       requestMediaKeySystemAccess('com.widevine.alpha') RESOLVES and then
       createMediaKeys() rejects with NotSupportedError. A client that reads
       the first answer as support picks a CDM the device does not have.
       Vega's real CDM is PlayReady, so the fallback is the whole point.

       Which licence endpoint to use follows from which system won, so the
       caller passes a builder rather than a URL. */
    var candidates = opts.systems ||
      [opts.system || 'widevine'];
    var licenceUrlFor = opts.licenceUrlFor ||
      function () { return opts.licenceUrl || null; };
    var systemName = candidates[0];
    var keySystem = SYSTEMS[systemName] || systemName;
    var licenceUrl = null;
    var videoMime = opts.videoMime || 'video/mp4; codecs="avc1.4d401f"';
    var audioMime = opts.audioMime || 'audio/mp4; codecs="mp4a.40.2"';
    var settled = false;

    function done(err) {
      if (settled) return;
      settled = true;
      /* Which system won is reported back: the caller shows it, and on a
         device whose first choice failed it is the only way to know. */
      cb(err || null, err ? null : {
        system: systemName, keySystem: keySystem,
        /* So the loader can start the exchange from init data the MANIFEST
           carried rather than waiting for a segment to produce one. */
        prime: prime
      });
    }

    if (!navigator.requestMediaKeySystemAccess) {
      done('no EME: navigator.requestMediaKeySystemAccess is absent');
      return;
    }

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
    /* Which keys the CDM already holds, so an advert break does not buy a
       licence we already own. contracts/drm-continuity. */
    var continuity = w.KissDrmContinuity.create();
    /* Init data already reported as "not needed", so a stream that re-fires
       on every segment says it once rather than every two seconds. */
    var quiet = {};

    /* Structured telemetry alongside the prose log. A line is for a human
       reading a television's console; an event is for a harness counting
       licence requests across an advert break, which is the number that
       actually says whether a splice was cheap. Never carries a key id, a
       licence payload or a url. */
    function emit(ev) {
      if (!opts.onTelemetry) return;
      try { opts.onTelemetry(ev); } catch (e) {}
    }


    /* The licence request, with the retry policy applied.
     *
     * This gave up on its FIRST network failure, which is precisely the
     * moment it must not: a kickoff concentrates every viewer's entitlement
     * and licence call into the same few seconds, and a control plane under
     * that load answers slowly or not at all before the media path feels
     * anything. One dropped connection there was a viewer who never started.
     *
     * contracts/resilience gives a licence only TWO attempts, which is fewer
     * than a segment gets even though it matters more: each attempt costs a
     * decoder stall on a constrained set (contracts/drm-continuity), and
     * asking a saturated service a third time does not make it answer.
     *
     * THE SAME CHALLENGE IS RE-SENT. It is the CDM's message for this
     * session and it does not expire between attempts; generating a fresh
     * one would mean a new generateRequest and the stall this is avoiding.
     *
     * Jitter matters more here than anywhere else in the player. Three
     * million televisions failing a licence call at the same whistle and
     * retrying in lockstep is how a slow service becomes a dead one. */
    function licence(session, message) {
      var attempt = 0;

      function go() {
        attempt++;
        var x = new XMLHttpRequest();
        x.open('POST', licenceUrl, true);
        x.responseType = 'arraybuffer';
        x.setRequestHeader('Content-Type', 'application/octet-stream');
        /* Bounded, and shorter than the old 20s: waiting longer does not
           make a saturated licence service answer, and every second spent
           waiting is a second the viewer has no picture. */
        x.timeout = w.KissRetry.timeoutMs({ what: 'licence' });

        x.onload = function () {
          if (x.status < 200 || x.status >= 300) {
            /* Shaped so contracts/resilience can classify it: a 503 is worth
               another try, a 403 is an entitlement problem no retry fixes. */
            retryOrGiveUp('HTTP ' + x.status);
            return;
          }
          log('DRM licence ' + x.response.byteLength + ' bytes, updating session' +
              (attempt > 1 ? ' (attempt ' + attempt + ')' : ''));
          try {
            emit({ type: 'drm.licenceReceived', bytes: x.response.byteLength,
                   attempts: attempt });
            session.update(new Uint8Array(x.response)).then(function () {
              log('DRM session updated, keys usable');
            })['catch'](function (e) {
              log('DRM session.update rejected: ' + (e && e.name ? e.name : e));
            });
          } catch (e) {
            log('DRM session.update threw: ' + (e && e.name ? e.name : e));
          }
        };
        /* No url in any of these. The licence url carries a session token. */
        x.onerror = function () { retryOrGiveUp('network/CORS error: licence'); };
        x.ontimeout = function () { retryOrGiveUp('timeout: licence'); };
        try { x.send(message); }
        catch (e) { retryOrGiveUp('send threw: ' + (e.message || 'licence')); }
      }

      function retryOrGiveUp(err) {
        var p = w.KissRetry.plan(err, { what: 'licence', attempt: attempt });
        if (!p.retry) {
          log('DRM licence failed: ' + err + ' after ' + attempt + ' attempt(s)');
          emit({ type: 'drm.licenceFailed', attempts: attempt, kind: p.kind });
          done('licence ' + err);
          return;
        }
        var wait = p.delayMs + Math.random() * (p.jitterMs || 0);
        log('DRM licence attempt ' + attempt + ' failed (' + p.reason +
            '); again in ' + Math.round(wait) + 'ms');
        emit({ type: 'drm.licenceRetry', attempt: attempt, kind: p.kind,
               waitMs: Math.round(wait) });
        setTimeout(go, wait);
      }

      go();
    }

    function onEncrypted(e) {
      if (!mediaKeys) { log('DRM encrypted event before keys were ready'); return; }
      if (!e.initData) { log('DRM encrypted event with no initData'); return; }

      var fp = fingerprint(e.initData);
      var kids = keyIds(e.initData);

      /* THE DECISION THAT KEEPS A SPLICE CHEAP.
       *
       * Coming back from a clear advert into encrypted programme re-fires
       * this event with init data for keys the CDM already holds. Answering
       * it with a fresh session and a licence round trip is what stalls a
       * hardware decoder in the middle of the most valuable inventory of the
       * day. contracts/drm-continuity. */
      var verdict = w.KissDrmContinuity.decide(continuity, kids, fp);
      if (!verdict.request) {
        /* Said once per distinct init data, not once per event, or a stream
           that re-fires on every segment fills the log with it. */
        if (!quiet[fp]) {
          quiet[fp] = true;
          log('DRM licence not needed: ' + verdict.reason);
          emit({ type: 'drm.licenceSkipped', reason: verdict.reason,
                 keyCount: kids ? kids.length : 0 });
        }
        return;
      }
      if (seen[fp] && verdict.reason.indexOf('expired') < 0) return;
      seen[fp] = true;
      continuity = w.KissDrmContinuity.requested(continuity, fp);

      log('DRM encrypted: ' + e.initDataType + ', ' + e.initData.byteLength +
          ' bytes init data (' + verdict.reason + ')');
      emit({ type: 'drm.sessionCreating', reason: verdict.reason,
             initDataType: e.initDataType, keyCount: kids ? kids.length : 0 });

      var session;
      try { session = mediaKeys.createSession(); }
      catch (err) {
        log('DRM createSession threw: ' + (err && err.name ? err.name : err));
        emit({ type: 'drm.sessionFailed', error: (err && err.name) || 'threw' });
        return;
      }
      sessions.push(session);
      emit({ type: 'drm.sessionCreated', sessions: sessions.length });

      session.addEventListener('message', function (ev) {
        log('DRM challenge ' + ev.message.byteLength + ' bytes -> licence server');
        emit({ type: 'drm.licenceRequested', bytes: ev.message.byteLength,
               sessions: sessions.length });
        licence(session, ev.message);
      }, false);
      session.addEventListener('keystatuseschange', function () {
        /* Statuses AND the key they belong to - fed to the continuity state
           so the next splice can answer "already held". The ids are compared
           and never logged; only the statuses are printed. */
        var states = [], entries = [];
        try {
          session.keyStatuses.forEach(function (status, keyId) {
            states.push(status);
            if (keyId) entries.push({ kid: hexOf(keyId), status: status });
          });
        } catch (err2) {}
        if (entries.length) continuity = w.KissDrmContinuity.observe(continuity, entries);
        if (states.length) {
          log('DRM key status: ' + states.join(', '));
          emit({ type: 'drm.keyStatus', statuses: states });
        }
      }, false);

      try {
        session.generateRequest(e.initDataType, e.initData)['catch'](function (err3) {
          log('DRM generateRequest rejected: ' + (err3 && err3.name ? err3.name : err3));
        });
      } catch (err4) {
        log('DRM generateRequest threw: ' + (err4 && err4.name ? err4.name : err4));
      }
    }

    /* Start the licence exchange from init data the MANIFEST carried,
     * rather than waiting for the browser to find a pssh box in a segment.
     *
     * Routed through exactly the same handler as the `encrypted` event, so
     * there is one code path and one set of rules. If the event later fires
     * naming the same keys, contracts/drm-continuity answers "all keys
     * already held" and no second session or licence happens - the dedupe
     * that exists for advert breaks does this for free.
     *
     * Called with a cenc pssh box; `initDataType` is 'cenc' because that is
     * what a manifest cenc:pssh is. */
    function prime(initData, initDataType) {
      if (!initData) return;
      onEncrypted({ initData: initData.buffer || initData,
                    initDataType: initDataType || 'cenc' });
    }

    /* Each step logged separately. One combined "DRM setup failed" message
       cannot say whether the query, the CDM or the element refused, and those
       are three different device facts. */
    function trySystem(i) {
      if (i >= candidates.length) {
        done('no usable key system from ' + candidates.join(', '));
        return;
      }
      systemName = candidates[i];
      keySystem = SYSTEMS[systemName] || systemName;

      var url = licenceUrlFor(systemName);
      if (!url) {
        log('DRM ' + systemName + ': no licence url, skipping');
        trySystem(i + 1);
        return;
      }

      function next(stage, e) {
        var name = e && e.name ? e.name : String(e);
        log('DRM ' + systemName + ' unusable: ' + stage + ' -> ' + name);
        trySystem(i + 1);
      }

      log('DRM requesting ' + keySystem);
      try {
        navigator.requestMediaKeySystemAccess(keySystem, config).then(function (access) {
          log('DRM access granted for ' + keySystem);
          return access.createMediaKeys().then(function (keys) {
            log('DRM createMediaKeys ok for ' + keySystem);
            return video.setMediaKeys(keys).then(function () {
              mediaKeys = keys;
              licenceUrl = url;
              log('DRM MediaKeys attached to the video element, system ' + systemName);
              video.addEventListener('encrypted', onEncrypted, false);
              done(null);
            }, function (e) { next('setMediaKeys', e); });
          }, function (e) { next('createMediaKeys', e); });
        }, function (e) { next('requestMediaKeySystemAccess', e); })['catch'](function (e) {
          next('setup', e);
        });
      } catch (e) {
        next('threw synchronously', e);
      }
    }

    trySystem(0);
  }

  w.KissDrm = { attach: attach, systems: SYSTEMS, fingerprint: fingerprint };

  /* So the conformance runner can require() this outside a browser, the same
     idiom and the same reason as timebase.js. `fingerprint` is the whole
     point of the export: contracts/playback-negotiation says init data is
     identified by its key ids and not its bytes, and a rule nothing checks
     is a rule a port quietly drops. */
  if (typeof module !== 'undefined' && module.exports) module.exports = w.KissDrm;
})(typeof window !== 'undefined' ? window : this);
