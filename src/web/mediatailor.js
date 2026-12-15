/* AWS Elemental MediaTailor, client-side reporting. ES5 only, XHR not fetch,
 * no dependencies.
 *
 * MediaTailor is SERVER-SIDE insertion: the manifest it returns already has
 * the adverts stitched into it, so the playhead is STITCHED time and every
 * indexed sidecar needs converting. That makes it the same shape as the
 * OTNet path this repository already plays, and the opposite of the IMA path
 * next door - see contracts/client-side-ads for the inversion, and
 * contracts/mediatailor for what is specific to this one.
 *
 * What is specific is the reporting. With client-side reporting MediaTailor
 * does NOT fire the advertisers' beacons for you: it hands over a tracking
 * document and the player is responsible for firing impression and quartile
 * beacons at the right moments. Get that wrong and the stream looks perfect
 * while nobody gets paid, which is the quietest possible failure.
 *
 * THIS FILE NORMALISES INTO SHAPES THE PLAYER ALREADY HAS. Breaks come out
 * as { at, dur } on the stitched timeline, which is what TimeBase and the
 * segmented timeline already consume, and the badge state is the one
 * AdBadge.label already draws. Nothing here invents a second way to describe
 * an advert.
 *
 * NEVER LOG A BEACON URL. They carry session and advert identifiers in the
 * query string - the same rule as a licence URL in CLAUDE.md.
 */
(function (w) {
  'use strict';

  /* Quartile fractions, in the order they must fire. These are fractions of
     the AD, not of the break: a 30s pod of three 10s adverts has twelve
     quartile events, not four. */
  /* `names` are the event types this moment may arrive as. MediaTailor's own
     documented examples use `secondQuartile` where VAST says `midpoint`, and
     both appear in the wild, so a lookup that knows only one silently fires
     nothing for half of every advert. The first name is what the host is
     told, so a client reports one vocabulary whatever the wire used. */
  var QUARTILES = [
    { event: 'impression',    at: 0,    names: ['impression'] },
    { event: 'start',         at: 0,    names: ['start'] },
    { event: 'firstQuartile', at: 0.25, names: ['firstQuartile'] },
    { event: 'midpoint',      at: 0.5,  names: ['midpoint', 'secondQuartile'] },
    { event: 'thirdQuartile', at: 0.75, names: ['thirdQuartile'] },
    { event: 'complete',      at: 1,    names: ['complete'] }
  ];

  /* ---- parsing -------------------------------------------------------- */

  /* A MediaTailor tracking document -> the shapes this player already uses.
   *
   * The response is { avails: [ { availId, startTimeInSeconds,
   * durationInSeconds, ads: [ { adId, startTimeInSeconds,
   * durationInSeconds, trackingEvents: [ { eventType, beaconUrls } ] } ] } ].
   * Every time in it is on the STITCHED timeline, which is why they drop
   * straight into a break list without conversion.
   */
  function parseTracking(doc) {
    var avails = (doc && doc.avails) || [];
    var breaks = [], i, j;

    for (i = 0; i < avails.length; i++) {
      var a = avails[i];
      /* CAPITAL S. MediaTailor sends `StartTimeInSeconds`; the lower-case
         spelling is what a reasonable person writes from memory, and reading
         only that parsed every avail and every advert as starting at zero -
         a whole break stacked on the first frame, with every beacon due at
         once. Both spellings are accepted because both appear in AWS's own
         documentation. */
      var at = num(a.StartTimeInSeconds, a.startTimeInSeconds);
      var dur = num(a.durationInSeconds, a.DurationInSeconds);
      var ads = [];
      var srcAds = a.ads || [];

      for (j = 0; j < srcAds.length; j++) {
        var ad = srcAds[j];
        var adDur = num(ad.durationInSeconds, ad.DurationInSeconds);
        /* An advert with no duration cannot be scheduled - every quartile
           would land at the same instant - so it is dropped rather than
           fired all at once. A pod that loses one advert still plays. */
        if (!(adDur > 0)) continue;
        ads.push({
          adId: ad.adId || (a.availId + ':' + j),
          at: num(ad.StartTimeInSeconds, ad.startTimeInSeconds),
          dur: adDur,
          index: ads.length + 1,          /* 1-based, for the badge */
          beacons: beaconsOf(ad)
        });
      }

      for (j = 0; j < ads.length; j++) ads[j].count = ads.length;

      /* An avail whose duration is missing is still a break: take the span
         its adverts cover rather than dropping the whole thing. */
      if (!(dur > 0) && ads.length) {
        dur = ads[ads.length - 1].at + ads[ads.length - 1].dur - at;
      }

      breaks.push({
        availId: a.availId || ('avail-' + i),
        at: at,
        dur: dur,
        ads: ads
      });
    }

    /* Sorted, because the timeline, the badge and the seek rule all walk
       this in order and a tracking document is not promised to be. */
    breaks.sort(function (x, y) { return x.at - y.at; });
    for (i = 0; i < breaks.length; i++) breaks[i].index = i + 1;
    return breaks;
  }

  /* Every url declared for this moment, under any of its names. */
  function beaconsFor(ad, quartile) {
    var out = [], i, k;
    for (i = 0; i < quartile.names.length; i++) {
      var list = ad.beacons[quartile.names[i]];
      if (list) for (k = 0; k < list.length; k++) out.push(list[k]);
    }
    return out;
  }

  function beaconsOf(ad) {
    var out = {}, list = ad.trackingEvents || [], i, k;
    for (i = 0; i < list.length; i++) {
      var e = list[i];
      var type = e.eventType || e.event;
      if (!type) continue;
      var urls = e.beaconUrls || e.beaconUrl || [];
      if (typeof urls === 'string') urls = [urls];
      if (!out[type]) out[type] = [];
      for (k = 0; k < urls.length; k++) if (urls[k]) out[type].push(urls[k]);
    }
    return out;
  }

  /* The break list the rest of the player consumes: contracts/demo-layout
     draws these as blocks, TimeBase converts sidecar lookups through them. */
  function toTimeBaseBreaks(breaks) {
    var out = [], i;
    for (i = 0; i < breaks.length; i++) {
      out.push({ at: breaks[i].at, dur: breaks[i].dur,
                 kind: kindOf(breaks[i], i), skippable: false });
    }
    return out;
  }

  function kindOf(brk, i) {
    if (brk.at <= 0.5) return 'preroll';
    return 'midroll';
  }

  /* ---- what to fire, and when ----------------------------------------- */

  /* Beacons whose moment lies in (from, to].
   *
   * Driven by the PLAYHEAD ADVANCING, not by a timer, which is what makes a
   * pause or a stall correct for free: no time passes on the content clock,
   * so nothing fires. `fired` is the set of already-sent keys and is never
   * consulted for anything else.
   *
   * A SEEK IS NOT A WATCH. A jump from 10s to 400s must not fire every
   * quartile in between, so a caller passes `seeked: true` and gets nothing
   * - the adverts in that span were not seen and reporting them as seen is
   * the kind of error that ends a contract.
   */
  function beaconsDue(breaks, from, to, fired, seeked) {
    if (seeked) return [];
    var due = [], i, j, q;
    for (i = 0; i < breaks.length; i++) {
      var ads = breaks[i].ads;
      for (j = 0; j < ads.length; j++) {
        var ad = ads[j];
        for (q = 0; q < QUARTILES.length; q++) {
          var moment = ad.at + ad.dur * QUARTILES[q].at;
          if (!(moment > from && moment <= to)) continue;
          var key = ad.adId + '/' + QUARTILES[q].event;
          if (fired && fired[key]) continue;
          var urls = beaconsFor(ad, QUARTILES[q]);
          /* No beacon for this event is normal - not every advert declares
             every quartile - and it is still a lifecycle moment, so it is
             returned with an empty url list rather than skipped. */
          due.push({
            key: key, event: QUARTILES[q].event, urls: urls || [],
            adId: ad.adId, availId: breaks[i].availId,
            adIndex: ad.index, adCount: ad.count, breakIndex: breaks[i].index,
            breakCount: breaks.length, at: moment
          });
        }
      }
    }
    due.sort(function (x, y) { return x.at - y.at; });
    return due;
  }

  /* ---- what the badge shows ------------------------------------------- */

  /* The advert at a stitched position, as AdBadge.State. Null between
     breaks, which is what the badge treats as "draw nothing". */
  function stateAt(breaks, t) {
    var i, j;
    for (i = 0; i < breaks.length; i++) {
      var b = breaks[i];
      if (t < b.at || t >= b.at + b.dur) continue;
      for (j = 0; j < b.ads.length; j++) {
        var ad = b.ads[j];
        if (t < ad.at || t >= ad.at + ad.dur) continue;
        return {
          kind: kindOf(b, i),
          remaining: +(ad.at + ad.dur - t).toFixed(3),
          podIndex: ad.index, podCount: ad.count,
          breakIndex: b.index, breakCount: breaks.length,
          skippable: false
        };
      }
      /* Inside the avail but between its adverts - slate, or a gap the
         stitcher left. Still an advert break as far as the viewer and the
         transport are concerned. */
      return {
        kind: kindOf(b, i),
        remaining: +(b.at + b.dur - t).toFixed(3),
        podIndex: 0, podCount: b.ads.length,
        breakIndex: b.index, breakCount: breaks.length,
        skippable: false
      };
    }
    return null;
  }

  /* ---- seeking --------------------------------------------------------- */

  /* Where a seek is allowed to land.
   *
   * The rule MediaTailor deployments almost always want: a viewer may not
   * skip an advert break they have not already watched, and seeking past one
   * lands at the START of it instead. Seeking BACKWARDS is always allowed,
   * and a break already watched is no longer a wall - otherwise a viewer who
   * rewinds is held hostage by an advert they already sat through.
   *
   * Returns the position to seek to, which is `to` when nothing is in the
   * way. Pure, so contracts/mediatailor can check it.
   */
  function seekTarget(breaks, from, to, watched) {
    if (to <= from) return to;                 /* backwards is always free */
    var i;
    for (i = 0; i < breaks.length; i++) {
      var b = breaks[i];
      if (watched && watched[b.availId]) continue;
      /* A break strictly between here and there, or one the seek lands
         inside: either way the viewer meets it at its start. */
      if (b.at + b.dur > from && b.at < to) {
        return b.at > from ? b.at : to;
      }
    }
    return to;
  }

  /* ---- live refresh ---------------------------------------------------- */

  /* Fold a freshly fetched tracking document into what is already known.
   *
   * Live is why this exists: the tracking endpoint only ever describes the
   * window it can see, so avails appear as they are decided and disappear as
   * the window slides past them. A naive replace would lose the record of
   * which beacons have fired and re-fire them, billing an advertiser twice
   * for one viewing.
   *
   * Newer data wins for anything still present; anything gone stays gone.
   * The fired set is the caller's and is deliberately NOT touched here.
   */
  function mergeBreaks(previous, next) {
    var byId = {}, i;
    for (i = 0; i < (previous || []).length; i++) byId[previous[i].availId] = previous[i];
    var out = [];
    for (i = 0; i < next.length; i++) {
      var fresh = next[i];
      var old = byId[fresh.availId];
      /* An avail that is already being watched must not have its timing
         rewritten underneath the playhead. Its advert list can still grow -
         MediaTailor fills a pod in as it decides it. */
      if (old && old.watched) { fresh.at = old.at; fresh.dur = old.dur; }
      out.push(fresh);
    }
    return out;
  }

  /* ---- the thin network half ------------------------------------------- */

  /* Session initialisation. POST to the session prefix; the response carries
     the manifest to play and the tracking document to poll. Both are often
     relative to the endpoint, so they are resolved here rather than by four
     callers. */
  /* `params.reportingMode` chooses who beacons, and it is settled here for
     the whole session - MediaTailor will not let it change afterwards.
     
       'client'  the player beacons. Default, and what AWS assumes.
       'server'  MediaTailor beacons. The tracking document still comes back,
                 so the player can drive pods, countdowns, numbering and the
                 seek wall WITHOUT carrying the billing risk - AWS calls this
                 hybrid mode. On a 2016 television it is the better trade:
                 nobody's revenue depends on whether an old WebKit managed an
                 image request. */
  function initSession(sessionUrl, params, cb) {
    var x = new XMLHttpRequest();
    x.open('POST', sessionUrl, true);
    x.timeout = 20000;
    x.setRequestHeader('Content-Type', 'application/json');
    x.onload = function () {
      if (x.status < 200 || x.status >= 300) {
        cb('MediaTailor session HTTP ' + x.status); return;
      }
      var doc;
      try { doc = JSON.parse(x.responseText); }
      catch (e) { cb('MediaTailor session returned unparseable JSON'); return; }
      if (!doc.manifestUrl) { cb('MediaTailor session has no manifestUrl'); return; }
      cb(null, {
        manifestUrl: absolute(sessionUrl, doc.manifestUrl),
        /* No tracking url means server-side reporting is configured, which
           is a valid deployment: the adverts play and MediaTailor fires the
           beacons itself. The player then simply has nothing to report. */
        trackingUrl: doc.trackingUrl ? absolute(sessionUrl, doc.trackingUrl) : null
      });
    };
    x.onerror = function () { cb('MediaTailor session network error (CORS, DNS or offline)'); };
    x.ontimeout = function () { cb('MediaTailor session timed out'); };
    try { x.send(JSON.stringify(params || {})); }
    catch (e) { cb('MediaTailor session send failed: ' + (e.message || e)); }
  }

  function fetchTracking(trackingUrl, cb) {
    var x = new XMLHttpRequest();
    x.open('GET', trackingUrl, true);
    x.timeout = 20000;
    x.onload = function () {
      if (x.status < 200 || x.status >= 300) { cb('tracking HTTP ' + x.status); return; }
      var doc;
      try { doc = JSON.parse(x.responseText); }
      catch (e) { cb('tracking returned unparseable JSON'); return; }
      cb(null, parseTracking(doc));
    };
    x.onerror = function () { cb('tracking network error'); };
    x.ontimeout = function () { cb('tracking timed out'); };
    x.send();
  }

  /* Fire one beacon.
   *
   * An Image avoids CORS entirely, which matters because advertiser beacon
   * hosts rarely send permissive headers and a blocked XHR is a beacon that
   * did not fire. Nothing is read back - a beacon has no response worth
   * having - and FAILURE IS IGNORED ON PURPOSE: a dead advertiser host must
   * never interrupt a programme.
   *
   * The url is never logged. */
  function fire(url) {
    try {
      var img = new w.Image();
      img.onerror = function () {};
      img.onload = function () {};
      img.src = url;
    } catch (e) { /* no beacon is better than a thrown exception */ }
  }

  /* ---- the runtime that ties it together -------------------------------- */

  /* Drive reporting from the playhead.
   *
   * opts = {
   *   trackingUrl,            null for a server-side-reporting deployment
   *   live, refreshMs,        live re-polls; VOD fetches once
   *   session,                a KissScheduler.Session, so every timer and
   *                           continuation dies with the load. Live refresh
   *                           that outlives a channel change is the exact
   *                           failure Decision 2 exists for.
   *   onEvent(e), onLog(line)
   * }
   *
   * The host calls update() with the playhead. Nothing here reads a clock:
   * a pause or a stall advances no content time, so it fires nothing, which
   * is correct without anybody writing a rule for it.
   */
  function tracker(opts) {
    var o = opts || {};
    var session = o.session;
    /* FALSE IN HYBRID MODE. The tracking document is still read, parsed and
       used for every bit of UI; the beacons are simply MediaTailor's to send.
       Firing them here as well would double every impression, which is worse
       than firing none - an over-count is fraud and an under-count is only a
       loss. */
    var report = o.report !== false;
    var breaks = [];
    var fired = {};
    var watched = {};
    var last = 0;
    var stopped = false;

    function log(line) { if (o.onLog) o.onLog(line); }
    function emit(e) { if (o.onEvent) { try { o.onEvent(e); } catch (err) {} } }

    function alive() { return !stopped && (!session || session.alive); }

    function load(first) {
      if (!o.trackingUrl || !alive()) return;
      fetchTracking(o.trackingUrl, function (err, fresh) {
        if (!alive()) return;
        if (err) {
          /* AN ADVERT FAILURE MUST NOT TAKE THE PROGRAMME DOWN. The content
             is already playing from a manifest that has the adverts stitched
             into it; losing the tracking document costs reporting and the
             badge, not playback. Logged, retried, never thrown. */
          log('mediatailor: tracking unavailable (' + err + '); ' +
              (o.live ? 'will retry' : 'reporting is off for this session'));
          emit({ type: 'trackingFailed', reason: err });
        } else {
          breaks = first ? fresh : mergeBreaks(breaks, fresh);
          /* NEVER LOG THE URL. Counts are safe; the query string is not. */
          log('mediatailor: ' + breaks.length + ' break(s), ' +
              totalAds(breaks) + ' advert(s), ' +
              (report ? 'client-side reporting' : 'UI only (MediaTailor is reporting)'));
          emit({ type: 'breaksChanged', breaks: breaks });
        }
        if (o.live && alive() && session) {
          session.setTimeout(function () { load(false); }, o.refreshMs || 15000);
        }
      });
    }

    function update(t, seeked) {
      if (!alive()) return;
      if (!(t >= 0)) return;
      var due = beaconsDue(breaks, last, t, fired, !!seeked), i, k;
      for (i = 0; i < due.length; i++) {
        var d = due[i];
        fired[d.key] = true;
        if (report) { for (k = 0; k < d.urls.length; k++) fire(d.urls[k]); }
        /* The host gets the lifecycle whether or not a beacon existed. */
        /* The lifecycle is emitted either way: a host draws the same badge
           and the same countdown whoever is doing the reporting. */
        emit({
          type: d.event, adId: d.adId, availId: d.availId,
          adIndex: d.adIndex, adCount: d.adCount,
          breakIndex: d.breakIndex, breakCount: d.breakCount,
          beacons: report ? d.urls.length : 0,
          reported: report
        });
        /* THE SPLICE BOUNDARIES, named. A decoder reset or a licence
           request during an advert break is the expensive failure
           (contracts/drm-continuity), and it is invisible unless something
           says precisely when the break began and ended. These two events
           are what a harness counts between. */
        if (d.event === 'impression' && d.adIndex === 1) {
          emit({ type: 'breakStarted', availId: d.availId,
                 breakIndex: d.breakIndex, breakCount: d.breakCount,
                 ads: d.adCount });
        }
        if (d.event === 'complete' && d.adIndex === d.adCount) {
          /* The last advert of the pod finished, so this break has been
             watched and stops being a wall. Marked on the break too, so a
             live refresh will not move it underneath the playhead. */
          watched[d.availId] = true;
          markWatched(breaks, d.availId);
          emit({ type: 'breakComplete', availId: d.availId,
                 breakIndex: d.breakIndex, breakCount: d.breakCount });
        }
      }
      /* A seek moves the reference point without reporting anything in
         between - that span was not watched. */
      last = t;
    }

    load(true);

    return {
      update: update,
      state: function (t) { return stateAt(breaks, t); },
      seekTarget: function (from, to) { return seekTarget(breaks, from, to, watched); },
      breaks: function () { return breaks; },
      timeBaseBreaks: function () { return toTimeBaseBreaks(breaks); },
      stop: function () { stopped = true; }
    };
  }

  function markWatched(breaks, availId) {
    for (var i = 0; i < breaks.length; i++) {
      if (breaks[i].availId === availId) breaks[i].watched = true;
    }
  }

  function totalAds(breaks) {
    var n = 0, i;
    for (i = 0; i < breaks.length; i++) n += breaks[i].ads.length;
    return n;
  }

  function absolute(base, ref) {
    if (/^https?:\/\//i.test(ref)) return ref;
    var m = base.match(/^(https?:\/\/[^\/]+)/i);
    var host = m ? m[1] : '';
    if (ref.charAt(0) === '/') return host + ref;
    return base.replace(/[^\/]*$/, '') + ref;
  }

  /* First spelling that is a usable number wins. Absent is 0, which callers
     read as "not stated" rather than "at the start". */
  function num() {
    for (var i = 0; i < arguments.length; i++) {
      var n = +arguments[i];
      if (isFinite(n) && n > 0) return n;
    }
    return 0;
  }

  w.KissMediaTailor = {
    parseTracking: parseTracking,
    toTimeBaseBreaks: toTimeBaseBreaks,
    beaconsDue: beaconsDue,
    stateAt: stateAt,
    seekTarget: seekTarget,
    mergeBreaks: mergeBreaks,
    tracker: tracker,
    initSession: initSession,
    fetchTracking: fetchTracking,
    fire: fire,
    QUARTILES: QUARTILES
  };

  if (typeof module !== 'undefined' && module.exports) module.exports = w.KissMediaTailor;
})(typeof window !== 'undefined' ? window : this);
