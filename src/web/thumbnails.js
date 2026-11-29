/* Scrub thumbnails from a BIF, indexed the only way that is correct under
 * server-stitched ads.
 *
 * The port of src/apple/KissPlayerKit/ThumbnailIndex.swift, and it keeps that
 * file's one structural decision: the ONLY lookup takes stitched time and
 * converts internally. A BIF is keyed by source time -- the programme without
 * its ads -- while the playhead reads stitched, so handing the playhead
 * straight to a BIF is correct on every clear asset and wrong on every
 * stitched one, by an amount that grows at each break. There is deliberately
 * no index-by-seconds entry point, so no caller can forget the conversion.
 *
 * ES5 and no dependencies, like everything else that has to run on Chrome 38.
 */
(function (w) {
  'use strict';

  var HEADER = 64;
  var MAGIC = [0x89, 0x42, 0x49, 0x46, 0x0d, 0x0a, 0x1a, 0x0a];

  function u32(bytes, at) {
    return ((bytes[at]) | (bytes[at + 1] << 8) |
            (bytes[at + 2] << 16) | (bytes[at + 3] << 24)) >>> 0;
  }

  /* Parse an ArrayBuffer. Returns null for anything that is not a BIF, which
     is not an error: plenty of titles have no thumbnails. */
  function parse(buffer) {
    var bytes = new Uint8Array(buffer), i;
    if (bytes.length <= HEADER) return null;
    for (i = 0; i < MAGIC.length; i++) if (bytes[i] !== MAGIC[i]) return null;

    var count = u32(bytes, 12);
    var ms = u32(bytes, 16);
    if (!count || !ms) return null;

    var raw = [], cursor = HEADER;
    for (i = 0; i < count; i++) {
      raw.push([u32(bytes, cursor), u32(bytes, cursor + 4)]);
      cursor += 8;
    }
    /* The last index entry is a sentinel whose offset is end of file; it is
       what gives the final frame its length. */
    var endOffset = u32(bytes, cursor + 4);

    var frames = [];
    for (i = 0; i < raw.length; i++) {
      var offset = raw[i][1];
      var next = (i + 1 < raw.length) ? raw[i + 1][1] : endOffset;
      var size = next - offset;
      if (size <= 0 || offset + size > bytes.length) return null;
      frames.push({ at: offset, size: size });
    }

    return {
      count: frames.length,
      interval: ms / 1000,

      /* A blob URL for the frame at a position on the STITCHED timeline, or
         null when there is no frame to show -- which includes every position
         inside an ad break, because an ad is not in the programme's BIF. */
      urlAtStitched: function (stitched, breaks) {
        var source = w.KissTimebase.stitchedToSource(stitched, breaks || []);
        if (source === null) return null;
        var index = Math.floor(source / this.interval);
        if (index < 0) index = 0;
        if (index > frames.length - 1) index = frames.length - 1;
        var f = frames[index];
        return URL.createObjectURL(
          new Blob([bytes.subarray(f.at, f.at + f.size)], { type: 'image/jpeg' })
        );
      }
    };
  }

  /* Fetch and parse. Calls back with null on anything that is not usable. */
  function load(url, done) {
    var x = new XMLHttpRequest();
    x.open('GET', url, true);
    x.responseType = 'arraybuffer';
    x.onload = function () {
      if (x.status < 200 || x.status >= 300 || !x.response) { done(null); return; }
      done(parse(x.response));
    };
    x.onerror = function () { done(null); };
    x.send();
  }

  w.KissThumbnails = { parse: parse, load: load };
})(window);
