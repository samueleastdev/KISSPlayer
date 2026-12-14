/* Harness UI. ES5 only. */
(function (w, d) {
  'use strict';

  var LOCAL = w.KISS_LOCAL || {};
  var state = { caps: null, conf: null, streams: null, playStats: [], log: [] };
  var activePlayback = null;

  function $(id) { return d.getElementById(id); }
  function esc(s) {
    return String(s === null || s === undefined ? '' : s)
      .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
  }
  function yn(v) {
    if (v === true) return '<span class="yes">yes</span>';
    if (v === false) return '<span class="no">no</span>';
    return '<span class="dim">&mdash;</span>';
  }

  /* ---- tabs ---- */
  function showPanel(id) {
    var panels = d.querySelectorAll('.panel'), tabs = d.querySelectorAll('.tab'), i;
    for (i = 0; i < panels.length; i++) panels[i].className = 'panel' + (panels[i].id === id ? ' active' : '');
    for (i = 0; i < tabs.length; i++) tabs[i].className = 'tab' + (tabs[i].getAttribute('data-panel') === id ? ' active' : '');
    // A new panel starts at its top, never halfway down where the last one
    // was left.
    if (w.KissNav && w.KissNav.toTop) w.KissNav.toTop();
  }
  (function () {
    var tabs = d.querySelectorAll('.tab'), i;
    for (i = 0; i < tabs.length; i++) {
      (function (t) {
        t.onclick = function () { showPanel(t.getAttribute('data-panel')); };
      })(tabs[i]);
    }
    showPanel('p-caps');
  })();

  /* Everything the harness says goes to the screen AND to the beacon, when
     one is configured. On a retail Samsung the screen is the only output and
     it is read across a room, so the beacon is what actually gets diagnosed. */
  function report(msg) {
    if (w.__kissReport) w.__kissReport(msg);
  }
  function status(msg) {
    $('status').innerHTML = esc(msg);
    report('status: ' + msg);
  }

  /* ---- capabilities ---- */
  function renderCaps(r) {
    var h = [], p = r.platform, t1 = r.tier1Presence, t2 = r.tier2Asserted, t3 = r.tier3Behaviour;

    $('device-line').innerHTML = esc(
      p.name + (p.version ? ' ' + p.version : '') + (p.model ? ' · ' + p.model : '') +
      (p.engine ? ' · ' + p.engine : '') +
      ' · ' + t1.screen.w + '×' + t1.screen.h +
      (t1.deviceMemoryGb ? ' · ' + t1.deviceMemoryGb + 'GB' : '') +
      (t1.jsHeapLimitMb ? ' · heap limit ' + t1.jsHeapLimitMb + 'MB' : '')
    );

    h.push('<h2>Tier 1 &mdash; presence</h2><table>');
    var rows = [
      ['MediaSource', t1.mse], ['ManagedMediaSource', t1.managedMediaSource],
      ['EME (requestMediaKeySystemAccess)', t1.eme], ['legacy webkit EME', t1.emeLegacyWebkit],
      ['MediaCapabilities', t1.mediaCapabilities], ['fetch', t1.fetch],
      ['streaming fetch body <em>(gates low latency)</em>', t1.streamingResponses],
      ['AbortController', t1.abortController], ['Promise', t1.promise],
      ['VTTCue', t1.vttCue], ['requestVideoFrameCallback', t1.requestVideoFrameCallback]
    ];
    for (var i = 0; i < rows.length; i++) h.push('<tr><td>' + rows[i][0] + '</td><td>' + yn(rows[i][1]) + '</td></tr>');
    h.push('</table>');

    h.push('<h2>Tier 3 &mdash; behaviour <span class="dim">(built a real MediaSource and called it)</span></h2><table>');
    var b = [
      ['MediaSource constructs', t3.mediaSourceConstructs],
      ['sourceopen fires', t3.sourceOpenFires],
      ['addSourceBuffer works', t3.addSourceBufferWorks],
      ['two SourceBuffers (A/V)', t3.twoSourceBuffers],
      ['changeType present', t3.changeTypePresent],
      ['<strong>changeType actually callable</strong>', t3.changeTypeCallable],
      ['remove() present', t3.removePresent],
      ['timestampOffset writable', t3.timestampOffsetWritable],
      ['appendWindow writable', t3.appendWindowWritable],
      ['setLiveSeekableRange present', t3.setLiveSeekableRangePresent],
      ['duration writable', t3.durationWritable]
    ];
    for (i = 0; i < b.length; i++) h.push('<tr><td>' + b[i][0] + '</td><td>' + yn(b[i][1]) + '</td></tr>');
    h.push('</table>');
    if (t3.changeTypePresent && t3.changeTypeCallable === false) {
      h.push('<p class="warn">changeType exists but threw ' + esc(t3.changeTypeError || '') +
             '. This is exactly the lie tier 3 is for: set recovery.onCodecSwitch = "reload-buffer" ' +
             'and add a quirk entry naming this device and firmware.</p>');
    }
    if (t3.error) h.push('<p class="no">tier 3 error: ' + esc(t3.error) + '</p>');

    h.push('<h2>Key systems</h2><table><tr><th>system</th><th>supported</th>' +
           '<th>cenc</th><th>cbcs</th><th>robustness</th><th>note</th></tr>');
    var anyUntrustworthy = false;
    for (var ks in r.keySystems) {
      if (!r.keySystems.hasOwnProperty(ks)) continue;
      var k = r.keySystems[ks];
      var sc = k.schemes;
      /* A scheme answer is only shown when the control proved the device
         actually honours encryptionScheme. Otherwise it is not an answer. */
      var cencCell, cbcsCell;
      if (!sc) {
        cencCell = cbcsCell = '<span class="dim">&mdash;</span>';
      } else if (!sc.trustworthy) {
        anyUntrustworthy = true;
        cencCell = cbcsCell = '<span class="warn">unknowable</span>';
      } else {
        cencCell = yn(sc.cenc);
        cbcsCell = yn(sc.cbcs);
      }
      h.push('<tr><td>' + esc(ks) + '</td><td>' + yn(k.supported) + '</td><td>' +
             cencCell + '</td><td>' + cbcsCell + '</td><td>' +
             esc(k.robustness || '') + '</td><td class="dim">' + esc(k.note || '') + '</td></tr>');
    }
    h.push('</table>');
    if (anyUntrustworthy) {
      h.push('<p class="warn">This engine accepted a deliberately invalid ' +
             '<code>encryptionScheme</code>, so it ignores the field entirely and ' +
             '<strong>cannot be asked whether it supports cenc or cbcs</strong>. ' +
             'Any scheme it claims is meaningless. Choose the protocol from the ' +
             'platform and the asset, never from this probe &mdash; which is what ' +
             'OTNet does (<code>pickMintProtocol</code>: prefer DASH, fall back to ' +
             'HLS only when the asset is HLS-only).</p>');
    }

    h.push('<h2>Codecs <span class="dim">(MSE assertion vs video element assertion)</span></h2>');
    h.push('<table><tr><th>codec</th><th></th><th>MSE</th><th>element</th></tr>');
    function codecRows(list) {
      for (var j = 0; j < list.length; j++) {
        var c = list[j];
        var elOk = c.elementAsserted === 'probably' || c.elementAsserted === 'maybe';
        var disagree = (c.mseAsserted === true && !elOk) || (c.mseAsserted === false && c.elementAsserted === 'probably');
        h.push('<tr' + (disagree ? ' class="disagree"' : '') + '><td>' + esc(c.codec) +
               '</td><td class="dim">' + esc(c.label) + '</td><td>' + yn(c.mseAsserted) +
               '</td><td>' + (c.elementAsserted ? esc(c.elementAsserted) : '<span class="no">no</span>') + '</td></tr>');
      }
    }
    codecRows(t2.video);
    codecRows(t2.audio);
    h.push('</table>');
    h.push('<p class="dim">Highlighted rows disagree between the two assertions. ' +
           'Neither is proof of decode: only playing the stream is.</p>');

    h.push('<h2>Containers and display</h2><table>');
    h.push('<tr><td>native HLS</td><td>' + yn(t2.nativeHls) + '</td></tr>');
    h.push('<tr><td>native DASH</td><td>' + yn(t2.nativeDash) + '</td></tr>');
    h.push('<tr><td>MPEG-TS in MSE</td><td>' + yn(t2.mp2t) + '</td></tr>');
    h.push('<tr><td>HDR display</td><td>' + yn(t2.hdr.hdrDisplay) + '</td></tr>');
    h.push('<tr><td>P3 gamut</td><td>' + yn(t2.hdr.colorGamutP3) + '</td></tr>');
    h.push('<tr><td>Rec.2020 gamut</td><td>' + yn(t2.hdr.colorGamutRec2020) + '</td></tr>');
    h.push('</table>');

    $('caps-out').innerHTML = h.join('');
  }

  /* ---- conformance ---- */
  function renderConf(tests, done) {
    var h = ['<table><tr><th>test</th><th></th><th>detail</th></tr>'], i;
    for (i = 0; i < tests.length; i++) {
      var t = tests[i];
      h.push('<tr><td>' + esc(t.name) + '</td><td>' +
             (t.pass ? '<span class="yes">pass</span>' : '<span class="no">FAIL</span>') +
             '</td><td>' + esc(t.detail || '') + '</td></tr>');
      if (t.answers) h.push('<tr><td></td><td></td><td class="dim">' + esc(t.answers) + '</td></tr>');
    }
    h.push('</table>');
    if (!done) h.push('<p class="warn">running&hellip;</p>');
    $('conf-out').innerHTML = h.join('');
  }

  $('run-conf').onclick = function () {
    $('run-conf').disabled = true;
    $('conf-out').innerHTML = 'running&hellip;';
    status('Conformance running. The capacity test appends until the device refuses, up to 45s.');
    w.KissConformance.run(
      function (tests) { renderConf(tests, false); },
      function (tests) {
        state.conf = tests;
        renderConf(tests, true);
        $('run-conf').disabled = false;
        status('Conformance finished.');
      },
      /* The capacity result is a DEVICE FACT, true until the firmware
         changes, and it used to be printed and forgotten. Folded into the
         stored profile here so the next programme on this set starts below
         the cliff instead of walking off it. contracts/device-profile. */
      function (observation) {
        var plat = w.KissDeviceStore.platform(state.caps);
        var p = w.KissProfile.learn(w.KissDeviceStore.load(), observation, plat);
        w.KissDeviceStore.save(p);
        report('device: learned ' + observation.kind + ' at ' +
               Math.round(observation.bytes / 1024) + ' KiB; profile now has ' +
               p.observations + ' observation(s)');
      }
    );
  };

  /* ---- streams ---- */
  function log(line) {
    state.log.push(line);
    if (state.log.length > 300) state.log.shift();
    var s = $('play-stat');
    s.innerHTML = '<div class="mono">' + esc(state.log.slice(-18).join('\n')) + '</div>';
    report('play: ' + line);
  }

  function renderStreamStat(st) {
    var h = [];
    h.push('<strong>' + esc(st.url) + '</strong><br>');
    h.push('periods ' + st.periods + ' · segments ' + st.segments +
           ' · ' + Math.round(st.bytes / 1024) + 'KB' +
           (st.firstFrameMs !== null ? ' · first frame ' + st.firstFrameMs + 'ms' : ''));
    if (st.adMarkers.length) {
      h.push('<br><span class="warn">manifest ad markers: ' + st.adMarkers.length + '</span>');
      for (var i = 0; i < st.adMarkers.length; i++) {
        h.push('<br><span class="dim">· ' + esc(st.adMarkers[i].period) + ' — ' +
               esc(st.adMarkers[i].marker.where) + ' ' + esc(st.adMarkers[i].marker.scheme) + '</span>');
      }
    }
    if (st.emsg.length) {
      h.push('<br><span class="warn">in-band emsg boxes seen: ' + st.emsg.length + '</span>');
      h.push('<br><span class="dim">· ' + esc(st.emsg[st.emsg.length - 1].scheme) + '</span>');
    }
    if (st.errors.length) h.push('<br><span class="no">' + esc(st.errors.join(' | ')) + '</span>');
    h.push('<div class="mono" style="margin-top:8px">' + esc(state.log.slice(-18).join('\n')) + '</div>');
    $('play-stat').innerHTML = h.join('');
  }

  function stopPlayback() {
    if (activePlayback) { try { activePlayback(); } catch (e) {} activePlayback = null; }
    var v = $('v');
    try { v.pause(); v.removeAttribute('src'); v.load(); } catch (e) {}
    state.log = [];
  }

  function playStream(s) {
    if (s.source === 'otnet') { playOtnet(s); return; }
    stopPlayback();
    status('Playing ' + s.name);
    log('=== ' + s.id);

    var v = $('v');
    /* Bring the picture on screen. Selecting a stream from the list and then
       being told "Playing…" by a status line while the video is scrolled out
       of view is the worst possible outcome on a television. */
    if (w.KissNav && w.KissNav.toTop) w.KissNav.toTop();

    if (s.type === 'hls' || s.type === 'mp4') {
      /* No HLS support in the harness by design. Hand it to the platform:
         that still answers "can this device play this stream at all". */
      log('type=' + s.type + ': using native playback (video.src), not MSE');
      v.src = s.url;
      v.play && v.play();
      var st = { id: s.id, url: s.url.split('?')[0], periods: 0, segments: 0, bytes: 0,
                 emsg: [], adMarkers: [], firstFrameMs: null, errors: [], native: true };
      v.onloadeddata = function () { st.firstFrameMs = 0; renderStreamStat(st); };
      v.onerror = function () {
        st.errors.push('native playback error code ' + (v.error ? v.error.code : '?'));
        renderStreamStat(st);
      };
      renderStreamStat(st);
      state.playStats.push(st);
      return;
    }

    var stats = null;
    w.KissDashProbe.play({
      url: s.url,
      video: v,
      maxSegmentsPerPeriod: 4,
      onLog: log,
      onStat: function (st) { st.id = s.id; stats = st; renderStreamStat(st); },
      onDispose: function (fn) { activePlayback = fn; }
    });
    /* Keep whatever the last reported stats were for the report. */
    setTimeout(function () { if (stats) state.playStats.push(stats); }, 30000);
  }

  /* ---- OTNet source ----
   *
   * Two steps, both worth having separately. The mint turns a content id into
   * a stitched manifest URL: that is the thing a player needs and the thing
   * the wrapper exists to provide. The manifest inspection then counts the ad
   * structure, which is the part the catalogue is missing — streams.json
   * records a DASH inline-ad-period gap and an HLS EXT-X-DISCONTINUITY gap,
   * and an OTNet stitch is both.
   *
   * The stitched streams are encrypted (DASH cenc, HLS cbcs). The harness has
   * no EME, so it does not attempt playback on them: it says so and stops.
   * Appending encrypted segments with a dumb loader would fail in a way that
   * tells you nothing about the device, which is the opposite of the point. */
  function playOtnet(s) {
    stopPlayback();
    status('OTNet: minting ' + s.otnetProtocol + '\u2026');
    log('=== ' + s.id);

    var st = {
      id: s.id,
      url: 'otnet/' + s.otnetProtocol + '/' + (getLocal('otnet.contentId') || 'unknown'),
      periods: 0, segments: 0, bytes: 0, emsg: [], adMarkers: [],
      firstFrameMs: null, errors: [], otnet: null
    };
    state.playStats.push(st);

    w.KissOtnet.resolve({ protocol: s.otnetProtocol }, function (err, r) {
      if (err) {
        st.errors.push('mint failed: ' + err);
        log('MINT FAILED: ' + err);
        status('OTNet mint failed: ' + err);
        renderStreamStat(st);
        return;
      }

      /* Never the session token, never a query string. */
      log('minted ' + r.protocol + ' -> ' + w.KissOtnet.safeUrl(r.url));
      if (r.title) log('title: ' + r.title);
      if (r.decision) {
        log('server chose: ' + r.decision.protocol + '/' + r.decision.container +
            ' ' + (r.decision.scheme || 'clear') +
            ' keys=' + ((r.decision.keySystems || []).join('+') || 'none') +
            ' (' + (r.decision.reason || '?') + ')');
      }
      log(r.adBreaks.length + ' ad break(s) declared by the mint');
      var i;
      for (i = 0; i < r.adBreaks.length; i++) {
        var b = r.adBreaks[i];
        st.adMarkers.push({
          period: b.type + '-' + i,
          marker: { where: 'mint.adbreaks', scheme: b.type + ' @' + b.startTime + 's +' + b.duration + 's' }
        });
      }

      st.otnet = {
        protocol: r.protocol,
        url: w.KissOtnet.safeUrl(r.url),
        decision: r.decision,
        drm: r.drm ? { provider: r.drm.provider, container: r.drm.container, keyCount: (r.drm.kids || []).length } : null,
        adBreaks: r.adBreaks.length
      };
      renderStreamStat(st);

      w.KissOtnet.inspectManifest(r, function (ierr, shape) {
        if (ierr) {
          st.errors.push('manifest inspect: ' + ierr);
          log('manifest inspect failed: ' + ierr);
        } else {
          st.otnet.manifest = shape;
          st.periods = shape.periods;
          log('manifest ' + shape.bytes + ' bytes: periods=' + shape.periods +
              ' xlink=' + shape.xlinkPeriods +
              ' discontinuities=' + shape.discontinuities +
              ' dateRanges=' + shape.dateRanges +
              ' encryptionTags=' + shape.encryptionTags);
        }
        renderStreamStat(st);

        /* HLS is out of scope here whatever its encryption: the harness has
           no HLS loader, and OTNet packages HLS as cbcs/FairPlay, which this
           device cannot decrypt even with a key. Say so and stop. */
        if (r.protocol !== 'dash') {
          var hlsWhy = 'unsupported here: the harness has no HLS loader, and this ' +
                       'stitch is ' + ((r.decision && r.decision.scheme) || 'cbcs') +
                       '/FairPlay which this device cannot decrypt. Structure above ' +
                       'is still a real measurement.';
          st.errors.push(hlsWhy);
          log(hlsWhy);
          status('OTNet HLS minted and inspected. Playback not attempted.');
          renderStreamStat(st);
          return;
        }

        /* Encrypted DASH: play it for real.
         *
         * The licence url carries the session token, so it goes straight to
         * the DRM module and is never logged or reported. Widevine because
         * this is cenc on webOS; see otnet.md on why the protocol and key
         * system are chosen from the platform and not from a probe. */
        var drm = null;
        if (r.drm) {
          var lic = w.KissOtnet.licenceUrl(r, 'widevine');
          if (!lic) {
            var noTok = 'stream is encrypted but the mint returned no session token, ' +
                        'so no licence can be requested';
            st.errors.push(noTok);
            log(noTok);
            renderStreamStat(st);
            return;
          }
          drm = { licenceUrl: lic, system: 'widevine' };
          log('encrypted (' + (r.drm.provider || 'drm') + ', ' +
              ((r.decision && r.decision.scheme) || 'cenc') +
              '): acquiring a Widevine licence');
          status('OTNet: acquiring licence, then playing');
        } else {
          status('OTNet: playing clear stitched stream');
        }

        w.KissDashProbe.play({
          url: r.url,
          video: $('v'),
          drm: drm,
          /* Real timeline, whole periods. An OTNet stitch is already a set of
             abutting periods -- verified on this content: 79.104 + 76 +
             79.104 + ... with no gaps -- so placing each at its true offset
             plays it as the source intends, ads at their real length in their
             real places. Compacting it instead just flicks between ad and
             content every few seconds.

             Budgeted rather than unbounded: the whole stitch is 542s, which is
             both slow to fetch and a real risk of QuotaExceededError on a TV.
             170s covers preroll -> content -> into the first midroll, which is
             enough to watch the transitions happen. */
          timeline: 'real',
          /* Keep a minute in front of the playhead and drop what is half a
             minute behind, rather than appending a fixed slab and stopping.
             A flat budget played the preroll and the first content period and
             then halted mid-midroll with `ended` true, which looks exactly
             like a crash. This plays the whole 542s stitch with flat memory. */
          aheadSeconds: 60,
          behindSeconds: 30,
          maxSegmentsPerPeriod: 400,
          onLog: log,
          onStat: function (live) {
            live.otnet = st.otnet;
            /* Fold the playback counters back into the stat the report
               carries. Without this the OTNet row said "segments 0" for a
               stream that had just played, which reads as a failure and is
               the opposite of what happened. The mint's ad-break list is
               kept: it is richer than what the manifest walk produces. */
            st.segments = live.segments;
            st.bytes = live.bytes;
            st.firstFrameMs = live.firstFrameMs;
            if (typeof live.appendedSeconds === 'number') st.appendedSeconds = live.appendedSeconds;
            if (live.emsg && live.emsg.length) st.emsg = live.emsg;
            if (live.errors && live.errors.length) st.errors = st.errors.concat(live.errors);
            renderStreamStat(live);
          },
          onDispose: function (fn) { activePlayback = fn; }
        });
      });
    });
  }

  /* Catalogue entries for OTNet.
   *
   * Not in streams.json because they have no static URL to verify — the URL
   * is minted per session — and `./build.sh streams` verifies that file by
   * fetching every url in it.
   *
   * Two entries, and which one is listed first matters. The device's own
   * protocol comes first because that is the real test; the other protocol
   * is listed as a cross-check, because its manifest is where the HLS
   * discontinuity shape can be counted even on a device that could never
   * decrypt it. */
  function otnetEntries() {
    if (!w.KissOtnet) return [];
    var platformName = state.caps && state.caps.platform ? state.caps.platform.name : null;
    var mine = w.KissOtnet.preferredProtocol(platformName);
    var other = mine === 'dash' ? 'hls' : 'dash';

    var shape = {
      dash: {
        label: 'inline ad periods, cenc',
        properties: ['ssai', 'multi-period', 'inline-ad-periods', 'drm', 'cenc'],
        covers: 'the DASH inline-ad-period gap in streams.json'
      },
      hls: {
        label: 'EXT-X-DISCONTINUITY ads, cbcs',
        properties: ['ssai', 'discontinuity', 'daterange', 'scte35', 'drm', 'cbcs'],
        covers: 'the EXT-X-DISCONTINUITY gap that blocks the HLS side of Decision 1'
      }
    };

    function entry(proto, isMine) {
      var sh = shape[proto];
      return {
        id: 'otnet-vod-' + proto,
        source: 'otnet', otnetProtocol: proto, type: proto,
        name: 'OTNet VOD \u00b7 stitched \u00b7 ' + sh.label +
              ' (' + proto.toUpperCase() + (isMine ? ', this device\u2019s protocol' : ', cross-check') + ')',
        tests: 'Mints a session and counts the ad structure. Covers ' + sh.covers + '. ' +
               (proto === 'dash'
                 ? 'Encrypted cenc: the harness acquires a Widevine licence and plays it, ads included.'
                 : 'Encrypted cbcs/FairPlay, and the harness has no HLS loader, so the manifest is measured but not played.'),
        phase: 2, properties: sh.properties,
        requiresLocalConfig: 'otnet.apiKey'
      };
    }

    return [entry(mine, true), entry(other, false)];
  }

  function renderStreams(cat) {
    var h = [], i, j;
    for (i = 0; i < cat.streams.length; i++) {
      var s = cat.streams[i];
      var needs = s.requiresLocalConfig && !getLocal(s.requiresLocalConfig);
      h.push('<button class="stream' + (needs ? ' needs-config' : '') + '" data-nav data-i="' + i + '">');
      h.push(esc(s.name) + (needs ? ' <span class="warn">[needs local-config]</span>' : ''));
      h.push('<span class="meta">' + esc(s.tests || '') + '</span>');
      h.push('<span class="tags">phase ' + s.phase + ' · ' + esc((s.properties || []).join(', ')) + '</span>');
      if (s.warnings) for (j = 0; j < s.warnings.length; j++) h.push('<span class="tags warn">! ' + esc(s.warnings[j]) + '</span>');
      h.push('</button>');
    }
    if (cat.gaps && cat.gaps.length) {
      h.push('<h2>Known gaps in the catalogue</h2>');
      for (i = 0; i < cat.gaps.length; i++) {
        h.push('<p class="hint"><strong>' + esc(cat.gaps[i].need) + '</strong><br>' +
               esc(cat.gaps[i].status) + '<br><span class="dim">Blocks: ' + esc(cat.gaps[i].blocks) + '</span></p>');
      }
    }
    h.push('<button data-nav id="stop-pb">Stop playback</button>');
    $('stream-list').innerHTML = h.join('');

    var btns = $('stream-list').querySelectorAll('.stream');
    for (i = 0; i < btns.length; i++) {
      (function (btn) {
        btn.onclick = function () { playStream(cat.streams[+btn.getAttribute('data-i')]); };
      })(btns[i]);
    }
    $('stop-pb').onclick = function () { stopPlayback(); status('Stopped.'); };
  }

  function getLocal(path) {
    var parts = path.split('.'), o = LOCAL, i;
    for (i = 0; i < parts.length; i++) {
      if (!o || typeof o !== 'object') return null;
      o = o[parts[i]];
    }
    return o || null;
  }

  function loadStreams() {
    /* Prefer the catalogue inlined at stage time. A packaged Tizen widget runs
       from file://, where an XHR for a sibling file is not reliable — and a
       silent failure here would look like "the harness is broken" rather than
       "the catalogue did not load". The XHR path stays for `./build.sh serve`,
       where editing streams.json and reloading is the faster loop. */
    if (w.KISS_STREAMS && w.KISS_STREAMS.streams) {
      state.streams = w.KISS_STREAMS;
      state.streams.streams = otnetEntries().concat(state.streams.streams);
      report('streams: inlined, ' + state.streams.streams.length + ' entries');
      renderStreams(state.streams);
      return;
    }
    var x = new XMLHttpRequest();
    x.open('GET', 'streams.json', true);
    x.onload = function () {
      if (x.status < 200 || x.status >= 300) {
        $('stream-list').innerHTML = 'streams.json HTTP ' + x.status;
        report('streams: HTTP ' + x.status);
        return;
      }
      try {
        state.streams = JSON.parse(x.responseText);
        state.streams.streams = otnetEntries().concat(state.streams.streams);
        report('streams: fetched, ' + state.streams.streams.length + ' entries');
        renderStreams(state.streams);
      } catch (e) {
        $('stream-list').innerHTML = 'streams.json parse error: ' + esc(e.message);
        report('streams: parse error ' + e.message);
      }
    };
    x.onerror = function () {
      $('stream-list').innerHTML = 'could not load streams.json (expected on a file:// widget — the build should have inlined it)';
      report('streams: XHR failed and nothing was inlined');
    };
    x.send();
  }

  /* ---- report ---- */
  /* ---- the probe contract ----
   *
   * Emitting platforms/contract/probe-report.schema.json, so a webOS report
   * and an Apple TV report can be read as one table. The probe keeps its own
   * three-tier shape internally -- that is the right model for MSE -- and
   * this converts at report time. Anything MSE-specific with no counterpart
   * on another stack goes to platformSpecific, which is never compared.
   *
   * `null` means "this platform cannot be asked". `false` means "asked, and
   * no". Nothing here may guess a plausible value to fill a field. */

  function contractCodecs(t2) {
    var out = [], i;
    function add(list) {
      for (i = 0; i < list.length; i++) {
        var c = list[i];
        out.push({
          codec: c.codec,
          label: c.label,
          /* The MSE answer is the one that matters for this stack. The
             element's canPlayType answer is kept in platformSpecific,
             because the disagreement between them is itself a finding. */
          supported: c.mseAsserted === true ? true : (c.mseAsserted === false ? false : null),
          /* Which object actually answered. An iPhone has only
             ManagedMediaSource, and naming the wrong one makes a report
             claim it asked something that is not on the device. */
          method: t2.codecSource || 'not asked: no MediaSource on this engine'
        });
      }
    }
    add(t2.video); add(t2.audio);
    return out;
  }

  function contractKeySystems(ks) {
    var out = [], name;
    for (name in ks) {
      if (!ks.hasOwnProperty(name)) continue;
      var k = ks[name], sc = k.schemes;
      out.push({
        system: name,
        supported: k.supported === true ? true : (k.supported === false ? false : null),
        /* Whether a CDM was really created, not just whether access
           resolved. The two differ on Vega, where every key system resolves
           and none produces a CDM, so dropping this field loses the only
           thing that distinguishes an advertised CDM from a real one. */
        cdmCreated: typeof k.cdmCreated === 'boolean' ? k.cdmCreated : null,
        /* Only report schemes the control proved the device can actually be
           asked about. Otherwise they are unknown, whatever it claimed. */
        schemes: sc ? {
          cenc: sc.trustworthy ? !!sc.cenc : null,
          cbcs: sc.trustworthy ? !!sc.cbcs : null
        } : null,
        trustworthy: sc ? !!sc.trustworthy : null,
        robustness: k.robustness || null,
        note: k.note || (sc && !sc.trustworthy
          ? 'engine accepted a deliberately invalid encryptionScheme, so any scheme it claims is meaningless'
          : null)
      });
    }
    return out;
  }

  function contractStreamProbes(stats) {
    var out = [], i;
    for (i = 0; i < stats.length; i++) {
      var s = stats[i];
      out.push({
        id: s.id || null,
        url: String(s.url || '').split('?')[0],
        protocol: s.otnet ? s.otnet.protocol : (s.native ? 'hls' : 'dash'),
        stack: 'mse',
        periods: typeof s.periods === 'number' ? s.periods : null,
        discontinuities: s.otnet && s.otnet.manifest
          ? s.otnet.manifest.discontinuities : null,
        segments: typeof s.segments === 'number' ? s.segments : null,
        bytes: typeof s.bytes === 'number' ? s.bytes : null,
        firstFrameMs: typeof s.firstFrameMs === 'number' ? s.firstFrameMs : null,
        playedSeconds: typeof s.appendedSeconds === 'number' ? s.appendedSeconds : null,
        /* The dumb loader does not detect stalls, and saying 0 would claim a
           measurement nobody made. */
        stalls: null,
        droppedFrames: null,
        gapJumps: typeof s.gapJumps === 'number' ? s.gapJumps : 0,
        observedBitrate: null,
        drm: s.otnet && s.otnet.drm ? {
          provider: s.otnet.drm.provider || null,
          container: s.otnet.drm.container || null,
          scheme: s.otnet.decision ? s.otnet.decision.scheme : null,
          keyCount: typeof s.otnet.drm.keyCount === 'number' ? s.otnet.drm.keyCount : null
        } : null,
        adMarkers: s.adMarkers || null,
        emsg: s.emsg && s.emsg.length ? s.emsg : null,
        errors: s.errors || [],
        notes: null
      });
    }
    return out;
  }

  function buildReport() {
    /* Sanitised by construction: only probe output goes in here, and nothing
       in the probe path touches tokens, licence payloads or query strings.
       See docs/architecture/errors.md §3. */
    var c = state.caps;
    if (!c) return { schema: 'kiss-probe/2', generatedAt: new Date().toISOString(), note: 'capabilities not probed yet' };

    var p = c.platform, t1 = c.tier1Presence, t2 = c.tier2Asserted;

    return {
      schema: 'kiss-probe/2',
      generatedAt: new Date().toISOString(),
      note: 'KissPlayer device probe. Contains no credentials, licence payloads or URL query strings. Safe to attach to a public issue.',

      device: {
        platform: p.name,
        stack: 'mse',
        /* webOS reports an engine version, not an OS version, and the two are
           not the same claim. Left null rather than filled with the engine. */
        osVersion: null,
        model: p.model || null,
        engine: p.engine || p.version || null,
        userAgent: p.userAgent || null,
        screen: t1.screen ? { w: t1.screen.w, h: t1.screen.h } : null
      },

      capabilities: {
        codecs: contractCodecs(t2),
        keySystems: contractKeySystems(c.keySystems || {}),
        /* Native container support. An MSE player can carry either protocol
           regardless; these are what the element itself will take. */
        protocols: { hls: t2.nativeHls, dash: t2.nativeDash },
        hdr: {
          hdr10: t2.hdr ? t2.hdr.hdrDisplay : null,
          dolbyVision: null,          /* not probed on this stack */
          p3: t2.hdr ? t2.hdr.colorGamutP3 : null,
          rec2020: t2.hdr ? t2.hdr.colorGamutRec2020 : null
        },
        platformSpecific: {
          tier1Presence: t1,
          tier3Behaviour: c.tier3Behaviour,
          codecElementAsserted: t2.video.concat(t2.audio),
          mp2tInMse: t2.mp2t,
          /* Scheme and path, never the host. A report is meant to be safe
             to attach to a public issue, and CLAUDE.md puts LAN addresses
             and collector endpoints in the same bracket as credentials:
             not documentation. The scheme is the part that carries meaning
             anyway - http vs https decides whether there is EME at all. */
          pageUrl: w.location.protocol + '//' + w.location.pathname.replace(/^\/*/, '')
        }
      },

      conformance: state.conf,
      streamProbes: contractStreamProbes(state.playStats)
    };
  }

  $('mk-rep').onclick = function () {
    var json = JSON.stringify(buildReport(), null, 2);
    $('rep-out').textContent = json;
    status('Report built: ' + json.length + ' bytes.');
  };

  $('dl-rep').onclick = function () {
    var json = JSON.stringify(buildReport(), null, 2);
    var name = 'kiss-probe-' +
      ((state.caps && state.caps.platform.name) || 'device') + '-' +
      new Date().toISOString().replace(/[:.]/g, '-') + '.json';
    /* Old TV browsers have neither Blob downloads nor a filesystem worth
       writing to, so this only helps on desktop. On a TV, use POST. */
    try {
      var blob = new Blob([json], { type: 'application/json' });
      var a = d.createElement('a');
      a.href = URL.createObjectURL(blob);
      a.download = name;
      d.body.appendChild(a); a.click(); d.body.removeChild(a);
      status('Downloaded ' + name);
    } catch (e) {
      status('Download unsupported here — use POST to collector, or read the JSON above.');
    }
  };

  /* Two ways off the device, tried in order.
   *
   * XHR POST is the good one: one request, exact bytes, and the collector can
   * answer. It needs CORS, which means it does not work from a packaged
   * widget on an old engine — a 2017 Samsung runs from file:// and the POST
   * never lands.
   *
   * So the fallback is image beacons: the report URL-encoded and split across
   * <img> requests, which need no CORS and read no response. Slower and
   * uglier, and the only thing that works where it is needed most. */
  $('send-rep').onclick = function () {
    var json = JSON.stringify(buildReport());
    var ep = getLocal('reportEndpoint') ||
             (/[?&]report=([^&]+)/.exec(w.location.search) ? decodeURIComponent(RegExp.$1) : null);
    var beacon = w.__kissBeacon;

    if (!ep && !beacon && !w.__kissReportBlob) {
      status('Nowhere to send. Run ./build.sh collect, then either build with KISS_BEACON=<url> or set reportEndpoint in local-config.js.');
      return;
    }

    if (ep) {
      var x = new XMLHttpRequest();
      x.open('POST', ep, true);
      x.setRequestHeader('Content-Type', 'application/json');
      x.onload = function () { status('POST -> ' + x.status + ' (' + json.length + ' bytes)'); };
      x.onerror = function () {
        status('POST blocked — falling back to image beacons');
        sendByBeacon(json);
      };
      try { x.send(json); } catch (e) { sendByBeacon(json); }
      return;
    }
    sendByBeacon(json);
  };

  function sendByBeacon(json) {
    /* __kissReportBlob without a beacon means an embedder installed its own
       route out - the Vega app posts chunks to its native side, because that
       WebView refuses the cleartext beacon entirely. So the beacon is no
       longer what decides whether a report can leave. */
    if (!w.__kissReportBlob) {
      status('No beacon configured. Rebuild with KISS_BEACON=http://<this-machine>:8099/');
      return;
    }
    var id = ((state.caps && state.caps.platform.name) || 'device') + '-' + new Date().getTime();
    var chunks = w.__kissReportBlob(id, json);
    status('Sent ' + json.length + ' bytes as ' + chunks + ' beacon chunks, id ' + id);
  }

  /* What to do on load without anybody pressing anything. Three sources,
     because no single one survives every target: the fragment (works in a
     browser and in Vega's file:// URL), the query string, and a <meta> that
     ./build.sh writes from KISS_START (the only one that survives Tizen,
     which strips both halves of a URL off <content src>). */
  function autostartDirective() {
    var h = w.location.hash || '', q = w.location.search || '', tag;
    if (h.length > 1) return h.slice(1);
    if (q.length > 1) return q.slice(1);
    try {
      tag = d.querySelector('meta[name="kiss-autostart"]');
      if (tag) return tag.getAttribute('content') || '';
    } catch (e) {}
    return '';
  }

  /* ---- boot ----
   * Each milestone is reported, so a probe that hangs says where. Tier 3
   * builds a real MediaSource, and on an old set that is exactly the kind of
   * call that can never return — "probe: tier3 start" with no "done" after it
   * is a finding, not a broken harness. */
  report('app: scripts loaded, starting probe');
  status('Probing capabilities…');
  w.KissProbe.run(function (r) {
    state.caps = r;
    report('probe: done, platform=' + r.platform.name + ' ' + (r.platform.version || '?') +
           ' mse=' + r.tier1Presence.mse +
           ' changeType=' + r.tier3Behaviour.changeTypePresent +
           '/' + r.tier3Behaviour.changeTypeCallable +
           (r.tier3Behaviour.error ? ' err=' + r.tier3Behaviour.error : ''));
    renderCaps(r);
    status('Capabilities done. Arrow keys to move, OK to select.');
    loadStreams();
    w.KissNav.focusFirst();

    /* `report` builds and ships the report with nobody pressing anything.
       `report=` with a value is a different feature - the POST endpoint - so
       this deliberately does not match it. */
    if (/(?:^|[&])report(?:&|$)/.test(autostartDirective())) {
      report('autostart: building and sending the report');
      $('mk-rep').onclick();
      $('send-rep').onclick();
    }
  });
})(window, document);
