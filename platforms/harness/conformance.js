/* MSE behaviour conformance. ES5 only, callbacks only, XHR not fetch.
 *
 * Every test here exists to answer an open question in
 * docs/architecture/compatibility.md §5. Those are hypotheses about what old
 * TVs do; this file is how they become facts or get deleted.
 *
 * Fixture: DASH-IF / Akamai Big Buck Bunny 320x180 200k. Public, CORS *,
 * 705-byte init plus ~92KB 4-second segments. Verified 2026-11-27.
 */
(function (w) {
  'use strict';

  var BASE = 'https://dash.akamaized.net/akamai/bbb_30fps';
  var V_INIT = BASE + '/bbb_30fps_320x180_200k/bbb_30fps_320x180_200k_0.m4v';
  var V_SEG  = BASE + '/bbb_30fps_320x180_200k/bbb_30fps_320x180_200k_1.m4v';
  var V_SEG2 = BASE + '/bbb_30fps_320x180_200k/bbb_30fps_320x180_200k_2.m4v';
  var V_MIME = 'video/mp4; codecs="avc1.64000d"';

  /* THE HEAVY FIXTURE, for the capacity test only.
   *
   * The 200kbps clip above is right for every other test here: small, fast,
   * and playable on anything. It is the WRONG fixture for finding a buffer
   * ceiling, because at ~92KB a segment a capable device reaches the test's
   * own append limit long before it reaches its memory limit - measured on
   * Chrome, 13.87 MB held with no quota error, which teaches nothing.
   *
   * This is the same asset at 1080p: 1.58MB a segment, seventeen times the
   * bytes per append, so a real ceiling arrives seventeen times sooner. It
   * costs ONE extra download, because the capacity test appends the same
   * segment over and over with a moving timestampOffset.
   *
   * Only used when the light pass finds no limit, and only when the device
   * says it can take the codec. A constrained television fails at 200kbps
   * and never gets here. contracts/device-profile. */
  var HI = BASE + '/bbb_30fps_1920x1080_8000k/bbb_30fps_1920x1080_8000k';
  var HI_INIT = HI + '_0.m4v';
  var HI_SEG  = HI + '_1.m4v';
  var HI_MIME = 'video/mp4; codecs="avc1.640028"';
  var SEG_DUR = 4;            /* seconds per fixture segment */

  var CAPACITY_MAX_APPENDS = 150;   /* 600s ceiling: stop before a desktop runs all day */
  var CAPACITY_MAX_MS = 45000;

  function get(url, cb) {
    var x = new XMLHttpRequest();
    x.open('GET', url, true);
    x.responseType = 'arraybuffer';
    x.timeout = 20000;
    x.onload = function () {
      if (x.status >= 200 && x.status < 300) cb(null, x.response);
      else cb('HTTP ' + x.status);
    };
    x.onerror = function () { cb('network error (CORS?)'); };
    x.ontimeout = function () { cb('timeout'); };
    try { x.send(); } catch (e) { cb('send threw: ' + e.message); }
  }

  function ranges(sb) {
    var out = [], i, b;
    try { b = sb.buffered; } catch (e) { return out; }
    for (i = 0; i < b.length; i++) out.push([+b.start(i).toFixed(3), +b.end(i).toFixed(3)]);
    return out;
  }
  function bufferedSeconds(sb) {
    var r = ranges(sb), t = 0, i;
    for (i = 0; i < r.length; i++) t += r[i][1] - r[i][0];
    return +t.toFixed(2);
  }

  /* Open a MediaSource and hand back the SourceBuffer. */
  function openMse(mime, cb) {
    if (typeof w.MediaSource !== 'function') { cb('no MediaSource'); return; }
    var ms, url, video, t0 = Date.now(), settled = false;
    try {
      ms = new MediaSource();
      video = document.createElement('video');
      video.muted = true;
      url = URL.createObjectURL(ms);
      video.src = url;
    } catch (e) { cb('construct: ' + e.message); return; }

    var timer = setTimeout(function () {
      if (settled) return; settled = true;
      cb('sourceopen did not fire within 5000ms');
    }, 5000);

    ms.addEventListener('sourceopen', function () {
      if (settled) return; settled = true;
      clearTimeout(timer);
      var sb;
      try { sb = ms.addSourceBuffer(mime); }
      catch (e) { cb('addSourceBuffer: ' + e.message); return; }
      cb(null, {
        ms: ms, sb: sb, video: video,
        openMs: Date.now() - t0,
        dispose: function () {
          try { if (ms.readyState === 'open') ms.endOfStream(); } catch (e) {}
          try { video.removeAttribute('src'); video.load(); } catch (e) {}
          try { URL.revokeObjectURL(url); } catch (e) {}
        }
      });
    }, false);
  }

  /* Append and wait for updateend. Reports elapsed ms, or the error name. */
  function append(sb, data, cb) {
    var t0 = Date.now(), settled = false;
    function onEnd() { if (settled) return; settled = true; cleanup(); cb(null, Date.now() - t0); }
    function onErr() { if (settled) return; settled = true; cleanup(); cb('error event on SourceBuffer'); }
    function cleanup() {
      try { sb.removeEventListener('updateend', onEnd); sb.removeEventListener('error', onErr); } catch (e) {}
    }
    sb.addEventListener('updateend', onEnd, false);
    sb.addEventListener('error', onErr, false);
    try { sb.appendBuffer(data); }
    catch (e) { settled = true; cleanup(); cb(e.name || String(e.message || e)); return; }
    setTimeout(function () {
      if (settled) return; settled = true; cleanup(); cb('updateend did not fire within 15000ms');
    }, 15000);
  }

  function remove(sb, start, end, cb) {
    var t0 = Date.now(), settled = false;
    function onEnd() { if (settled) return; settled = true;
      try { sb.removeEventListener('updateend', onEnd); } catch (e) {}
      cb(null, Date.now() - t0);
    }
    sb.addEventListener('updateend', onEnd, false);
    try { sb.remove(start, end); }
    catch (e) { settled = true; try { sb.removeEventListener('updateend', onEnd); } catch (e2) {} cb(e.name || e.message); return; }
    setTimeout(function () { if (settled) return; settled = true; cb('remove updateend did not fire'); }, 15000);
  }

  /* ----------------------------------------------------------------- */

  /* onObservation is optional: a host that wants the capacity result
     remembered passes one, and contracts/device-profile folds it. A host that
     does not still gets the panel exactly as before. */
  function run(onProgress, onDone, onObservation) {
    var tests = [];
    function record(name, pass, detail, answers) {
      tests.push({ name: name, pass: pass, detail: detail, answers: answers || null });
      onProgress(tests);
    }

    var init = null, seg = null, seg2 = null;
    var hiInit = null, hiSeg = null;

    get(V_INIT, function (e1, a) {
      if (e1) { record('fetch fixture init', false, e1); onDone(tests); return; }
      init = a;
      record('fetch fixture init', true, a.byteLength + ' bytes');

      get(V_SEG, function (e2, b) {
        if (e2) { record('fetch fixture segment', false, e2); onDone(tests); return; }
        seg = b;
        record('fetch fixture segment', true, b.byteLength + ' bytes, ' + SEG_DUR + 's');

        get(V_SEG2, function (e3, c) {
          seg2 = e3 ? null : c;
          record('fetch second segment', !e3, e3 || (c.byteLength + ' bytes'));
          testBasics();
        });
      });
    });

    /* 1-5: open, append, buffered, timestampOffset, gaps */
    function testBasics() {
      openMse(V_MIME, function (err, h) {
        if (err) { record('open MediaSource + SourceBuffer', false, err); onDone(tests); return; }
        record('open MediaSource + SourceBuffer', true, 'sourceopen in ' + h.openMs + 'ms');

        append(h.sb, init, function (ae, ms1) {
          if (ae) { record('append init segment', false, ae); h.dispose(); onDone(tests); return; }
          record('append init segment', true, ms1 + 'ms');

          append(h.sb, seg, function (be, ms2) {
            if (be) { record('append media segment', false, be); h.dispose(); onDone(tests); return; }
            var buf = bufferedSeconds(h.sb);
            record('append media segment', true, ms2 + 'ms, buffered ' + buf + 's ' + JSON.stringify(ranges(h.sb)));
            record('buffered populated at updateend', buf > 0,
                   buf > 0 ? buf + 's visible immediately' : 'buffered still empty after updateend',
                   'Whether buffered is trustworthy the moment updateend fires.');

            /* A second appendBuffer while the first is still updating must throw
               InvalidStateError. That is the whole justification for the
               serialised append queue, so it is worth proving per device.

               It must be attempted SYNCHRONOUSLY after the first append —
               desktop Chrome completes a 92KB append in under a millisecond,
               so testing it from an updateend callback tests nothing. */
            var verdict, detail;
            try {
              h.sb.appendBuffer(seg);
              if (!h.sb.updating) {
                verdict = null;
                detail = 'inconclusive: the first append completed synchronously, so there was no updating window to collide with';
              } else {
                try {
                  h.sb.appendBuffer(seg);
                  verdict = false;
                  detail = 'second appendBuffer did NOT throw while updating — this device tolerates overlapping appends';
                } catch (e2) {
                  verdict = (e2.name === 'InvalidStateError');
                  detail = e2.name + (verdict ? '' : ' (expected InvalidStateError)');
                }
              }
            } catch (e1) {
              verdict = null;
              detail = 'inconclusive: the first append threw ' + (e1.name || e1.message);
            }
            record('appendBuffer while updating throws', verdict === null ? true : verdict, detail,
                   verdict === false
                     ? 'This device does not enforce MSE serialisation. The append queue is still required — but a bug in it will not surface here, so it has to be caught by tests rather than by the platform.'
                     : 'The justification for the serialised append queue.');

            waitQuiet(h.sb, function () { testOffsetAndGap(h); });
          });
        });
      });
    }

    function waitQuiet(sb, cb) {
      if (!sb.updating) { cb(); return; }
      var f = function () { try { sb.removeEventListener('updateend', f); } catch (e) {} cb(); };
      sb.addEventListener('updateend', f, false);
    }

    /* timestampOffset is the mechanism behind every period transition. */
    function testOffsetAndGap(h) {
      var before = bufferedSeconds(h.sb);
      var offsetOk = true;
      try { h.sb.timestampOffset = 100; } catch (e) { offsetOk = false; }

      if (!offsetOk) {
        record('timestampOffset writable', false, 'assignment threw',
               'Period transitions and multi-period ads depend on this.');
        testRemove(h);
        return;
      }

      append(h.sb, seg2 || seg, function (e, ms) {
        if (e) {
          record('append at timestampOffset=100', false, e,
                 'Period transition mechanism. A failure here means multi-period ads cannot work on this device.');
          testRemove(h);
          return;
        }
        var r = ranges(h.sb);
        var shifted = false, i;
        for (i = 0; i < r.length; i++) if (r[i][0] >= 99) shifted = true;
        record('append at timestampOffset=100', shifted,
               ms + 'ms, ranges ' + JSON.stringify(r),
               'Period transition mechanism, and whether a deliberate gap yields two ranges.');
        record('deliberate gap yields separate ranges', r.length >= 2,
               r.length + ' range(s) — ' + (r.length >= 2 ? 'gap preserved' : 'ranges coalesced or offset ignored'),
               'Gap detection depends on buffered reporting a real discontinuity.');
        testRemove(h);
      });
    }

    /* The webOS hypothesis: does remove() actually shrink buffered by updateend? */
    function testRemove(h) {
      var before = bufferedSeconds(h.sb);
      remove(h.sb, 0, 1000, function (e, ms) {
        if (e) { record('remove() shrinks buffered', false, e); testCapacity(h); return; }
        var after = bufferedSeconds(h.sb);
        record('remove() shrinks buffered by updateend', after < before,
               before + 's -> ' + after + 's in ' + ms + 'ms',
               'compatibility.md §5 hypothesis: "webOS <=5 remove() resolves before memory is released." ' +
               'If buffered does not shrink here, eviction must verify rather than trust updateend.');
        testCapacity(h);
      });
    }

    /* The headline test: how many BYTES will this device actually hold?
     *
     * Two passes. The light one answers for a constrained set, which will
     * refuse long before the test's own limit. If it does not refuse, the
     * heavy one asks the question again with seventeen times the bytes per
     * append, because "no limit found" is not an answer - it is the test
     * being too small to find one. */
    function testCapacity(h, heavy) {
      var useInit = heavy ? hiInit : init;
      var useSeg = heavy ? hiSeg : seg;
      var useMime = heavy ? HI_MIME : V_MIME;
      var label = heavy ? 'buffer capacity (video, 8Mbps 1920x1080)'
                        : 'buffer capacity (video, 200kbps 320x180)';
      h.dispose();
      openMse(useMime, function (err, h2) {
        if (err) { record(label, false, err); onDone(tests); return; }
        append(h2.sb, useInit, function (ie) {
          if (ie) { record(label, false, 'init append failed: ' + ie); h2.dispose(); onDone(tests); return; }

          var n = 0, t0 = Date.now(), lastErr = null;
          function step() {
            if (n >= CAPACITY_MAX_APPENDS || (Date.now() - t0) > CAPACITY_MAX_MS) {
              finishCapacity(h2, n, bufferedSeconds(h2.sb), 'ceiling reached (test cap, not a device limit)', heavy, useSeg, label);
              return;
            }
            try { h2.sb.timestampOffset = n * SEG_DUR; }
            catch (e) { finishCapacity(h2, n, bufferedSeconds(h2.sb), 'timestampOffset threw: ' + e.name, heavy, useSeg, label); return; }

            append(h2.sb, useSeg, function (e) {
              if (e) {
                lastErr = e;
                finishCapacity(h2, n, bufferedSeconds(h2.sb), String(e), heavy, useSeg, label);
                return;
              }
              n++;
              step();
            });
          }
          step();
        });
      });
    }

    function finishCapacity(h, appends, seconds, why, heavy, usedSeg, label) {
      var quota = /Quota/i.test(why);

      /* THE BYTES, WHICH ARE THE PART THAT TRANSFERS.
       *
       * This test runs against a 200kbps fixture, so the SECONDS it reports
       * are only true of a 200kbps stream - about thirty times optimistic
       * against a real 6Mbps programme. The byte count is exact here,
       * because every append was the same fixture segment, and a byte
       * ceiling survives a change of bitrate where a seconds one does not.
       * contracts/device-profile. */
      var bytes = usedSeg ? appends * usedSeg.byteLength : 0;

      record(label, true,
             seconds + 's held across ' + appends + ' appends' +
             (bytes ? ' (' + Math.round(bytes / 1024) + ' KiB)' : '') +
             ' — stopped because: ' + why,
             quota
               ? 'QuotaExceededError at ' + Math.round(bytes / 1024) + ' KiB. That BYTE figure is the real cap and it is what gets remembered: a figure in SECONDS is only true of the bitrate it was measured at, and would be wildly optimistic on a 6Mbps programme.'
               : (heavy
                   ? 'No quota error even at 8Mbps, so this device holds at least ' + Math.round(bytes / 1024) + ' KiB. That is a floor, not a cap, and nothing is recorded as a limit.'
                   : 'No quota error at 200kbps before the test ceiling. Re-running at 8Mbps to find the real cap.'));

      /* Published rather than printed. This number used to exist only as a
         sentence for a human to read and act on, and nobody ever did.
         contracts/device-profile is where it goes now. */
      if (typeof onObservation === 'function' && bytes > 0) {
        onObservation({ kind: quota ? 'quota' : 'held', bytes: bytes, seconds: seconds });
      }

      /* NO LIMIT FOUND IS NOT AN ANSWER. If the light pass ran out of test
         before the device ran out of memory, ask again with seventeen times
         the bytes per append. Only once, only when the device says it can
         take the codec, and never after a real refusal - a set that already
         said no does not need asking louder. */
      if (!quota && !heavy && canPlayHeavy()) {
        loadHeavy(function (ok) {
          if (!ok) { h.dispose(); onDone(tests); return; }
          testCapacity(h, true);
        });
        return;
      }

      h.dispose();
      onDone(tests);
    }

    function canPlayHeavy() {
      try {
        return !!(w.MediaSource && w.MediaSource.isTypeSupported &&
                  w.MediaSource.isTypeSupported(HI_MIME));
      } catch (e) { return false; }
    }

    /* One extra download, not one per append: the capacity test appends the
       same segment repeatedly with a moving timestampOffset. */
    function loadHeavy(cb) {
      if (hiInit && hiSeg) { cb(true); return; }
      get(HI_INIT, function (e1, a) {
        if (e1) { cb(false); return; }
        get(HI_SEG, function (e2, b) {
          if (e2) { cb(false); return; }
          hiInit = a; hiSeg = b; cb(true);
        });
      });
    }
  }

  w.KissConformance = { run: run };
})(window);
