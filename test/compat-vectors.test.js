// Checks the real pwa/ocp-dir.js + pwa/ocp-msg.js (and server msg verification) against docs/vectors.
// Run: node --test test/        (or: node test/compat-vectors.test.js)
'use strict';
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');
const c = require('crypto');

require('../pwa/ocp-dir.js');
require('../pwa/ocp-msg.js');
const { OcpDir, OcpMsg } = globalThis;

const root = path.join(__dirname, '..', 'docs', 'vectors');
const B64 = s => Buffer.from(s, 'base64');

function identityOf(a) {
  const ED_PKCS8 = Buffer.from('302e020100300506032b657004220420', 'hex');
  const priv = c.createPrivateKey({ key: Buffer.concat([ED_PKCS8, Buffer.from(a.seedHex, 'hex')]), format: 'der', type: 'pkcs8' });
  return { ocp_address: a.ocp, privateKeyHex: a.seedHex, privateKeyJwk: priv.export({ format: 'jwk' }) };
}

function suite(file, label) {
  const V = JSON.parse(fs.readFileSync(file, 'utf8'));

  test(label + ': directory record verifies, and a forged one does not', async () => {
    const r = await OcpDir.verifyMsgKeyRecord(V.directoryRecord);
    assert.ok(r, 'record must verify');
    assert.strictEqual(B64(V.directoryRecord.msgKey).toString('hex'), r.x25519Hex);
    const badKey = Object.assign({}, V.directoryRecord, { msgKey: B64(V.alice.msgKey).toString('base64') });
    assert.strictEqual(await OcpDir.verifyMsgKeyRecord(badKey), false, 'swapped msgKey');
    const badOcp = Object.assign({}, V.directoryRecord, { ocp: V.alice.ocp });
    assert.strictEqual(await OcpDir.verifyMsgKeyRecord(badOcp), false, 'ocp does not derive from accountPub');
  });

  test(label + ': msgKey and msgKeySig match', async () => {
    const id = identityOf(V.bob);
    const k = await OcpDir.msgKey(id);
    assert.strictEqual(B64(V.bob.msgKey).toString('hex'), k.x25519Hex);
    assert.strictEqual(await OcpDir.msgKeySigFor(id, V.bob.msgKey), V.bob.msgKeySig);   // Ed25519 is deterministic
  });

  for (const m of V.messages) {
    test(label + ': ' + m.kind + ' envelope is reproduced byte for byte', async () => {
      const env = await OcpMsg.build(identityOf(V.alice), {
        to: V.bob.ocp, kind: m.kind, id: m.id, payload: JSON.parse(m.plaintext),
        test: { ephSeed: Buffer.from(m.ephSeedHex, 'hex'), nonce: Buffer.from(m.nonceHex, 'hex'), ts: m.ts, recipientPub: B64(V.bob.msgKey) }
      });
      assert.deepStrictEqual(env, m.envelope);
    });
    test(label + ': ' + m.kind + ' envelope verifies and decrypts', async () => {
      assert.strictEqual(await OcpMsg.verify(m.envelope), true);
      const pt = await OcpMsg.open(identityOf(V.bob), m.envelope.ct, m.envelope);
      assert.ok(pt, 'decrypt');
      assert.strictEqual(new TextDecoder().decode(pt), m.plaintext);
      assert.strictEqual(OcpMsg.dec(pt).v, 1);
    });
  }

  for (const n of V.negative) {
    test(label + ': negative: ' + n.name, async () => {
      if ('sigValid' in n.expect) assert.strictEqual(await OcpMsg.verify(n.envelope), n.expect.sigValid);
      if ('decrypt' in n.expect) assert.strictEqual(await OcpMsg.open(identityOf(V.bob), n.envelope.ct, n.envelope), n.expect.decrypt);
    });
  }
}

suite(path.join(root, 'pwa-msg-v1.json'), 'pwa');

const android = path.join(root, 'android-msg-v1.json');
if (fs.existsSync(android)) suite(android, 'android');
else test('android-msg-v1.json', { skip: 'docs/vectors/android-msg-v1.json not present - skipped (drop the Android file there, same schema as pwa-msg-v1.json)' }, () => {});

test('PWA limits: voice > 60 s and envelope > 256 KB are refused', async () => {
  const V = JSON.parse(fs.readFileSync(path.join(root, 'pwa-msg-v1.json'), 'utf8'));
  const t = { ephSeed: Buffer.alloc(32, 7), nonce: Buffer.alloc(12, 8), ts: Date.now(), recipientPub: B64(V.bob.msgKey) };
  await assert.rejects(OcpMsg.build(identityOf(V.alice), { to: V.bob.ocp, kind: 'voice', payload: { mime: 'audio/webm', dur: 60001, d: 'AA==' }, test: t }), { code: 'voice_too_long' });
  await assert.rejects(OcpMsg.build(identityOf(V.alice), { to: V.bob.ocp, kind: 'file', payload: { name: 'x', d: 'A'.repeat(300 * 1024) }, test: t }), { code: 'too_large' });
});
