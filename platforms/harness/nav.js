/* Spatial D-pad navigation. ES5 only.
 *
 * TVs have no pointer. Rather than maintaining a focus graph by hand, pick the
 * nearest focusable element in the pressed direction by geometry — it stays
 * correct when panels change, which a hand-maintained graph does not.
 *
 * Remote key codes differ per vendor, hence the extra codes below: 461 is Back
 * on webOS, 10009 is Return on Tizen, 8 is Back on some Android TV remotes.
 */
(function (w, d) {
  'use strict';

  function focusable() {
    var all = d.querySelectorAll('[data-nav]');
    var out = [], i, el;
    for (i = 0; i < all.length; i++) {
      el = all[i];
      // offsetParent is null for anything inside a hidden panel.
      if (el.offsetParent !== null && !el.disabled) out.push(el);
    }
    return out;
  }

  function centre(el) {
    var r = el.getBoundingClientRect();
    return { x: r.left + r.width / 2, y: r.top + r.height / 2, r: r };
  }

  function best(from, dir) {
    var list = focusable(), c0 = centre(from);
    var winner = null, winnerCost = Infinity, i, c, dx, dy, along, across, cost;

    for (i = 0; i < list.length; i++) {
      if (list[i] === from) continue;
      c = centre(list[i]);
      dx = c.x - c0.x;
      dy = c.y - c0.y;

      if (dir === 'left')  { along = -dx; across = Math.abs(dy); }
      else if (dir === 'right') { along = dx; across = Math.abs(dy); }
      else if (dir === 'up')    { along = -dy; across = Math.abs(dx); }
      else                      { along = dy; across = Math.abs(dx); }

      if (along <= 2) continue;               // not in that direction
      // Distance along the axis, penalising drift across it. The 2x weight
      // keeps a long row from stealing focus from the obvious neighbour.
      cost = along + across * 2;
      if (cost < winnerCost) { winnerCost = cost; winner = list[i]; }
    }
    return winner;
  }

  function move(dir) {
    var cur = d.activeElement;
    var list = focusable();
    if (!cur || cur === d.body || !cur.hasAttribute || !cur.hasAttribute('data-nav')) {
      if (list.length) list[0].focus();
      return;
    }
    var next = best(cur, dir);
    if (next) { next.focus(); ensureVisible(next); }
  }

  /* Scroll focus into view.
   *
   * Without this, D-pad navigation moves focus to elements below the fold and
   * the page never moves — so the set looks frozen while it is in fact
   * working perfectly somewhere you cannot see. On a TV there is no scrollbar
   * to hint otherwise and no mouse wheel to recover with.
   *
   * Done by hand rather than with scrollIntoView({block:'nearest'}), whose
   * options object is Chrome 61 — later than every television here.
   * window.scrollTo and pageYOffset are ancient and safe. */
  function ensureVisible(el) {
    if (!el || !el.getBoundingClientRect) return;
    var r = el.getBoundingClientRect();
    var vh = w.innerHeight || d.documentElement.clientHeight;
    var y = w.pageYOffset || d.documentElement.scrollTop || 0;
    var top = 70;      // header
    var bottom = 110;  // fixed footer, plus breathing room
    if (r.bottom > vh - bottom) {
      w.scrollTo(0, y + (r.bottom - (vh - bottom)));
    } else if (r.top < top) {
      w.scrollTo(0, Math.max(0, y - (top - r.top)));
    }
  }

  d.addEventListener('keydown', function (e) {
    var k = e.keyCode;
    // Let the video element keep its own arrow handling when it has focus.
    if (d.activeElement && d.activeElement.tagName === 'VIDEO' && k !== 461 && k !== 10009 && k !== 8) return;

    if (k === 37) { move('left');  e.preventDefault(); }
    else if (k === 39) { move('right'); e.preventDefault(); }
    else if (k === 38) { move('up');    e.preventDefault(); }
    else if (k === 40) { move('down');  e.preventDefault(); }
    else if (k === 13) {
      // Suppress the native activation before synthesising one, or the
      // element is clicked twice: webOS fires its own click for Enter on a
      // <button>, and ours lands on top of it. Observed on a Chromium 53 LG
      // as every stream fetching its manifest twice.
      //
      // Synthesising rather than relying on the native click, because not
      // every remote produces one — some send keyCode 13 with no activation
      // behaviour at all.
      e.preventDefault();
      var el = d.activeElement;
      if (el && el.click) el.click();
    }
    else if (k === 461 || k === 10009 || k === 8) {
      // Back: move focus to the tab strip. But only swallow the key when it
      // actually moved something — if focus is already on the tab strip, let
      // the key through so the platform can close the app.
      //
      // Swallowing Back unconditionally traps the user on a TV: on Samsung,
      // Exit is a separate button that not every remote has, and on webOS
      // Back is the only way out. A harness you cannot leave is a harness
      // nobody runs twice.
      var cur = d.activeElement;
      if (cur && cur.className && cur.className.indexOf('tab') === 0) return;
      var t = d.querySelector('.tab.active') || d.querySelector('.tab');
      if (t) { t.focus(); e.preventDefault(); }
    }
  });

  w.KissNav = {
    focusFirst: function () {
      var l = focusable();
      if (l.length) l[0].focus();
    },
    ensureVisible: ensureVisible,
    toTop: function () { w.scrollTo(0, 0); }
  };
})(window, document);
