/**
 * ocp-dir.js — client for the ocp-node directory (https://node.opencall.space).
 *
 * Auth for POSTs (CONTRACT): headers X-OCP (64-hex public key), X-TS (unix s),
 * X-SIG = base64 Ed25519 over "<METHOD>\n<PATH>\n<TS>\n<sha256hex(body)>".
 * Directory reads (GET /dir/u/<name>, GET /dir/k/<ocp>) are public.
 *
 * The message key is ONE X25519 key per account. It is derived from the account
 * key (HKDF-SHA256, info "ocp-msgkey-seed-v1"), so it is restored together with
 * the 12 words and never stored. It is published together with a signature by
 * the account key over "ocp-msgkey-v1|<x25519Hex>|<ocp>|<issuedUnix>".
 *
 * Every call degrades gracefully: ocp-node may not be deployed yet, so failures
 * are logged once and reported as null/false — never thrown into the UI.
 */
(function (root) {
  'use strict';

  var API = 'https://node.opencall.space';
  var warned = {};
  var msgKeyCache = new Map();   // ocp -> { x25519Hex, priv } | null

  function warnOnce(k, e) {
    if (warned[k]) return;
    warned[k] = 1;
    console.warn('[DIR] ' + k + ' unavailable:', e && e.message ? e.message : e);
  }

  function hex(buf) {
    return Array.prototype.map.call(new Uint8Array(buf), function (b) { return b.toString(16).padStart(2, '0'); }).join('');
  }
  function unhex(h) { return Uint8Array.from((h.match(/../g) || []), function (b) { return parseInt(b, 16); }); }
  function b64(buf) {
    var a = new Uint8Array(buf), s = '';
    for (var i = 0; i < a.length; i += 8192) s += String.fromCharCode.apply(null, a.subarray(i, i + 8192));
    return btoa(s);
  }
  function b64urlToHex(u) {
    var s = u.replace(/-/g, '+').replace(/_/g, '/');
    while (s.length % 4) s += '=';
    var bin = atob(s), out = '';
    for (var i = 0; i < bin.length; i++) out += bin.charCodeAt(i).toString(16).padStart(2, '0');
    return out;
  }
  async function sha256hex(text) {
    return hex(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(text)));
  }

  async function signText(identity, text) {
    var key = (root.OcpSecure && await root.OcpSecure.signKey(identity)) ||
      await crypto.subtle.importKey('jwk', identity.privateKeyJwk, { name: 'Ed25519' }, false, ['sign']);
    return b64(await crypto.subtle.sign('Ed25519', key, new TextEncoder().encode(text)));
  }

  async function authed(identity, method, path, bodyObj) {
    var body = bodyObj === undefined ? '' : JSON.stringify(bodyObj);
    var ts = String(Math.floor(Date.now() / 1000));
    var sig = await signText(identity, method + '\n' + path + '\n' + ts + '\n' + await sha256hex(body));
    var ctrl = new AbortController();
    var t = setTimeout(function () { ctrl.abort(); }, 6000);
    try {
      return await fetch(API + path, {
        method: method, cache: 'no-store', signal: ctrl.signal,
        headers: {
          'Content-Type': 'application/json',
          'X-OCP': String(identity.ocp_address).replace(/^ocp:/, ''),
          'X-TS': ts, 'X-SIG': sig
        },
        body: body || undefined
      });
    } finally { clearTimeout(t); }
  }

  async function getJson(path) {
    var ctrl = new AbortController();
    var t = setTimeout(function () { ctrl.abort(); }, 6000);
    try {
      var res = await fetch(API + path, { cache: 'no-store', signal: ctrl.signal });
      if (res.status === 404) return null;
      if (!res.ok) throw new Error('HTTP ' + res.status);
      return await res.json();
    } finally { clearTimeout(t); }
  }

  // ── message key ─────────────────────────────────────────────
  // PKCS#8 prefix for a raw 32-byte X25519 private key.
  var X25519_PKCS8 = unhex('302e020100300506032b656e04220420');

  async function msgKey(identity) {
    if (!identity || !identity.privateKeyHex) return null;
    var id = identity.ocp_address;
    if (msgKeyCache.has(id)) return msgKeyCache.get(id);
    var out = null;
    try {
      var ikm = await crypto.subtle.importKey('raw', unhex(identity.privateKeyHex), 'HKDF', false, ['deriveBits']);
      var seed = new Uint8Array(await crypto.subtle.deriveBits(
        { name: 'HKDF', hash: 'SHA-256', salt: new Uint8Array(0), info: new TextEncoder().encode('ocp-msgkey-seed-v1') }, ikm, 256));
      var pkcs8 = new Uint8Array(X25519_PKCS8.length + 32);
      pkcs8.set(X25519_PKCS8, 0); pkcs8.set(seed, X25519_PKCS8.length);
      var tmp = await crypto.subtle.importKey('pkcs8', pkcs8, { name: 'X25519' }, true, ['deriveBits']);
      var jwk = await crypto.subtle.exportKey('jwk', tmp);
      var priv = await crypto.subtle.importKey('jwk', { kty: 'OKP', crv: 'X25519', d: jwk.d, x: jwk.x },
        { name: 'X25519' }, false, ['deriveBits']);
      out = { x25519Hex: b64urlToHex(jwk.x), priv: priv };
    } catch (e) {
      warnOnce('X25519 (messages need a browser with X25519 support)', e);
    }
    msgKeyCache.set(id, out);
    return out;
  }

  // ── directory ───────────────────────────────────────────────
  async function lookupUser(name) {
    try { return await getJson('/dir/u/' + encodeURIComponent(String(name).replace(/^@/, '').toLowerCase())); }
    catch (e) { warnOnce('directory lookup', e); return null; }
  }
  async function lookupKey(ocp) {
    try { return await getJson('/dir/k/' + encodeURIComponent(ocp)); }
    catch (e) { warnOnce('directory lookup', e); return null; }
  }

  // POST /dir/claim {username}; 409 is fine when the name is already ours.
  async function claim(identity, username) {
    try {
      var res = await authed(identity, 'POST', '/dir/claim', { username: username });
      if (res.ok) return 'ok';
      if (res.status === 409) {
        var cur = await lookupUser(username);
        return cur && cur.ocp === identity.ocp_address ? 'ok' : 'taken';
      }
      throw new Error('HTTP ' + res.status);
    } catch (e) { warnOnce('/dir/claim', e); return 'error'; }
  }

  // POST /dir/msgkey {x25519, issued, keySig}
  async function publishMsgKey(identity) {
    var k = await msgKey(identity);
    if (!k) return false;
    try {
      var issued = Math.floor(Date.now() / 1000);
      var keySig = await signText(identity, 'ocp-msgkey-v1|' + k.x25519Hex + '|' + identity.ocp_address + '|' + issued);
      var res = await authed(identity, 'POST', '/dir/msgkey', { x25519: k.x25519Hex, issued: issued, keySig: keySig });
      if (!res.ok) throw new Error('HTTP ' + res.status);
      return true;
    } catch (e) { warnOnce('/dir/msgkey', e); return false; }
  }

  // Claim the @username (when there is one) and publish the message key.
  async function publish(identity, username) {
    var r = { claimed: null, msgKey: false };
    if (username) r.claimed = await claim(identity, username);
    r.msgKey = await publishMsgKey(identity);
    return r;
  }

  // Checks a directory record's msgKeySig against the account key in its ocp address.
  async function verifyMsgKeyRecord(rec) {
    try {
      if (!rec || !rec.msgKey || !rec.msgKeySig || !/^ocp:[0-9a-f]{64}$/i.test(rec.ocp || '')) return false;
      var m = rec.msgKey;                              // { x25519, issued } or hex string + rec.msgKeyIssued
      var x = typeof m === 'string' ? m : m.x25519;
      var issued = typeof m === 'string' ? rec.msgKeyIssued : m.issued;
      if (!/^[0-9a-f]{64}$/i.test(x || '') || !issued) return false;
      var pub = await crypto.subtle.importKey('raw', unhex(rec.ocp.slice(4)), { name: 'Ed25519' }, false, ['verify']);
      var sig = Uint8Array.from(atob(rec.msgKeySig), function (c) { return c.charCodeAt(0); });
      var ok = await crypto.subtle.verify('Ed25519', pub, sig,
        new TextEncoder().encode('ocp-msgkey-v1|' + x.toLowerCase() + '|' + rec.ocp + '|' + issued));
      return ok ? { x25519Hex: x.toLowerCase(), issued: issued } : false;
    } catch (e) { return false; }
  }

  root.OcpDir = {
    lookupUser: lookupUser, lookupKey: lookupKey, claim: claim,
    publishMsgKey: publishMsgKey, publish: publish,
    msgKey: msgKey, verifyMsgKeyRecord: verifyMsgKeyRecord,
    authed: authed, signText: signText, hex: hex, unhex: unhex, b64: b64
  };
})(typeof self !== 'undefined' ? self : globalThis);
