/* Demo page. ES5 only, callbacks, zero dependencies.
 *
 * A real viewing surface rather than a stat panel: full-width picture,
 * play/pause, seek, a timeline with the ad breaks drawn on it, and a badge
 * that says when you are inside one.
 *
 * It is still not KissPlayer. It drives the same deliberately dumb loader the
 * probe uses; the difference is that a person can watch it and operate it.
 * Everything it shows comes from the loader and the mint, so the demo cannot
 * claim anything the probe could not measure.
 *
 * Seeking is bounded by what the sliding window holds, and the bar shows that
 * explicitly. A loader with no index and no fetch-on-seek cannot honestly
 * offer scrubbing across a whole programme, so it does not pretend to: the
 * seekable part is the part drawn as buffered.
 */
(function (w, d) {
  'use strict';

  var video, dispose = null, adBreaks = [], duration = 0;
  /* The MediaTailor reporting tracker, when SSAI is the source. Null for
     every other kind of playback, which is how standard HLS and DASH keep
     behaving exactly as they did. contracts/mediatailor. */
  var mtTracker = null, mtLastTime = 0;
  /* Sidecars, both keyed by SOURCE time and both converted before use. */
  var thumbs = null, chapters = [];
  var textTracks = null, subLangs = [], subIndex = -1, rendition = null;
  var autoplayNoted = false;
  var chunks = [], chunkEls = [];
  var currentAd = null;
  /* Client-side breaks: POSITIONS on the content timeline, not spans. Never
     populated at the same time as adBreaks - one bar, two insertion modes,
     two honest pictures. contracts/client-side-ads. */
  var cuePoints = [], ima = null;

  function $(id) { return d.getElementById(id); }
  function esc(s) {
    return String(s === null || s === undefined ? '' : s)
      .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
  }
  function report(m) { if (w.__kissReport) w.__kissReport(m); }
  function status(m) {
    var where = d.body.className.indexOf('playing') >= 0 ? 'demo-status' : 'library-status';
    var el = $(where);
    if (el) el.innerHTML = esc(m);
    report('status: ' + m);
  }

  /* Swap surfaces. The library until something is picked, the player from
     then until Done -- and Done stops playback, because leaving it running
     behind a list is audio from something nobody can see to pause. */
  function showPlayer() { d.body.className += ' playing'; }
  function showLibrary() {
    d.body.className = d.body.className.replace(/\s*playing/g, '');
    hideScrubFrame();
  }

  function clock(sec) {
    if (!isFinite(sec) || sec < 0) sec = 0;
    var m = Math.floor(sec / 60), s = Math.floor(sec % 60);
    return m + ':' + (s < 10 ? '0' : '') + s;
  }

  /* ---- timeline rendering ---- */

  function pct(t) {
    if (!duration) return 0;
    var p = (t / duration) * 100;
    return p < 0 ? 0 : (p > 100 ? 100 : p);
  }

  /* Split the timeline into the blocks it is actually made of.
   *
   * The ad breaks come from the mint, and everything between them is content,
   * so the result for this stitch is seven blocks that line up exactly with
   * the seven periods in the manifest. A stream with no breaks collapses to a
   * single block and the bar looks like an ordinary one. */
  function buildChunks() {
    var out = [], i, cursor = 0;
    var sorted = adBreaks.slice().sort(function (a, b) { return a.startTime - b.startTime; });

    for (i = 0; i < sorted.length; i++) {
      var b = sorted[i];
      var s0 = b.startTime, e0 = b.startTime + b.duration;
      if (s0 > cursor + 0.5) out.push({ start: cursor, end: s0, ad: false, adIndex: -1 });
      out.push({ start: s0, end: e0, ad: true, adIndex: i });
      cursor = e0;
    }
    if (duration > cursor + 0.5) out.push({ start: cursor, end: duration, ad: false, adIndex: -1 });
    if (!out.length && duration) out.push({ start: 0, end: duration, ad: false, adIndex: -1 });
    return out;
  }

  /* DOM built once per stream, then only widths are touched each tick. On a
     2016 engine rebuilding this markup four times a second is visible. */
  /* Cue marks, for client-side breaks. Marks and not blocks: a 30s ad at 15s
     on a 119s programme does not make the programme 149s long, and drawing it
     as a block would move every chapter mark and thumbnail after it. -1 is
     IMA's postroll, whose position is "the end" rather than a number. */
  function renderCuePoints() {
    var host = $('cue-marks');
    if (!host) return;
    host.innerHTML = '';
    for (var i = 0; i < cuePoints.length; i++) {
      var at = cuePoints[i] < 0 ? duration : cuePoints[i];
      var el = d.createElement('div');
      el.className = 'cue';
      el.style.left = pct(at) + '%';
      host.appendChild(el);
    }
  }

  function renderChunks() {
    chunks = buildChunks();
    chunkEls = [];
    var host = $('chunks'), i;
    host.innerHTML = '';
    for (i = 0; i < chunks.length; i++) {
      var c = chunks[i];
      var left = pct(c.start), width = pct(c.end) - left;

      var el = d.createElement('div');
      el.className = 'chunk' + (c.ad ? ' ad' : '') + (i === chunks.length - 1 ? ' last' : '');
      el.style.left = left + '%';
      el.style.width = width + '%';

      var pill = d.createElement('div');
      pill.className = 'pill';
      var buf = d.createElement('div');
      buf.className = 'buf';
      var fill = d.createElement('div');
      fill.className = 'fill';
      pill.appendChild(buf);
      pill.appendChild(fill);
      el.appendChild(pill);
      host.appendChild(el);

      chunkEls.push({ el: el, buf: buf, fill: fill });
    }
  }

  function fraction(c, t) {
    var span = c.end - c.start;
    if (span <= 0) return 0;
    var f = (t - c.start) / span;
    return f < 0 ? 0 : (f > 1 ? 1 : f);
  }

  /* How far into this block the loaded data reaches. */
  function bufferedTo(c) {
    var b, i, reach = c.start;
    try { b = video.buffered; } catch (e) { return c.start; }
    for (i = 0; i < b.length; i++) {
      if (b.end(i) < c.start || b.start(i) > c.end) continue;
      var end = b.end(i) < c.end ? b.end(i) : c.end;
      if (end > reach) reach = end;
    }
    return reach;
  }

  function drawBar(t) {
    var i;
    for (i = 0; i < chunkEls.length; i++) {
      var c = chunks[i], refs = chunkEls[i];
      refs.fill.style.width = (fraction(c, t) * 100) + '%';
      refs.buf.style.width = (fraction(c, bufferedTo(c)) * 100) + '%';
      var live = t >= c.start && t < c.end;
      /* Only write the class when it changes: a style write per chunk per
         tick is what makes an old TV stutter. */
      if (live !== refs.live) {
        refs.live = live;
        refs.el.className = 'chunk' + (c.ad ? ' ad' : '') +
                            (i === chunks.length - 1 ? ' last' : '') +
                            (live ? ' live' : '');
      }
    }
    $('knob').style.left = pct(t) + '%';
  }

  /* Which ad break, if any, the playhead is inside. This is the thing a host
     application needs events for; here it just paints a badge. */
  /* The mint speaks {startTime,duration}; the contract speaks {at,dur}.
     One translation, used by everything that needs the shared arithmetic. */
  function timeBreaks() {
    var breaks = [], i;
    for (i = 0; i < adBreaks.length; i++) {
      breaks.push({ at: adBreaks[i].startTime, dur: adBreaks[i].duration });
    }
    return breaks;
  }

  function adAt(t) {
    /* The shared arithmetic, not a second copy of it. KissTimebase owns the
       stitched-timeline maths and its conformance cases are checked by
       ./build.sh conformance; a private loop here would be the same
       decision in a second place, which is what contracts/ exists to stop. */
    var hit = w.KissTimebase.adAt(t, timeBreaks());
    return hit ? { index: hit.index, brk: adBreaks[hit.index] } : null;
  }

  /* THE BADGE HAS TWO SOURCES AND THEY MUST NOT SHADOW EACH OTHER.
     A server-stitched title derives it from the break list on the content
     timeline; a client-side one has NO breaks there - the mint returns the
     asset clear - so only the ad SDK knows. `sdkAd` is set by the IMA
     events and, while it is set, it wins. contracts/demo-layout. */
  var sdkAd = null;

  function showBadge(state) {
    $('ad-text').textContent = KissAdBadge.label(state);
    $('ad-badge').hidden = false;
  }

  function drawAdBadge(t) {
    /* Client-side ads: the SDK is the only thing that knows. */
    if (sdkAd) { showBadge(sdkAd); return; }

    var hit = adAt(t);
    var badge = $('ad-badge');
    if (!hit) {
      if (currentAd !== null) {
        report('ad break ended (' + currentAd.brk.type + ')');
        currentAd = null;
      }
      badge.hidden = true;
      return;
    }
    if (!currentAd || currentAd.index !== hit.index) {
      /* The event a real player must emit, stood in for by a log line. */
      report('ad break started: ' + hit.brk.type + ' ' + (hit.index + 1) + '/' + adBreaks.length +
             ' at ' + Math.round(hit.brk.startTime) + 's for ' + Math.round(hit.brk.duration) + 's' +
             (hit.brk.skippable ? ' (skippable)' : ''));
      currentAd = hit;
    }
    showBadge({
      kind: hit.brk.type,
      remaining: hit.brk.startTime + hit.brk.duration - t,
      /* A stitched break is one ad as far as this client can tell, so there
         is no pod counter to show. */
      podIndex: 1, podCount: 1,
      breakIndex: hit.index + 1,
      breakCount: adBreaks.length,
      skippable: !!hit.brk.skippable
    });
  }

  function tick() {
    if (!video) return;
    /* Last-resort scale. If the loader could not work out a timeline length,
       the element often can once it has media, and a bar with no scale is
       worse than one built from the element's own answer. */
    if (!duration && isFinite(video.duration) && video.duration > 0) {
      duration = video.duration;
      renderChunks();
    }
    var t = video.currentTime || 0;

    /* Reporting is driven by the PLAYHEAD, never by a timer: a pause or a
       stall advances no content time and so fires nothing, with no rule
       needed to say so. A jump larger than one tick could reasonably cover
       is a seek, and a seek did not watch what it skipped. */
    if (mtTracker) {
      var jumped = Math.abs(t - mtLastTime) > 2;
      mtTracker.update(t, jumped);
      mtLastTime = t;
      sdkAd = mtTracker.state(t);
    }

    $('t-now').textContent = clock(t);
    $('t-dur').textContent = clock(duration);
    $('btn-play').textContent = video.paused ? 'Play' : 'Pause';
    drawBar(t);
    drawAdBadge(t);
    renderRendition();
    heartbeat(t);
  }

  /* A line every 10s saying where playback actually is.
   *
   * On a television there is no console and no devtools, so between two
   * loader messages the harness is silent and a stall is indistinguishable
   * from a quiet patch. That silence cost real time: a run that stopped
   * logging after "first frame ready" looked like a crash, and there was no
   * way to tell whether the playhead was moving, stuck, paused or starved.
   *
   * Cheap on purpose - one beacon every ten seconds, and only while a stream
   * is loaded. */
  var lastBeat = 0, lastBeatT = -1;
  function heartbeat(t) {
    var now = new Date().getTime();
    if (!dispose) { lastBeat = 0; return; }       /* nothing playing */
    if (now - lastBeat < 10000) return;
    lastBeat = now;

    var b = '', i;
    try {
      for (i = 0; i < video.buffered.length; i++) {
        b += (i ? ' ' : '') + video.buffered.start(i).toFixed(1) + '-' +
             video.buffered.end(i).toFixed(1);
      }
    } catch (e) { b = '?'; }

    var moved = lastBeatT < 0 ? 'first' : (t - lastBeatT).toFixed(2) + 's';
    lastBeatT = t;
    report('beat t=' + t.toFixed(2) + ' moved=' + moved +
           ' rs=' + video.readyState + ' paused=' + video.paused +
           ' err=' + (video.error ? video.error.code : '-') +
           ' buffered=' + b);
  }

  /* ---- subtitles ----
   *
   * Cycle off -> each language -> off. A cycle rather than a menu because
   * this is driven by a D-pad from across a room, and a list that needs
   * navigating is worse than a button that needs pressing twice.
   *
   * The track set is owned by the loader and persists across periods, so a
   * choice survives an ad break. See contracts/subtitles. */
  function renderSubButton() {
    var label = 'Subtitles: off';
    if (subIndex >= 0 && subLangs[subIndex]) label = 'Subtitles: ' + subLangs[subIndex].lang;
    else if (!subLangs.length) label = 'Subtitles: none';
    $('btn-subs').textContent = label;
  }

  function subsLabel(list) {
    var out = [], i;
    for (i = 0; i < (list || []).length; i++) out.push(list[i].lang + ':' + list[i].cues);
    return out.join(',');
  }

  function cycleSubtitles() {
    if (!textTracks || !subLangs.length) { status('this stream carries no subtitles'); return; }
    subIndex = subIndex + 1 >= subLangs.length ? -1 : subIndex + 1;
    var lang = subIndex >= 0 ? subLangs[subIndex].lang : null;
    textTracks.select(lang);
    renderSubButton();
    status(lang ? 'subtitles: ' + lang : 'subtitles off');
  }

  /* ---- what is playing ---- */

  function renditionLabel(r) {
    if (!r) return '';
    return [r.width, r.height, r.bandwidth, r.codecs, r.id].join('/');
  }

  function renderRendition() {
    if (!rendition) { $('rendition').innerHTML = ''; return; }
    var bits = [];
    if (rendition.width && rendition.height) bits.push(rendition.width + '\u00d7' + rendition.height);
    if (rendition.bandwidth) bits.push(Math.round(rendition.bandwidth / 1000) + ' kbps');
    if (rendition.codecs) bits.push(rendition.codecs);
    var subs = subLangs.length ? subLangs.length + ' subtitle track(s)' : 'no subtitles';
    $('rendition').innerHTML = '<span class="on">' + esc(bits.join('  \u00b7  ')) + '</span>' +
      '  \u00b7  ' + esc(subs) + '  \u00b7  <span class="on">lowest rendition by design</span>';
  }

  /* ---- seeking, honestly bounded ---- */

  function seekable(t) {
    var b, i;
    try { b = video.buffered; } catch (e) { return false; }
    for (i = 0; i < b.length; i++) {
      if (t >= b.start(i) && t <= b.end(i)) return true;
    }
    return false;
  }

  function seekBy(delta) {
    if (!video) return;
    var target = (video.currentTime || 0) + delta;
    if (target < 0) target = 0;
    if (duration && target > duration) target = duration;
    /* An unwatched advert break is a wall: the viewer meets it at its start
       rather than skipping over it. Allowed to pass once watched, and
       backwards is always free. contracts/mediatailor. */
    if (mtTracker) {
      var allowed = mtTracker.seekTarget(video.currentTime || 0, target);
      if (allowed !== target) {
        status('seeking into an advert break — playing it from the start');
        target = allowed;
      }
    }

    if (!seekable(target)) {
      /* Say what is wrong rather than appearing to seek and freezing. The
         loader holds a window, not the programme. */
      status('that point is not loaded — this demo can only seek inside the ' +
             'buffered window shown on the bar');
      return;
    }
    video.currentTime = target;
    status('seek to ' + clock(target));
  }

  function togglePlay() {
    if (!video) return;
    if (video.paused) {
      var pr = video.play();
      /* play() returns undefined on these engines rather than a promise. */
      if (pr && pr['catch']) pr['catch'](function (e) { status('play refused: ' + (e.name || e)); });
      status('playing');
    } else {
      video.pause();
      status('paused');
    }
    /* Repaint now rather than waiting up to 250ms for the next tick. On a
       television a button that does not change the instant you press OK
       reads as a dropped keypress. */
    tick();
  }

  /* ---- playback ---- */

  function stop() {
    if (dispose) { try { dispose(); } catch (e) {} dispose = null; }
    try { video.pause(); video.removeAttribute('src'); video.load(); } catch (e) {}
    if (mtTracker) { try { mtTracker.stop(); } catch (e) {} mtTracker = null; }
    mtLastTime = 0;
    adBreaks = []; duration = 0; currentAd = null; sdkAd = null;
    thumbs = null; chapters = [];
    renderChapterMarks(); renderChapterList(); hideScrubFrame();
    textTracks = null; subLangs = []; subIndex = -1; rendition = null;
    autoplayNoted = false;
    renderSubButton();
    renderChunks();
    $('ad-badge').hidden = true;
    tick();
  }

  function startDash(opts, label) {
    w.KissDashProbe.play({
      url: opts.url,
      video: video,
      drm: opts.drm || null,
      timeline: 'real',
      aheadSeconds: 60,
      behindSeconds: 30,
      maxSegmentsPerPeriod: 400,
      onLog: function (line) { report('play: ' + line); },
      onText: function (tracks) { textTracks = tracks; },
      onStat: function (st) {
        /* Drawn, not just stored. This was assigned and never rendered, so
           the readout kept whatever it had at startup - which on a stream
           that switches period reads as the wrong rendition for the rest of
           the programme. */
        /* The browser refused autoplay. Not an error - the stream is
           loaded and on its first frame - but a viewer needs telling, or a
           working demo reads as a broken one. */
        if (st.autoplayBlocked && !autoplayNoted) {
          autoplayNoted = true;
          status('loaded and ready — this browser will not autoplay, press Play');
        }
        if (st.rendition && renditionLabel(st.rendition) !== renditionLabel(rendition)) {
          rendition = st.rendition;
          renderRendition();
        }
        /* Compared by content, not by length. Lazy loading means the list
           arrives complete and then fills in - all six languages at zero
           cues, then cues for the one selected - so a length check alone
           would leave the button saying nothing had loaded. */
        if (st.textTracks && subsLabel(st.textTracks) !== subsLabel(subLangs)) {
          subLangs = st.textTracks;
          renderSubButton();
        }
        if (st.timelineDuration && st.timelineDuration !== duration) {
          duration = st.timelineDuration;
          renderChunks();
        }
      },
      onDispose: function (fn) { dispose = fn; }
    });
    status(label);
  }

  function playOtnet(item) {
    stop();
    status('minting OTNet session…');
    /* A hint at most, never a decision. The server holds both halves - what
       the device declared and what variants the asset has - and we hold one.
       Whatever it answers is what we load, and if we cannot load it we say
       so rather than guessing. See contracts/playback-negotiation. */
    w.KissOtnet.resolve({ contentId: item.contentId }, function (err, r) {
      if (err) { status('mint failed: ' + err); return; }
      if (!CAN_PLAY[r.protocol]) {
        status('the mint chose ' + r.protocol + ', which this stack cannot play' +
               (r.decision && r.decision.reason ? ' (' + r.decision.reason + ')' : ''));
        return;
      }
      adBreaks = r.adBreaks || [];
      renderChunks();
      loadSidecars(r);
      showPlayer();

      var drm = null;
      if (r.drm) {
        if (!r.sessionToken) { status('encrypted but the mint returned no session token'); return; }
        /* Both systems offered, in preference order, and the device settles
           it. Not a guess: Vega grants Widevine access and then cannot create
           the CDM, so a client that hardcodes Widevine fails on hardware that
           plays this stream perfectly well over PlayReady. The licence
           endpoint follows the winner, which is why this passes a builder
           rather than a URL. See contracts/playback-negotiation. */
        drm = {
          systems: ['widevine', 'playready'],
          licenceUrlFor: function (system) { return w.KissOtnet.licenceUrl(r, system); }
        };
      }
      startDash({ url: r.url, drm: drm },
                (r.title || 'OTNet') + ' — ' + adBreaks.length + ' ad break(s)' +
                (r.drm ? ', encrypted' : ', clear'));
    });
  }

  /* AWS MediaTailor, server-side insertion with CLIENT-SIDE REPORTING.
   *
   * THE SESSION URL REPLACES THE MANIFEST. Nothing here is handed a content
   * manifest: it POSTs to a session initialisation endpoint and plays the
   * manifestUrl that comes back, because that is the one MediaTailor has
   * stitched the adverts into and bound to this viewer's session. Playing
   * the original manifest would get the programme with no adverts in it,
   * which looks like success.
   *
   * The adverts are IN the manifest, so this is the same shape as the OTNet
   * path above: adBreaks is populated, the playhead is stitched time, and
   * every indexed sidecar converts through TimeBase. The opposite of the
   * client-side path below. contracts/client-side-ads has the inversion.
   *
   * What is different is who reports. With client-side reporting MediaTailor
   * does not fire the advertisers' beacons - the player does, from the
   * trackingUrl - so getting it wrong leaves a stream that plays perfectly
   * and nobody paid for. contracts/mediatailor. */
  function playMediaTailor(item) {
    stop();
    var cfg = (w.KISS_LOCAL && w.KISS_LOCAL.mediatailor) || {};
    var sessionUrl = item.sessionUrl || cfg.sessionUrl;
    if (!sessionUrl) {
      status('no MediaTailor session url. Put mediatailor.sessionUrl in ' +
             'platforms/harness/local-config.js (gitignored).');
      return;
    }
    status('initialising MediaTailor session…');

    /* Who beacons. 'server' is HYBRID MODE: MediaTailor fires the beacons
       and the player still reads the tracking document for the pod display,
       the countdown, the advert numbering and the seek wall. On an old
       television that is the better trade - the UI is ours either way, and
       nobody's revenue rides on whether a 2016 WebKit managed an image
       request. contracts/mediatailor. */
    var mode = item.reportingMode || cfg.reportingMode || 'client';
    var params = item.adParams || cfg.adParams || {};
    var body = {};
    for (var kk in params) if (params.hasOwnProperty(kk)) body[kk] = params[kk];
    body.reportingMode = mode;

    w.KissMediaTailor.initSession(sessionUrl, body, function (err, s) {
      if (err) { status('MediaTailor session failed: ' + err); return; }

      /* The harness's loader is DASH only. Saying so beats loading an HLS
         manifest and reporting a parse failure that says nothing about
         MediaTailor. */
      if (/\.m3u8(\?|$)/i.test(s.manifestUrl) && !CAN_PLAY.hls) {
        status('MediaTailor returned an HLS manifest and this stack plays DASH only');
        return;
      }

      mtLastTime = 0;
      mtTracker = w.KissMediaTailor.tracker({
        trackingUrl: s.trackingUrl,
        report: mode !== 'server',
        live: !!item.live,
        refreshMs: cfg.refreshMs || 15000,
        session: new w.KissScheduler.Session(),
        onLog: function (line) { report(line); },
        onEvent: function (e) {
          if (e.type === 'breaksChanged') {
            /* Blocks on the bar, and the conversion every sidecar lookup
               goes through. Live refreshes change this mid-programme. */
            adBreaks = mtTracker.timeBaseBreaks();
            renderChunks();
          } else if (e.type === 'trackingFailed') {
            /* Reporting is lost; the programme is not. */
            status('MediaTailor tracking unavailable — playing on without reporting');
          } else if (e.type === 'impression') {
            report('ad: break ' + e.breakIndex + '/' + e.breakCount +
                   ', advert ' + e.adIndex + '/' + e.adCount +
                   ' started (' + e.beacons + ' beacon(s))');
          } else if (e.type === 'breakComplete') {
            report('ad: break ' + e.breakIndex + '/' + e.breakCount + ' watched');
          }
        }
      });

      showPlayer();
      startDash({ url: s.manifestUrl, drm: null },
                (item.title || 'MediaTailor') + ' — SSAI, ' +
                (!s.trackingUrl ? 'no tracking document'
                   : mode === 'server' ? 'MediaTailor reporting, UI from tracking'
                   : 'client-side reporting'));
    });
  }

  /* Client-side ad insertion.
   *
   * Clean content from the mint, ads from an ad server, and the two kept
   * apart: `adBreaks` stays EMPTY so the shared conversion is the identity
   * and this asset's BIF and chapters are read with the same clock as its
   * playhead - which is true, because the mint returned it unstitched. The
   * break positions are drawn as CUE POINTS instead, because they are
   * positions and not spans. contracts/client-side-ads. */
  function playCsai(item) {
    stop();
    status('minting clean content for client-side ads…');
    w.KissOtnet.resolve({ contentId: item.contentId }, function (err, r) {
      if (err) { status('mint failed: ' + err); return; }
      if (!CAN_PLAY[r.protocol]) {
        status('the mint chose ' + r.protocol + ', which this stack cannot play');
        return;
      }
      /* If a client-side title ever comes back stitched, say so rather than
         drawing blocks AND cue points - two pictures of one timeline. */
      if (r.adBreaks && r.adBreaks.length) {
        report('play: WARNING this CSAI asset returned ' + r.adBreaks.length +
               ' stitched break(s); its ads are supposed to be client-side only');
      }
      adBreaks = [];
      cuePoints = [];
      sdkAd = null;
      renderChunks();
      loadSidecars(r);
      showPlayer();

      /* Held paused. IMA decides when content starts - after a preroll, or at
         once when the tag has none - and it tracks cue points against the
         content playhead it was given. Starting content first means the
         preroll plays over a programme already running and the playhead races
         past the first midroll. Measured on Apple TV, same bug, same fix. */
      startDash({ url: r.url, drm: null, autoplay: false },
                (r.title || 'CSAI') + ' — client-side ads');

      w.KissIma.start({
        video: video,
        container: $('ad-container'),
        adTag: item.adTag,
        onLog: function (line) { report(line); },
        onPauseContent: function () {
          d.body.className += ' ad-playing';
          try { video.pause(); } catch (e) {}
        },
        onResumeContent: function () {
          d.body.className = d.body.className.replace(/\s*ad-playing/g, '');
          try { video.play(); } catch (e) {}
        },
        onEvent: function (ev) {
          if (ev.type === 'loaded') { cuePoints = ev.cuePoints || []; renderCuePoints(); }
          /* The badge, for a title whose breaks are not on the content
             timeline at all. Without this the client-side item was the one
             demo row that played an advert and said nothing about it. */
          if (ev.type === 'adStarted') {
            sdkAd = {
              kind: ev.kind,
              remaining: ev.duration,
              podIndex: ev.index, podCount: ev.count,
              breakIndex: ev.breakIndex, breakCount: ev.breakCount,
              skippable: ev.skippable
            };
            drawAdBadge(0);
          }
          if (ev.type === 'adProgress' && sdkAd) {
            sdkAd.remaining = ev.remaining;
            drawAdBadge(0);
          }
          if (ev.type === 'adEnded' || ev.type === 'allAdsCompleted') {
            sdkAd = null;
            $('ad-badge').hidden = true;
          }
          if (ev.type === 'failed') {
            sdkAd = null;
            $('ad-badge').hidden = true;
            d.body.className = d.body.className.replace(/\s*ad-playing/g, '');
          }
        }
      }, function (err, session) {
        if (err) {
          /* The honest outcome: no ads, and the reason, rather than a demo
             that looks broken. The programme still plays. */
          status('client-side ads unavailable — ' + err + '. Playing the content without them.');
          try { video.play(); } catch (e) {}
          return;
        }
        ima = session;
      });
    });
  }

  function playCatalogue(s) {
    stop();
    if (s.type !== 'dash') {
      status(s.type.toUpperCase() + ' is not supported by this demo — it drives the DASH loader only');
      return;
    }
    showPlayer();
    startDash({ url: s.url }, s.name);
  }

  /* ---- stream picker ---- */

  /* Scrub thumbnails and chapters. Both optional: a title that has neither
   * plays exactly as before, which is why nothing here fails loudly. */
  function loadSidecars(r) {
    var breaks = timeBreaks();
    if (r.bifUrl && w.KissThumbnails) {
      w.KissThumbnails.load(r.bifUrl, function (index) {
        thumbs = index;
        if (index) report('thumbnails: ' + index.count + ' frame(s), ' +
                          index.interval + 's apart');
      });
    }
    if (r.metadataUrl && w.KissChapters) {
      w.KissChapters.load(r.metadataUrl, breaks, function (list) {
        chapters = list;
        renderChapterMarks();
        renderChapterList();
        if (list.length) report(list.length + ' chapter(s) from the sidecar, ' +
                                'source times converted to stitched');
      });
    }
  }

  function renderChapterList() {
    var box = $('chapter-list'), btn = $('btn-chapters'), h = [], i;
    if (!box || !btn) return;
    btn.hidden = chapters.length === 0;
    if (!chapters.length) { box.hidden = true; box.innerHTML = ''; return; }
    for (i = 0; i < chapters.length; i++) {
      h.push('<button class="stream" data-nav data-at="' + chapters[i].start + '">' +
             clock(chapters[i].start) + '  ' + esc(chapters[i].title) + '</button>');
    }
    box.innerHTML = h.join('');
    var items = box.getElementsByTagName('button'), k;
    for (k = 0; k < items.length; k++) {
      items[k].onclick = function () {
        seekBy(parseFloat(this.getAttribute('data-at')) - (video ? video.currentTime : 0));
        $('chapter-list').hidden = true;
      };
    }
  }

  function renderChapterMarks() {
    var host = $('chapter-marks'), h = [], i;
    if (!host) return;
    if (!duration) { host.innerHTML = ''; return; }
    for (i = 0; i < chapters.length; i++) {
      h.push('<i style="left:' + pct(chapters[i].start) + '"></i>');
    }
    host.innerHTML = h.join('');
  }

  /* The frame under the cursor, or nothing inside a break. */
  function showScrubFrame(t, leftPx) {
    var el = $('scrub-frame');
    if (!el) return;
    var url = thumbs && thumbs.urlAtStitched(t, timeBreaks());
    if (!url) { el.hidden = true; return; }
    if (el.src && el.src.indexOf('blob:') === 0) URL.revokeObjectURL(el.src);
    el.src = url;
    el.style.left = leftPx + 'px';
    el.hidden = false;
  }

  function hideScrubFrame() {
    var el = $('scrub-frame');
    if (el) el.hidden = true;
  }

  /* ---- the demo catalogue ----
   *
   * platforms/demo-items.json, the same file the Apple TV reads, inlined at
   * stage time. It carries identity and intent only: an OTNet item names a
   * contentId and the mint decides the protocol, a catalogue item names a
   * streamId and streams.json already says what type it is.
   *
   * An item is shown when this stack can play that type. The per-client list
   * is contracts/client-parity/parity.json; for this one it is DASH, because
   * the harness has no HLS loader and hands HLS to the platform's native
   * player instead. */
  var CAN_PLAY = { dash: true, hls: false };

  function streamById(id) {
    var cat = w.KISS_STREAMS, i;
    if (!cat || !cat.streams) return null;
    for (i = 0; i < cat.streams.length; i++) {
      if (cat.streams[i].id === id) return cat.streams[i];
    }
    return null;
  }

  function demoItems() {
    var demo = w.KISS_DEMO, out = [], i;
    if (!demo || !demo.items) return out;
    for (i = 0; i < demo.items.length; i++) {
      var it = demo.items[i];
      /* Client-side ads resolve their CONTENT through the mint exactly like
         a server-stitched item - the difference is the mint returns an asset
         with no breaks and the player inserts them. So availability is the
         same question. ima3.js is fetched only when one of these is picked,
         and if it cannot be fetched the item says so and plays the content.
         contracts/client-side-ads. */
      if (it.source === 'csai') {
        if (!(w.KissOtnet && w.KissOtnet.configured())) continue;
        out.push({ item: it, stream: null });
        continue;
      }
      /* MediaTailor needs a session endpoint and nothing else - no mint, no
         catalogue entry. The session URL replaces the manifest, so there is
         no content url to check the protocol of until the session answers.
         Absent config hides the item rather than offering one that fails. */
      if (it.source === 'mediatailor') {
        var mt = (w.KISS_LOCAL && w.KISS_LOCAL.mediatailor) || {};
        if (!(it.sessionUrl || mt.sessionUrl)) continue;
        out.push({ item: it, stream: null });
        continue;
      }
      if (it.source === 'otnet') {
        /* No protocol decision here: the mint makes it and we read it back.
           Only availability is ours to judge. */
        if (!(w.KissOtnet && w.KissOtnet.configured())) continue;
        out.push({ item: it, stream: null });
        continue;
      }
      var stream = streamById(it.streamId);
      if (!stream || !CAN_PLAY[stream.type]) continue;
      out.push({ item: it, stream: stream });
    }
    return out;
  }

  function renderPicker() {
    var h = [], entries = demoItems(), i;

    if (!(w.KissOtnet && w.KissOtnet.configured())) {
      h.push('<button class="stream" data-nav disabled>OTNet items need otnet.apiKey in local-config.js' +
             '<span class="meta">Copy local-config.example.js and add a key.</span></button>');
    }
    for (i = 0; i < entries.length; i++) {
      var it = entries[i].item;
      h.push('<button class="stream" data-nav data-i="' + i + '">' + esc(it.title) +
             '<span class="meta">' + esc(it.subtitle || '') + '</span></button>');
    }
    if (!entries.length) {
      h.push('<button class="stream" data-nav disabled>No demo items apply to this stack' +
             '<span class="meta">See contracts/demo-layout.</span></button>');
    }
    $('pick').innerHTML = h.join('');

    var btns = $('pick').querySelectorAll('.stream');
    for (i = 0; i < btns.length; i++) {
      (function (btn) {
        btn.onclick = function () {
          var idx = btn.getAttribute('data-i');
          if (idx === null) return;
          var entry = entries[+idx];
          if (entry.item.source === 'csai') playCsai(entry.item);
          else if (entry.item.source === 'mediatailor') playMediaTailor(entry.item);
          else if (entry.item.source === 'otnet') playOtnet(entry.item);
          else playCatalogue(entry.stream);
        };
      })(btns[i]);
    }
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

  /* ---- boot ---- */

  video = $('v');

  /* Pointer scrubbing. The bar was built for a D-pad, which is right on a
     television and leaves a phone or a desktop browser with a seek bar it
     cannot drag. Both now work, and the preview frame follows the cursor. */
  (function () {
    var bar = $('bar');
    if (!bar) return;

    function timeAt(e) {
      var box = bar.getBoundingClientRect();
      var x = (e.touches ? e.touches[0].clientX : e.clientX) - box.left;
      var f = Math.min(Math.max(x / box.width, 0), 1);
      return { t: f * duration, x: x };
    }

    function preview(e) {
      if (!duration) return;
      var at = timeAt(e);
      showScrubFrame(at.t, at.x);
    }

    bar.addEventListener('mousemove', preview);
    bar.addEventListener('mouseleave', hideScrubFrame);
    bar.addEventListener('touchmove', function (e) { preview(e); e.preventDefault(); });
    bar.addEventListener('click', function (e) {
      if (!duration) return;
      var at = timeAt(e);
      seekBy(at.t - (video ? video.currentTime : 0));
      hideScrubFrame();
    });
    bar.addEventListener('touchend', hideScrubFrame);
  })();

  $('btn-play').onclick = togglePlay;
  $('btn-back').onclick = function () { seekBy(-10); };
  $('btn-fwd').onclick = function () { seekBy(10); };
  $('btn-subs').onclick = cycleSubtitles;
  $('btn-done').onclick = function () { stop(); showLibrary(); status('pick a stream'); };

  /* Chapters: marks on the bar, and a list that seeks to them. */
  $('btn-chapters').onclick = function () {
    var box = $('chapter-list');
    box.hidden = !box.hidden;
  };

  /* D-pad, because this runs on a television. The remote's own play/pause
     keys are mapped where the engine exposes them as standard keyCodes.
     Left/right seek ONLY while the progress bar is focused. They used to
     seek from anywhere, which meant moving along the button row jumped the
     video - pressing right to reach Subtitles skipped ten seconds. On a
     television left/right is how you move between controls first and
     foremost; seeking is what the bar is for. */
  d.addEventListener('keydown', function (e) {
    var k = e.keyCode;
    var onBar = d.activeElement === $('bar');
    if (k === 37 && onBar) { seekBy(-10); e.preventDefault(); }          /* left */
    else if (k === 39 && onBar) { seekBy(10); e.preventDefault(); }      /* right */
    else if (k === 32 || k === 415 || k === 19) { togglePlay(); e.preventDefault(); } /* space, play, pause */
    else if (k === 413) { stop(); e.preventDefault(); }                  /* stop */
  }, false);

  setInterval(tick, 250);
  renderPicker();
  status(w.KissOtnet && w.KissOtnet.configured()
    ? 'ready — pick a stream. Arrows seek, OK plays and pauses.'
    : 'ready — no OTNet key configured, so only the clear DASH catalogue is listed.');

  if (w.KissNav && w.KissNav.focusFirst) w.KissNav.focusFirst();

  /* #play=<demo item id> starts that item without a remote.
   *
   * Device runs are otherwise only repeatable by somebody holding a remote
   * and pressing the same things in the same order, and on Vega the harness
   * is bundled at file:///pkg/assets with no way to drive it at all. A hash
   * works everywhere, including off a file:// URL, which a query string on a
   * bundled page does not reliably do.
   *
   * Deliberately the id, not an index: the list is filtered per stack, so
   * position 2 is a different title depending on what the client can play.
   *
   * Accepted in the query string too, because Tizen drops the fragment from
   * <content src> in config.xml and only the query survives there. */
  (function autostart() {
    var m = /(?:^|[&])play=([^&]+)/.exec(autostartDirective());
    if (!m) return;
    var want = decodeURIComponent(m[1]), entries = demoItems(), i;
    for (i = 0; i < entries.length; i++) {
      if (entries[i].item.id !== want) continue;
      status('autostart: ' + want);
      if (entries[i].item.source === 'csai') playCsai(entries[i].item);
      else if (entries[i].item.source === 'mediatailor') playMediaTailor(entries[i].item);
      else if (entries[i].item.source === 'otnet') playOtnet(entries[i].item);
      else playCatalogue(entries[i].stream);
      return;
    }
    /* Named something this stack is not showing. Say which, rather than
       sitting on the picker looking like the hash was ignored. */
    status('autostart: no demo item "' + want + '" applies to this stack');
  })();
})(window, document);
