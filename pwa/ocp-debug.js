/* Debug logging is off in production. Load this before any other script.
   console.log / info / debug are silent unless window.OCP_DEBUG is true (set it in the dev console to debug).
   Never log keys, the 12 words, passwords, tokens or SIP credentials, even in debug mode. */
(function (w) {
  'use strict';
  w.OCP_DEBUG = false;
  var c = w.console;
  if (!c) return;
  ['log', 'info', 'debug'].forEach(function (k) {
    var orig = c[k];
    if (typeof orig !== 'function') return;
    c[k] = function () { if (w.OCP_DEBUG) return orig.apply(c, arguments); };
  });
})(typeof window !== 'undefined' ? window : self);
