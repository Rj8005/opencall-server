/* Vercel Web Analytics, off by default.
   Loaded only on the public information pages (never on the app, call or message screens).
   Turn on by setting OCP_ANALYTICS = true below; nothing is requested while it is false. */
(function (w, d) {
  'use strict';
  var OCP_ANALYTICS = false;
  if (!OCP_ANALYTICS) return;
  w.va = w.va || function () { (w.vaq = w.vaq || []).push(arguments); };
  var s = d.createElement('script');
  s.defer = true;
  s.src = '/_vercel/insights/script.js';
  d.head.appendChild(s);
})(window, document);
