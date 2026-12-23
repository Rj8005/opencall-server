/**
 * ocp-msg.js — sealed-box messages. Wire format: docs/ocp-compat-v1.md (Block S, S4-S7).
 *
 *   envelope : {type:"msg", id:<32 hex>, from, to, ts (ms), kind, ct:<base64>, sig}
 *   ct       : ephPub(32) | nonce(12) | AES-256-GCM(ciphertext||tag16)
 *              key = HKDF-SHA256(ikm = X25519(eph, recipient msgKey), salt empty, info "ocp-msg-v1")
 *              AAD = "ocp-msg-v1|<id>|<from>|<to>|<kind>"
 *   sig      : account key (Ed25519, base64) over
 *              "msg|<id>|<from>|<to>|<ts>|<kind>|<sha256hex(raw ct bytes)>"
 *
 * The recipient's msgKey comes from the ocp-node directory and is used only if
 * its msgKeySig verifies (S9). Needs WebCrypto X25519 + Ed25519.
 */
(function (root) {
  'use strict';

  var D = function () { return root.OcpDir; };
  var KEY_TTL_MS = 10 * 60 * 1000;
  var ENV_MAX = 256 * 1024;          // S7: whole envelope, bytes of JSON
  var VOICE_MAX_MS = 60 * 1000;      // S7
  var peerKeys = new Map();          // ocp -> { pub: CryptoKey, exp }
  var X25519_PKCS8 = Uint8Array.from([0x30, 0x2e, 0x02, 0x01, 0x00, 0x30, 0x05, 0x06, 0x03, 0x2b, 0x65, 0x6e, 0x04, 0x22, 0x04, 0x20]);

  function randomHex(nBytes) { return D().hex(crypto.getRandomValues(new Uint8Array(nBytes))); }
  function fromB64(s) {
    var t = String(s).replace(/-/g, '+').replace(/_/g, '/');
    while (t.length % 4) t += '=';
    return Uint8Array.from(atob(t), function (c) { return c.charCodeAt(0); });
  }
  async function sha256hex(bytes) { return D().hex(await crypto.subtle.digest('SHA-256', bytes)); }
  function mkErr(code, msg) { var e = new Error(msg || code); e.code = code; return e; }

  // Returns the CryptoKey of the peer's verified msgKey, or null; throws code 'dir_unreachable' when the directory cannot be reached.
  async function peerMsgKey(peerOcp) {
    var hit = peerKeys.get(peerOcp);
    if (hit && hit.exp > Date.now()) return hit.pub;
    var rec = await D().lookupKey(peerOcp);
    if (rec === undefined) throw mkErr('dir_unreachable', 'directory unreachable');
    if (!rec || rec.ocp !== peerOcp) return null;
    var v = await D().verifyMsgKeyRecord(rec);      // ocp derives from accountPub + msgKeySig, never trusted blindly
    if (!v) return null;
    var pub = await crypto.subtle.importKey('raw', v.pub, { name: 'X25519' }, false, []);
    peerKeys.set(peerOcp, { pub: pub, exp: Date.now() + KEY_TTL_MS });
    return pub;
  }

  async function aesKey(shared) {
    var km = await crypto.subtle.importKey('raw', shared, 'HKDF', false, ['deriveKey']);
    return crypto.subtle.deriveKey(
      { name: 'HKDF', hash: 'SHA-256', salt: new Uint8Array(0), info: new TextEncoder().encode('ocp-msg-v1') },
      km, { name: 'AES-GCM', length: 256 }, false, ['encrypt', 'decrypt']);
  }

  function aadFor(e) {
    return new TextEncoder().encode(['ocp-msg-v1', e.id, e.from, e.to, e.kind].join('|'));
  }

  // Ephemeral X25519 pair; `seed` (32 bytes) is only passed by the test vectors.
  async function ephemeral(seed) {
    if (!seed) {
      var g = await crypto.subtle.generateKey({ name: 'X25519' }, true, ['deriveBits']);
      return { priv: g.privateKey, pub: new Uint8Array(await crypto.subtle.exportKey('raw', g.publicKey)) };
    }
    var pk = new Uint8Array(X25519_PKCS8.length + 32);
    pk.set(X25519_PKCS8, 0); pk.set(seed, X25519_PKCS8.length);
    var tmp = await crypto.subtle.importKey('pkcs8', pk, { name: 'X25519' }, true, ['deriveBits']);
    var jwk = await crypto.subtle.exportKey('jwk', tmp);
    return { priv: tmp, pub: fromB64(jwk.x) };
  }

  // → raw ct bytes. `aad` is a Uint8Array or null (peer-to-peer file chunks use no AAD).
  async function sealBytes(recipPub, plain, aad, inject) {
    inject = inject || {};
    var eph = await ephemeral(inject.ephSeed);
    var shared = await crypto.subtle.deriveBits({ name: 'X25519', public: recipPub }, eph.priv, 256);
    var nonce = inject.nonce || crypto.getRandomValues(new Uint8Array(12));
    var params = { name: 'AES-GCM', iv: nonce };
    if (aad) params.additionalData = aad;
    var ct = new Uint8Array(await crypto.subtle.encrypt(params, await aesKey(shared), plain));
    var out = new Uint8Array(32 + 12 + ct.length);
    out.set(eph.pub, 0); out.set(nonce, 32); out.set(ct, 44);
    return out;
  }

  // env = {id, from, to, kind} for envelopes; null for AAD-less chunks. → plaintext bytes or null.
  async function openBytes(msgPriv, raw, env) {
    try {
      if (raw.length < 32 + 12 + 16) return null;
      var ephPub = await crypto.subtle.importKey('raw', raw.slice(0, 32), { name: 'X25519' }, false, []);
      var shared = await crypto.subtle.deriveBits({ name: 'X25519', public: ephPub }, msgPriv, 256);
      var params = { name: 'AES-GCM', iv: raw.slice(32, 44) };
      if (env) params.additionalData = aadFor(env);
      return new Uint8Array(await crypto.subtle.decrypt(params, await aesKey(shared), raw.slice(44)));
    } catch (e) { return null; }
  }

  async function open(identity, ctB64, env) {
    try {
      var mk = await D().msgKey(identity);
      if (!mk) return null;
      return await openBytes(mk.priv, fromB64(ctB64), env || null);
    } catch (e) { return null; }
  }

  function enc(obj) { return new TextEncoder().encode(JSON.stringify(obj)); }
  function dec(bytes) { try { return JSON.parse(new TextDecoder().decode(bytes)); } catch (e) { return null; } }

  // S7: every inner payload carries v:1; voice is limited to 60 s.
  function checkPayload(kind, payload) {
    var p = Object.assign({ v: 1 }, payload, { v: 1 });
    if (kind === 'voice' && !(Number(p.dur) <= VOICE_MAX_MS)) throw mkErr('voice_too_long', 'voice message longer than 60 s');
    return p;
  }

  // Builds a signed envelope. null = recipient has no verified message key.
  // Throws .code: 'too_large' | 'voice_too_long' | 'dir_unreachable'.
  // opts.test (vectors only): { ephSeed, nonce, ts, recipientPub (raw 32 bytes, skips the directory) }
  async function build(identity, opts) {
    var to = opts.to, kind = opts.kind, test = opts.test || {};
    var payload = checkPayload(kind, opts.payload);
    var recip = test.recipientPub
      ? await crypto.subtle.importKey('raw', test.recipientPub, { name: 'X25519' }, false, [])
      : await peerMsgKey(to);
    if (!recip) return null;
    var id = opts.id || randomHex(16);
    var from = identity.ocp_address;
    var raw = await sealBytes(recip, enc(payload), aadFor({ id: id, from: from, to: to, kind: kind }), test);
    var ts = test.ts || Date.now();
    var sig = await D().signText(identity, ['msg', id, from, to, ts, kind, await sha256hex(raw)].join('|'));
    var env = { type: 'msg', id: id, from: from, to: to, ts: ts, kind: kind, ct: D().b64(raw), sig: sig };
    if (JSON.stringify(env).length > ENV_MAX) throw mkErr('too_large', 'message larger than 256 KB');
    return env;
  }

  // Checks the sender's signature (by the key inside msg.from) on a received envelope.
  async function verify(m) {
    try {
      if (!m || !/^ocp:[0-9a-f]{64}$/.test(m.from || '') || typeof m.ct !== 'string' || typeof m.sig !== 'string') return false;
      var digest = await sha256hex(fromB64(m.ct));
      var pub = await crypto.subtle.importKey('raw', D().unhex(m.from.slice(4)), { name: 'Ed25519' }, false, ['verify']);
      return await crypto.subtle.verify('Ed25519', pub, fromB64(m.sig),
        new TextEncoder().encode(['msg', m.id, m.from, m.to, m.ts, m.kind, digest].join('|')));
    } catch (e) { return false; }
  }

  // string helpers for the peer-to-peer file transfer chunks (not envelopes: no AAD)
  async function sealString(peerOcp, s) {
    try {
      var recip = await peerMsgKey(peerOcp);
      if (!recip) return null;
      return D().b64(await sealBytes(recip, new TextEncoder().encode(s), null));
    } catch (e) { console.warn('[MSG] seal failed:', e && e.message); return null; }
  }
  async function openString(identity, ct) {
    var b = await open(identity, ct, null);
    return b ? new TextDecoder().decode(b) : null;
  }

  root.OcpMsg = {
    build: build, verify: verify, open: open, dec: dec, enc: enc, randomHex: randomHex,
    sealString: sealString, openString: openString, peerMsgKey: peerMsgKey, aadFor: aadFor,
    ENV_MAX: ENV_MAX, VOICE_MAX_MS: VOICE_MAX_MS
  };
})(typeof self !== 'undefined' ? self : globalThis);
