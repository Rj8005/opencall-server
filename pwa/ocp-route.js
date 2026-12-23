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

  var api = { decide: decide, afterResolve: afterResolve, normalizeE164: normalizeE164 };
  root.OcpRoute = api;
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
})(typeof self !== 'undefined' ? self : globalThis);
