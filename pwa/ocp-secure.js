/**
 * ocp-secure.js — keys at rest.
 *
 * The identity (private key, 12-word phrase, ECDH key) and the SIP credentials
 * are stored as AES-256-GCM ciphertext. The AES key is a NON-EXTRACTABLE
 * WebCrypto key kept in IndexedDB, so page JS (and an XSS payload reading
 * localStorage) cannot copy the wrapping key out.
 *
 *   localStorage 'ocp_identity_v2'    = {"v":2,"iv":b64,"ct":b64}
 *   localStorage 'ocp_sip_creds_v2'   = same shape
 *   IndexedDB    ocp_secure/keys/wrap-v1 = CryptoKey (AES-GCM, extractable:false)
 *
 * One-time migration: plaintext 'ocp_identity_v1' / 'ocp_sip_creds_v1' are
 * encrypted and then deleted. If IndexedDB / WebCrypto is unavailable the
 * store degrades to the old plaintext keys (never loses an identity).
 *
 * While the page runs the decrypted identity lives in memory (it is needed for
 * the recovery-phrase screen and the vault key derivation). Signing uses a
 * non-extractable Ed25519 CryptoKey when the browser supports it.
 */
(function (root) {
  'use strict';

  var DB = 'ocp_secure', STORE = 'keys', KEY_ID = 'wrap-v1';
  var LS_ID = 'ocp_identity_v2', LS_SIP = 'ocp_sip_creds_v2';
  var OLD_ID = 'ocp_identity_v1', OLD_SIP = 'ocp_sip_creds_v1';

  var wrapKey = null;
  var available = false;
  var sipCache = null;
  var sipWrite = Promise.resolve();
  var signKeys = new Map();   // ocp_address -> non-extractable Ed25519 CryptoKey (or null)

  function lsGet(k) { try { return localStorage.getItem(k); } catch (e) { return null; } }
  function lsSet(k, v) { localStorage.setItem(k, v); }
  function lsDel(k) { try { localStorage.removeItem(k); } catch (e) {} }

  function b64(bytes) {
    var s = '', a = new Uint8Array(bytes);
    for (var i = 0; i < a.length; i += 8192) s += String.fromCharCode.apply(null, a.subarray(i, i + 8192));
    return btoa(s);
  }
  function unb64(s) { return Uint8Array.from(atob(s), function (c) { return c.charCodeAt(0); }); }

  function openDb() {
    return new Promise(function (resolve, reject) {
      var r = indexedDB.open(DB, 1);
      r.onupgradeneeded = function () { r.result.createObjectStore(STORE); };
      r.onsuccess = function () { resolve(r.result); };
      r.onerror = function () { reject(r.error); };
    });
  }

  // get-or-create inside ONE readwrite transaction, so two tabs starting at the
  // same time converge on the same key instead of overwriting each other.
  async function getOrCreateKey() {
    var db = await openDb();
    var candidate = await crypto.subtle.generateKey({ name: 'AES-GCM', length: 256 }, false, ['encrypt', 'decrypt']);
    return new Promise(function (resolve, reject) {
      var tx = db.transaction(STORE, 'readwrite');
      var st = tx.objectStore(STORE);
      var g = st.get(KEY_ID);
      var chosen = candidate;
      g.onsuccess = function () {
        if (g.result) chosen = g.result; else st.put(candidate, KEY_ID);
      };
      tx.oncomplete = function () { db.close(); resolve(chosen); };
      tx.onerror = tx.onabort = function () { db.close(); reject(tx.error || new Error('idb tx failed')); };
    });
  }

  async function encObj(obj) {
    var iv = crypto.getRandomValues(new Uint8Array(12));
    var ct = await crypto.subtle.encrypt({ name: 'AES-GCM', iv: iv }, wrapKey,
      new TextEncoder().encode(JSON.stringify(obj)));
    return JSON.stringify({ v: 2, iv: b64(iv), ct: b64(ct) });
  }
  async function decObj(str) {
    var p = JSON.parse(str);
    var pt = await crypto.subtle.decrypt({ name: 'AES-GCM', iv: unb64(p.iv) }, wrapKey, unb64(p.ct));
    return JSON.parse(new TextDecoder().decode(pt));
  }

  async function migrate() {
    var oldId = lsGet(OLD_ID);
    if (oldId) {
      try {
        if (!lsGet(LS_ID)) lsSet(LS_ID, await encObj(JSON.parse(oldId)));
        lsDel(OLD_ID);
      } catch (e) { console.warn('[SECURE] identity migration failed — plaintext kept:', e && e.message); }
    }
    var oldSip = lsGet(OLD_SIP);
    if (oldSip) {
      try {
        if (!lsGet(LS_SIP)) lsSet(LS_SIP, await encObj(JSON.parse(oldSip)));
        lsDel(OLD_SIP);
      } catch (e) { console.warn('[SECURE] SIP migration failed — plaintext kept:', e && e.message); }
    }
  }

  async function init() {
    try {
      if (!root.indexedDB || !root.crypto || !crypto.subtle) throw new Error('no indexedDB/webcrypto');
      wrapKey = await getOrCreateKey();
      available = true;
      await migrate();
    } catch (e) {
      available = false;
      console.warn('[SECURE] encrypted key store unavailable — using legacy storage:', e && e.message);
    }
    // hydrate the synchronous SIP cache
    try {
      var s = lsGet(LS_SIP);
      if (available && s) sipCache = await decObj(s);
      else if (!available) { var o = lsGet(OLD_SIP); sipCache = o ? JSON.parse(o) : null; }
    } catch (e) { sipCache = null; }
  }

  var ready = init();

  // ── identity ────────────────────────────────────────────────
  function hasIdentity() { return !!(lsGet(LS_ID) || lsGet(OLD_ID)); }

  async function getIdentity() {
    await ready;
    var enc = lsGet(LS_ID);
    if (enc && available) {
      try { return await decObj(enc); }
      catch (e) { console.error('[SECURE] cannot decrypt identity (wrap key lost?):', e && e.message); return null; }
    }
    var old = lsGet(OLD_ID);
    return old ? JSON.parse(old) : null;
  }

  async function setIdentity(identity) {
    await ready;
    signKeys.delete(identity && identity.ocp_address);
    if (available) {
      lsSet(LS_ID, await encObj(identity));
      lsDel(OLD_ID);
    } else {
      lsSet(OLD_ID, JSON.stringify(identity));
    }
  }

  // ── SIP credentials (sync reads from memory, async encrypted writes) ──
  function getSip() { return sipCache; }

  function setSip(creds) {
    sipCache = creds || null;
    sipWrite = sipWrite.then(async function () {
      await ready;
      if (!creds) { lsDel(LS_SIP); lsDel(OLD_SIP); return; }
      if (available) { lsSet(LS_SIP, await encObj(creds)); lsDel(OLD_SIP); }
      else lsSet(OLD_SIP, JSON.stringify(creds));
    }).catch(function (e) { console.warn('[SECURE] SIP save failed:', e && e.message); });
    return sipWrite;
  }

  // ── signing ─────────────────────────────────────────────────
  // Non-extractable Ed25519 CryptoKey built from the identity's JWK; null when
  // the browser cannot import it (callers then import the JWK per signature).
  async function signKey(identity) {
    if (!identity || !identity.privateKeyJwk) return null;
    var id = identity.ocp_address;
    if (signKeys.has(id)) return signKeys.get(id);
    var k = null;
    try {
      k = await crypto.subtle.importKey('jwk', identity.privateKeyJwk, { name: 'Ed25519' }, false, ['sign']);
    } catch (e) { k = null; }
    signKeys.set(id, k);
    return k;
  }

  root.OcpSecure = {
    ready: ready,
    isAvailable: function () { return available; },
    hasIdentity: hasIdentity,
    getIdentity: getIdentity,
    setIdentity: setIdentity,
    getSip: getSip,
    setSip: setSip,
    signKey: signKey
  };
})(typeof self !== 'undefined' ? self : globalThis);
