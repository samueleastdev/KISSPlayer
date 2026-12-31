/* Minimal DASH stream probe. ES5 only, XHR, callbacks.
 *
 * NOT the player, and not a prototype of it. Deliberately dumb: lowest
 * representation, strictly sequential, no ABR, no recovery, no retry. The
 * point is to have as few variables as possible, so when a stream fails on a
 * TV you learn something about the device or the stream rather than about
 * this code.
 *
 * It does do three things on purpose, because they are what the ad test needs:
 *   - resolves xlink:href remote periods (how DASH ad periods arrive)
 *   - sets timestampOffset per period (how a period transition works at all)
 *   - walks appended segments for `emsg` boxes (how in-band SCTE-35 arrives)
 */
(function (w) {
  'use strict';

  function get(url, type, cb, timeoutMs) {
    var x = new XMLHttpRequest();
    x.open('GET', url, true);
    if (type) x.responseType = type;
    /* BOUNDED BY WHAT IS BEING FETCHED. A flat 25 seconds meant a two-second
       live segment was waited on for twenty-five of them before a retry was
       even considered, by which time it had left the availability window and
       the answer no longer mattered. contracts/resilience. */
    x.timeout = timeoutMs > 0 ? timeoutMs : 25000;
    x.onload = function () {
      if (x.status >= 200 && x.status < 300) cb(null, type === 'arraybuffer' ? x.response : x.responseText);
      else cb('HTTP ' + x.status + ' ' + url.split('?')[0]);
    };
    x.onerror = function () { cb('network/CORS error: ' + url.split('?')[0]); };
    x.ontimeout = function () { cb('timeout: ' + url.split('?')[0]); };
    try { x.send(); } catch (e) { cb('send threw: ' + e.message); }
  }

  /* ISO 8601 -> epoch seconds, or NULL when absent or unparseable.
   *
   * NULL AND NOT ZERO, because zero is a real answer. livesim2 publishes
   * `availabilityStartTime="1970-01-01T00:00:00Z"`, and so does any
   * deployment that numbers segments from the epoch - a perfectly ordinary
   * choice. Treating that as "not stated" silently disables the live-edge
   * rule for exactly the streams most likely to need it, and the stream
   * plays anyway, so nothing complains. Caught on the first real live
   * manifest this was pointed at, 2026-12-15.
   *
   * Date.parse returns NaN rather than throwing on a malformed value, and a
   * NaN availability start makes every segment look unavailable forever. */
  function epoch(iso) {
    if (!iso) return null;
    var ms = Date.parse(iso);
    return isFinite(ms) ? ms / 1000 : null;
  }

  function baseOf(url) { return url.substring(0, url.lastIndexOf('/') + 1); }

  function resolve(base, ref) {
    if (!ref) return base;
    if (/^https?:\/\//i.test(ref)) return ref;
    if (ref.charAt(0) === '/') {
      var m = /^(https?:\/\/[^/]+)/i.exec(base);
      return (m ? m[1] : '') + ref;
    }
    if (ref === './') return base;
    return base + ref;
  }

  function kids(el, name) {
    var out = [], c = el.childNodes, i;
    for (i = 0; i < c.length; i++) {
      if (c[i].nodeType === 1 && (c[i].localName || c[i].nodeName.replace(/^.*:/, '')) === name) out.push(c[i]);
    }
    return out;
  }
  function attr(el, n, dflt) {
    var v = el.getAttribute(n);
    return (v === null || v === '') ? dflt : v;
  }
  /* ---- ContentProtection: the licence exchange the manifest describes ----
   *
   * A stream can declare its protection in TWO places and a player has to
   * read both. The init segment carries a `pssh` box, which the browser
   * surfaces as an `encrypted` event; the MANIFEST carries `cenc:pssh` under
   * a ContentProtection element.
   *
   * THIS LOADER ONLY EVER READ THE FIRST, and for a stream that signals only
   * in the manifest that means DRM never starts at all. Measured on Axinom's
   * Manifest_1080p.mpd, 2026-12-16: twenty cenc:pssh elements in the
   * manifest, MediaKeys attached, Widevine granted, 32 seconds buffered,
   * readyState 1, and ZERO encrypted events. The stream simply never played
   * and nothing said why.
   *
   * Reading it here also makes the licence exchange start EARLIER - at
   * manifest parse rather than after the first init segment appends - which
   * is the cheapest startup latency there is to remove. */
  var DRM_SYSTEMS = {
    'edef8ba9-79d6-4ace-a3c8-27dcd51d21ed': 'widevine',
    '9a04f079-9840-4286-ab92-e65be0885f95': 'playready',
    '94ce86fb-07ff-4f43-adb8-93d2fa968ca2': 'fairplay',
    '1077efec-c0b2-4d02-ace3-3c1e52e2fb4b': 'clearkey'
  };

  /* base64 -> Uint8Array. atob exists on every engine this targets,
     including the 2016 television browsers; a hand-rolled decoder would be
     bytes spent on a problem nobody has. */
  function b64(text) {
    try {
      var raw = w.atob(String(text).replace(/\s+/g, ''));
      var u8 = new Uint8Array(raw.length), i;
      for (i = 0; i < raw.length; i++) u8[i] = raw.charCodeAt(i);
      return u8;
    } catch (e) { return null; }
  }

  /* Every ContentProtection on an element, folded into one description.
   *
   * `scheme` comes from the mp4protection entry and is cenc or cbcs - not a
   * key difference but a different decryption mode, and the costliest
   * transition at a splice. contracts/drm-continuity. */
  function protectionIn(el) {
    var list = kids(el, 'ContentProtection'), i, out = null;
    for (i = 0; i < list.length; i++) {
      var cp = list[i];
      var scheme = attr(cp, 'schemeIdUri', '');
      if (!out) out = { scheme: null, defaultKid: null, pssh: {} };

      if (/mp4protection/i.test(scheme)) {
        out.scheme = attr(cp, 'value', null);
        /* Dashes stripped so it compares with the ids parsed out of a pssh
           box. Compared, never logged. */
        var kid = attr(cp, 'cenc:default_KID', null) || attr(cp, 'default_KID', null);
        if (kid) out.defaultKid = String(kid).replace(/-/g, '').toLowerCase();
        continue;
      }

      var m = /urn:uuid:([0-9a-f-]+)/i.exec(scheme);
      if (!m) continue;
      var system = DRM_SYSTEMS[m[1].toLowerCase()];
      if (!system) continue;

      var psshEls = kids(cp, 'pssh');
      if (psshEls.length) {
        var data = b64(psshEls[0].textContent || '');
        if (data && data.length) out.pssh[system] = data;
      }
    }
    return out && (out.scheme || out.defaultKid || keysOf(out.pssh).length) ? out : null;
  }

  function keysOf(o) {
    var k = [], n;
    for (n in o) if (o.hasOwnProperty(n)) k.push(n);
    return k;
  }

  function baseUrlIn(el) {
    var b = kids(el, 'BaseURL');
    return b.length ? (b[0].textContent || '').replace(/^\s+|\s+$/g, '') : null;
  }
  function dur(s) {
    if (!s) return null;
    var m = /^P(?:([\d.]+)Y)?(?:([\d.]+)M)?(?:([\d.]+)D)?(?:T(?:([\d.]+)H)?(?:([\d.]+)M)?(?:([\d.]+)S)?)?$/.exec(s);
    if (!m) return null;
    return (+(m[3] || 0)) * 86400 + (+(m[4] || 0)) * 3600 + (+(m[5] || 0)) * 60 + (+(m[6] || 0));
  }

  /* ---- MPD parsing (SegmentTemplate only: $Number$ and $Time$) ---- */

  function parseTemplate(el, repId, bandwidth) {
    if (!el) return null;
    var timescale = +attr(el, 'timescale', 1);
    var tl = [], tlNode = kids(el, 'SegmentTimeline')[0], t = 0, i, s, list;

    if (tlNode) {
      list = kids(tlNode, 'S');
      for (i = 0; i < list.length; i++) {
        s = list[i];
        var ta = s.getAttribute('t');
        if (ta !== null) t = +ta;
        var d = +attr(s, 'd', 0), r = +attr(s, 'r', 0);
        tl.push({ t: t, d: d, r: r });
        t += d * (r + 1);
      }
    }

    function subst(tpl, number, time) {
      if (!tpl) return '';
      return tpl
        .replace(/\$RepresentationID\$/g, repId)
        .replace(/\$Bandwidth\$/g, String(bandwidth))
        .replace(/\$Number(%0(\d+)d)?\$/g, function (_, p, width) {
          var v = String(number);
          if (width) while (v.length < +width) v = '0' + v;
          return v;
        })
        .replace(/\$Time\$/g, String(time))
        .replace(/\$\$/g, '$');
    }

    return {
      timescale: timescale,
      /* In timescale units. A player's timestampOffset is
         periodStart - presentationTimeOffset/timescale; ignoring it is what
         made the live multi-period case land at twice the epoch. */
      presentationTimeOffset: +attr(el, 'presentationTimeOffset', 0),
      duration: attr(el, 'duration', null) ? +attr(el, 'duration', 0) : null,
      startNumber: +attr(el, 'startNumber', 1),
      initTpl: attr(el, 'initialization', ''),
      mediaTpl: attr(el, 'media', ''),
      timeline: tl,
      subst: subst
    };
  }

  /* Expand a template into a bounded segment list. Capped, because an
     unbounded list is exactly the memory failure the design avoids. */
  /* `liveEdge` is where a dynamic $Number$ stream should BEGIN, as seconds of
   * media since the period start. Ignored for VOD and for SegmentTimeline,
   * which lists only what exists.
   *
   * Without it a live $Number$ stream starts at startNumber - segment zero,
   * the first segment the channel ever produced. livesim2 answers HTTP 410
   * Gone, which is correct of it, and the player reports a failed segment
   * and gives up on a stream that is working perfectly. Measured on
   * dash-live-scte35, 2026-12-15. SegmentTimeline streams never showed it
   * because their manifest only ever lists segments that still exist. */
  function expand(tmpl, periodDuration, cap, liveEdge) {
    var out = [], i, j, n = tmpl.startNumber, time, count;
    cap = cap || 400;

    if (tmpl.timeline.length) {
      for (i = 0; i < tmpl.timeline.length && out.length < cap; i++) {
        var e = tmpl.timeline[i];
        time = e.t;
        for (j = 0; j <= e.r && out.length < cap; j++) {
          out.push({ number: n, time: time, dur: e.d / tmpl.timescale });
          time += e.d; n++;
        }
      }
    } else if (tmpl.duration) {
      var segDur = tmpl.duration / tmpl.timescale;
      count = periodDuration ? Math.ceil(periodDuration / segDur) : cap;
      if (count > cap) count = cap;
      /* Start at the edge rather than at the beginning of time. The offset is
         in whole segments, because a $Number$ template can only address whole
         segments. */
      var skip = 0;
      if (liveEdge > 0 && segDur > 0) {
        skip = Math.floor(liveEdge / segDur);
        if (skip < 0) skip = 0;
      }
      for (i = 0; i < count; i++) {
        var k = skip + i;
        out.push({ number: n + k, time: k * tmpl.duration, dur: segDur });
      }
    }
    return out;
  }

  function parsePeriodEl(pEl, mpdBase, inheritedBase, index) {
    var pBase = resolve(inheritedBase, baseUrlIn(pEl) || '');
    var period = {
      id: attr(pEl, 'id', 'P' + index),
      start: dur(attr(pEl, 'start', null)),
      duration: dur(attr(pEl, 'duration', null)),
      video: null, audio: null,
      /* One entry per language. Carries a url and nothing else: the payload
         is already at absolute presentation time, so there is no offset to
         record. See contracts/subtitles. */
      text: [],
      adMarkers: []
    };

    var evs = kids(pEl, 'EventStream'), i;
    for (i = 0; i < evs.length; i++) {
      period.adMarkers.push({ where: 'EventStream', scheme: attr(evs[i], 'schemeIdUri', '?'), events: kids(evs[i], 'Event').length });
    }

    var sets = kids(pEl, 'AdaptationSet');
    for (i = 0; i < sets.length; i++) {
      var as = sets[i];
      var asBase = resolve(pBase, baseUrlIn(as) || '');
      var ct = (attr(as, 'contentType', '') || attr(as, 'mimeType', '')).toLowerCase();

      /* Text first and separately. A VTT AdaptationSet has no bandwidth, so
         the "lowest bitrate wins" loop below cannot rank it, and it needs no
         SegmentTemplate either: the whole cue list is one file. */
      if (ct.indexOf('text') >= 0 || ct.indexOf('vtt') >= 0) {
        var treps = kids(as, 'Representation'), ti, turl = null;
        for (ti = 0; ti < treps.length && !turl; ti++) {
          var tb = baseUrlIn(treps[ti]);
          if (tb) turl = /^(https?:|data:)/i.test(tb) ? tb : resolve(asBase, tb);
        }
        if (!turl) {
          var ab = baseUrlIn(as);
          if (ab) turl = /^(https?:|data:)/i.test(ab) ? ab : resolve(asBase, ab);
        }
        if (turl) {
          period.text.push({
            lang: attr(as, 'lang', attr(as, 'id', 'und')),
            mime: attr(as, 'mimeType', 'text/vtt'),
            url: turl
          });
        }
        continue;
      }
      var inband = kids(as, 'InbandEventStream');
      var k;
      for (k = 0; k < inband.length; k++) {
        period.adMarkers.push({ where: 'InbandEventStream', scheme: attr(inband[k], 'schemeIdUri', '?'), events: null });
      }

      var reps = kids(as, 'Representation'), best = null;
      var ladder = [];
      /* Usually declared once on the AdaptationSet. A Representation may
         restate it, and when it does the Representation wins. */
      var asProtection = protectionIn(as);
      for (k = 0; k < reps.length; k++) {
        var r = reps[k];
        var bw = +attr(r, 'bandwidth', 0);
        var codecs = attr(r, 'codecs', attr(as, 'codecs', ''));
        var mime = attr(r, 'mimeType', attr(as, 'mimeType', ''));
        var tmplEl = kids(r, 'SegmentTemplate')[0] || kids(as, 'SegmentTemplate')[0];
        var cand = {
          id: attr(r, 'id', 'R' + k),
          bandwidth: bw,
          codecs: codecs,
          mime: mime,
          width: +attr(r, 'width', 0) || null,
          height: +attr(r, 'height', 0) || null,
          base: resolve(asBase, baseUrlIn(r) || ''),
          tmpl: parseTemplate(tmplEl, attr(r, 'id', 'R' + k), bw)
        };
        if (!cand.tmpl) continue;
        cand.protection = protectionIn(r) || asProtection;
        ladder.push(cand);
        /* The lowest is still what a period STARTS on when nothing has been
           measured: fastest to fetch, and the only thing between a viewer and
           a picture. contracts/abr decides where to go from there. */
        if (!best || cand.bandwidth < best.bandwidth) best = cand;
      }
      if (!best) continue;
      /* THE WHOLE LADDER IS KEPT NOW. It used to be discarded the moment the
         cheapest rendition was found, which made this a probe rather than a
         player: there was nothing to switch to. contracts/abr. */
      best.ladder = ladder;

      var isVideo = ct.indexOf('video') >= 0 || (best.mime || '').indexOf('video') >= 0;
      var isAudio = ct.indexOf('audio') >= 0 || (best.mime || '').indexOf('audio') >= 0;
      if (isVideo && !period.video) period.video = best;
      else if (isAudio && !period.audio) period.audio = best;
    }
    return period;
  }

  /* Parse, then resolve any xlink remote periods. This is how DASH ad periods
     arrive, so the ad test depends on it. */
  function parseMpd(text, url, cb) {
    var xml;
    try { xml = new DOMParser().parseFromString(text, 'application/xml'); }
    catch (e) { cb('XML parse failed: ' + e.message); return; }

    var mpd = xml.documentElement;
    if (!mpd || (mpd.localName || mpd.nodeName) !== 'MPD') { cb('not an MPD'); return; }

    var mpdBase = resolve(baseOf(url), baseUrlIn(mpd) || '');
    var out = {
      live: attr(mpd, 'type', 'static') === 'dynamic',
      duration: dur(attr(mpd, 'mediaPresentationDuration', null)),
      minimumUpdatePeriod: dur(attr(mpd, 'minimumUpdatePeriod', null)),
      /* WHEN MEDIA TIME ZERO HAPPENED, as a wall clock. Everything about a
         live edge is derived from it: a segment covering media [t, t+d)
         cannot exist before availabilityStartTime + periodStart + t + d,
         and asking for it earlier returns a 404 that a client then has to
         tell apart from a real failure. Absent on VOD, where everything is
         available and the question does not arise.
         contracts/scheduler's availableIn. */
      availabilityStartTime: epoch(attr(mpd, 'availabilityStartTime', null)),
      /* How far back the window reaches. contracts/buffer uses it to stop
         keeping more behind the playhead than the server still has. */
      timeShiftBufferDepth: dur(attr(mpd, 'timeShiftBufferDepth', null)),
      suggestedPresentationDelay: dur(attr(mpd, 'suggestedPresentationDelay', null)),
      periods: [],
      notes: []
    };

    var pEls = kids(mpd, 'Period'), pending = 0, i, finished = false;
    var slots = new Array(pEls.length);

    function maybeDone() {
      if (finished || pending > 0) return;
      finished = true;
      var flat = [], k;
      for (k = 0; k < slots.length; k++) if (slots[k]) flat.push(slots[k]);
      /* fill in period starts where the manifest left them implicit */
      var t = 0;
      for (k = 0; k < flat.length; k++) {
        if (flat[k].start === null || flat[k].start === undefined) flat[k].start = t;
        t = flat[k].start + (flat[k].duration || 0);
      }
      out.periods = flat;
      cb(null, out);
    }

    for (i = 0; i < pEls.length; i++) {
      (function (pEl, idx) {
        var href = pEl.getAttribute('xlink:href') ||
                   pEl.getAttributeNS('http://www.w3.org/1999/xlink', 'href');
        if (!href) {
          slots[idx] = parsePeriodEl(pEl, mpdBase, mpdBase, idx);
          return;
        }
        /* An xlink period: the ad slot. Resolve it. */
        var abs = resolve(mpdBase, href);
        var mixed = (w.location.protocol === 'https:' && /^http:/i.test(abs));
        if (mixed) {
          out.notes.push('xlink period ' + idx + ' is http:// but the page is https:// — the browser will block it. ' +
                         'Serve the harness over http (./build.sh serve) to exercise the ad period.');
          slots[idx] = { id: 'xlink-blocked-' + idx, start: dur(attr(pEl, 'start', null)),
                         duration: dur(attr(pEl, 'duration', null)), video: null, audio: null,
                         adMarkers: [{ where: 'xlink', scheme: abs, events: null }], blocked: 'mixed-content' };
          return;
        }
        pending++;
        get(abs, '', function (err, body) {
          pending--;
          if (err) {
            out.notes.push('xlink period ' + idx + ' failed to resolve: ' + err);
            slots[idx] = { id: 'xlink-failed-' + idx, start: dur(attr(pEl, 'start', null)),
                           duration: dur(attr(pEl, 'duration', null)), video: null, audio: null,
                           adMarkers: [{ where: 'xlink', scheme: abs, events: null }], blocked: err };
          } else {
            try {
              var rx = new DOMParser().parseFromString(body, 'application/xml');
              var rp = rx.documentElement &&
                       ((rx.documentElement.localName || '') === 'Period'
                          ? rx.documentElement
                          : kids(rx.documentElement, 'Period')[0]);
              if (rp) {
                slots[idx] = parsePeriodEl(rp, mpdBase, baseOf(abs), idx);
                slots[idx].fromXlink = true;
                slots[idx].adMarkers.push({ where: 'xlink', scheme: abs, events: null });
              } else {
                out.notes.push('xlink period ' + idx + ' had no <Period>');
              }
            } catch (e) {
              out.notes.push('xlink period ' + idx + ' parse failed: ' + e.message);
            }
          }
          maybeDone();
        });
      })(pEls[i], i);
    }
    maybeDone();
  }

  /* ---- emsg scan: how in-band SCTE-35 actually arrives ---- */
  function scanEmsg(buf) {
    var dv, u8, pos = 0, found = [], size, type, i, s;
    try { u8 = new Uint8Array(buf); dv = new DataView(buf); } catch (e) { return found; }

    while (pos + 8 <= u8.length) {
      size = dv.getUint32(pos);
      type = String.fromCharCode(u8[pos + 4], u8[pos + 5], u8[pos + 6], u8[pos + 7]);
      if (size === 1) break;            /* 64-bit size: not worth handling here */
      if (size < 8) break;

      if (type === 'emsg') {
        /* read scheme_id_uri.
           v0: scheme_id_uri is the first field after version+flags.
           v1: it follows timescale(4) + presentation_time(8) +
               event_duration(4) + id(4) = 20 bytes.
           This was 16, which is the count with `id` forgotten, and it put
           the read 4 bytes early: every v1 scheme came back with four
           bytes of the id glued to the front of the string, e.g.
           "k\tnrurn:scte:scte35:2013:bin". */
        var ver = u8[pos + 8];
        var p = pos + 12 + (ver === 1 ? 20 : 0);
        s = '';
        for (i = p; i < pos + size && i < u8.length && u8[i] !== 0 && s.length < 120; i++) {
          s += String.fromCharCode(u8[i]);
        }
        found.push({ version: ver, scheme: s, bytes: size });
      }
      pos += size;
    }
    return found;
  }

  /* ---- box readers ----
   *
   * Where a period's media actually sits on its own timeline. The probe needs
   * this to place a period rather than trusting the manifest's arithmetic:
   * `tfdt.baseMediaDecodeTime` is what the bytes say, and the manifest is only
   * what the packager claims. When the two disagree the bytes win, which is
   * the whole reason the earlier version put live periods in the wrong place.
   *
   * Only two boxes, read by path, no general parser. */
  function findBox(u8, start, end, type) {
    var pos = start;
    while (pos + 8 <= end) {
      var size = (u8[pos] << 24 | u8[pos + 1] << 16 | u8[pos + 2] << 8 | u8[pos + 3]) >>> 0;
      var t = String.fromCharCode(u8[pos + 4], u8[pos + 5], u8[pos + 6], u8[pos + 7]);
      if (size < 8) return null;
      if (t === type) return { start: pos, end: Math.min(pos + size, end), body: pos + 8 };
      pos += size;
    }
    return null;
  }

  function findPath(buf, path) {
    var u8;
    try { u8 = new Uint8Array(buf); } catch (e) { return null; }
    var start = 0, end = u8.length, i, box = null;
    for (i = 0; i < path.length; i++) {
      box = findBox(u8, start, end, path[i]);
      if (!box) return null;
      start = box.body; end = box.end;
    }
    return { u8: u8, box: box };
  }

  function u32(u8, o) {
    return (u8[o] << 24 | u8[o + 1] << 16 | u8[o + 2] << 8 | u8[o + 3]) >>> 0;
  }

  /* The track's own timescale, from the init segment. tfdt is expressed in
     this, not in the SegmentTemplate's timescale, and assuming they match is
     a bug waiting for the one stream where they do not. */
  function mdhdTimescale(initBuf) {
    var found = findPath(initBuf, ['moov', 'trak', 'mdia', 'mdhd']);
    if (!found) return null;
    var u8 = found.u8, body = found.box.body;
    var version = u8[body];
    /* body: version(1) flags(3), then v0 creation(4) modified(4) timescale(4)
       or v1 creation(8) modified(8) timescale(4). */
    return u32(u8, body + 4 + (version === 1 ? 16 : 8));
  }

  /* Decode time of the first sample in a media segment, in track timescale. */
  function tfdtBaseTime(segBuf) {
    var found = findPath(segBuf, ['moof', 'traf', 'tfdt']);
    if (!found) return null;
    var u8 = found.u8, body = found.box.body;
    var version = u8[body];
    if (version === 1) {
      return u32(u8, body + 4) * 4294967296 + u32(u8, body + 8);
    }
    return u32(u8, body + 4);
  }

  /* ---- gap jumping ----
   *
   * A stitched stream does not hand you one continuous buffer. Measured on
   * this OTNet stitch: the preroll's media ends at 78.999999 while the next
   * period starts at 79.104000, because the period's declared duration
   * overshoots the media inside it by 104ms. The element stops dead in that
   * hole -- readyState drops to 1, currentTime stays put, and nothing starts
   * it again. Seen on the television as a freeze at the end of the preroll.
   *
   * Every mature player does this; Shaka calls it smallGapLimit and jumps
   * anything under half a second. It is the reason the same stream plays
   * there and froze here, and it is why the architecture proposal makes gap
   * detection and jumping a BufferController responsibility rather than an
   * optional extra.
   *
   * SINCE SEQUENCE MODE this is a fallback, not the main path. Appending with
   * SourceBuffer.mode = 'sequence' means a period boundary has no hole in the
   * first place, and on both televisions here the jump count is now zero.
   * This still earns its place: an engine that refuses `mode` falls back to
   * segments mode, a seek can land in a hole, and the start-up alignment
   * below is a genuinely different problem.
   *
   * Only forward, only over holes small enough to be a packaging artefact,
   * and every jump is logged and counted. A big hole is a real failure and
   * must stay visible rather than being papered over. */
  /* Reports a picture that has stopped while the clock has not.
   *
   * Counts PRESENTED frames, via requestVideoFrameCallback, which fires once
   * per frame actually put on the screen.
   *
   * Decoded frames are the wrong quantity and cost two wrong diagnoses here.
   * getVideoPlaybackQuality().totalVideoFrames counts frames DECODED, and a
   * decoder legitimately runs ahead of the clock: on an LG it reached 2370
   * frames - 79.0s at 30fps, the whole preroll - while currentTime read
   * 74.2, so the counter stopped rising for five seconds of perfectly good
   * playback and this watcher called it a freeze. Tizen 3.0 is worse: the
   * counter is present and returns 0 forever, so everything looks frozen.
   *
   * rVFC is Chrome 83 and later, so this measures nothing on a 2017 Samsung
   * (Chrome 47) or a 2016 LG (Chrome 53). That is the honest position: on
   * those engines a frozen picture is not observable from JavaScript, and
   * saying so beats reporting a number that means something else. */
  function freezeWatch(video, stat, log) {
    if (!video.requestVideoFrameCallback) {
      log('no requestVideoFrameCallback on this engine; a frozen picture ' +
          'cannot be measured here, only a frozen clock');
      return function () {};
    }

    var presented = 0, stopped = false;
    (function pump() {
      if (stopped) return;
      video.requestVideoFrameCallback(function () { presented++; pump(); });
    })();

    var lastPresented = -1, lastTime = -1, frozenSince = 0, reported = false;
    var timer = setInterval(function () {
      var t = video.currentTime;
      var clockMoved = Math.abs(t - lastTime) > 0.02;
      var framesMoved = presented !== lastPresented;
      lastTime = t;

      if (video.paused || framesMoved || !clockMoved) {
        if (reported && framesMoved) {
          log('picture resumed after ' + (new Date().getTime() - frozenSince) +
              'ms still, at ' + t.toFixed(3));
        }
        lastPresented = presented;
        frozenSince = 0; reported = false;
        return;
      }

      if (!frozenSince) { frozenSince = new Date().getTime(); return; }
      var ms = new Date().getTime() - frozenSince;
      if (ms > (stat.worstPictureFreezeMs || 0)) stat.worstPictureFreezeMs = ms;
      if (!reported && ms >= 1000) {
        reported = true;
        log('PICTURE FROZEN at ' + t.toFixed(3) + ': no frame presented for ' +
            ms + 'ms while the clock ran, readyState=' + video.readyState +
            ', buffered ahead ' + aheadOf(video, t).toFixed(2) + 's');
      }
    }, 250);

    return function () { stopped = true; clearInterval(timer); };
  }

  /* Playable seconds from `t`, holes of up to 0.5s treated as continuous -
     the same limit the gap jumper uses, so the two agree about what counts
     as buffered. */
  function aheadOf(video, t) {
    var b, i, end = t;
    try { b = video.buffered; } catch (e) { return 0; }
    for (i = 0; i < b.length; i++) {
      if (b.start(i) > end + 0.5) break;
      if (b.end(i) > end) end = b.end(i);
    }
    return end > t ? end - t : 0;
  }

  /* WHAT THE DECODER IS ACTUALLY MANAGING, which is the one signal a
   * throughput estimate cannot contain. Segments can arrive on time and the
   * frames be lost afterwards, and then the bottleneck is this set rather
   * than the line - the distinction contracts/abr's decoder rule turns on.
   *
   * NULL when the device will not say, which is a real answer and not zero.
   * Measured 2026-11-28: Tizen 3.0 returns 0 from totalVideoFrames for ever,
   * so a count of zero means "this set does not report" far more often than
   * it means "nothing decoded", and treating it as a measurement would hand
   * contracts/abr a ratio of 0/0 on exactly the televisions it was written
   * for. contracts/device-profile discards an observation built from too few
   * frames for the same reason.
   *
   * totalVideoFrames counts frames DECODED, and a decoder legitimately runs
   * ahead of the clock - on the LG it reached 2370 while the playhead read
   * 74.2. That makes it the wrong number for "how much has been shown" and
   * the right one for "what fraction of what was decoded got dropped", which
   * is all this is used for. */
  function playbackQuality(video) {
    var q;
    try {
      if (video.getVideoPlaybackQuality) {
        q = video.getVideoPlaybackQuality();
        if (q && q.totalVideoFrames > 0) {
          return { dropped: q.droppedVideoFrames || 0, total: q.totalVideoFrames };
        }
      }
    } catch (e) {}
    /* The prefixed pair predates the spec method and is all some 2016-2018
       sets have. webkitDecodedFrameCount counts the frames that made it, so
       the total is the two added together rather than the one. */
    var d = video.webkitDroppedFrameCount, t = video.webkitDecodedFrameCount;
    if (typeof d === 'number' && typeof t === 'number' && t + d > 0) {
      return { dropped: d, total: t + d };
    }
    return null;
  }

  function gapJumper(video, stat, log, onStall) {
    var LIMIT = 0.5;
    var lastTarget = -1, lastAt = 0, lastT = -1, stalledTicks = 0;
    /* Timed, because "it freezes after the preroll" and "it took a while"
       are the same report at different durations, and only one of them is a
       gap-jump problem. frozenSince is when the playhead stopped; resumeFrom
       is set at the jump so the recovery can be timed separately from the
       detection. A 2017 set re-initialising its decoder across a period
       boundary is not the jumper being slow. */
    var frozenSince = 0, resumeFrom = 0, resumeAt = 0;
    var timer = setInterval(function () {
      if (video.paused) { lastT = video.currentTime; stalledTicks = 0; frozenSince = 0; return; }

      /* Recovery timing: how long after the jump the playhead actually moved. */
      if (resumeFrom && Math.abs(video.currentTime - resumeFrom) > 0.02) {
        log('resumed ' + (new Date().getTime() - resumeAt) + 'ms after the jump, at ' +
            video.currentTime.toFixed(3));
        resumeFrom = 0;
      }

      /* Stall detection by progress, not by readyState.
       *
       * Two earlier versions of this guard both failed on the same hole:
       *   - skipping while `seeking` -- a seek into the hole never completes,
       *     so `seeking` stays true forever and the rescue never ran;
       *   - skipping while `readyState > 2` -- the element reports
       *     HAVE_ENOUGH_DATA at 78.830 because there *is* data at 79.104,
       *     just not reachable. currentTime froze while readyState stayed 4.
       *
       * The only reliable signal is that the playhead has stopped moving
       * while nothing is paused. Measured frozen at 78.830 with readyState 4
       * and the decoded frame count static at 2370. */
      var now0 = video.currentTime;
      if (Math.abs(now0 - lastT) > 0.02) {
        lastT = now0; stalledTicks = 0; frozenSince = 0; return;
      }
      stalledTicks++;
      if (!frozenSince) frozenSince = new Date().getTime();
      if (stalledTicks < 3) return;

      var b, i, next = null, t = video.currentTime;
      try { b = video.buffered; } catch (e) { return; }

      /* Start-up alignment, which is not a gap and is not bounded by LIMIT.
       *
       * Measured on the clear multi-period stream, 2017 Samsung:
       *
       *   stalled at 0.000 with a 1.875s hole to 1.916
       *   ranges 0.000-0.041 | 1.916-27.477
       *
       * The first segment yields a single 41ms frame at zero and the stream
       * proper begins at 1.916. LIMIT exists to stop a player papering over
       * a real discontinuity mid-programme, and refusing this one left the
       * set on a black screen forever - the stream never played at all.
       *
       * Before anything has played there is no content to skip, so the right
       * move is to go to where the media actually is. Deliberately narrow:
       * once per stream, only forward, only while still at the very start,
       * and only to a range big enough to be the real thing rather than
       * another stray frame. Afterwards LIMIT governs everything again. */
      if (!stat.startAligned && t < 1.0) {
        var sj, target0 = null;
        for (sj = 0; sj < b.length; sj++) {
          if (b.start(sj) > t && b.end(sj) - b.start(sj) > 1.0) {
            target0 = b.start(sj); break;
          }
        }
        if (target0 !== null) {
          stat.startAligned = true;
          stat.startSkipped = +(target0 - t).toFixed(3);
          log('the stream starts at ' + target0.toFixed(3) + ', not ' + t.toFixed(3) +
              '; seeking there (' + Math.round((target0 - t) * 1000) +
              'ms of nothing at the head, which LIMIT would refuse)');
          try { video.currentTime = target0 + 0.001; } catch (e) {}
          return;
        }
      }

      /* The hole is measured from the end of the range the playhead sits in,
         not from the playhead itself. Measuring from currentTime makes the
         hole look as big as however early the element gave up: stalled at
         78.600 inside a range ending 79.000, the real 104ms hole measured
         0.504s and was wrongly refused as too big to jump. */
      var cur = t;
      for (i = 0; i < b.length; i++) {
        if (t >= b.start(i) && t <= b.end(i)) { cur = b.end(i); break; }
      }
      for (i = 0; i < b.length; i++) {
        if (b.start(i) > t) { next = b.start(i); break; }
      }
      if (next === null) return;

      /* Only rescue a stall that is actually at the edge of the data. With
         a second of playable media still ahead, a frozen playhead is some
         other problem and jumping would skip content -- at startup the
         playhead sits at 0 inside the first range, and an unguarded jump
         there would leap straight over the preroll. */
      if (cur - t > 1.0) return;

      var gap = next - cur;
      if (next <= t) return;
      if (gap < 0) gap = 0;
      if (gap > LIMIT) {
        if (!stat.bigGapReported) {
          stat.bigGapReported = true;
          /* The ranges, not just the hole. "A 1.875s hole at 0.000" could be
             a stream that starts late or a first segment that landed in the
             wrong place, and those have different causes; printing the
             ranges is what tells them apart. */
          var rr = [], rj;
          for (rj = 0; rj < b.length; rj++) {
            rr.push(b.start(rj).toFixed(3) + '-' + b.end(rj).toFixed(3));
          }
          log('stalled at ' + t.toFixed(3) + ' with a ' + gap.toFixed(3) +
              's hole to ' + next.toFixed(3) + ' -- too big to jump, leaving it visible' +
              ' (ranges ' + rr.join(' | ') + ')');
          /* A HOLE TOO BIG TO JUMP IS A STALL THE VIEWER SEES, and it is the
             evidence that throughput alone was not enough on this hardware.
             Recorded against the device, where contracts/abr reads it as a
             reason to prefer the policy that weighs buffer occupancy. */
          if (onStall) onStall();
        }
        return;
      }

      /* Loop protection: if the same target did not take, do not sit here
         re-issuing it forever. Two attempts, then leave it visible. */
      var target = next + 0.001;
      var now = new Date().getTime();
      if (Math.abs(target - lastTarget) < 0.002 && now - lastAt < 3000) return;
      lastTarget = target; lastAt = now;

      stat.gapJumps = (stat.gapJumps || 0) + 1;
      var frozenMs = frozenSince ? now - frozenSince : 0;
      if (frozenMs > (stat.worstFreezeMs || 0)) stat.worstFreezeMs = frozenMs;
      log('gap jump ' + stat.gapJumps + ': ' + t.toFixed(3) + ' -> ' + target.toFixed(3) +
          ' (' + Math.round(gap * 1000) + 'ms hole at a period boundary, frozen ' +
          frozenMs + 'ms before the jump)');
      resumeFrom = t; resumeAt = now;
      try { video.currentTime = target; } catch (e) {}
    }, 250);
    return function () { clearInterval(timer); };
  }

  /* ---- sequential playback ---- */

  function play(opts) {
    var url = opts.url, video = opts.video, log = opts.onLog || function () {};
    var onStat = opts.onStat || function () {};
    /* Decision 2: cancellation is structural, and there is now exactly ONE
       mechanism for it.
       
       The session owns every async continuation this file starts, so a
       superseded load cannot keep appending into buffers the next one is
       tearing down - the race that rapid channel switching is, on purpose,
       repeatedly. A `cancelled` boolean used to sit beside it, checked by
       hand at seventeen call sites. The two were ended together and could
       not disagree, which is exactly why it was worth removing rather than
       leaving: a second mechanism that never disagrees is a second mechanism
       somebody will eventually forget to set. */
    var session = new w.KissScheduler.Session();

    /* What this set has already taught us, and where new lessons go.
     *
     * The player does not read or write storage - localStorage here, a
     * registry section on Roku, UserDefaults on Apple - so the host holds the
     * profile and hands it back. contracts/player-api permits that: where a
     * device keeps files is the one thing a player genuinely cannot derive.
     * contracts/device-profile is what it means. */
    /* Measured throughput, folded one completed segment at a time.
       contracts/abr. Lives for the load, like everything else here. */
    var estimate = w.KissAbr.emptyEstimate();

    /* Fetch with the retry policy applied. contracts/resilience decides
       whether a failure is worth asking about again, how long to wait, and
       the caller adds the jitter - a pure function cannot produce a random
       number, and three million clients backing off by exactly the same
       250ms is a retry storm rather than a retry policy.
       
       `rctx` carries what changes the answer: what is being fetched, whether
       the stream is live, how long its segments are. */
    function fetchRetry(url, type, rctx, cb) {
      var attempt = 0;
      function go() {
        attempt++;
        get(url, type, function (err, data) {
          if (!session.alive) return;
          if (!err) { cb(null, data, attempt); return; }
          /* Everything that changes the answer comes in through rctx:
             this function is defined before the manifest is parsed, so it
             cannot close over whether the stream is live. */
          var ctx = {
            what: rctx.what, attempt: attempt, live: !!rctx.live,
            atLiveEdge: !!rctx.atLiveEdge, segmentSeconds: rctx.segmentSeconds || 0
          };
          var p = w.KissRetry.plan(err, ctx);
          if (!p.retry) { cb(err, null, attempt, p); return; }
          var wait = p.delayMs + Math.random() * (p.jitterMs || 0);
          log('retry: ' + rctx.what + ' attempt ' + attempt + ' failed (' +
              p.reason + '); again in ' + Math.round(wait) + 'ms');
          emitTel({ type: 'fetch.retry', what: rctx.what, attempt: attempt,
                    kind: p.kind, waitMs: Math.round(wait) });
          session.setTimeout(go, wait);
        }, w.KissRetry.timeoutMs({ what: rctx.what, live: !!rctx.live,
                                   segmentSeconds: rctx.segmentSeconds || 0 }));
      }
      go();
    }

    /* Structured telemetry, for counting what a failure cost rather than
       reading that one happened. Never carries a url's query string. */
    function emitTel(ev) {
      if (!opts.onTelemetry) return;
      try { opts.onTelemetry(ev); } catch (e) {}
    }
    var profile = opts.profile || null;
    var platform = opts.platform || {};
    function observe(o) {
      profile = w.KissProfile.learn(profile, o, platform);
      if (opts.onProfile) { try { opts.onProfile(profile); } catch (e) {} }
    }

    /* WHICH ABR POLICY THIS SET GETS, and what the decoder has done since the
     * last time the rendition changed.
     *
     * The strategy is not fixed for the load. It is re-derived at every
     * decision from what the profile knows NOW, so a set that proves a memory
     * cliff halfway through a programme is given the more cautious policy for
     * the rest of it rather than at the start of the next one. Logged when it
     * changes, because a player quietly swapping algorithms is the least
     * debuggable thing it could do. contracts/abr's pick().
     *
     * The dropped-frame ratio is measured SINCE THE LAST SWITCH, not across
     * the session. A set that dropped frames four minutes ago on a rendition
     * it is no longer playing is not dropping them now, and a session-wide
     * ratio both decays away from a problem that is current and remembers one
     * that is over. Resetting the baseline at every switch is what makes the
     * number mean "at this rendition". */
    var abrStrategy = null;
    var abrSwitchedAt = 0;
    var decodeBase = null;

    /* WHAT THE LINE SUSTAINED, folded once at the end of a session so the
     * next one does not start blind. contracts/device-profile keeps the last
     * few and hands back the lowest, because a startup rendition chosen
     * optimistically costs a stall in the first seconds of a programme and
     * one chosen pessimistically costs an upshift nobody sees.
     *
     * The SLOW horizon, not the planning figure: this is a claim about the
     * whole session rather than about the last few segments, and the fast
     * estimate at the moment playback happens to stop is whatever the final
     * segment did. Guarded on having enough samples for it to be a claim at
     * all - a two-segment probe has measured nothing worth remembering. */
    function learnThroughput() {
      var hz = w.KissAbr.horizons(estimate);
      if (hz.samples >= 4 && hz.slow > 0) observe({ kind: 'throughput', bps: hz.slow });
    }

    function decodeSince() {
      var q = playbackQuality(video);
      if (!q) return null;
      if (!decodeBase) { decodeBase = q; return null; }
      var dropped = q.dropped - decodeBase.dropped;
      var total = q.total - decodeBase.total;
      /* A counter that went backwards is a counter that was reset - a seek, a
         source change, a set that recycles its decoder at a period boundary.
         Re-baseline rather than report a negative ratio. */
      if (dropped < 0 || total <= 0) { decodeBase = q; return null; }
      return { dropped: dropped, total: total, ratio: dropped / total };
    }

    var stat = {
      url: url.split('?')[0], periods: 0, periodIndex: 0, segments: 0, bytes: 0,
      emsg: [], adMarkers: [], firstFrameMs: null, errors: [], notes: []
    };
    var t0 = Date.now();

    function fail(msg) {
      if (!session.alive) return;
      stat.errors.push(msg);
      log('FAIL ' + msg);
      onStat(stat);
    }

    fetchRetry(url, '', { what: 'manifest' }, function (err, text, attempts) {
      if (!session.alive) return;
      if (err) { fail('manifest: ' + err + ' (after ' + attempts + ' attempt(s))'); return; }
      log('manifest ' + text.length + ' bytes');

      parseMpd(text, url, function (pe, mpd) {
        if (!session.alive) return;
        if (pe) { fail(pe); return; }

        stat.periods = mpd.periods.length;
        stat.notes = mpd.notes.slice(0);
        var i, j;
        for (i = 0; i < mpd.periods.length; i++) {
          for (j = 0; j < mpd.periods[i].adMarkers.length; j++) {
            stat.adMarkers.push({ period: mpd.periods[i].id, marker: mpd.periods[i].adMarkers[j] });
          }
        }
        log(mpd.periods.length + ' period(s), ' + (mpd.live ? 'live' : 'VOD') +
            ', ' + stat.adMarkers.length + ' ad marker(s) in the manifest');
        for (i = 0; i < stat.notes.length; i++) log('NOTE ' + stat.notes[i]);
        onStat(stat);

        var playable = [];
        for (i = 0; i < mpd.periods.length; i++) if (mpd.periods[i].video) playable.push(mpd.periods[i]);
        if (!playable.length) { fail('no period with a parsable video SegmentTemplate'); return; }

        startMse(mpd, playable);
      });
    });

    /* The protection description of the first period that has one. A single
       programme does not change key system mid-stream; a key ROTATION is a
       different thing and arrives as its own encrypted event. */
    function firstProtection(periods) {
      var i;
      for (i = 0; i < periods.length; i++) {
        if (periods[i].video && periods[i].video.protection) return periods[i].video.protection;
      }
      return null;
    }

    function startMse(mpd, periods) {
      /* Either constructor will do; the accessor below picks one. An
         iPhone has only ManagedMediaSource, and this guard used to turn
         that into "no MediaSource on this device" before anything looked. */
      if (typeof w.MediaSource !== 'function' &&
          typeof w.ManagedMediaSource !== 'function') {
        fail('no MediaSource and no ManagedMediaSource on this device'); return;
      }

      /* One place that builds a SourceBuffer mime string. The buffers were
         created from one expression and nothing compared later periods
         against it; two expressions would have disagreed eventually. */
      function mimeOf(rep, fallback) {
        if (!rep) return null;
        return (rep.mime || fallback) + '; codecs="' + rep.codecs + '"';
      }

      /* MediaSource, or ManagedMediaSource where that is the only one.
       *
       * An iPhone has no `MediaSource` at all. Apple added
       * `ManagedMediaSource` in iOS 17 and it is the only MSE there, so a
       * loader that names `MediaSource` directly does not run on a phone -
       * it throws on the first line that touches it. Measured in the iOS 27
       * simulator, 2026-11-28: mse false, managedMediaSource true.
       *
       * The interface is the same for everything this loader does. What
       * differs is that a ManagedMediaSource wants the element opted out of
       * remote playback, and it tells the page when to fetch through
       * startstreaming/endstreaming - which this loader does not yet honour,
       * so on a phone it fetches more eagerly than Apple would like. That is
       * a real limitation and it is written down rather than hidden. */
      var MSC = (typeof w.MediaSource === 'function') ? w.MediaSource
              : ((typeof w.ManagedMediaSource === 'function') ? w.ManagedMediaSource : null);
      if (!MSC) { fail('no MediaSource and no ManagedMediaSource on this engine'); return; }
      var managed = (MSC === w.ManagedMediaSource);

      var v0 = periods[0].video;
      var vMime = mimeOf(v0, 'video/mp4');
      var supported = true;
      try { supported = MSC.isTypeSupported(vMime); } catch (e) {}
      if (!supported) { fail('device does not support ' + vMime); return; }

      /* DRM, when the caller supplied a licence url.
       *
       * Keys go on before the object URL, because `setMediaKeys` has to win
       * the race against the first `encrypted` event, and on these engines
       * the ordering is not something to find out the hard way. Everything
       * after this point is identical for clear and encrypted streams. */
      function withKeys(next) {
        /* `systems` is a list of candidates and `licenceUrlFor` builds the
           URL for whichever one the device can actually use - a device can
           grant access to a key system and then refuse to create a CDM for
           it, so the choice is not knowable up front. See drm-min.js. */
        var hasDrm = opts.drm && (opts.drm.licenceUrl || opts.drm.licenceUrlFor);
        if (!hasDrm) { next(); return; }
        if (!w.KissDrm) { fail('stream is encrypted but drm-min.js is not loaded'); return; }
        w.KissDrm.attach({
          video: video,
          licenceUrl: opts.drm.licenceUrl,
          licenceUrlFor: opts.drm.licenceUrlFor,
          system: opts.drm.system,
          systems: opts.drm.systems,
          videoMime: vMime,
          onLog: log,
          /* Licence retries, session creation and key statuses are the
             events a harness counts across an advert break; they were being
             emitted and dropped on the floor here. contracts/resilience,
             contracts/drm-continuity. */
          onTelemetry: opts.onTelemetry
        }, function (err, chosen) {
          if (err) { fail(err); return; }
          if (chosen && chosen.system) stat.keySystem = chosen.system;

          /* PRIME FROM THE MANIFEST, when it said anything.
           *
           * A stream that declares protection only in its MPD never produces
           * an `encrypted` event, so without this the licence exchange never
           * starts and the stream never plays - with MediaKeys attached and
           * nothing to say why. Measured on Axinom's vectors 2026-12-16.
           *
           * It also starts the exchange EARLIER on streams that would have
           * produced the event anyway: at manifest parse rather than after
           * the first init segment appends. If the event does fire later
           * naming the same keys, contracts/drm-continuity answers "all keys
           * already held" and nothing is asked twice. */
          var prot = firstProtection(periods);
          if (chosen && chosen.prime && prot) {
            if (prot.scheme) log('DRM manifest declares ' + prot.scheme);
            var data = chosen.system && prot.pssh[chosen.system];
            if (data) {
              log('DRM priming from the manifest (' + data.length + ' byte pssh for ' +
                  chosen.system + ')');
              chosen.prime(data, 'cenc');
            } else if (keysOf(prot.pssh).length) {
              log('DRM manifest carries pssh for ' + keysOf(prot.pssh).join(', ') +
                  ' but not for ' + chosen.system + '; waiting for the segments');
            }
          }
          next();
        });
      }

      withKeys(function () {
      var textTracks = w.KissText
        ? new w.KissText.Tracks(video, log, function (list) {
            stat.textTracks = list;
            onStat(stat);
          })
        : null;
      var mode = opts.timeline === 'real' ? 'real' : 'compact';

      /* Total presentation length, from the periods themselves. Needed by
         anything drawing a seek bar, and it is also what makes `duration`
         finite rather than Infinity on an MSE stream. */
      var timelineEnd = 0;
      for (var pq = 0; pq < periods.length; pq++) {
        var pe = (periods[pq].start || 0) + (periods[pq].duration || 0);
        if (pe > timelineEnd) timelineEnd = pe;
      }
      /* A single-period VOD carries its length on the MPD rather than on the
         Period, so summing periods gives zero and anything drawing a timeline
         gets nothing to scale against. Observed on dash-vod-clear: playing
         fine, seek bar empty. */
      if (!timelineEnd && mpd.duration) timelineEnd = mpd.duration;
      stat.timelineDuration = timelineEnd || null;

      var ms = new MSC();
      if (managed) {
        /* ManagedMediaSource refuses to open on an element that can hand
           playback to an AirPlay target, so this is required and not a
           preference. */
        try { video.disableRemotePlayback = true; } catch (e) {}
        log('ManagedMediaSource: this engine has no plain MediaSource');
        stat.managedMediaSource = true;
      }
      var objUrl = URL.createObjectURL(ms);
      video.src = objUrl;

      /* Start playback from a media event, not from a check after each
         append.

         The old version tested video.readyState after appending each
         segment, so if the element had not caught up by the time the last
         segment landed, play() was never called at all and the probe sat
         on a black rectangle with a full buffer. Observed on a Chromium 53
         LG: every segment appended, no "first frame" line, no picture. */
      var started = false;
      function onPlayable() {
        if (started || !session.alive) return;
        started = true;
        stat.firstFrameMs = Date.now() - t0;
        observe({ kind: 'firstFrame', ms: stat.firstFrameMs });
        log('first frame ready at ' + stat.firstFrameMs + 'ms, readyState=' + video.readyState);
        onStat(stat);
        /* autoplay:false loads and stops on the first frame.
         *
         * Required for CLIENT-SIDE ads and only for them. The ad SDK decides
         * when content starts - after a preroll, or at once when the tag has
         * none - and it tracks cue points against the content playhead it
         * was given. Starting content here means the preroll plays over a
         * programme already running and the playhead races past the first
         * midroll: measured on an Apple TV, content resumed at 10s and the
         * 15s cue point never fired. contracts/client-side-ads. */
        if (opts.autoplay === false) {
          log('loaded and held on the first frame; the ad SDK starts content');
          return;
        }
        try {
          var p = video.play();
          // play() returns undefined before Chrome 50 (Tizen 3.0 is 47), so
          // only chain when there is something to chain.
          if (p && p['catch']) {
            p['catch'](function (err) {
              var name = (err && err.name) ? err.name : String(err);
              log('play() rejected: ' + name);
              /* A browser refusing autoplay is not a failure, and the
                 difference matters to whoever is looking at the screen: the
                 stream is loaded, decoded and sitting on its first frame,
                 waiting for a gesture. Said out loud, because otherwise a
                 demo that is working perfectly looks like a demo that is
                 stuck. Measured on Chrome 158 and in the iOS 27 simulator,
                 where NotAllowedError is exactly what a correct browser
                 does and a television never does. */
              stat.autoplayBlocked = (name === 'NotAllowedError');
              onStat(stat);
            });
          }
        } catch (e) {
          log('play() threw: ' + (e && e.name ? e.name : e));
        }
      }
      video.addEventListener('loadeddata', onPlayable, false);
      video.addEventListener('canplay', onPlayable, false);

      var stopGapWatch = gapJumper(video, stat, log, function () {
        observe({ kind: 'stall' });
      });
      var stopFreezeWatch = freezeWatch(video, stat, log);

      if (opts.onText && textTracks) opts.onText(textTracks);

      opts.onDispose && opts.onDispose(function () {
        session.end();
        try { stopGapWatch(); } catch (e) {}
        try { stopFreezeWatch(); } catch (e) {}
        try { if (ms.readyState === 'open') ms.endOfStream(); } catch (e) {}
        try { video.removeAttribute('src'); video.load(); } catch (e) {}
        try { URL.revokeObjectURL(objUrl); } catch (e) {}
      });

      ms.addEventListener('sourceopen', function () {
        if (!session.alive) return;
        /* Video and, when the stream has one and the device will take it,
           audio. The probe was video-only for a long time, which is fine for
           "did the bytes append" and useless for "does this look right to a
           person" -- a demo with no sound is not a demo. Audio is optional
           rather than required: a video-only probe result is still a result,
           and refusing to play at all because one AdaptationSet is awkward
           would lose the measurement. */
        var tracks = [], sb;
        try { sb = ms.addSourceBuffer(vMime); }
        catch (e) { fail('addSourceBuffer(' + vMime + '): ' + e.message); return; }
        tracks.push({ kind: 'video', sb: sb, mime: vMime, timescale: null });
        log('SourceBuffer ' + vMime);

        var a0 = periods[0].audio;
        if (a0) {
          var aMime = mimeOf(a0, 'audio/mp4');
          var aOk = true;
          try { aOk = MSC.isTypeSupported(aMime); } catch (e) { aOk = false; }
          if (aOk) {
            try {
              tracks.push({ kind: 'audio', sb: ms.addSourceBuffer(aMime), mime: aMime, timescale: null });
              log('SourceBuffer ' + aMime);
            } catch (e) {
              log('WARN audio addSourceBuffer(' + aMime + ') failed: ' + e.message + ' -- continuing video only');
            }
          } else {
            log('WARN device rejects ' + aMime + ' -- continuing video only');
          }
        } else {
          log('no audio AdaptationSet in this stream');
        }
        /* SEQUENCE MODE, which is what makes a period boundary continuous.
         *
         * In the default 'segments' mode a SourceBuffer honours the
         * timestamps inside each segment, so a period whose media is shorter
         * than its declared duration leaves a real hole - 104ms at every ad
         * boundary on the OTNet stitch - and the element stops dead in it.
         * Gap jumping is then a workaround for a hole we created by asking
         * for it.
         *
         * In 'sequence' mode the buffer lays each append immediately after
         * the last, so consecutive periods become one continuous timeline
         * and the hole never exists. OTNet's own TV app runs Shaka with
         * `sequenceMode: true` and its comment is blunt about why:
         * multi-period DASH "needs this or the boundary becomes a stall".
         *
         * The cost is honest and bounded: the presentation timeline is now
         * the sum of the media rather than the sum of the declared
         * durations, so it runs ~104ms short per ad break against the
         * manifest. Subtitle cues are absolute (see contracts/subtitles) and
         * therefore drift by that much - about 0.4s by the end of a
         * four-break programme. A visible 15s freeze is worse than 0.4s of
         * subtitle skew, and the real fix is on the server: see
         * ~/Desktop/otnet-ad-period-104ms.md.
         *
         * All buffers or none: video in sequence mode and audio in segments
         * mode would drift the two apart deliberately. */
        var seqMode = false;
        if (opts.sequenceMode !== false) {
          var sbOk = true, si0;
          for (si0 = 0; si0 < tracks.length; si0++) {
            try { tracks[si0].sb.mode = 'sequence'; }
            catch (e) { sbOk = false; log('WARN ' + tracks[si0].kind +
              " SourceBuffer.mode='sequence' threw: " + (e.name || e)); }
          }
          for (si0 = 0; si0 < tracks.length; si0++) {
            if (tracks[si0].sb.mode !== 'sequence') sbOk = false;
          }
          if (!sbOk) {
            for (si0 = 0; si0 < tracks.length; si0++) {
              try { tracks[si0].sb.mode = 'segments'; } catch (e) {}
            }
            log('sequence mode unavailable; falling back to segments mode and ' +
                'gap jumping across period boundaries');
          } else {
            seqMode = true;
            stat.sequenceMode = true;
            log('sequence mode: periods are laid end to end, so a boundary ' +
                'has no hole to jump');
          }
        }

        /* Measurements and eviction are driven off the video buffer: it is
           the larger of the two and the one that runs out first. */
        var vsb = tracks[0].sb;
        /* Only in real mode: in compact mode the appended timeline is
           deliberately shorter than the declared one, and claiming the
           declared duration would make the element wait for media that is
           never coming. */
        if (mode === 'real' && timelineEnd) {
          try { ms.duration = timelineEnd; } catch (e) { log('WARN ms.duration threw: ' + (e.name || e)); }
        }
        var pi = 0;

        /* Where the next period's media gets placed, in presentation seconds.
         *
         * The probe appends periods back to back instead of at their real
         * timeline positions, and that is the difference between a test that
         * exercises a period transition and one that only looks like it does.
         *
         * Appending at the true positions is what a player must do, but a
         * player also fetches the whole period. This fetches a handful of
         * segments per period, so the true timeline came out as islands --
         * 0-8s, then 250-270s, then 560-568s on the DASH-IF ad case. Playback
         * reached 8s, found a 242-second hole and stalled there forever. Every
         * period was appended and the device never decoded across a single
         * boundary, which is the one thing the ad test exists to prove.
         *
         * Compacted, the same fetch plays content -> ad -> content straight
         * through, so the transition is actually decoded and actually visible
         * on the television. The real offset is still computed and logged for
         * comparison. */
        var timelineBase = 0;
        var trackTimescale = null;

        /* Two placement modes, because the two things you want from this are
         * not the same thing.
         *
         *   'compact'  periods back to back, a few segments each. For streams
         *              whose periods are minutes long (the DASH-IF ad cases
         *              are 250s / 60s / 250s), sampling is the only option,
         *              and compacting is what makes the samples contiguous
         *              enough to decode across a boundary at all.
         *
         *   'real'     true timeline, whole periods, stop at a budget. For a
         *              stream already stitched into abutting periods -- an
         *              OTNet stitch is 79s + 76s + 79s + ... with no gaps --
         *              this plays exactly as the source intends: ads of their
         *              real length, in their real places. Compacting such a
         *              stream to a few seconds per period just flicks between
         *              ad and content.
         *
         * Compact stays the default: most of the catalogue needs it. */
        /* A sliding window, not a fixed budget.
         *
         * The first attempt appended a flat 170s and called endOfStream. It
         * played the preroll, all of the first content period and into the
         * midroll, then stopped dead at 171.104s with `ended` true -- which
         * on a television is indistinguishable from a failure, and is not
         * watching the stream, it is watching the first third of it.
         *
         * Fetching the whole 542s up front is not the answer either: at
         * ~1.1Mbps that is ~70MB in one SourceBuffer, and the capacity test
         * on this set stopped at its own ceiling rather than the device's, so
         * the real limit is unknown. Instead keep `ahead` seconds in front of
         * the playhead and drop what is `behind` it. Memory stays flat and the
         * stream plays to the end.
         *
         * Eviction is safe to rely on here because the Conformance panel
         * measured it on this device: remove() took buffered from 8s to 0s by
         * updateend, in 2ms. On a device where that failed this would need to
         * verify rather than trust -- which is the open question in
         * compatibility.md §5 and exactly why the probe asks it. */
        /* DERIVED, not passed in. These used to default to 0, which meant
           "no throttle and no eviction" - fine for a probe appending twelve
           segments, and the memory failure on a television for anything
           longer. contracts/buffer decides the depth from evidence the player
           already has: how long this stream's segments are, whether playback
           has started, whether it is live. contracts/player-api is the reason
           it is not an argument - an application cannot know the right value
           and should not be asked to guess one.
           
           Explicit options still win, because the probe sets them
           deliberately to reproduce a specific buffer state. */
        var segSeconds = 0;        /* filled in once a period's segments exist */
        /* Set when a failure says the network cannot carry this rendition.
           Spent mid-period now where the gates allow, and at the
           next period boundary. contracts/abr, contracts/resilience. */
        var abrPenalty = false;
        var streamBitrate = 0;     /* of the rendition actually being played */
        var isLive = !!mpd.live;

        function targets() {
          return w.KissBuffer.targets({
            started: playbackStarted(),
            segmentSeconds: segSeconds,
            live: isLive,
            /* The window the server still has. contracts/buffer uses it to
               stop keeping more behind the playhead than exists. */
            dvrSeconds: mpd.timeShiftBufferDepth || 0,
            /* An explicit option still wins, for the probe. Otherwise the
               cap comes from what this device has already done to us. */
            /* The learned ceiling is in BYTES, so it only becomes a number
               of seconds once this stream's bitrate is known - a cap measured
               against a 200kbps fixture is worth two seconds on a 6Mbps
               programme. contracts/device-profile. */
            deviceAheadCap: opts.deviceAheadCap ||
              w.KissProfile.facts(profile, platform,
                                  { bitrateBps: streamBitrate }).deviceAheadCap || 0
          });
        }
        function aheadTarget() {
          return typeof opts.aheadSeconds === 'number' ? opts.aheadSeconds : targets().ahead;
        }
        function behindTarget() {
          return typeof opts.behindSeconds === 'number' ? opts.behindSeconds : targets().behind;
        }
        var budget = opts.budgetSeconds || 0;

        function bufferedSeconds() {
          var t = 0, i;
          try {
            for (i = 0; i < vsb.buffered.length; i++) t += vsb.buffered.end(i) - vsb.buffered.start(i);
          } catch (e) {}
          return t;
        }

        /* End of the buffered run the playhead is sitting in, treating the
           period-boundary holes as part of the same run.
           
           Measuring only the one range the playhead is inside under-counts
           badly on a stitched stream: with the playhead at 39s and a hole at
           79.000, it reported 40s ahead while the buffer actually reached
           362s, so the throttle never engaged and memory grew anyway. Small
           holes are coalesced with the same 0.5s limit the gap jumper uses,
           so both agree on what counts as continuous. */
        function bufferedAhead() {
          var t = video.currentTime, i, end = null;
          try {
            for (i = 0; i < vsb.buffered.length; i++) {
              var st = vsb.buffered.start(i), en = vsb.buffered.end(i);
              if (end === null) {
                if (t >= st - 0.25 && t <= en) end = en;
              } else if (st - end <= 0.5) {
                end = en;
              } else {
                break;
              }
            }
          } catch (e) {}
          return end === null ? 0 : end - t;
        }

        /* Hold off fetching while there is already enough in front.
         *
         * Never while playback has not started. The throttle measures ahead
         * of `currentTime`, and before the first frame that is 0 forever, so
         * a throttle that applies then can wait on a drain that cannot
         * happen. It deadlocked exactly once, and only because audio was
         * queued behind it; the interleaving above is the real fix, but a
         * throttle that can wedge the loader should not be left armed before
         * there is a playhead to measure from. */
        function playbackStarted() {
          return video.currentTime > 0.05;
        }

        /* Seconds of media ahead of the playhead IN ONE TRACK.
         *
         * bufferedAhead() above reads the video buffer; the scheduler needs
         * the same number per stream, because "which is furthest from its
         * buffer target" is meaningless if every stream reports the same
         * figure. video.buffered would be worse than useless here: it is the
         * INTERSECTION across source buffers, so a starving audio track and a
         * healthy one are indistinguishable through it. */
        function trackAhead(track) {
          /* A MISSING SOURCE BUFFER IS A WIRING ERROR, NOT A BUFFER STATE,
             and it must not be swallowed. This was handed a ctx entry rather
             than its .track once: every access threw, the catch below turned
             each one into 0, and the scheduler went blind - both streams
             reported 0.00 forever, the tie-break decided every tick, and the
             loop fetched all of one track before starting the other. That is
             precisely the skew failure the scheduler exists to prevent, and
             it looked like perfectly healthy playback. The gates could not
             see it either: they check the decision, and the decision was
             correct for the numbers it was given. */
          if (!track || !track.sb) {
            throw new Error('trackAhead: no source buffer on ' +
                            (track && track.kind ? track.kind : 'track'));
          }
          var t = video.currentTime, i, end = null;
          /* This catch is for SourceBuffer.buffered throwing InvalidStateError
             once the buffer is detached, which is a real and ordinary race
             during teardown. Nothing else. */
          try {
            for (i = 0; i < track.sb.buffered.length; i++) {
              var st = track.sb.buffered.start(i), en = track.sb.buffered.end(i);
              if (end === null) {
                if (t >= st - 0.25 && t <= en) end = en;
              } else if (st - end <= 0.5) {
                end = en;
              } else {
                break;
              }
            }
            /* Before playback starts the playhead is not inside anything yet,
               so measure from the front of what exists. */
            if (end === null && track.sb.buffered.length) {
              end = track.sb.buffered.end(track.sb.buffered.length - 1);
              return Math.max(0, end - Math.max(t, track.sb.buffered.start(0)));
            }
          } catch (e) { return 0; }
          return end === null ? 0 : Math.max(0, end - t);
        }

        function room(next) {
          if (!session.alive) return;
          var ahead = aheadTarget();

          /* THE STARTUP BURST USED TO BE UNTHROTTLED, because this read
             `!playbackStarted() || ...` and let everything through until the
             first frame. On a desktop that quietly downloaded 84 seconds of
             media before playback began - measured 2026-12-14 with a learned
             cap of 15s, which is to say the cap was computed, correct, and
             ignored during the one window where a television is most likely
             to run out of memory.
             
             contracts/buffer already answers this: before playback starts the
             target is the floor, two segments, because every buffered second
             before the first frame is a second the viewer spends looking at
             nothing. Honouring it costs nothing and is the whole reason the
             startup target exists.
             
             If playback never starts - autoplay refused, a paused element -
             the buffer settles at the floor and stays there. That is correct
             rather than a deadlock: nobody wants four minutes buffered for a
             video that is not playing. A caller who needs otherwise sets
             aheadSeconds explicitly, which is what the probe does. */
          if (!ahead || bufferedAhead() <= ahead) { next(); return; }
          setTimeout(function () { room(next); }, 500);
        }

        /* Drop what playback has gone past, in chunks worth the call.
           Every track, not just video: evicting one buffer and letting the
           other grow defeats the point, and audio is the one nobody notices
           until the set runs out of memory. */
        function evictOne(track, next) {
          var target = video.currentTime - behindTarget(), start = null;
          try { if (track.sb.buffered.length) start = track.sb.buffered.start(0); } catch (e) {}
          if (start === null || target - start < 15) { next(); return; }

          var settled = false;
          function off() { try { track.sb.removeEventListener('updateend', onEnd); } catch (e) {} }
          function onEnd() { if (settled) return; settled = true; off(); next(); }
          track.sb.addEventListener('updateend', onEnd, false);
          try { track.sb.remove(start, target); }
          catch (e) {
            settled = true; off();
            log('WARN ' + track.kind + ' remove threw: ' + (e.name || e));
            next(); return;
          }
          setTimeout(function () { if (settled) return; settled = true; off(); next(); }, 5000);
        }

        function evict(next) {
          if (!session.alive) return;
          if (!behindTarget()) { next(); return; }
          var k = 0;
          (function step() {
            if (!session.alive) return;
            if (k >= tracks.length) { next(); return; }
            evictOne(tracks[k++], step);
          })();
        }

        if (mode === 'real') {
          log('timeline: real, whole periods at their true offsets' +
              (aheadTarget() ? ', keeping ' + aheadTarget() + 's ahead and dropping past ' +
                 behindTarget() + 's' : '') +
              (budget ? ', stopping after ' + budget + 's' : '') + '.');
        } else {
          log('timeline: compacted back-to-back so playback crosses each ' +
              'boundary. Real offsets are logged but not used.');
        }

        function nextPeriod() {
          if (!session.alive) return;
          if (pi >= periods.length) {
            log('all periods appended, ' + timelineBase.toFixed(2) + 's contiguous');
            try { if (ms.readyState === 'open') ms.endOfStream(); } catch (e) {}
            learnThroughput();
            onStat(stat);
            return;
          }
          if (budget && bufferedSeconds() >= budget) {
            log('budget of ' + budget + 's reached after ' + pi + ' period(s); stopping');
            try { if (ms.readyState === 'open') ms.endOfStream(); } catch (e) {}
            learnThroughput();
            onStat(stat);
            return;
          }
          var period = periods[pi];
          stat.periodIndex = pi;
          log('--- period ' + pi + ' "' + period.id + '"' +
              (period.fromXlink ? ' (from xlink: an ad period)' : '') +
              ' start=' + period.start + ' rep=' + period.video.id +
              ' ' + Math.round(period.video.bandwidth / 1000) + 'kbps' +
              ' ' + mimeOf(period.video, 'video/mp4'));

          /* A codec change between periods, which was silent and is not any
           * more.
           *
           * Both SourceBuffers are created from period 0 and no later
           * period's codec was ever compared against them, so a period that
           * switched codec had its init segment appended into a buffer built
           * for a different one. That is undefined behaviour, and on a
           * television it surfaces as an unexplained freeze rather than an
           * error - exactly the class of failure that cost a day here.
           *
           * `changeType` is the clean fix where it exists: Vega has it,
           * measured changeTypePresent/Callable both true. Tizen 3.0 does
           * not, and the honest answer there is to stop with a clear
           * unsupported error rather than append rubbish and let the viewer
           * work out what happened.
           *
           * Deliberately NOT implementing Shaka's 'reload' strategy, which
           * tears the MediaSource down and seeks back. Nothing in the
           * catalogue changes codec across a period - checked, all eight
           * DASH streams - so it would be an untestable path, and this repo
           * does not keep those. When a stream that needs it turns up, this
           * is where it goes. */
          var mismatch = null, mi;
          for (mi = 0; mi < tracks.length; mi++) {
            var tr0 = tracks[mi];
            var want = mimeOf(tr0.kind === 'video' ? period.video : period.audio,
                              tr0.kind === 'video' ? 'video/mp4' : 'audio/mp4');
            if (!want || want === tr0.mime) continue;
            if (tr0.sb.changeType) {
              try {
                tr0.sb.changeType(want);
                log(tr0.kind + ' codec changed: ' + tr0.mime + ' -> ' + want +
                    ' (changeType)');
                tr0.mime = want;
                stat.codecChanges = (stat.codecChanges || 0) + 1;
                continue;
              } catch (ce) {
                log('WARN ' + tr0.kind + ' changeType(' + want + ') threw: ' +
                    (ce.name || ce));
              }
            }
            mismatch = tr0.kind + ' codec changes at period "' + period.id +
                       '" (' + tr0.mime + ' -> ' + want + ') and this engine has no' +
                       ' usable changeType, so the stream cannot be played past here';
            break;
          }
          if (mismatch) { fail(mismatch); return; }

          /* Tracks are loaded INTERLEAVED, not one after the other.
           *
           * Filling video first and audio afterwards deadlocks, and it took a
           * wedged television to see why: with two SourceBuffers the element
           * stays at HAVE_NOTHING until both have data at the current
           * position, so `canplay` never fires, playback never starts,
           * currentTime stays at 0, the buffer-ahead throttle therefore never
           * releases -- and the audio it is waiting for is queued behind that
           * throttle. Video full, audio empty, nothing playing, forever.
           *
           * Interleaving by segment index keeps both buffers growing
           * together, which is what makes the element ready, and is what a
           * real player does anyway. */
          /* Subtitles, fetched alongside the media and never offset.
             Independent of the SourceBuffer flow: a VTT is one file, there is
             no append queue to serialise against, and a text failure must not
             stop playback. See contracts/subtitles. */
          if (textTracks && period.text && period.text.length) {
            var ti;
            for (ti = 0; ti < period.text.length; ti++) {
              var t = period.text[ti];
              /* Declared, not downloaded. Every language gets a track so the
                 menu is complete and does not flicker across a boundary;
                 only the selected one is fetched. See Tracks.want. */
              if (textTracks.ensure(t.lang, t.lang)) {
                textTracks.want(t.lang, period.id, t.url);
              }
            }
            stat.textTracks = textTracks.list();
            textTracks.loadSelected();
          }

          /* Which rendition is actually playing. The loader picks the lowest
             bitrate on purpose, and a demo that does not say so invites
             someone to judge the picture quality of a deliberate choice. */
          stat.rendition = {
            id: period.video.id,
            width: period.video.width || null,
            height: period.video.height || null,
            bandwidth: period.video.bandwidth || null,
            codecs: period.video.codecs || null,
            of: period.video.repCount || null
          };

          var ctx = [], k;
          for (k = 0; k < tracks.length; k++) {
            var tr = tracks[k];
            var rep = tr.kind === 'video' ? period.video : period.audio;

            /* ABR AT THE PERIOD BOUNDARY, which is no longer the only place.
             *
             * A period boundary is already an init-segment boundary here, so
             * changing rendition costs nothing extra and needs no
             * changeType() - which is why this path has always worked on
             * every stack, including the sets where changeType is absent.
             *
             * It is still the ONLY path for a switch whose codec string
             * differs, because that genuinely needs changeType. The
             * same-codec case is handled mid-period now, by
             * midPeriodSwitch() below. contracts/abr. */
            if (rep && rep.ladder && rep.ladder.length > 1) {
              var hz = w.KissAbr.horizons(estimate);
              var tp = hz.plan;
              var cur = -1, li;
              for (li = 0; li < rep.ladder.length; li++) {
                if (rep.ladder[li] === rep) { cur = li; break; }
              }

              /* Everything this device has taught us, re-read at every
                 decision rather than captured once: the cliff it fell off,
                 the rendition it could not decode, what it sustained last
                 time. contracts/device-profile. */
              var facts = w.KissProfile.facts(profile, platform,
                                              { bitrateBps: streamBitrate });
              var want = opts.abrStrategy || w.KissAbr.pick(facts).strategy;
              if (want !== abrStrategy) {
                log('abr: using the ' + want + ' strategy - ' +
                    (opts.abrStrategy ? 'asked for by the host'
                                      : w.KissAbr.pick(facts).reason));
                abrStrategy = want;
              }

              var dq = tr.kind === 'video' ? decodeSince() : null;
              var out = w.KissAbr.decide({
                strategy: abrStrategy,
                renditions: rep.ladder,
                current: cur,
                throughputBps: tp,
                fastBps: hz.fast,
                slowBps: hz.slow,
                bufferedAhead: bufferedAhead(),
                bufferTarget: aheadTarget(),
                /* How long one segment is, so a climb can be checked against
                   the time a worst-case segment of the next rendition would
                   take rather than against its advertised bitrate alone. */
                segmentSeconds: segSeconds,
                /* A byte ceiling is a bitrate ceiling once a buffer depth is
                   wanted, which is the ABR consequence of the byte-versus-
                   seconds correction. contracts/device-profile. */
                deviceByteCap: (profile && profile.quotaBytes) || 0,
                /* What this set has already failed to decode. Not a
                   bandwidth fact and not recoverable from one. */
                decodeDropBitrateBps: facts.decodeDropBitrateBps,
                decodeDropHeight: facts.decodeDropHeight,
                /* What it is failing to decode right now, at this
                   rendition. */
                droppedRatio: dq ? dq.ratio : 0,
                /* Hysteresis needs a clock and a pure policy cannot have
                   one, so the caller keeps it. Absent before the first
                   switch, which the policy reads as "no hysteresis" rather
                   than as zero. */
                sinceSwitchSeconds: abrSwitchedAt
                  ? (Date.now() - abrSwitchedAt) / 1000 : undefined,
                /* An advert splice. The throughput behind a climb was
                   measured on one side of it and the encode on the other
                   side is a different one. */
                atSplice: !!period.fromXlink,
                /* Where to begin when nothing has been measured yet, from
                   what this set sustained in earlier sessions. */
                startupBps: facts.startupBps
              });
              var pick = out.index;

              if (abrPenalty && out.rung > 0) {
                /* A segment failed its retries on the rendition ABR wants.
                   Believing the failure over the throughput estimate is the
                   point: the estimate says what arrived, the failure says
                   what did not.
                 *
                 * ONE RUNG, NOT ONE ARRAY POSITION. This decremented `pick`,
                 * which is an index into the manifest's own order - and a
                 * manifest is not promised to list renditions in any order,
                 * which is the whole reason contracts/abr sorts them. On the
                 * common ascending ladder the two coincide and nothing shows;
                 * on a ladder listed high-to-low it stepped UP after a failed
                 * segment, which is the exact opposite of the intent and
                 * would have been invisible in every log. Found by making the
                 * rung and the index different names rather than by a test. */
                log('abr: taking one rung lower after a failed segment');
                pick = out.candidates[out.rung - 1].at;
                abrPenalty = false;
              }

              /* WHAT THE DECODER DID AT THE RENDITION BEING LEFT, recorded
                 against this device before the baseline is reset. This is the
                 lesson that outlives the session: the next programme on this
                 set starts with that rendition already excluded.
                 contracts/device-profile. */
              if (dq && tr.kind === 'video') {
                observe({ kind: 'decode', droppedFrames: dq.dropped,
                          totalFrames: dq.total, bitrateBps: rep.bandwidth || 0,
                          height: rep.height || 0 });
              }

              if (pick >= 0 && rep.ladder[pick] && rep.ladder[pick] !== rep) {
                var was = rep;
                rep = rep.ladder[pick];
                rep.ladder = was.ladder;
                abrSwitchedAt = Date.now();
                decodeBase = null;
                /* EVERY INPUT THAT PRODUCED THE DECISION, not just the
                   outcome. An ABR line reading "927 -> 1866" is unarguable
                   either way; one that also says what was measured, how full
                   the buffer was, which policy answered AND WHY can be
                   checked against contracts/abr by anyone reading a log off a
                   television. The reason is the whole point: it is the only
                   form most of these decisions will ever be seen in. */
                log('abr: ' + tr.kind + ' ' + Math.round(was.bandwidth / 1000) +
                    'kbps -> ' + Math.round(rep.bandwidth / 1000) + 'kbps' +
                    ' [rung ' + out.fromRung + '->' + out.rung + ' of ' + out.of +
                    ', measured ' + (tp ? Math.round(tp / 1000) + 'kbps' : 'nothing') +
                    ', buffer ' + bufferedAhead().toFixed(1) + '/' + aheadTarget() + 's' +
                    (dq ? ', dropped ' + Math.round(dq.ratio * 100) + '%' : '') +
                    '] ' + abrStrategy + ': ' + out.reason);
              } else if (out.rejected.length) {
                /* A CANDIDATE DROPPED IN SILENCE IS THE HARDEST ABR BUG
                   THERE IS - the player simply never picks 1080p and nothing
                   anywhere says why. Said once per period, not once per
                   decision. */
                var rj = [], rji;
                for (rji = 0; rji < out.rejected.length; rji++) {
                  rj.push(out.rejected[rji].by + ': ' + out.rejected[rji].why);
                }
                log('abr: ' + tr.kind + ' holding, ' + out.rejected.length +
                    ' rendition(s) not candidates (' + rj.join('; ') + ')');
              }
            }

            if (!rep || !rep.tmpl) {
              if (tr.kind === 'audio') log('period has no audio representation; video only here');
              continue;
            }
            var tmpl = rep.tmpl;
            /* Each track carries its own presentationTimeOffset and its own
               timescale; reusing video's for audio puts the audio in the
               wrong place, which is worse than having none. */
            var pto = (tmpl.presentationTimeOffset || 0) / (tmpl.timescale || 1);
            ctx.push({
              track: tr, rep: rep, tmpl: tmpl,
              trueOffset: (period.start || 0) - pto,
              segs: expand(tmpl, period.duration, opts.maxSegmentsPerPeriod || 4,
                           liveEdgeOffset(period))
            });
          }
          if (!ctx.length || !ctx[0].segs.length) {
            log('WARN period has nothing loadable');
            pi++; nextPeriod(); return;
          }

          function endPeriod() {
            /* Per-track buffered ends, not the element's.
             *
             * video.buffered is the INTERSECTION across source buffers, so it
             * cannot tell "the video track is short" from "the decoder
             * stalled" - and those have different culprits. Measured on an LG
             * the decoded frame count stopped ~5s before the end of the
             * preroll while the clock ran on and the element still claimed
             * data, which is what a short video track looks like from
             * outside. So print each track's own end and let the numbers
             * settle it. */
            var ends = [], ei;
            for (ei = 0; ei < tracks.length; ei++) {
              var tb = null;
              try {
                if (tracks[ei].sb.buffered.length) {
                  tb = tracks[ei].sb.buffered.end(tracks[ei].sb.buffered.length - 1);
                }
              } catch (e) {}
              ends.push(tracks[ei].kind + ' ' + (tb === null ? '?' : tb.toFixed(3)));
            }
            log('period "' + period.id + '" appended; track ends: ' + ends.join(', ') +
                ' (declared start ' + (period.start || 0).toFixed(3) +
                ' + duration ' + (period.duration || 0).toFixed(3) +
                ' = ' + ((period.start || 0) + (period.duration || 0)).toFixed(3) + ')');
            try {
              if (vsb.buffered.length) timelineBase = vsb.buffered.end(vsb.buffered.length - 1);
            } catch (e) {}
            stat.appendedSeconds = +timelineBase.toFixed(2);
            /* Soft evidence: this set held this much without complaining.
               contracts/device-profile will not turn it into a cap, and will
               not let it argue with a failure. */
            observe({ kind: 'held', seconds: bufferedSeconds(), bitrateBps: streamBitrate });
            pi++;
            nextPeriod();
          }

          function appendSeg(c, seg, data, next) {
            stat.bytes += data.byteLength;
            if (c.track.kind === 'video') {
              var em = scanEmsg(data), q;
              for (q = 0; q < em.length; q++) {
                stat.emsg.push({ period: period.id, number: seg.number, version: em[q].version, scheme: em[q].scheme });
                log('EMSG period=' + period.id + ' seg=' + seg.number + ' scheme=' + em[q].scheme);
              }
            }
            appendOne(c.track.sb, data, function (ae) {
              if (!session.alive) return;
              if (ae) {
                log('WARN append ' + c.track.kind + ' seg ' + seg.number + ': ' + ae);
                /* THE NUMBER THIS WHOLE MODULE EXISTS FOR. The set refused
                   more data at this depth; record it against this device and
                   firmware so the next programme starts below the cliff
                   instead of walking off it again. */
                if (/quota/i.test(ae)) {
                  var died = bufferedSeconds();
                  log('device: QuotaExceeded at ' + died.toFixed(1) + 's buffered' +
                      (streamBitrate ? ' @ ' + Math.round(streamBitrate / 1000) + 'kbps' : '') +
                      '; recorded against this device');
                  /* Seconds AND the bitrate they were measured at, so this
                     becomes a byte ceiling that still means something on a
                     different programme. */
                  observe({ kind: 'quota', seconds: died, bitrateBps: streamBitrate });
                }
                endPeriod(); return;
              }
              if (c.track.kind === 'video') stat.segments++;
              onStat(stat);
              next();
            });
          }

          /* Where a live stream should START, in seconds of media since the
           * period began.
           *
           * Live is a window, not a programme. Joining at segment zero asks
           * for media the channel produced when it launched, which the origin
           * has long since dropped - livesim2 answers 410 Gone and the player
           * reports a broken stream that is working perfectly.
           *
           * The edge is `now - availabilityStartTime - periodStart`, pulled
           * back by a presentation delay so the player is not fetching
           * segments the packager is still writing.
           * suggestedPresentationDelay when the manifest states one, three
           * segments otherwise - the usual safe default, and far enough back
           * that availableIn rarely has to decline anything.
           *
           * 0 for VOD, and for any live stream whose manifest did not say
           * when media time zero was, where guessing would be worse than
           * starting at the beginning. */
          function liveEdgeOffset(period) {
            if (!isLive) return 0;

            /* SINGLE-PERIOD LIVE ONLY, deliberately.
             *
             * A multi-period live manifest needs the period CONTAINING the
             * edge to be chosen first; applying an offset inside period
             * zero just seeks into a period that ended. Tried it on
             * dash-live-multiperiod-scte35, 2026-12-15: it fetched eight
             * segments and never produced a frame, where before the change
             * the stream played. Scoped back rather than shipped, because a
             * stream that worked yesterday mattering more than a stream that
             * did not is the whole point of a regression sweep. Period
             * selection at the edge is the piece this wants and it is not
             * written. */
            if (!mpd.periods || mpd.periods.length !== 1) return 0;

            var ast = mpd.availabilityStartTime;
            if (ast === null || ast === undefined) return 0;
            var elapsed = (Date.now() / 1000) - ast - (period.start || 0);
            if (!(elapsed > 0)) return 0;
            var delay = mpd.suggestedPresentationDelay > 0
              ? mpd.suggestedPresentationDelay
              : 3 * (segSecondsOf(period) || 2);
            var at = elapsed - delay;
            return at > 0 ? at : 0;
          }

          function segSecondsOf(p) {
            var t = p.video && p.video.tmpl;
            if (!t || !t.duration || !t.timescale) return 0;
            return t.duration / t.timescale;
          }

          /* When a segment becomes fetchable, in seconds from now.
           *
           * DASH says a segment covering media [t, t+d) of a period starting
           * at `periodStart` is available from
           *
           *     availabilityStartTime + periodStart + t + d
           *
           * because the packager cannot publish it until the media has
           * happened. THIS LIVES HERE AND NOT IN THE SCHEDULER: it is
           * protocol knowledge, and Decision 1 says that stops at the parser.
           * The scheduler is handed a number of seconds and has never heard
           * of a Period.
           *
           * 0 whenever the question does not arise - VOD, a manifest with no
           * availabilityStartTime, a segment with no timing - so the
           * scheduler treats it as available, which is the old behaviour. */
          function availableIn(c, seg, nowEpoch) {
            if (!isLive || !seg) return 0;
            var ast = mpd.availabilityStartTime;
            /* Null is "the manifest did not say"; zero is the epoch and is a
               real answer. See epoch() above. */
            if (ast === null || ast === undefined) return 0;
            var scale = (c.tmpl && c.tmpl.timescale) || 1;
            var mediaStart = typeof seg.time === 'number' ? seg.time / scale : null;
            if (mediaStart === null) return 0;
            var ready = ast + (period.start || 0) + mediaStart + (seg.dur || 0);
            var wait = ready - nowEpoch;
            return wait > 0 ? wait : 0;
          }

          /* Step 3: the rest, scheduled rather than walked.
           *
           * This used to march one segment INDEX at a time across every
           * track, which keeps the buffers level only while every track's
           * segments are the same length. They are not: a 1.92s audio segment
           * against a 2s video segment drifts by 4% of the programme, and on
           * a stitched stream the audio and video of one period routinely
           * have different segment counts entirely. The index walk then
           * either runs audio dry or buffers it minutes ahead, and neither is
           * visible until a television runs out of memory.
           *
           * Decision 3: one loop, and each tick it asks which stream is
           * furthest from its buffer target. The decision itself lives in
           * src/web/scheduler.js, knows nothing about DASH or MSE, and is
           * checked against contracts/scheduler/cases.json by
           * `./build.sh scheduler` - so the thing that decides what to fetch
           * is the one part of this file that does not need a television to
           * verify. */
          function remaining() {
            var n;
            /* Index 0 of each track was appended by firstSegments(), which is
               where timestampOffset gets decided and is deliberately not the
               scheduler's business. */
            /* RESET, because this is per-period and the sum is not.
             *
             * streamBitrate was accumulated across every period of the load
             * and never cleared, so a three-period stream reported roughly
             * three times the real figure. It is not cosmetic: it is the
             * bitrate contracts/device-profile scales a BYTE ceiling against,
             * so an inflated value makes a learned memory cliff look like
             * more seconds of buffer than the set can really hold - and the
             * quota and held observations were both recorded against it.
             * Found 2026-12-31 while giving mid-period switching something
             * correct to subtract from. */
            streamBitrate = 0;
            for (n = 0; n < ctx.length; n++) {
              ctx[n].next = 1;
              /* The LONGEST segment across the tracks sets the floor: the
                 floor is "two segments" and the track with the long ones is
                 the one that races playback first. */
              if (ctx[n].segs[0] && ctx[n].segs[0].dur > segSeconds) {
                segSeconds = ctx[n].segs[0].dur;
              }
              /* Summed across tracks: the buffer holds all of them, so the
                 ceiling is reached by their combined weight rather than by
                 video alone. */
              if (ctx[n].rep && ctx[n].rep.bandwidth > 0) {
                streamBitrate += ctx[n].rep.bandwidth;
              }
            }

            /* The target every stream is measured against. With a budget this
               is the probe's own ceiling; without one it is effectively
               unbounded, and the scheduler is then ordering rather than
               rationing - which is exactly what this loader needs it for. */
            var target = budget || 1e9;

            function tick() {
              if (!session.alive) return;
              if (budget && bufferedSeconds() >= budget) {
                log('budget of ' + budget + 's reached mid-period; stopping');
                try { if (ms.readyState === 'open') ms.endOfStream(); } catch (e) {}
                onStat(stat);
                return;
              }

              var streams = [], i;
              var nowEpoch = Date.now() / 1000;
              for (i = 0; i < ctx.length; i++) {
                var nextSeg = ctx[i].segs[ctx[i].next] || null;
                streams.push({
                  /* The index is the id, so the answer maps straight back to
                     a ctx entry with no lookup and no name collisions between
                     two tracks of the same kind. */
                  id: String(i),
                  kind: ctx[i].track.kind,
                  bufferedAhead: trackAhead(ctx[i].track),
                  target: target,
                  nextSegment: nextSeg,
                  /* Seconds until this segment exists at the live edge.
                     contracts/scheduler declines a stream whose next segment
                     has not been published yet rather than fetching a 404 and
                     having to tell it apart from a real failure. Zero on VOD,
                     where nothing is pending. */
                  availableIn: availableIn(ctx[i], nextSeg, nowEpoch)
                });
              }

              /* maxConcurrent 1: the legacy-TV preset. These sets cap
                 concurrent sockets anyway and parallel requests actively hurt
                 on them. It is a number, not an architecture - raising it
                 changes no decision logic. */
              var id = w.KissScheduler.pick({
                streams: streams, inFlight: 0, maxConcurrent: 1
              });

              if (id === null) {
                /* TWO DIFFERENT NULLS, and treating them the same ends a
                   live stream the moment it catches up with the edge.
                   
                   Every track out of segments means the period really is
                   done. Every track merely WAITING for its next segment to
                   be published means the player has caught up with live,
                   which is the healthiest possible state and must not be
                   mistaken for the end of anything. */
                var waiting = false, wi;
                for (wi = 0; wi < streams.length; wi++) {
                  if (streams[wi].nextSegment && streams[wi].availableIn > 0) waiting = true;
                }
                if (waiting) {
                  /* Re-tick on the session, so catching up with the edge
                     cannot keep a superseded load alive. */
                  session.setTimeout(tick, 500);
                  return;
                }
                endPeriod(); return;
              }

              var c = ctx[+id];

              /* MID-PERIOD ABR, HERE AND NOWHERE ELSE. The only point in this
                 loader where a specific track is about to fetch a specific
                 next segment, with nothing in flight - concurrency is 1 and
                 tick() is re-entered only from the append callback. Anywhere
                 earlier races a request; anywhere later has already committed
                 to a url built from the old representation. */
              if (midPeriodSwitch(c, session.guard(tick))) return;

              var seg = c.segs[c.next++];
              room(session.guard(function () {
                var su = resolve(c.rep.base, c.tmpl.subst(c.tmpl.mediaTpl, seg.number, seg.time));
                var t0 = Date.now();
                fetchRetry(su, 'arraybuffer',
                           { what: 'segment', live: isLive, segmentSeconds: segSeconds,
                             atLiveEdge: (c.segs.length - c.next) <= 2 },
                           session.guard(function (se2, sd2, attempts, verdict) {
                  if (se2) {
                    log('WARN ' + c.track.kind + ' segment ' + seg.number + ': ' + se2 +
                        ' (after ' + attempts + ' attempt(s))');
                    /* NOT endPeriod(). That abandoned the rest of the
                       programme for one bad segment, which was the most
                       destructive option available and was the only one.
                       contracts/resilience has cheaper ones. */
                    recover(c, seg, verdict, false);
                    return;
                  }
                  /* Weighted by the MEDIA it carries, so a four-second
                     segment counts for twice a two-second one and a cached
                     one that resolved instantly is ignored rather than
                     reported as infinite bandwidth. contracts/abr. */
                  estimate = w.KissAbr.sample(estimate, sd2.byteLength,
                                              (Date.now() - t0) / 1000, seg.dur || 0);
                  appendSeg(c, seg, sd2, function () { evict(session.guard(tick)); });
                }));
              }));
            }

            /* ---- MID-PERIOD ABR ------------------------------------------
             *
             * The switch that used to wait for a period boundary. Measured
             * 2026-12-31, docs/measurements/2026-12-31-mid-period-switching.md:
             * appending the new rendition's INIT SEGMENT mid-SourceBuffer is
             * sufficient and needs no changeType(), including across an H.264
             * level change. 471 frames, zero dropped, resolution switching at
             * the splice.
             *
             * TWO GATES, and both are the evidence rather than caution.
             *
             * CODEC STRINGS MUST MATCH. Where they differ the switch is a
             * codec change, which per spec needs changeType - and changeType
             * is MEASURED ABSENT on webOS Chrome 53 and Tizen 3.0, the two
             * sets that need a working ABR most. Chrome tolerated a level
             * change without it; that is one browser on a desktop and is not
             * evidence about a television. So a differing-codec switch stays
             * at the period boundary, where it already works on every stack.
             *
             * THE TEMPLATE MUST BE INTERCHANGEABLE. c.segs is expanded once
             * per representation and c.next indexes into it, so a rung that
             * restates SegmentTemplate with its own startNumber or timescale
             * would make that index mean something different. Most ladders
             * carry one template on the AdaptationSet and share it; the ones
             * that do not are deferred rather than re-expanded mid-flight.
             *
             * Returns true if it has taken over - the caller must return, and
             * `then` re-enters tick() once the init segment is appended.
             */
            function midPeriodSwitch(c, then) {
              if (c.track.kind !== 'video') return false;
              var rep = c.rep;
              if (!rep || !rep.ladder || rep.ladder.length < 2) return false;
              if (c.next >= c.segs.length) return false;

              /* ONE SWITCH PER SEGMENT, AT WORST.
               *
               * A switch ends by re-entering tick(), which asks the scheduler
               * again, which may well name this same track again - and the
               * only thing that changed is the rung. So ABR, asked a second
               * time on identical evidence, climbs again. MEASURED: it went
               * 980 -> 1950 -> 3893kbps at segment 3, two init appends and
               * two rungs without a single media segment in between.
               *
               * The hysteresis does not save this, and that is not a bug in
               * the hysteresis: SWITCH_INTERVAL lives in the hybrid strategy
               * and the CONSERVATIVE one deliberately has no clock at all. So
               * the floor belongs here, in the loader, where it is a fact
               * about having spent an init append rather than a policy
               * preference. The one-rung rule bounds how far a climb travels;
               * this bounds how often, for a strategy that cannot.
               *
               * It is also why a cascade is not merely untidy: each hop costs
               * an init segment fetched and appended, and the buffer gains
               * nothing until a media segment follows. */
              if (c.switchedAtIndex === c.next) return false;

              var hz = w.KissAbr.horizons(estimate);
              var facts = w.KissProfile.facts(profile, platform,
                                              { bitrateBps: streamBitrate });
              var cur = -1, li;
              for (li = 0; li < rep.ladder.length; li++) {
                if (rep.ladder[li] === rep) { cur = li; break; }
              }
              if (cur < 0) return false;

              var dq = decodeSince();
              var out = w.KissAbr.decide({
                strategy: abrStrategy || w.KissAbr.pick(facts).strategy,
                renditions: rep.ladder,
                current: cur,
                throughputBps: hz.plan,
                fastBps: hz.fast,
                slowBps: hz.slow,
                bufferedAhead: bufferedAhead(),
                bufferTarget: aheadTarget(),
                segmentSeconds: segSeconds,
                deviceByteCap: (profile && profile.quotaBytes) || 0,
                decodeDropBitrateBps: facts.decodeDropBitrateBps,
                decodeDropHeight: facts.decodeDropHeight,
                droppedRatio: dq ? dq.ratio : 0,
                /* THE HYSTERESIS FINALLY HAS SOMETHING TO BIND. It was built
                   for this work and almost never fired, because a period
                   boundary is too rare an opportunity for frequency to be a
                   problem. Mid-period it is the rule standing between a
                   viewer and a player that changes rendition every few
                   seconds. contracts/abr. */
                sinceSwitchSeconds: abrSwitchedAt
                  ? (Date.now() - abrSwitchedAt) / 1000 : undefined,
                /* A mid-period switch is never at a splice by construction:
                   a splice IS a period boundary in this loader. */
                atSplice: false,
                startupBps: facts.startupBps
              });

              var pick = out.index;
              if (abrPenalty && out.rung > 0) {
                /* THE PENALTY CAN FINALLY BE SPENT WHERE IT IS SET.
                   contracts/resilience asks for a downshift when retries are
                   spent, and until now it waited for the next period
                   boundary - which on a single-period stream never came. */
                log('abr: taking one rung lower after a failed segment');
                pick = out.candidates[out.rung - 1].at;
                abrPenalty = false;
              }

              if (pick < 0 || !rep.ladder[pick] || rep.ladder[pick] === rep) return false;
              var to = rep.ladder[pick];

              /* GATE 1: the codec string. */
              if (String(to.codecs || '') !== String(rep.codecs || '')) {
                if (!c.codecDeferred) {
                  c.codecDeferred = true;
                  log('abr: ' + Math.round(rep.bandwidth / 1000) + ' -> ' +
                      Math.round(to.bandwidth / 1000) + 'kbps deferred to the period ' +
                      'boundary: codecs differ (' + rep.codecs + ' -> ' + to.codecs +
                      '), which needs changeType - absent on webOS 53 and Tizen 3.0');
                }
                return false;
              }

              /* GATE 2: the template has to be the same one. */
              if (!sameTemplate(c.tmpl, to.tmpl)) {
                if (!c.tmplDeferred) {
                  c.tmplDeferred = true;
                  log('abr: switch deferred to the period boundary: this rung ' +
                      'restates SegmentTemplate, so the segment index would change meaning');
                }
                return false;
              }

              /* WHAT THE DECODER DID AT THE RENDITION BEING LEFT, recorded
                 against this device before the baseline is reset - the same
                 ordering the period-boundary path uses, and for the same
                 reason. contracts/device-profile. */
              if (dq) {
                observe({ kind: 'decode', droppedFrames: dq.dropped,
                          totalFrames: dq.total, bitrateBps: rep.bandwidth || 0,
                          height: rep.height || 0 });
              }

              var was = rep;
              log('abr: ' + c.track.kind + ' ' + Math.round(was.bandwidth / 1000) +
                  'kbps -> ' + Math.round(to.bandwidth / 1000) + 'kbps' +
                  ' MID-PERIOD at segment ' + c.segs[c.next].number +
                  ' [rung ' + out.fromRung + '->' + out.rung + ' of ' + out.of +
                  ', measured ' + (hz.plan ? Math.round(hz.plan / 1000) + 'kbps' : 'nothing') +
                  ', buffer ' + bufferedAhead().toFixed(1) + '/' + aheadTarget() + 's' +
                  (dq ? ', dropped ' + Math.round(dq.ratio * 100) + '%' : '') +
                  '] ' + (abrStrategy || '?') + ': ' + out.reason);

              /* THE INIT SEGMENT IS NOT OPTIONAL, and the measurement is the
               * reason this is not a shortcut anybody can take later.
               *
               * Chrome ACCEPTS the new rendition's media against the old
               * init: appendBuffer resolves, no error fires, and the buffered
               * range extends. Then the decoder dies at the first frame past
               * the splice - PIPELINE_ERROR_DECODE, VideoToolbox -12909,
               * frozen at exactly the splice point. A fragmented-MP4 media
               * segment carries no SPS/PPS of its own.
               *
               * APPEND-TIME SUCCESS IS NOT EVIDENCE OF ANYTHING, which is the
               * third time this repository has learned that. */
              var iu = resolve(to.base, to.tmpl.subst(to.tmpl.initTpl, 0, 0));
              fetchRetry(iu, 'arraybuffer', { what: 'segment', live: isLive,
                                              segmentSeconds: segSeconds },
                         session.guard(function (ie, idata, attempts, verdict) {
                if (ie) {
                  /* The old rendition is still appendable and still playing,
                     so a failed init for the NEW one costs nothing but the
                     switch. Staying put is the cheap, correct answer -
                     unlike a period-boundary init failure, which
                     contracts/resilience has to treat as fatal for the
                     track. */
                  log('WARN mid-period init for ' + Math.round(to.bandwidth / 1000) +
                      'kbps failed (' + ie + '); staying on ' +
                      Math.round(was.bandwidth / 1000) + 'kbps');
                  then();
                  return;
                }
                appendOne(c.track.sb, idata, session.guard(function (ae) {
                  if (ae) {
                    log('WARN mid-period init append failed (' + ae + '); staying on ' +
                        Math.round(was.bandwidth / 1000) + 'kbps');
                    then();
                    return;
                  }
                  /* ATOMIC WITH THE APPEND, not before it. Until the init is
                     in the buffer the old rendition is what the decoder is
                     configured for, so every one of these must move together
                     or a segment gets fetched against the wrong description. */
                  c.rep = to;
                  c.tmpl = to.tmpl;
                  to.ladder = was.ladder;
                  /* Summed across tracks and already accumulated for this
                     period, so a switch is a subtract-then-add rather than an
                     add. contracts/device-profile reads it as the bitrate a
                     byte ceiling is scaled against. */
                  streamBitrate += (to.bandwidth || 0) - (was.bandwidth || 0);
                  abrSwitchedAt = Date.now();
                  c.switchedAtIndex = c.next;
                  decodeBase = null;
                  stat.rendition = {
                    id: to.id, width: to.width || null, height: to.height || null,
                    bandwidth: to.bandwidth || null, codecs: to.codecs || null,
                    of: was.ladder.length
                  };
                  onStat(stat);
                  then();
                }));
              }));
              return true;
            }

            /* Two templates are interchangeable when A SEGMENT INDEX MEANS
             * THE SAME THING IN BOTH. That is a question about NUMBERING and
             * TIMING, and about nothing else.
             *
             * THIS COMPARED THE TEMPLATE STRINGS FIRST AND WAS WRONG. The
             * reasoning was that a media template differs per representation
             * only through $RepresentationID$ or $Bandwidth$, which subst()
             * resolves - so comparing the raw strings looked equivalent to
             * comparing the numbering. A packager is under no obligation to
             * use those variables: the repository's own advert test stream
             * writes the rendition into the path literally,
             *
             *     BBB_720_1M_video_$Number$.mp4
             *     BBB_720_2M_video_$Number$.mp4
             *     BBB_720_4M_video_$Number$.mp4
             *
             * with startNumber, timescale and duration IDENTICAL across all
             * three. Every switch on that ladder was deferred to the period
             * boundary for a difference that does not affect a segment index
             * at all - so the feature was built, shipped and never fired.
             *
             * Found by running it, 2026-12-31. A gate that never opens is
             * worse than an absent feature, because it reads as implemented.
             * The path is resolved from the new rep's own template anyway,
             * since c.tmpl is swapped with c.rep. */
            function sameTemplate(a, b) {
              if (!a || !b) return false;
              return (a.startNumber || 0) === (b.startNumber || 0) &&
                     (a.timescale || 0) === (b.timescale || 0) &&
                     (a.duration || 0) === (b.duration || 0) &&
                     (a.timeline ? a.timeline.length : 0) === (b.timeline ? b.timeline.length : 0);
            }

            /* What is left when retries are spent. contracts/resilience
               chooses; this carries it out with what the loader already has:
               a gap jumper that handles holes, an ABR that can be told to
               aim lower, and a track list it can shorten. */
            function recover(c, seg, verdict, isInit) {
              var lower = !!(c.rep && c.rep.ladder && c.rep.ladder.length > 1);
              var step = w.KissRetry.nextStep({
                kind: (verdict && verdict.kind) || 'unknown',
                track: c.track.kind,
                hasLowerRendition: lower,
                isInitSegment: !!isInit
              });
              log('recover: ' + step.action + ' - ' + step.reason);
              emitTel({ type: 'recover', action: step.action, track: c.track.kind,
                        kind: (verdict && verdict.kind) || 'unknown' });

              if (step.action === 'dropTrack') {
                /* Out of the rotation. The scheduler stops offering it a
                   turn because it no longer has a next segment. */
                c.segs = [];
                c.next = 0;
                tick();
                return;
              }
              if (step.action === 'downshift' || step.action === 'skipSegment') {
                /* A hole, which this player already jumps - gapJumper is
                   measured. A downshift cannot take effect until the next
                   period boundary on this loader, so it is recorded for ABR
                   and the segment is skipped either way. */
                if (step.action === 'downshift') abrPenalty = true;
                tick();
                return;
              }
              /* rejoinLive and fail both end this period. Rejoining at the
                 edge needs manifest refresh, which is not written. */
              endPeriod();
            }

            tick();
          }

          /* Step 2: the first media segment of each track, which is where
             that track's timestampOffset gets decided. */
          function firstSegments() {
            var fi = 0;
            (function nextFirst() {
              if (!session.alive) return;
              if (fi >= ctx.length) { remaining(); return; }
              var c = ctx[fi++];
              var s0 = c.segs[0];
              if (!s0) { nextFirst(); return; }
              var u0 = resolve(c.rep.base, c.tmpl.subst(c.tmpl.mediaTpl, s0.number, s0.time));
              fetchRetry(u0, 'arraybuffer',
                         { what: 'segment', live: isLive, segmentSeconds: segSeconds },
                         function (se, sd, attempts, verdict) {
                if (!session.alive) return;
                if (se) {
                  log('WARN ' + c.track.kind + ' segment ' + s0.number + ': ' + se +
                      ' (after ' + attempts + ' attempt(s))');
                  recover(c, s0, verdict, false);
                  return;
                }

                var baseTime = tfdtBaseTime(sd);
                var scale = c.track.timescale || c.tmpl.timescale || 1;
                var offset;

                /* In sequence mode the buffer decides where an append lands,
                   and setting timestampOffset per period fights it: it moves
                   the group start and puts the hole back. Set it once, for
                   the first period, so the stream begins where the manifest
                   says, and then leave it alone. */
                if (seqMode) {
                  if (pi === 0) {
                    /* Never negative. trueOffset here is period.start minus
                       the presentationTimeOffset, which on this stitch is
                       -0.066 for the first period - a presentation-time
                       artefact that sequence mode makes irrelevant, because
                       the buffer is laying appends end to end rather than
                       honouring their timestamps.
                       Setting a negative group start put the first frames
                       before zero, the element never reached canplay, and
                       since the ahead-throttle only arms once playback has
                       started the loader then buffered the whole programme
                       until the audio buffer threw QuotaExceededError. */
                    offset = Math.max(0, period.start || 0);
                    try { c.track.sb.timestampOffset = offset; }
                    catch (ex) { log('WARN ' + c.track.kind + ' timestampOffset=' +
                      offset + ' threw: ' + ex.name); }
                  }
                  if (c.track.kind === 'video') {
                    log('period appended in sequence mode' +
                        (pi === 0 ? ' from ' + Math.max(0, period.start || 0).toFixed(3)
                                  : ', continuing the last one') +
                        ' (the manifest puts it at ' + c.trueOffset.toFixed(3) + ')');
                  }
                  appendSeg(c, s0, sd, nextFirst);
                  return;
                }

                if (mode === 'real') {
                  offset = c.trueOffset;
                } else if (baseTime === null) {
                  offset = c.trueOffset;
                  log('no tfdt in ' + c.track.kind + '; falling back to manifest offset ' + offset.toFixed(3));
                } else {
                  offset = timelineBase - (baseTime / scale);
                }
                try { c.track.sb.timestampOffset = offset; }
                catch (ex) { log('WARN ' + c.track.kind + ' timestampOffset=' + offset + ' threw: ' + ex.name); }

                if (c.track.kind === 'video') {
                  if (mode === 'real') {
                    log('placed at its real ' + c.trueOffset.toFixed(2) + 's' +
                        ' (timestampOffset ' + offset.toFixed(3) + ')');
                  } else {
                    log('placed at ' + timelineBase.toFixed(2) + 's' +
                        ' (timestampOffset ' + offset.toFixed(3) +
                        '; on the real timeline a player would use ' + c.trueOffset.toFixed(3) + ')');
                  }
                }
                appendSeg(c, s0, sd, nextFirst);
              });
            })();
          }

          /* Step 1: every init segment, before any media. */
          var ci = 0;
          (function nextInit() {
            if (!session.alive) return;
            if (ci >= ctx.length) { firstSegments(); return; }
            var c = ctx[ci++];
            var initUrl = resolve(c.rep.base, c.tmpl.subst(c.tmpl.initTpl, 0, 0));
            fetchRetry(initUrl, 'arraybuffer',
                       { what: 'segment', live: isLive, segmentSeconds: segSeconds },
                       function (e, data, attempts, verdict) {
              if (!session.alive) return;
              if (e) {
                log('WARN ' + c.track.kind + ' init failed: ' + e +
                    ' (after ' + attempts + ' attempt(s))');
                /* AN INIT SEGMENT IS NOT OPTIONAL FOR ITS TRACK. Video
                   without one is fatal; audio or text without one carries on
                   without that track. contracts/resilience. */
                recover(c, null, verdict, true);
                return;
              }
              stat.bytes += data.byteLength;
              var ts = mdhdTimescale(data);
              if (ts) c.track.timescale = ts;
              appendOne(c.track.sb, data, function (ae) {
                if (!session.alive) return;
                if (ae) { log('WARN ' + c.track.kind + ' init append: ' + ae); endPeriod(); return; }
                nextInit();
              });
            });
          })();
        }

        nextPeriod();
      }, false);
      });
    }

    function appendOne(sb, data, cb) {
      var settled = false;
      function onEnd() { if (settled) return; settled = true; off(); cb(null); }
      function onErr() { if (settled) return; settled = true; off(); cb('SourceBuffer error event'); }
      function off() { try { sb.removeEventListener('updateend', onEnd); sb.removeEventListener('error', onErr); } catch (e) {} }
      sb.addEventListener('updateend', onEnd, false);
      sb.addEventListener('error', onErr, false);
      try { sb.appendBuffer(data); } catch (e) { settled = true; off(); cb(e.name || e.message); }
      setTimeout(function () { if (settled) return; settled = true; off(); cb('updateend timeout'); }, 20000);
    }

    return { cancel: function () { session.end(); } };
  }

  w.KissDashProbe = { play: play, parseMpd: parseMpd, scanEmsg: scanEmsg };
})(window);
