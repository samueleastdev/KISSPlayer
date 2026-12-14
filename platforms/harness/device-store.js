/* Where the device profile is kept, on this platform. ES5 only.
 *
 * contracts/device-profile is a pure fold: evidence in, a new profile out,
 * and no storage anywhere in it. Storage is the part that is genuinely
 * per-platform - localStorage here, a registry section on Roku, UserDefaults
 * on Apple - so it lives in the app rather than the player, which is the one
 * thing contracts/player-api says an application may be asked for.
 *
 * Deliberately tiny and deliberately forgiving: a television with storage
 * disabled, a private window, a quota-full origin. A profile that cannot be
 * read is the same as a device nobody has tested, and that is a supported
 * state rather than an error.
 */
(function (w) {
  'use strict';

  var KEY = 'kiss.deviceProfile';

  function load() {
    try {
      var raw = w.localStorage.getItem(KEY);
      return raw ? JSON.parse(raw) : null;
    } catch (e) {
      /* No storage, no profile, no problem. The player applies its own
         defaults, which is exactly what it does for a set nobody has run. */
      return null;
    }
  }

  function save(profile) {
    try {
      w.localStorage.setItem(KEY, JSON.stringify(profile));
      return true;
    } catch (e) {
      return false;
    }
  }

  function clear() {
    try { w.localStorage.removeItem(KEY); return true; } catch (e) { return false; }
  }

  /* What the player needs to identify this set. A firmware update must
     invalidate the profile, so the version is part of the key rather than a
     field inside it. */
  function platform(caps) {
    var p = (caps && caps.platform) || {};
    return { name: p.name || 'unknown', version: p.version || 'unknown',
             model: p.model || p.name || 'unknown' };
  }

  w.KissDeviceStore = { load: load, save: save, clear: clear, platform: platform, KEY: KEY };
})(window);
