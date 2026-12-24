/* Client error beacon. window.onerror / unhandledrejection -> one small JSON POST to the signal server.
   Sends ONLY: message (scrubbed, <= 200 chars), file:line, app version, user agent. No user content.
   <= 2 KB, at most 5 per minute, silent no-op on any failure. Pure helpers are exported for node tests. */
(function (root) {
  'use strict';
  var ENDPOINT = 'https://signal.opencall.space/client-error';
  var VERSION = 'web-1.0.0';
  var MAX_BYTES = 2048, MAX_PER_MIN = 5, WINDOW_MS = 60000;

  // Remove anything that could be user content from an error message.
  function scrub(s) {
    s = String(s == null ? '' : s);
    s = s.replace(/ocp:[0-9a-fA-F]{16,}/g, 'ocp:<id>')
         .replace(/[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}/g, '<email>')
         .replace(/https?:\/\/[^\s"')]+/g, function (u) { return u.replace(/[?#].*$/, ''); })
         .replace(/\+?\d[\d\s().-]{6,}\d/g, '<num>')
         .replace(/[A-Za-z0-9+\/_-]{32,}={0,2}/g, '<blob>')
         .replace(/\s+/g, ' ').trim();
    return s.slice(0, 200);
  }
  // 'https://opencall.space/index.html?x=1' -> 'index.html'
  function fileName(f) {
    f = String(f == null ? '' : f).replace(/[?#].*$/, '');
    var i = f.lastIndexOf('/');
    return (i >= 0 ? f.slice(i + 1) : f).slice(0, 60);
  }
  // info: { message, file, line, col } ; ctx: { version, ua }
  function buildReport(info, ctx) {
    info = info || {}; ctx = ctx || {};
    var r = {
      message: scrub(info.message),
      at: fileName(info.file) + ':' + (parseInt(info.line, 10) || 0),
      v: String(ctx.version || VERSION).slice(0, 40),
      ua: String(ctx.ua || '').slice(0, 200)
    };
    var json = JSON.stringify(r);
    while (json.length > MAX_BYTES && r.message.length > 0) { r.message = r.message.slice(0, Math.max(0, r.message.length - 50)); json = JSON.stringify(r); }
    return json;
  }
  // Sliding-window limiter: allow() true at most `max` times per `windowMs`.
  function makeLimiter(max, windowMs, now) {
    var stamps = [];
    return function allow() {
      var t = (now || Date.now)();
      stamps = stamps.filter(function (s) { return t - s < windowMs; });
      if (stamps.length >= max) return false;
      stamps.push(t); return true;
    };
  }
  var allow = makeLimiter(MAX_PER_MIN, WINDOW_MS);

  function send(info) {
    try {
      if (!allow()) return;
      var body = buildReport(info, { version: root.OCP_VERSION, ua: root.navigator && root.navigator.userAgent });
      if (typeof fetch !== 'function') return;
      // text/plain keeps this a "simple" request (no CORS preflight); the server parses the JSON itself.
      fetch(ENDPOINT, { method: 'POST', headers: { 'Content-Type': 'text/plain;charset=UTF-8' }, body: body, keepalive: true, credentials: 'omit', mode: 'cors' })
        .then(function () {}, function () {});
    } catch (e) {}
  }
  function install() {
    if (!root.addEventListener) return;
    root.addEventListener('error', function (ev) {
      send({ message: ev && ev.message, file: ev && ev.filename, line: ev && ev.lineno, col: ev && ev.colno });
    });
    root.addEventListener('unhandledrejection', function (ev) {
      var r = ev && ev.reason;
      send({ message: (r && r.message) || String(r), file: (r && r.fileName) || '', line: (r && r.lineNumber) || 0 });
    });
  }

  var api = { scrub: scrub, buildReport: buildReport, makeLimiter: makeLimiter, fileName: fileName, ENDPOINT: ENDPOINT, install: install };
  root.OcpErrors = api;
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  else install();
})(typeof self !== 'undefined' ? self : globalThis);
