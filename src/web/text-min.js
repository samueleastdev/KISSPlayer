/* WEBVTT for the harness. ES5 only, XHR, no dependencies.
 *
 * Only the MSE stack needs this. AVPlayer and ExoPlayer have text pipelines;
 * a browser has `VTTCue` but nothing that will fetch and parse a VTT for you
 * when the manifest is DASH.
 *
 * THE RULE, from contracts/subtitles: cues arrive in ABSOLUTE presentation
 * time, already shifted for the ad breaks by the server. Nothing in this file
 * adds a period offset, and nothing may be added later. Doing what the audio
 * and video path does -- `timestampOffset = period.start` -- puts every cue
 * out by the period start and the error grows through the programme.
 */
(function (w) {
  'use strict';

  /* 00:01:02.345 or 01:02.345 -> seconds. */
  function timestamp(s) {
    var m = /^(?:(\d+):)?(\d{1,2}):(\d{2})(?:[.,](\d{1,3}))?$/.exec(
      String(s).replace(/^\s+|\s+$/g, ''));
    if (!m) return null;
    return (+(m[1] || 0)) * 3600 + (+m[2]) * 60 + (+m[3]) + (+(m[4] || 0)) / 1000;
  }

  /* Parse a WEBVTT document into cues.
   *
   * Deliberately small: timings and text, no regions, no positioning, no
   * styling. A probe that renders a cue at the right second has answered the
   * question; one that also honours `align:middle` has not answered a
   * different one. */
  function parse(text) {
    var out = [], blocks, i, j;
    if (!text) return out;
    /* Strip a BOM, normalise newlines, then split on blank lines. */
    text = String(text).replace(/^﻿/, '').replace(/\r\n?/g, '\n');
    blocks = text.split(/\n{2,}/);

    for (i = 0; i < blocks.length; i++) {
      var lines = blocks[i].split('\n'), timing = null, body = [];
      for (j = 0; j < lines.length; j++) {
        var arrow = lines[j].indexOf('-->');
        if (arrow < 0) {
          /* A cue id, or the WEBVTT header, or NOTE. Only keep it as body
             once a timing line has been seen. */
          if (timing) body.push(lines[j]);
          continue;
        }
        var start = timestamp(lines[j].slice(0, arrow));
        /* Settings follow the end time on the same line; cut at whitespace. */
        var rest = lines[j].slice(arrow + 3).replace(/^\s+/, '').split(/\s+/)[0];
        var end = timestamp(rest);
        if (start === null || end === null) continue;
        timing = { start: start, end: end };
      }
      if (timing && body.length) {
        out.push({ start: timing.start, end: timing.end, text: body.join('\n') });
      }
    }
    return out;
  }

  function get(url, cb) {
    /* A data: URL is how an ad period carries its empty placeholder. XHR can
       fetch one, but decoding it here avoids a request per ad per language. */
    var m = /^data:[^,]*;base64,(.*)$/.exec(url);
    if (m) {
      try { cb(null, w.atob ? w.atob(m[1]) : ''); } catch (e) { cb('bad data url'); }
      return;
    }
    if (/^data:/.test(url)) {
      cb(null, decodeURIComponent(url.split(',')[1] || ''));
      return;
    }
    var x = new XMLHttpRequest();
    x.open('GET', url, true);
    x.timeout = 20000;
    x.onload = function () {
      if (x.status >= 200 && x.status < 300) cb(null, x.responseText);
      else cb('HTTP ' + x.status);
    };
    x.onerror = function () { cb('network error'); };
    x.ontimeout = function () { cb('timeout'); };
    try { x.send(); } catch (e) { cb('send threw: ' + e.message); }
  }

  /* A set of language tracks on one video element.
   *
   * Tracks are created once and kept for the life of the playback, even
   * while a period contributes no cues. An ad period serves a bare WEBVTT
   * header on purpose, so that the track -- and the viewer's choice of it --
   * survives the break. Rebuilding the list per period makes the menu
   * flicker mid-ad and loses the selection. */
  function Tracks(video, log, onChange) {
    this.video = video;
    this.log = log || function () {};
    this.onChange = onChange || function () {};
    this.byLang = {};
    this.order = [];
    this.selected = null;
  }

  Tracks.prototype.ensure = function (lang, label) {
    if (this.byLang[lang]) return this.byLang[lang];
    var track;
    try {
      track = this.video.addTextTrack('subtitles', label || lang, lang);
    } catch (e) {
      this.log('WARN addTextTrack(' + lang + ') threw: ' + (e.name || e));
      return null;
    }
    track.mode = 'hidden';
    this.byLang[lang] = { lang: lang, label: label || lang, track: track, cues: 0 };
    this.order.push(lang);
    return this.byLang[lang];
  };

  /* Add cues at the times the payload gives. No offset, ever. */
  Tracks.prototype.add = function (lang, cues) {
    var entry = this.byLang[lang], i;
    if (!entry || !cues.length) return 0;
    var Cue = w.VTTCue || w.TextTrackCue;
    if (!Cue) { this.log('WARN no VTTCue on this device; subtitles unavailable'); return 0; }
    var added = 0;
    for (i = 0; i < cues.length; i++) {
      try {
        entry.track.addCue(new Cue(cues[i].start, cues[i].end, cues[i].text));
        added++;
      } catch (e) { /* a duplicate or an out-of-range cue; skip it */ }
    }
    entry.cues += added;
    return added;
  };

  /* Register a payload WITHOUT fetching it.
   *
   * Every language is declared so the menu is complete and stable across a
   * period boundary - the subtitles contract requires that - but only the
   * selected one is downloaded. Fetching all of them eagerly is what froze a
   * 2017 Samsung for ~20s at the end of the preroll: six languages x 81 cues
   * is six parallel XHRs competing with the content period's init and media
   * segments for a very small connection pool, plus ~500 VTTCue
   * constructions on the main thread, all at the exact moment the element
   * needed data to keep playing.
   *
   * Keyed by period so the same payload is never fetched twice and a
   * language selected mid-stream can still catch up on the periods it
   * missed. */
  Tracks.prototype.want = function (lang, key, url) {
    var entry = this.byLang[lang];
    if (!entry) return;
    if (!entry.pending) entry.pending = {};
    if (entry.pending[key] === undefined) entry.pending[key] = url;
  };

  /* Fetch whatever the selected language has not got yet. Safe to call
     repeatedly: each payload is dropped from `pending` as it is requested. */
  Tracks.prototype.loadSelected = function () {
    var lang = this.selected;
    if (!lang) return;                       /* off: download nothing */
    var entry = this.byLang[lang];
    if (!entry || !entry.pending) return;
    var self = this, key;
    for (key in entry.pending) {
      if (!entry.pending.hasOwnProperty(key)) continue;
      var url = entry.pending[key];
      if (!url) continue;
      entry.pending[key] = null;             /* claimed, so never twice */
      (function (k, u) {
        get(u, function (err, body) {
          if (err) { self.log('WARN subtitle ' + lang + ': ' + err); return; }
          var cues = parse(body);
          if (!cues.length) return;          /* an ad period's empty VTT */
          var n = self.add(lang, cues);
          if (n) self.log('subtitles ' + lang + ': +' + n + ' cues from "' + k + '"');
          self.onChange(self.list());
        });
      })(key, url);
    }
  };

  /* One language shown, the rest hidden. `null` means off. Selecting a
     language is also what triggers its download. */
  Tracks.prototype.select = function (lang) {
    var k;
    for (k in this.byLang) {
      if (!this.byLang.hasOwnProperty(k)) continue;
      this.byLang[k].track.mode = (k === lang) ? 'showing' : 'hidden';
    }
    this.selected = lang || null;
    this.log('subtitles: ' + (lang ? lang : 'off'));
    this.loadSelected();
  };

  Tracks.prototype.list = function () {
    var out = [], i;
    for (i = 0; i < this.order.length; i++) {
      var e = this.byLang[this.order[i]];
      out.push({ lang: e.lang, label: e.label, cues: e.cues });
    }
    return out;
  };

  w.KissText = { parse: parse, get: get, Tracks: Tracks };
})(window);
