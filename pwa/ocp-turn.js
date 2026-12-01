/**
 * ocp-turn.js — short-lived TURN credentials.
 *
 * No TURN credential lives in the source. The page asks
 *   GET https://node.opencall.space/turn-cred
 *   X-OCP: <64-hex public key>   X-TS: <unix seconds>   X-SIG: base64 Ed25519("turn:<ocp>:<ts>")
 * and gets {username, credential, ttl, urls}. The result is cached until 5 min
 * before it expires. If the request fails the call is placed with STUN only —
 * there is deliberately no fallback credential.
 *
 *   var turn = OcpTurn.create(RTC_CFG, async () => identity);
 *   turn.ensure(3000)   // resolves true when RTC_CFG carries a fresh TURN server
 *   turn.start()        // prefetch + keep refreshed
 */
(function (root) {
  'use strict';

  var ENDPOINT = 'https://node.opencall.space/turn-cred';
  var STUN = [
    { urls: 'stun:stun.l.google.com:19302' },
    { urls: 'stun:stun1.l.google.com:19302' }
  ];
  var SAFETY_MS = 5 * 60 * 1000;

  function b64(bytes) {
    var s = '', a = new Uint8Array(bytes);
    for (var i = 0; i < a.length; i += 8192) s += String.fromCharCode.apply(null, a.subarray(i, i + 8192));
    return btoa(s);
  }

  async function sign(identity, text) {
    var key = (root.OcpSecure && await root.OcpSecure.signKey(identity)) ||
      await crypto.subtle.importKey('jwk', identity.privateKeyJwk, { name: 'Ed25519' }, false, ['sign']);
    return b64(await crypto.subtle.sign('Ed25519', key, new TextEncoder().encode(text)));
  }

  function validUrls(u) {
    var list = Array.isArray(u) ? u : [u];
    if (!list.length || list.length > 6) return null;
    for (var i = 0; i < list.length; i++) {
      if (typeof list[i] !== 'string' || !/^turns?:[^\s]+$/i.test(list[i])) return null;
    }
    return Array.isArray(u) ? u : list;
  }

  function create(cfg, getIdentity) {
    var cache = null;      // { server, exp }
    var inflight = null;
    var timer = null;

    function apply(server) {
      cfg.iceServers = server ? STUN.concat([server]) : STUN.slice();
    }
    apply(null);           // STUN only until a credential arrives

    async function fetchOnce() {
      var identity = await getIdentity();
      if (!identity || !identity.ocp_address || !identity.privateKeyJwk) throw new Error('no identity');
      var ocp = String(identity.ocp_address).replace(/^ocp:/, '');
      var ts = String(Math.floor(Date.now() / 1000));
      var sig = await sign(identity, 'turn:' + identity.ocp_address + ':' + ts);
      var ctrl = new AbortController();
      var t = setTimeout(function () { ctrl.abort(); }, 5000);
      try {
        var res = await fetch(ENDPOINT, {
          method: 'GET', cache: 'no-store', signal: ctrl.signal,
          headers: { 'X-OCP': ocp, 'X-TS': ts, 'X-SIG': sig }
        });
        if (!res.ok) throw new Error('turn-cred HTTP ' + res.status);
        var j = await res.json();
        var urls = validUrls(j && j.urls);
        if (!urls || typeof j.username !== 'string' || typeof j.credential !== 'string') throw new Error('bad turn-cred response');
        var ttl = Math.max(60, Math.min(86400, Number(j.ttl) || 0));
        if (!Number(j.ttl)) throw new Error('bad ttl');
        return { server: { urls: urls, username: j.username, credential: j.credential }, exp: Date.now() + ttl * 1000 };
      } finally { clearTimeout(t); }
    }

    function fresh() { return !!cache && Date.now() < cache.exp - SAFETY_MS; }

    function schedule() {
      clearTimeout(timer);
      if (!cache) return;
      var wait = Math.max(30000, cache.exp - SAFETY_MS - Date.now());
      timer = setTimeout(function () { refresh(); }, wait);
    }

    function refresh() {
      if (inflight) return inflight;
      inflight = fetchOnce().then(function (c) {
        cache = c; apply(c.server); schedule();
        console.log('[TURN] short-lived credential ready, valid ~' + Math.round((c.exp - Date.now()) / 60000) + ' min');
        return true;
      }).catch(function (e) {
        cache = null; apply(null);       // STUN only; never an old credential
        console.warn('[TURN] no credential — calls use STUN only:', e && e.message);
        return false;
      }).then(function (ok) { inflight = null; return ok; });
      return inflight;
    }

    function ensure(timeoutMs) {
      if (fresh()) return Promise.resolve(true);
      return Promise.race([
        refresh(),
        new Promise(function (r) { setTimeout(function () { r(false); }, timeoutMs || 3000); })
      ]);
    }

    return { ensure: ensure, refresh: refresh, start: function () { return refresh(); } };
  }

  root.OcpTurn = { create: create };
})(typeof self !== 'undefined' ? self : globalThis);
