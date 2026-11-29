/* Chapters from the OTNet sidecar metadata.
 *
 * The file describes the ORIGINAL asset, so every `time` in it is source
 * time while the bar a mark is drawn on counts the ads too. Converted on
 * the way out with sourceToStitched -- the opposite direction to a BIF, and
 * the reason timebase has both. contracts/thumbnail-scrubbing.
 *
 * Shape: sections[] each with items[] of { title, time, duration }. The
 * sections are the grouping; the items are the chapters.
 */
(function (w) {
  'use strict';

  function fromMetadata(doc, breaks) {
    var out = [], s, i, section, item, stitched;
    var sections = (doc && doc.sections) || [];
    for (s = 0; s < sections.length; s++) {
      section = sections[s];
      for (i = 0; i < (section.items || []).length; i++) {
        item = section.items[i];
        if (typeof item.time !== 'number' || !item.title) continue;
        stitched = w.KissTimebase.sourceToStitched(item.time, breaks || []);
        if (stitched === null) continue;
        out.push({ title: item.title, start: stitched });
      }
    }
    return out.sort(function (a, b) { return a.start - b.start; });
  }

  /* Fetch and convert. Calls back with [] for anything unusable: a title
     with no chapters shows none, which is the honest answer. */
  function load(url, breaks, done) {
    var x = new XMLHttpRequest();
    x.open('GET', url, true);
    x.onload = function () {
      if (x.status < 200 || x.status >= 300) { done([]); return; }
      var doc;
      try { doc = JSON.parse(x.responseText); } catch (e) { done([]); return; }
      done(fromMetadata(doc, breaks));
    };
    x.onerror = function () { done([]); };
    x.send();
  }

  w.KissChapters = { fromMetadata: fromMetadata, load: load };
})(window);
