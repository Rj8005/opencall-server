/**
 * ocp-dir.js — client for the ocp-node directory (https://node.opencall.space).
 * Wire format: docs/ocp-compat-v1.md (Block S).
 *
 * Auth (S10): header  Authorization: OCP-Sig ocp=<ocp>,ts=<ms>,sig=<base64>
 * sig = Ed25519 over METHOD, path?query, ts and sha256hex(body), joined by LF.
 * Directory reads (GET /dir/u/<name>, GET /dir/k/<ocp>) are public.
 *
 * The message key is ONE X25519 key per account, derived from the account key
 * (HKDF-SHA256, info "ocp-msgkey-seed-v1"), so it is restored with the 12 words.
 * It is published as base64 together with msgKeySig (S3) =
 * base64(Ed25519 by the account key over "msgkey|<ocp>|<base64 msgKeyPub>").
 *
 * Every call degrades gracefully: failures are logged once and reported as
 * null/false — never thrown into the UI.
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

  // S10 header for any ocp-node request. ts is in milliseconds.
  async function authHeader(identity, method, pathQuery, body, nowMs) {
    var ts = String(nowMs == null ? Date.now() : nowMs);
    var sig = await signText(identity, method + '\n' + pathQuery + '\n' + ts + '\n' + await sha256hex(body || ''));
    return 'OCP-Sig ocp=' + identity.ocp_address + ',ts=' + ts + ',sig=' + sig;
  }

  async function authed(identity, method, path, bodyObj) {
    var body = bodyObj === undefined ? '' : JSON.stringify(bodyObj);
    var ctrl = new AbortController();
    var t = setTimeout(function () { ctrl.abort(); }, 6000);
    try {
      return await fetch(API + path, {
        method: method, cache: 'no-store', signal: ctrl.signal,
        headers: {
          'Content-Type': 'application/json',
          'Authorization': await authHeader(identity, method, path, body)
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
    catch (e) { warnOnce('directory lookup', e); return undefined; }   // undefined = directory unreachable, null = no such record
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

  // S3: msgKeySig = base64(Ed25519 over "msgkey|<ocp>|<base64 msgKeyPub>")
  async function msgKeySigFor(identity, msgKeyB64) {
    return signText(identity, 'msgkey|' + identity.ocp_address + '|' + msgKeyB64);
  }

  // POST /dir/msgkey {msgKey, msgKeySig, updatedAt}  (S9 fields; ocp comes from the auth header)
  async function publishMsgKey(identity) {
    var k = await msgKey(identity);
    if (!k) return false;
    try {
      var mk = b64(unhex(k.x25519Hex));
      var res = await authed(identity, 'POST', '/dir/msgkey', {
        ocp: identity.ocp_address, msgKey: mk, msgKeySig: await msgKeySigFor(identity, mk), updatedAt: Date.now()
      });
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

  function fromB64(s) {
    var t = String(s).replace(/-/g, '+').replace(/_/g, '/');
    while (t.length % 4) t += '=';
    return Uint8Array.from(atob(t), function (ch) { return ch.charCodeAt(0); });
  }

  // S9: checks that rec.ocp derives from rec.accountPub, then msgKeySig with accountPub.
  // → { x25519Hex, pub:Uint8Array(32) } or false. A record published in the old format
  // (msgKey {x25519,issued} / hex) still verifies against the key inside the ocp address.
  async function verifyMsgKeyRecord(rec) {
    try {
      if (!rec || !rec.msgKey || !rec.msgKeySig || !/^ocp:[0-9a-f]{64}$/.test(rec.ocp || '')) return false;
      var accPub, text, x;
      if (typeof rec.msgKey === 'string' && rec.accountPub) {
        accPub = fromB64(rec.accountPub);
        if (accPub.length !== 32 || 'ocp:' + hex(accPub) !== rec.ocp) return false;     // ocp must derive from accountPub
        var raw = fromB64(rec.msgKey);
        if (raw.length !== 32) return false;
        x = hex(raw);
        text = 'msgkey|' + rec.ocp + '|' + b64(raw);
      } else {                                                                              // legacy record
        var m = rec.msgKey;
        x = typeof m === 'string' ? m : m.x25519;
        var issued = typeof m === 'string' ? rec.msgKeyIssued : m.issued;
        if (!/^[0-9a-f]{64}$/i.test(x || '') || !issued) return false;
        x = x.toLowerCase();
        accPub = unhex(rec.ocp.slice(4));
        text = 'ocp-msgkey-v1|' + x + '|' + rec.ocp + '|' + issued;
      }
      var pub = await crypto.subtle.importKey('raw', accPub, { name: 'Ed25519' }, false, ['verify']);
      var ok = await crypto.subtle.verify('Ed25519', pub, fromB64(rec.msgKeySig), new TextEncoder().encode(text));
      return ok ? { x25519Hex: x, pub: unhex(x) } : false;
    } catch (e) { return false; }
  }

  root.OcpDir = {
    lookupUser: lookupUser, lookupKey: lookupKey, claim: claim,
    publishMsgKey: publishMsgKey, publish: publish,
    msgKey: msgKey, verifyMsgKeyRecord: verifyMsgKeyRecord,
    authed: authed, authHeader: authHeader, msgKeySigFor: msgKeySigFor, signText: signText, hex: hex, unhex: unhex, b64: b64
  };
})(typeof self !== 'undefined' ? self : globalThis);
