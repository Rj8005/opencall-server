'use strict';
// G9: the one item from the task's acceptance list not already covered by
// an earlier commit's tests — account creation must keep the same ocp:
// address (G3's "upgrade in place", nothing migrates). The rest of G9's
// list is covered already: guest-first-startup.test.js (silent identity,
// no onboarding overlay), guest-privacy.test.js (no network call at first
// open), signin-sheet.test.js (PSTN-as-guest opens the sheet, a free-first
// OCP number doesn't, cancel is a no-op, a signed-in user never sees it),
// guest-calls-and-embed.test.js (the app=1 path never shows it).
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');

const SRC = fs.readFileSync(path.join(__dirname, '../pwa/index.html'), 'utf8');

function extractFunction(src, name) {
  const re = new RegExp('(?:async\\s+)?function\\s+' + name + '\\s*\\(');
  const m = re.exec(src);
  assert.ok(m, name + ' not found in index.html');
  const start = m.index;
  let i = src.indexOf('{', start);
  let depth = 0;
  for (; i < src.length; i++) {
    if (src[i] === '{') depth++;
    else if (src[i] === '}') { depth--; if (depth === 0) break; }
  }
  return src.slice(start, i + 1);
}

test('G9/G3: creating an account signs the EXISTING identity, never a freshly minted one', () => {
  const body = extractFunction(SRC, '_sheetCreateAccount');
  // myIdentity is read (and lazily filled in from storage), never replaced
  // with a new mnemonic/keypair, before being handed to vaultCreate.
  assert.doesNotMatch(body, /createIdentity\(\)/, 'must not mint a new identity when creating an account');
  assert.match(body, /vaultCreate\(myIdentity, username, password\)/, 'must sign the existing myIdentity');
});

test('G9/G3: vault.js create() requires proof of an existing key — it can never mint one (recap of the G0 finding)', () => {
  const vaultSrc = fs.readFileSync(path.join(__dirname, '../server/vault.js'), 'utf8');
  assert.match(vaultSrc, /verifyOcpSig\(ocp, 'vault-create:' \+ username \+ ':' \+ ocp, sig\)/);
});
