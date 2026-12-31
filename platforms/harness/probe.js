/* Capability probing, three tiers. ES5 only, no dependencies.
 *
 * Implements docs/architecture/compatibility.md §1. The reason tier 2 and
 * tier 3 are kept as separate fields rather than collapsed into one boolean:
 * when they disagree, that disagreement IS the finding. Smart TVs routinely
 * assert support for codecs they cannot decode and expose methods that throw.
 */
(function (w) {
  'use strict';

  var VIDEO_CODECS = [
    ['avc1.42E01E', 'H.264 baseline'],
    ['avc1.4D401F', 'H.264 main'],
    ['avc1.640028', 'H.264 high 1080p'],
    ['avc1.640033', 'H.264 high 4K'],
    ['hvc1.1.6.L93.B0', 'HEVC main'],
    ['hev1.1.6.L93.B0', 'HEVC main (hev1)'],
    ['hvc1.2.4.L153.B0', 'HEVC main10 4K'],
    ['av01.0.08M.08', 'AV1 main'],
    ['vp09.00.10.08', 'VP9 profile 0'],
    ['dvh1.05.06', 'Dolby Vision profile 5'],
    ['dvhe.08.07', 'Dolby Vision profile 8']
  ];

  var AUDIO_CODECS = [
    ['mp4a.40.2', 'AAC-LC'],
    ['mp4a.40.5', 'HE-AAC'],
    ['mp4a.40.29', 'HE-AACv2'],
    ['ac-3', 'AC-3'],
    ['ec-3', 'E-AC-3 / Atmos carriage'],
    ['opus', 'Opus'],
    ['flac', 'FLAC']
  ];

  var KEY_SYSTEMS = [
    'com.widevine.alpha',
    'com.microsoft.playready',
    'com.microsoft.playready.recommendation',
    'com.apple.fps',
    'com.apple.fps.1_0',
    'org.w3.clearkey'
  ];

  function platform() {
    var ua = navigator.userAgent || '';
    var name = 'unknown', version = null, model = null, m;

    if (/Tizen/i.test(ua)) {
      name = 'tizen';
      m = /Tizen[ /]([0-9.]+)/i.exec(ua); if (m) version = m[1];
      m = /\b([A-Z]{2}[0-9]{2}[A-Z0-9]+)\b/.exec(ua); if (m) model = m[1];
    } else if (/Web0S|webOS|SmartTV/i.test(ua) && /LG/i.test(ua)) {
      name = 'webos';
      m = /Chr[o0]me\/([0-9]+)/i.exec(ua); if (m) version = 'chrome ' + m[1];
    } else if (/Web0S|webOS/i.test(ua)) {
      name = 'webos';
      m = /Chr[o0]me\/([0-9]+)/i.exec(ua); if (m) version = 'chrome ' + m[1];
    } else if (/VIDAA|Hisense/i.test(ua)) {
      name = 'vidaa';
      m = /VIDAA[ /]?([0-9.A-Z]+)/i.exec(ua); if (m) version = m[1];
    } else if (/Kepler/i.test(ua)) {
      /* BEFORE the AFT check, which this would otherwise match: a Vega stick
         carries an AFT model string too. They are not the same client - Vega
         is OpenEmbedded Linux with a Kepler WebView, not Android - and they
         differ where it counts: EME is unusable in the Vega WebView and the
         engine refuses cleartext http. Reporting both as "firetv" merges two
         sets of findings and overwrites one report with the other. */
      name = 'vega';
      m = /Kepler[ /]([0-9.]+)/i.exec(ua); if (m) version = 'kepler ' + m[1];
      m = /(AFT[A-Z0-9]+)/i.exec(ua); if (m) model = m[1];
    } else if (/AFT[A-Z0-9]/i.test(ua)) {
      name = 'firetv';
      m = /(AFT[A-Z0-9]+)/i.exec(ua); if (m) model = m[1];
    } else if (/Android.*TV|GoogleTV|BRAVIA/i.test(ua)) {
      name = 'androidtv';
    } else if (/HbbTV/i.test(ua)) {
      name = 'hbbtv';
      m = /HbbTV\/([0-9.]+)/i.exec(ua); if (m) version = m[1];
    } else if (/Android/i.test(ua)) {
      name = 'android';
    } else if (/iPhone|iPad|iPod/i.test(ua)) {
      name = 'ios';
    } else if (/Macintosh/i.test(ua)) {
      name = 'macos';
    } else if (/Windows/i.test(ua)) {
      name = 'windows';
    }
    if (!version) { m = /Chr[o0]me\/([0-9]+)/i.exec(ua); if (m) version = 'chrome ' + m[1]; }

    /* The engine, which is not what the string looks like.
     *
     * A Tizen 3.0 set reports "AppleWebKit/538.1 ... Version/3.0 TV
     * Safari/538.1", which reads like a 2014 Safari and is not one: it is
     * Chromium-efl 47. Trusting the Safari shape of that string sends you
     * looking for WebKit quirks that are not there. Recorded explicitly so
     * the report says what the engine actually is. */
    var engine = null;
    if (name === 'tizen' && version) {
      var maj = parseInt(version, 10);
      if (maj <= 3) engine = 'chromium 47 (behind a Safari UA — do not trust the UA shape)';
      else if (maj === 4) engine = 'chromium 56 approx';
      else if (maj === 5) engine = 'chromium 63-76 approx';
      else engine = 'chromium 76+ approx';
    } else if (name === 'webos') {
      m = /Chr[o0]me\/([0-9]+)/i.exec(ua);
      engine = m ? 'chromium ' + m[1] : 'chromium, version not in UA';
    }

    return { name: name, version: version, model: model, engine: engine, userAgent: ua };
  }

  /* ---- tier 1: presence ---- */
  function presence() {
    var hasFetch = typeof w.fetch === 'function';
    var streaming = false;
    if (hasFetch && typeof w.ReadableStream === 'function' && typeof w.Response === 'function') {
      // Presence of ReadableStream is not enough: the response must expose a
      // body. This is what gates low latency.
      try { streaming = 'body' in w.Response.prototype; } catch (e) { streaming = false; }
    }
    return {
      mse: typeof w.MediaSource === 'function',
      managedMediaSource: typeof w.ManagedMediaSource === 'function',
      /* null, not false, in an insecure context.
       *
       * EME is gated on a secure context in every modern browser, so over
       * the LAN http server `requestMediaKeySystemAccess` is simply absent.
       * Reporting that as `false` would record "this device has no EME",
       * which is a measurement nobody took -- the question could not be
       * asked. Measured on a Fire TV (Silk 156): isSecureContext false,
       * requestMediaKeySystemAccess undefined, crypto.subtle undefined,
       * while MediaSource is present because MSE is not gated the same way.
       *
       * The probe contract calls this exact distinction out. See
       * contracts/probe-contract. */
      eme: w.isSecureContext === false ? null : !!(navigator.requestMediaKeySystemAccess),
      secureContext: typeof w.isSecureContext === 'boolean' ? w.isSecureContext : null,
      emeLegacyWebkit: typeof HTMLMediaElement !== 'undefined' &&
                       !!(HTMLMediaElement.prototype && HTMLMediaElement.prototype.webkitGenerateKeyRequest),
      mediaCapabilities: !!(navigator.mediaCapabilities && navigator.mediaCapabilities.decodingInfo),
      fetch: hasFetch,
      streamingResponses: streaming,
      abortController: typeof w.AbortController === 'function',
      promise: typeof w.Promise === 'function',
      textTracks: typeof TextTrack !== 'undefined',
      vttCue: typeof w.VTTCue === 'function',
      requestVideoFrameCallback: typeof HTMLVideoElement !== 'undefined' &&
                                 !!(HTMLVideoElement.prototype && HTMLVideoElement.prototype.requestVideoFrameCallback),
      deviceMemoryGb: (typeof navigator.deviceMemory === 'number') ? navigator.deviceMemory : null,
      hardwareConcurrency: (typeof navigator.hardwareConcurrency === 'number') ? navigator.hardwareConcurrency : null,
      jsHeapLimitMb: (w.performance && w.performance.memory)
        ? Math.round(w.performance.memory.jsHeapSizeLimit / 1048576) : null,
      screen: { w: screen.width, h: screen.height, dpr: w.devicePixelRatio || 1 }
    };
  }

  /* ---- tier 2: assertion ---- */
  function assertCodecs() {
    var out = { video: [], audio: [], nativeHls: false, nativeDash: false };
    var vid = document.createElement('video');
    var i, mime;

    function canPlay(type) {
      try { return vid.canPlayType(type) || ''; } catch (e) { return ''; }
    }
    /* Whichever MediaSource this engine has.
     *
     * An iPhone has no `MediaSource` at all - only `ManagedMediaSource`,
     * which Apple added in iOS 17 and which is the only way to do MSE there.
     * Asking the missing one returned null for every codec, so a report from
     * an iPhone carried an EMPTY codec list and said nothing about a device
     * that decodes H.264 and HEVC perfectly well. Measured in the iOS 27
     * simulator, 2026-11-28: mse false, managedMediaSource true, codecs [].
     *
     * `codecSource` goes into the report so a reader knows which object
     * answered, per this contract's rule that `method` names how it was
     * asked. */
    var MS = (typeof w.MediaSource === 'function' && w.MediaSource.isTypeSupported)
             ? w.MediaSource
             : ((typeof w.ManagedMediaSource === 'function' && w.ManagedMediaSource.isTypeSupported)
                ? w.ManagedMediaSource : null);
    out.codecSource = MS
      ? (MS === w.MediaSource ? 'MediaSource.isTypeSupported'
                              : 'ManagedMediaSource.isTypeSupported')
      : null;

    function isTypeSupported(type) {
      if (!MS) return null;
      try { return !!MS.isTypeSupported(type); } catch (e) { return null; }
    }

    for (i = 0; i < VIDEO_CODECS.length; i++) {
      mime = 'video/mp4; codecs="' + VIDEO_CODECS[i][0] + '"';
      out.video.push({
        codec: VIDEO_CODECS[i][0],
        label: VIDEO_CODECS[i][1],
        mime: mime,
        mseAsserted: isTypeSupported(mime),
        elementAsserted: canPlay(mime)
      });
    }
    for (i = 0; i < AUDIO_CODECS.length; i++) {
      mime = 'audio/mp4; codecs="' + AUDIO_CODECS[i][0] + '"';
      out.audio.push({
        codec: AUDIO_CODECS[i][0],
        label: AUDIO_CODECS[i][1],
        mime: mime,
        mseAsserted: isTypeSupported(mime),
        elementAsserted: canPlay(mime)
      });
    }
    out.nativeHls = !!canPlay('application/vnd.apple.mpegurl');
    out.nativeDash = !!canPlay('application/dash+xml');
    out.mp2t = isTypeSupported('video/mp2t; codecs="avc1.42E01E,mp4a.40.2"');
    out.hdr = {
      // Media Queries are the only signal available synchronously; they say
      // what the *display* can do, not what the decoder accepts.
      hdrDisplay: !!(w.matchMedia && w.matchMedia('(dynamic-range: high)').matches),
      colorGamutP3: !!(w.matchMedia && w.matchMedia('(color-gamut: p3)').matches),
      colorGamutRec2020: !!(w.matchMedia && w.matchMedia('(color-gamut: rec2020)').matches)
    };
    return out;
  }

  /* ---- tier 3: behaviour ---- */
  /* Build a real MediaSource and actually call things. ~30ms, once. */
  function behaviour(cb) {
    var result = {
      mediaSourceConstructs: false,
      sourceOpenFires: false,
      addSourceBufferWorks: false,
      twoSourceBuffers: false,
      changeTypePresent: false,
      changeTypeCallable: null,
      removePresent: false,
      timestampOffsetWritable: null,
      appendWindowWritable: null,
      setLiveSeekableRangePresent: false,
      durationWritable: null,
      error: null
    };

    /* NO MediaSource MEANS THE QUESTIONS ARE MEANINGLESS, NOT ANSWERED NO.
     *
     * This returned the zeroed struct, so a device without MediaSource
     * reported `changeTypePresent: false` and `addSourceBufferWorks: false` -
     * measurements nobody took. The committed iOS simulator report carries
     * exactly that: `mse: false`, `managedMediaSource: true`, and a tier-3
     * block full of falses produced by this line rather than by a probe.
     *
     * contracts/probe-contract is unambiguous about it and uses this very
     * field as its worked example: "An Apple TV has no SourceBuffer, so
     * changeType: false would be a measurement nobody took. It is null." The
     * rule was being honoured by the clients that OMIT the block and broken
     * by the one stack that reaches this line.
     *
     * Found 2026-12-31 while auditing changeType evidence for mid-period
     * switching - where believing a false would have meant believing a
     * capability was absent on a device that was never asked. */
    if (typeof w.MediaSource !== 'function') {
      result.mediaSourceConstructs = false;   /* asked, and the answer is no */
      result.sourceOpenFires = null;
      result.addSourceBufferWorks = null;
      result.twoSourceBuffers = null;
      result.changeTypePresent = null;
      result.removePresent = null;
      result.setLiveSeekableRangePresent = null;
      result.error = 'no MediaSource: every SourceBuffer question below is ' +
                     'unanswerable here rather than answered no';
      cb(result); return;
    }

    var probeMime = 'video/mp4; codecs="avc1.42E01E"';
    var audioMime = 'audio/mp4; codecs="mp4a.40.2"';
    // Fall back to whatever the device does claim, so a device without
    // baseline H.264 still yields a behaviour result rather than nothing.
    try {
      if (MediaSource.isTypeSupported && !MediaSource.isTypeSupported(probeMime)) {
        probeMime = 'video/mp4; codecs="avc1.4D401F"';
      }
    } catch (e) {}

    var ms, url, video, done = false;

    function finish() {
      if (done) return;
      done = true;
      try { if (ms && ms.readyState === 'open') ms.endOfStream(); } catch (e) {}
      try { if (video) { video.removeAttribute('src'); video.load(); } } catch (e) {}
      try { if (url) URL.revokeObjectURL(url); } catch (e) {}
      cb(result);
    }

    try {
      ms = new MediaSource();
      result.mediaSourceConstructs = true;
      video = document.createElement('video');
      url = URL.createObjectURL(ms);
      video.src = url;
    } catch (e) {
      result.error = String(e && e.message || e);
      finish();
      return;
    }

    // Some old firmwares never fire sourceopen on a detached element.
    var timer = setTimeout(function () {
      result.error = result.error || 'sourceopen did not fire within 3000ms';
      finish();
    }, 3000);

    ms.addEventListener('sourceopen', function () {
      clearTimeout(timer);
      result.sourceOpenFires = true;
      var sb = null, sb2 = null;

      try {
        sb = ms.addSourceBuffer(probeMime);
        result.addSourceBufferWorks = true;
      } catch (e) {
        result.error = 'addSourceBuffer: ' + String(e && e.message || e);
        finish();
        return;
      }

      try { sb2 = ms.addSourceBuffer(audioMime); result.twoSourceBuffers = true; } catch (e) {}

      result.changeTypePresent = typeof sb.changeType === 'function';
      result.removePresent = typeof sb.remove === 'function';
      result.setLiveSeekableRangePresent = typeof ms.setLiveSeekableRange === 'function';

      /* The point of tier 3. changeType is present on plenty of TVs that
         throw InvalidStateError the moment it is called. */
      if (result.changeTypePresent) {
        try { sb.changeType(probeMime); result.changeTypeCallable = true; }
        catch (e) { result.changeTypeCallable = false; result.changeTypeError = String(e && e.name || e); }
      }

      try { sb.timestampOffset = 0; result.timestampOffsetWritable = true; }
      catch (e) { result.timestampOffsetWritable = false; }

      try { sb.appendWindowStart = 0; sb.appendWindowEnd = 10; result.appendWindowWritable = true; }
      catch (e) { result.appendWindowWritable = false; }

      try { ms.duration = 60; result.durationWritable = true; }
      catch (e) { result.durationWritable = false; }

      finish();
    }, false);
  }

  /* ---- encryption schemes, with a control ----
   *
   * `requestMediaKeySystemAccess` with no `encryptionScheme` declared answers
   * the easy question, and the answer is close to useless: this LG says yes to
   * `com.apple.fps`, which it cannot honour. OTNet therefore picks DASH vs HLS
   * from the platform and the asset's variants, never from an EME probe, and
   * that is the right call — but it is worth knowing *why* the probe cannot be
   * trusted rather than simply distrusting it.
   *
   * `encryptionScheme` was added to EME well after these engines shipped, and
   * an unknown dictionary member is silently ignored rather than rejected. So
   * a device that predates it reports every scheme supported, including ones
   * that do not exist. Hence the control: a deliberately invalid scheme name.
   *
   *   control accepted -> the member is ignored, cenc/cbcs mean nothing here
   *   control rejected -> the member is honoured, cenc/cbcs are real answers
   *
   * This is the tier-2-versus-tier-3 idea applied to DRM: ask a question the
   * device must get wrong, and use the wrong answer to calibrate the rest. */
  var CONTROL_SCHEME = 'kiss-not-a-real-scheme';

  function schemeProbe(ks, scheme, cb) {
    var config = [{
      initDataTypes: ['cenc', 'keyids'],
      videoCapabilities: [{
        contentType: 'video/mp4; codecs="avc1.42E01E"',
        encryptionScheme: scheme
      }],
      distinctiveIdentifier: 'optional',
      persistentState: 'optional',
      sessionTypes: ['temporary']
    }];
    var settled = false;
    var t = setTimeout(function () {
      if (settled) return; settled = true; cb(null);
    }, 3000);
    try {
      navigator.requestMediaKeySystemAccess(ks, config).then(function () {
        if (settled) return; settled = true; clearTimeout(t); cb(true);
      })['catch'](function () {
        if (settled) return; settled = true; clearTimeout(t); cb(false);
      });
    } catch (e) {
      if (settled) return; settled = true; clearTimeout(t); cb(false);
    }
  }

  /* Walk every supported key system against cenc, cbcs and the control. */
  function encryptionSchemes(systems, cb) {
    if (!navigator.requestMediaKeySystemAccess) { cb(systems); return; }
    var names = [], ks;
    for (ks in systems) {
      if (systems.hasOwnProperty(ks) && systems[ks].supported) names.push(ks);
    }

    var i = 0;
    function nextSystem() {
      if (i >= names.length) { cb(systems); return; }
      var name = names[i++];
      var schemes = ['cenc', 'cbcs', CONTROL_SCHEME];
      var j = 0, result = {};
      function nextScheme() {
        if (j >= schemes.length) {
          var controlAccepted = result[CONTROL_SCHEME];
          systems[name].schemes = {
            cenc: result.cenc,
            cbcs: result.cbcs,
            controlAccepted: controlAccepted,
            /* The only field a caller should branch on. */
            trustworthy: controlAccepted === false
          };
          nextSystem();
          return;
        }
        var sc = schemes[j++];
        schemeProbe(name, sc, function (ok) { result[sc] = ok; nextScheme(); });
      }
      nextScheme();
    }
    nextSystem();
  }

  /* ---- EME (async) ---- */
  function keySystems(cb) {
    var out = {};
    /* Same rule as tier 1: in an insecure context the API is absent and the
       question is unanswerable, so report nothing rather than a list of
       systems the device appears not to have. */
    if (!navigator.requestMediaKeySystemAccess) { cb(out); return; }

    var i = 0;
    function next() {
      if (i >= KEY_SYSTEMS.length) { cb(out); return; }
      var ks = KEY_SYSTEMS[i++];
      var config = [{
        initDataTypes: ['cenc', 'keyids'],
        videoCapabilities: [{ contentType: 'video/mp4; codecs="avc1.42E01E"' }],
        audioCapabilities: [{ contentType: 'audio/mp4; codecs="mp4a.40.2"' }],
        distinctiveIdentifier: 'optional',
        persistentState: 'optional',
        sessionTypes: ['temporary']
      }];
      var settled = false;
      var t = setTimeout(function () {
        if (settled) return;
        settled = true;
        out[ks] = { supported: false, note: 'timed out after 4000ms' };
        next();
      }, 4000);

      try {
        /* TWO steps, not one, because the first answer is not the answer.
         *
         * Measured on Amazon Vega (Kepler 2.1, AFTCA002), 2026-11-27:
         * requestMediaKeySystemAccess RESOLVES for both com.widevine.alpha
         * and com.microsoft.playready - the native log prints
         * `requestMediaKeySystemAccess result=1` and offers hardware
         * robustness - and createMediaKeys() then rejects with
         * NotSupportedError for every configuration tried, eight per system.
         * The WebView advertises an EME interface with no CDM behind it; on
         * Vega the real one is a polyfill in the React Native layer
         * (@amazon-devices/react-native-w3cmedia), which a page cannot reach.
         *
         * Reporting the first resolve as support put `supported: true,
         * trustworthy: true` in a report for a device that cannot decrypt a
         * single frame. A probe that overstates is worse than one that is
         * silent, so support now means a CDM was actually created. */
        navigator.requestMediaKeySystemAccess(ks, config).then(function (access) {
          var cfg = {};
          try { cfg = access.getConfiguration ? access.getConfiguration() : {}; } catch (e) {}
          var detail = {
            persistentState: cfg.persistentState || null,
            distinctiveIdentifier: cfg.distinctiveIdentifier || null,
            robustness: (cfg.videoCapabilities && cfg.videoCapabilities[0] &&
                         cfg.videoCapabilities[0].robustness) || null
          };
          return access.createMediaKeys().then(function () {
            if (settled) return; settled = true; clearTimeout(t);
            detail.supported = true;
            detail.cdmCreated = true;
            out[ks] = detail;
            next();
          }, function (e2) {
            if (settled) return; settled = true; clearTimeout(t);
            detail.supported = false;
            detail.cdmCreated = false;
            detail.note = 'access granted but createMediaKeys rejected: ' +
                          String(e2 && e2.name || e2);
            out[ks] = detail;
            next();
          });
        })['catch'](function (e) {
          if (settled) return; settled = true; clearTimeout(t);
          out[ks] = { supported: false, note: String(e && e.name || e) };
          next();
        });
      } catch (e) {
        if (settled) return; settled = true; clearTimeout(t);
        out[ks] = { supported: false, note: 'threw: ' + String(e && e.message || e) };
        next();
      }
    }
    next();
  }

  w.KissProbe = {
    run: function (cb) {
      var report = {
        probedAt: new Date().toISOString(),
        platform: platform(),
        tier1Presence: presence(),
        tier2Asserted: assertCodecs(),
        tier3Behaviour: null,
        keySystems: null
      };
      behaviour(function (b) {
        report.tier3Behaviour = b;
        keySystems(function (k) {
          encryptionSchemes(k, function (withSchemes) {
            report.keySystems = withSchemes;
            cb(report);
          });
        });
      });
    }
  };
})(window);
