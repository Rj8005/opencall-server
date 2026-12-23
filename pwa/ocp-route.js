/**
 * ocp-route.js — the call routing decision, as a pure function (no DOM, no network).
 *
 *   decide(input, { myOcp, phoneMap })  ->  { route, ... }
 *
 *   route 'sip'     input is a phone number (E.164): ALWAYS a paid SIP call. phoneMap, if any
 *                   (number -> ocp, e.g. from an old directory), is deliberately ignored: a
 *                   number is never resolved to an OCP account.
 *   route 'ocp'     input is a full ocp:<64 hex> address        -> { ocp }
 *   route 'handle'  input is @username (needs a directory lookup) -> { handle }
 *   route 'abort'   the target is the caller's own account, or unusable -> { reason }
 *
 *   afterResolve(ocp, { myOcp }) re-checks a handle once it resolved to an address.
 */
(function (root) {
  'use strict';
  var OCP_RE = /^ocp:[0-9a-f]{64}$/i;
  var HANDLE_RE = /^@?[a-z0-9_]{3,20}$/i;

  function normalizeE164(s) {
    var t = String(s == null ? '' : s).trim();
    if (t.charAt(0) !== '+') return null;
    var d = t.replace(/\D/g, '');
    return d.length >= 8 && d.length <= 15 ? '+' + d : null;
  }

  function same(a, b) { return !!a && !!b && String(a).toLowerCase() === String(b).toLowerCase(); }

  function decide(input, ctx) {
    ctx = ctx || {};
    var s = String(input == null ? '' : input).trim();
    if (!s) return { route: 'abort', reason: 'empty' };
    if (OCP_RE.test(s)) {
      if (same(s, ctx.myOcp)) return { route: 'abort', reason: 'self' };
      return { route: 'ocp', ocp: s.toLowerCase() };
    }
    if (s.charAt(0) === '@') {
      return HANDLE_RE.test(s) ? { route: 'handle', handle: s.slice(1).toLowerCase() } : { route: 'abort', reason: 'bad_handle' };
    }
    var e164 = normalizeE164(s);
    if (e164) return { route: 'sip', e164: e164 };          // never looked up in ctx.phoneMap
    return { route: 'abort', reason: 'unrecognized' };
  }

  function afterResolve(ocp, ctx) {
    if (!OCP_RE.test(String(ocp || ''))) return { route: 'abort', reason: 'unresolved' };
    if (same(ocp, (ctx || {}).myOcp)) return { route: 'abort', reason: 'self' };
    return { route: 'ocp', ocp: String(ocp).toLowerCase() };
  }

  // ── S12 contact link / QR ────────────────────────────────────
  // Writer: only "ocp://contact?o=<ocp>&u=<username>" (u omitted when there is no username; no keys).
  function contactLink(ocp, username) {
    if (!OCP_RE.test(String(ocp || ''))) return null;
    var out = 'ocp://contact?o=' + encodeURIComponent(String(ocp).toLowerCase());
    var u = String(username || '').replace(/^@/, '').toLowerCase();
    if (/^[a-z0-9_]{3,20}$/.test(u)) out += '&u=' + encodeURIComponent(u);
    return out;
  }

  // Parser: S12, plus the older formats — https://<host>/?add=<@name|ocp>, https://<host>/u/<name>,
  // a bare ocp:<64 hex>, @name or name.  -> { ocp?, username? } or null
  function parseContact(raw) {
    var s = String(raw == null ? '' : raw).trim();
    var m = /^ocp:\/\/contact\?(.*)$/i.exec(s);
    if (m) {
      var q = new URLSearchParams(m[1]);
      var o = (q.get('o') || '').trim().toLowerCase(), u = (q.get('u') || '').replace(/^@/, '').trim().toLowerCase();
      var res = {};
      if (OCP_RE.test(o)) res.ocp = o;
      if (/^[a-z0-9_]{3,20}$/.test(u)) res.username = u;
      return res.ocp || res.username ? res : null;
    }
    if (/^https?:\/\//i.test(s)) {
      try {
        var url = new URL(s);
        var add = url.searchParams.get('add');
        var p = /^\/u\/([a-z0-9_]{3,20})\/?$/i.exec(url.pathname);
        s = add || (p ? p[1] : '');
      } catch (e) { return null; }
    }
    s = s.trim();
    if (OCP_RE.test(s)) return { ocp: s.toLowerCase() };
    var name = s.replace(/^@/, '').toLowerCase();
    return /^[a-z0-9_]{3,20}$/.test(name) ? { username: name } : null;
  }

  var api = { contactLink: contactLink, parseContact: parseContact, decide: decide, afterResolve: afterResolve, normalizeE164: normalizeE164 };
  root.OcpRoute = api;
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
})(typeof self !== 'undefined' ? self : globalThis);
