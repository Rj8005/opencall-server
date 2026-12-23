// Generates docs/vectors/pwa-msg-v1.json with node:crypto ONLY (independent of pwa/*.js),
// so the PWA code is checked against a second implementation of Block S.
// Run: node test/gen-pwa-vectors.js
'use strict';
const c = require('crypto');
const fs = require('fs');
const path = require('path');

const ED_PKCS8 = Buffer.from('302e020100300506032b657004220420', 'hex');
const X_PKCS8 = Buffer.from('302e020100300506032b656e04220420', 'hex');
const sha256hex = b => c.createHash('sha256').update(b).digest('hex');

function account(seed) {
  const priv = c.createPrivateKey({ key: Buffer.concat([ED_PKCS8, seed]), format: 'der', type: 'pkcs8' });
  const pub = c.createPublicKey(priv).export({ format: 'der', type: 'spki' }).subarray(-32);
  const ocp = 'ocp:' + pub.toString('hex');
  const msgSeed = Buffer.from(c.hkdfSync('sha256', seed, Buffer.alloc(0), 'ocp-msgkey-seed-v1', 32));
  const mpriv = c.createPrivateKey({ key: Buffer.concat([X_PKCS8, msgSeed]), format: 'der', type: 'pkcs8' });
  const mpub = c.createPublicKey(mpriv).export({ format: 'der', type: 'spki' }).subarray(-32);
  const msgKey = mpub.toString('base64');
  const msgKeySig = c.sign(null, Buffer.from('msgkey|' + ocp + '|' + msgKey), priv).toString('base64');
  return { seedHex: seed.toString('hex'), ocp, accountPub: pub.toString('base64'), msgSeedHex: msgSeed.toString('hex'), msgKey, msgKeySig, _priv: priv, _mpriv: mpriv, _mpub: mpub };
}

function envelope(from, to, id, ts, kind, payload, ephSeed, nonce) {
  const plaintext = JSON.stringify(payload);
  const eph = c.createPrivateKey({ key: Buffer.concat([X_PKCS8, ephSeed]), format: 'der', type: 'pkcs8' });
  const ephPub = c.createPublicKey(eph).export({ format: 'der', type: 'spki' }).subarray(-32);
  const shared = c.diffieHellman({ privateKey: eph, publicKey: c.createPublicKey({ key: Buffer.concat([Buffer.from('302a300506032b656e032100', 'hex'), to._mpub]), format: 'der', type: 'spki' }) });
  const key = Buffer.from(c.hkdfSync('sha256', shared, Buffer.alloc(0), 'ocp-msg-v1', 32));
  const aad = ['ocp-msg-v1', id, from.ocp, to.ocp, kind].join('|');
  const ci = c.createCipheriv('aes-256-gcm', key, nonce);
  ci.setAAD(Buffer.from(aad));
  const body = Buffer.concat([ci.update(plaintext, 'utf8'), ci.final(), ci.getAuthTag()]);
  const raw = Buffer.concat([ephPub, nonce, body]);
  const sigText = ['msg', id, from.ocp, to.ocp, ts, kind, sha256hex(raw)].join('|');
  const sig = c.sign(null, Buffer.from(sigText), from._priv).toString('base64');
  return {
    kind, id, ts, ephSeedHex: ephSeed.toString('hex'), nonceHex: nonce.toString('hex'),
    plaintext, aad, sigText,
    envelope: { type: 'msg', id, from: from.ocp, to: to.ocp, ts, kind, ct: raw.toString('base64'), sig }
  };
}

const alice = account(Buffer.alloc(32, 0x11));
const bob = account(Buffer.alloc(32, 0x22));
const ts = 1767225600000;   // 2026-01-01T00:00:00Z, milliseconds

const text = envelope(alice, bob, '00112233445566778899aabbccddeeff', ts, 'text', { v: 1, t: 'hello bob \u2713' }, Buffer.alloc(32, 0x33), Buffer.alloc(12, 0x44));
const voice = envelope(alice, bob, 'ffeeddccbbaa99887766554433221100', ts + 1000, 'voice',
  { v: 1, mime: 'audio/webm;codecs=opus', dur: 2500, d: Buffer.from('opus-bytes-for-the-vector').toString('base64') }, Buffer.alloc(32, 0x55), Buffer.alloc(12, 0x66));

const tampered = JSON.parse(JSON.stringify(text.envelope));
const rawT = Buffer.from(tampered.ct, 'base64'); rawT[rawT.length - 1] ^= 1; tampered.ct = rawT.toString('base64');
const wrongAad = JSON.parse(JSON.stringify(text.envelope)); wrongAad.kind = 'voice';   // same ct, kind differs => AAD differs

const strip = a => ({ ocp: a.ocp, seedHex: a.seedHex, accountPub: a.accountPub, msgSeedHex: a.msgSeedHex, msgKey: a.msgKey, msgKeySig: a.msgKeySig });
const out = {
  spec: 'ocp-compat-v1', generatedBy: 'test/gen-pwa-vectors.js (node:crypto only)',
  alice: strip(alice), bob: strip(bob),
  directoryRecord: { ocp: bob.ocp, username: 'bob', accountPub: bob.accountPub, msgKey: bob.msgKey, msgKeySig: bob.msgKeySig, updatedAt: ts },
  messages: [text, voice],
  negative: [
    { name: 'tampered ct fails the signature', envelope: tampered, expect: { sigValid: false } },
    { name: 'wrong AAD (kind changed) fails decrypt, signature check is separate', envelope: wrongAad, expect: { decrypt: null } }
  ]
};
const file = path.join(__dirname, '..', 'docs', 'vectors', 'pwa-msg-v1.json');
fs.mkdirSync(path.dirname(file), { recursive: true });
fs.writeFileSync(file, JSON.stringify(out, null, 2) + '\n');
console.log('wrote', file);
