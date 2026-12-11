/* Client-side ad insertion on the web, via Google IMA. ES5, no build step.
 *
 * contracts/client-side-ads. The content timeline is untouched here: the ads
 * are separate media IMA plays over the top, so unlike the OTNet path there
 * is no stitching, no period arithmetic, and the right conversion for a BIF
 * or a chapter list is the IDENTITY. The way that is expressed is that a CSAI
 * title carries NO ad breaks into the bar - `adBreaks` stays empty and the
 * positions are drawn as cue points instead.
 *
 * THE SCRIPT IS LOADED ON DEMAND, not from a <script> tag in the page.
 * ima3.js comes from Google's servers and cannot be self-hosted, so the
 * harness refuses to depend on it at load time: a stack with no CSAI item
 * picked never fetches it, and a device that cannot fetch it says so instead
 * of breaking the whole demo. That is the nearest thing to honouring zero
 * runtime dependencies while still having the feature at all.
 *
 * TWO THINGS THE WEB NEEDS AND tvOS DOES NOT:
 *   - initialize() must happen inside a user gesture, or autoplay policy
 *     blocks the ad with no useful error. The demo is a list you pick from,
 *     so that gesture is the row click and this is called from it.
 *   - IMA renders into its OWN video element inside the container, overlaid
 *     on ours, so the MSE SourceBuffers are never touched and the loader
 *     carries on unaware.
 */
(function (w, d) {
  'use strict';

  var SDK = 'https://imasdk.googleapis.com/js/sdkloader/ima3.js';
  var loading = null;

  /* Fetch the SDK once. Resolves with google.ima or an error string. */
  function loadSdk(done) {
    if (w.google && w.google.ima) { done(null); return; }
    if (loading) { loading.push(done); return; }
    loading = [done];

    var el = d.createElement('script');
    el.src = SDK;
    el.async = true;
    el.onload = function () {
      var queue = loading; loading = null;
      var err = (w.google && w.google.ima) ? null : 'ima3.js loaded but google.ima is absent';
      for (var i = 0; i < queue.length; i++) queue[i](err);
    };
    el.onerror = function () {
      var queue = loading; loading = null;
      /* The usual causes, in order of likelihood on the devices here: no
         route to the internet, a proxy, or an engine too old to run it. */
      for (var i = 0; i < queue.length; i++) {
        queue[i]('could not load ima3.js from Google');
      }
    };
    d.head.appendChild(el);
  }

  /* The slot, in CSS pixels, which is what the SDK wants.
   *
   * A devicePixelRatio correction was tried here and was WRONG: inspecting
   * the SDK's own iframe shows it sized to match the container already
   * (width="1013" height="570" against a 1013x570 container), so the frame
   * was never the problem. IMA lays its creative out INSIDE that frame at its
   * own scale and anchors it top-left, which no amount of sizing from outside
   * changes - the container is centred in CSS instead, so whatever the SDK
   * produces appears in the middle of the picture rather than in a corner.
   * Recorded because the wrong hypothesis cost four iterations. */
  function slotOf(container, video) {
    /* The VIDEO element's own box, which is what Google's sample passes and
       what the SDK expects: "get the width and height of the video element
       using clientWidth/clientHeight before calling adsManager.init()".
       A separately shaped container was tried here and the SDK still laid the
       creative out at its own scale inside it - the numbers it was given were
       verified correct and made no difference - so this follows the
       documented shape rather than inventing one. */
    var wpx = (video && video.clientWidth) || 0;
    var hpx = (video && video.clientHeight) || 0;
    if (!wpx || !hpx) {
      var box = container.getBoundingClientRect();
      wpx = Math.round(box.width);
      hpx = Math.round(box.height);
    }
    return { width: wpx, height: hpx, css: wpx + 'x' + hpx };
  }

  /* opts: { video, container, adTag, onLog, onEvent, onPauseContent,
             onResumeContent } */
  function start(opts, done) {
    loadSdk(function (err) {
      if (err) { done(err); return; }
      try {
        run(opts, done);
      } catch (e) {
        done('IMA threw: ' + (e && e.message ? e.message : e));
      }
    });
  }

  function run(opts, done) {
    var ima = w.google.ima;
    var report = opts.onLog || function () {};
    /* Mirrored to the console as well as the status line: the status line
       shows one message at a time and the interesting numbers scroll past. */
    var log = function (line) {
      report(line);
      if (w.console && w.console.log) w.console.log('[KissIma] ' + line);
    };
    var emit = opts.onEvent || function () {};

  /* Where a pod sits in the programme, from its scheduled offset rather than
     from its index - the SDKs disagree about whether a pod index is 0-based,
     and the offset is unambiguous. 0 is a preroll, a negative offset is a
     postroll ("the end" is not a number), and anything else is a midroll
     whose break number is its place in the cue point list. */
  function placeOf(pod, cues) {
    var offset = pod.getTimeOffset ? pod.getTimeOffset() : -2;
    var kind = offset === 0 ? 'preroll' : (offset < 0 ? 'postroll' : 'midroll');
    var breakIndex = 0, i;
    for (i = 0; i < cues.length; i++) {
      if (cues[i] === offset) { breakIndex = i + 1; break; }
    }
    if (!breakIndex && kind === 'postroll') breakIndex = cues.length;
    if (!breakIndex && pod.getPodIndex) breakIndex = pod.getPodIndex() + 1;
    return { kind: kind, breakIndex: breakIndex };
  }

    /* Logged because the SDK CANNOT be initialised in a hidden container -
       display:none means zero dimensions and whatever it measures here is
       what it keeps (googleads/videojs-ima#724). One line that settles it,
       and the line that settled this one: it reported the real player size,
       which is how the hidden-container theory was ruled out. */
    var atBuild = opts.container.getBoundingClientRect();
    log('container at AdDisplayContainer build: ' +
        Math.round(atBuild.width) + 'x' + Math.round(atBuild.height));
    var display = new ima.AdDisplayContainer(opts.container, opts.video);
    /* MUST be inside the user gesture that got us here. */
    display.initialize();

    var loader = new ima.AdsLoader(display);
    var manager = null;

    loader.addEventListener(ima.AdsManagerLoadedEvent.Type.ADS_MANAGER_LOADED,
      function (e) {
        var settings = new ima.AdsRenderingSettings();
        settings.restoreCustomPlaybackStateOnAdBreakComplete = true;
        manager = e.getAdsManager(opts.video, settings);

        /* Cue points are CONTENT-timeline positions. -1 is the postroll,
           whose position is "the end" rather than a number, and the bar has
           to draw that at the right-hand edge rather than at zero. */
        var cues = manager.getCuePoints() || [];
        log('ads: ' + cues.length + ' cue point(s): ' + cues.map(function (c) {
          return c < 0 ? 'end' : Math.round(c) + 's';
        }).join(', '));
        emit({ type: 'loaded', cuePoints: cues });

        manager.addEventListener(ima.AdEvent.Type.CONTENT_PAUSE_REQUESTED, function () {
          log('ads: content paused for an ad');
          if (opts.onPauseContent) opts.onPauseContent();
        });
        manager.addEventListener(ima.AdEvent.Type.CONTENT_RESUME_REQUESTED, function () {
          log('ads: content resumed');
          if (opts.onResumeContent) opts.onResumeContent();
        });
        manager.addEventListener(ima.AdEvent.Type.STARTED, function (ev) {
          var ad = ev.getAd();
          if (!ad) return;
          var pod = ad.getAdPodInfo();
          var where = placeOf(pod, cues);
          log('ads: break ' + where.breakIndex + ', ad ' + pod.getAdPosition() +
              ' of ' + pod.getTotalAds() +
              ', ' + Math.round(ad.getDuration()) + 's' +
              (ad.isSkippable && ad.isSkippable() ? ', skippable' : ''));
          emit({
            type: 'adStarted',
            index: pod.getAdPosition(),
            count: pod.getTotalAds(),
            /* WHICH BREAK, which is a different number from the two above.
               contracts/client-side-ads. */
            breakIndex: where.breakIndex,
            breakCount: cues.length,
            kind: where.kind,
            duration: ad.getDuration(),
            skippable: !!(ad.isSkippable && ad.isSkippable())
          });
        });
        /* The countdown. Without this the badge would show the ad's full
           duration for the whole ad, which is a clock that does not move. */
        manager.addEventListener(ima.AdEvent.Type.AD_PROGRESS, function (ev) {
          var d = ev.getAdData ? ev.getAdData() : null;
          if (!d) return;
          emit({ type: 'adProgress', remaining: Math.max(0, d.duration - d.currentTime) });
        });
        manager.addEventListener(ima.AdEvent.Type.COMPLETE, function () {
          emit({ type: 'adEnded' });
        });
        manager.addEventListener(ima.AdEvent.Type.ALL_ADS_COMPLETED, function () {
          log('ads: all ads completed');
          emit({ type: 'allAdsCompleted' });
        });
        manager.addEventListener(ima.AdErrorEvent.Type.AD_ERROR, function (ev) {
          var msg = ev.getError().toString();
          log('ads: ERROR ' + msg);
          /* An ad that cannot play must not take the content down with it. */
          emit({ type: 'failed', message: msg });
          if (manager) { manager.destroy(); manager = null; }
          if (opts.onResumeContent) opts.onResumeContent();
        });

        try {
          /* The CONTAINER's size, not the video element's. The video is
             object-fit: contain inside a full-bleed stage, so its client box
             is the stage while its painted picture is letterboxed - and
             handing the SDK the wrong one is what laid the ad out at half
             width with content visible beside it. */
          var slot = slotOf(opts.container, opts.video);
          log('ads: slot ' + slot.css);
          manager.init(slot.width || 1280, slot.height || 720, ima.ViewMode.NORMAL);
          manager.start();

          /* Resize once the frame has actually been laid out. init() happens
             the moment the manager loads, which can be before the container
             has its final size, and IMA keeps whatever it was told - the ad
             then renders at its natural size in the corner of a correctly
             sized frame. Re-stating the size a tick later costs nothing. */
          w.setTimeout(function () {
            if (!manager) return;
            var s2 = slotOf(opts.container, opts.video);
            try { manager.resize(s2.width, s2.height, ima.ViewMode.NORMAL); } catch (e) {}
          }, 0);

          /* A browser window resizes; a television does not. Cheap either
             way, and without it the ad keeps the size it was started at. */
          if (w.addEventListener) {
            w.addEventListener('resize', function () {
              if (!manager) return;
              var s3 = slotOf(opts.container, opts.video);
              try { manager.resize(s3.width, s3.height, ima.ViewMode.NORMAL); } catch (e) {}
            });
          }
        } catch (e) {
          log('ads: could not start: ' + (e && e.message ? e.message : e));
          emit({ type: 'failed', message: 'start failed' });
          if (opts.onResumeContent) opts.onResumeContent();
        }
      });

    loader.addEventListener(ima.AdErrorEvent.Type.AD_ERROR, function (ev) {
      var msg = ev.getError().toString();
      log('ads: FAILED to load: ' + msg);
      /* A tag that yields nothing is normal, not fatal. */
      emit({ type: 'failed', message: msg });
      if (opts.onResumeContent) opts.onResumeContent();
    });

    var request = new ima.AdsRequest();
    request.adTagUrl = opts.adTag;
    /* The SLOT is the container, measured now - not opts.video.clientWidth,
       which is read before the full-bleed layout has settled and left the ad
       rendered small against one edge of a correctly sized frame. The frame
       was right and the slot inside it was wrong, which is why forcing the
       injected elements to fill changed nothing. */
    var reqSlot = slotOf(opts.container, opts.video);
    request.linearAdSlotWidth = reqSlot.width || 1280;
    request.linearAdSlotHeight = reqSlot.height || 720;
    /* NEVER LOG THE TAG. Its query string carries cust_params, a correlator
       and, in production, identifiers - the same rule as a licence URL. */
    log('ads: requesting (' + opts.adTag.length + '-character tag)');
    loader.requestAds(request);

    done(null, {
      contentComplete: function () {
        /* IMA will not play a postroll until it is told the content ended,
           and nothing errors if this is missing. contracts/client-side-ads. */
        loader.contentComplete();
        log('ads: content complete, postroll may follow');
      },
      destroy: function () {
        if (manager) { manager.destroy(); manager = null; }
        try { loader.destroy(); } catch (e) {}
      }
    });
  }

  w.KissIma = { start: start };
})(window, document);
