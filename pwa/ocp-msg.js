/**
 * ocp-msg.js — sealed-box messages (CONTRACT "msg").
 *
 *   envelope : {type:"msg", id:<32 hex>, from, to, ts (unix s), kind, ct:<base64>, sig}
 *   ct       : ephemeralX25519Pub(32) | iv(12) | AES-256-GCM(ciphertext+tag)  (base64)
 *              key = HKDF-SHA256(salt empty, info "ocp-msg-v1") over X25519(ephemeral, recipient msgKey)
 *   sig      : account key (Ed25519, base64) over
 *              "msg|<id>|<from>|<to>|<ts>|<kind>|<sha256hex(ct bytes)>"
 *
 * The recipient's msgKey comes from the ocp-node directory and is used only if
 * its msgKeySig verifies against the account key inside their ocp address.
 * Needs WebCrypto X25519; without it messaging is unavailable (callers get null).
 */
(function (root) {
  'use strict';

  var D = function () { return root.OcpDir; };
  var KEY_TTL_MS = 10 * 60 * 1000;
  var peerKeys = new Map();      // ocp -> { pub: CryptoKey, exp }

  function randomHex(nBytes) {
    var a = crypto.getRandomValues(new Uint8Array(nBytes));
    return D().hex(a);
  }
  function fromB64(s) {
    var t = String(s).replace(/-/g, '+').replace(/_/g, '/');
    while (t.length % 4) t += '=';
    return Uint8Array.from(atob(t), function (c) { return c.charCodeAt(0); });
  }
  async function sha256hex(bytes) { return D().hex(await crypto.subtle.digest('SHA-256', bytes)); }

  async function peerMsgKey(peerOcp) {
    var hit = peerKeys.get(peerOcp);
    if (hit && hit.exp > Date.now()) return hit.pub;
    var rec = await D().lookupKey(peerOcp);
    if (!rec || rec.ocp !== peerOcp) return null;
    var v = await D().verifyMsgKeyRecord(rec);      // signature by the account key, not trusted blindly
    if (!v) return null;
    var pub = await crypto.subtle.importKey('raw', D().unhex(v.x25519Hex), { name: 'X25519' }, false, []);
    peerKeys.set(peerOcp, { pub: pub, exp: Date.now() + KEY_TTL_MS });
    return pub;
  }

  async function aesKey(shared) {
    var km = await crypto.subtle.importKey('raw', shared, 'HKDF', false, ['deriveKey']);
    return crypto.subtle.deriveKey(
      { name: 'HKDF', hash: 'SHA-256', salt: new Uint8Array(0), info: new TextEncoder().encode('ocp-msg-v1') },
      km, { name: 'AES-GCM', length: 256 }, false, ['encrypt', 'decrypt']);
  }

  // → base64 ct, or null when the recipient has no verified message key
  async function seal(peerOcp, plain) {
    try {
      var recip = await peerMsgKey(peerOcp);
      if (!recip) return null;
      var eph = await crypto.subtle.generateKey({ name: 'X25519' }, true, ['deriveBits']);
      var ephPub = new Uint8Array(await crypto.subtle.exportKey('raw', eph.publicKey));
      var shared = await crypto.subtle.deriveBits({ name: 'X25519', public: recip }, eph.privateKey, 256);
      var iv = crypto.getRandomValues(new Uint8Array(12));
      var ct = new Uint8Array(await crypto.subtle.encrypt({ name: 'AES-GCM', iv: iv }, await aesKey(shared), plain));
      var out = new Uint8Array(32 + 12 + ct.length);
      out.set(ephPub, 0); out.set(iv, 32); out.set(ct, 44);
      return D().b64(out);
    } catch (e) { console.warn('[MSG] seal failed:', e && e.message); return null; }
  }

  // → plaintext bytes, or null
  async function open(identity, ctB64) {
    try {
      var mk = await D().msgKey(identity);
      if (!mk) return null;
      var raw = fromB64(ctB64);
      if (raw.length < 32 + 12 + 16) return null;
      var ephPub = await crypto.subtle.importKey('raw', raw.slice(0, 32), { name: 'X25519' }, false, []);
      var shared = await crypto.subtle.deriveBits({ name: 'X25519', public: ephPub }, mk.priv, 256);
      return new Uint8Array(await crypto.subtle.decrypt({ name: 'AES-GCM', iv: raw.slice(32, 44) }, await aesKey(shared), raw.slice(44)));
    } catch (e) { return null; }
  }

  function enc(obj) { return new TextEncoder().encode(JSON.stringify(obj)); }
  function dec(bytes) { try { return JSON.parse(new TextDecoder().decode(bytes)); } catch (e) { return null; } }

  // Builds a signed envelope, or null when the recipient's key is unavailable.
  async function build(identity, opts) {
    var to = opts.to, kind = opts.kind;
    var ct = await seal(to, enc(opts.payload));
    if (!ct) return null;
    var id = opts.id || randomHex(16);
    var ts = Math.floor(Date.now() / 1000);
    var digest = await sha256hex(fromB64(ct));
    var sig = await D().signText(identity, ['msg', id, identity.ocp_address, to, ts, kind, digest].join('|'));
    return { type: 'msg', id: id, to: to, ts: ts, kind: kind, ct: ct, sig: sig };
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

  // string helpers for the peer-to-peer file transfer chunks
  async function sealString(peerOcp, s) { return seal(peerOcp, new TextEncoder().encode(s)); }
  async function openString(identity, ct) {
    var b = await open(identity, ct);
    return b ? new TextDecoder().decode(b) : null;
  }

  root.OcpMsg = { build: build, verify: verify, open: open, dec: dec, enc: enc, randomHex: randomHex, sealString: sealString, openString: openString, peerMsgKey: peerMsgKey };
})(typeof self !== 'undefined' ? self : globalThis);
