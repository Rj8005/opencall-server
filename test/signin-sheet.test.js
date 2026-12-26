'use strict';
// G2/G9: the sign-in sheet is opened only when an action needs an account.
// A PSTN dial as a guest must open it; a free OCP number must not; cancel
// must leave dial state untouched. openSignInSheet/_isGuest/the relevant
// slice of doCall() live inline in pwa/index.html, so this extracts their
// source and runs it in a sandbox with every external reference mocked.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');
const vm = require('vm');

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

function makeSandbox() {
  const store = {};
  const calls = { dialHints: [], signInSheetOpens: [], placeSipCall: 0, callingScreen: [] };
  let signInSheetAnswer = true;
  const sandbox = {
    console,
    localStorage: {
      getItem: (k) => (k in store ? store[k] : null),
      setItem: (k, v) => { store[k] = v; },
      removeItem: (k) => { delete store[k]; },
    },
    OcpUx: {
      cleanDial: (v) => v,
      isEmergencyNumber: () => false,
      isE164: () => true,
    },
    document: { getElementById: () => ({ value: '+15551234567' }) },
    APP_EMBED: false,
    USE_IDT_DIALOUT: true,
    dhtReady: false,
    myIdentity: { ocp_address: 'ocp:' + 'ab'.repeat(32) },
    callWith: null, currentDialedNumber: null, _callEnding: null,
    showDialHint: (msg, isErr) => calls.dialHints.push({ msg, isErr }),
    showCallingScreen: (to) => calls.callingScreen.push(to),
    placeSipCall: (to) => { calls.placeSipCall++; },
    _isHandleInput: () => false,
    dhtLookupPhone: async () => null,
    OcpRoute: { afterResolve: () => ({ reason: 'ok' }) },
    callWithOcp: (ocp) => { calls.callWithOcp = ocp; },
    openSignInSheet: async (reason) => { calls.signInSheetOpens.push(reason); return signInSheetAnswer; },
    setSignInAnswer(v) { signInSheetAnswer = v; },
    setDhtReady(v, lookup) { sandbox.dhtReady = v; if (lookup) sandbox.dhtLookupPhone = lookup; },
  };
  const ctx = vm.createContext(sandbox);
  vm.runInContext(extractFunction(SRC, '_isGuest') + '\nthis._isGuest = _isGuest;', ctx);
  vm.runInContext(extractFunction(SRC, 'doCall') + '\nthis.doCall = doCall;', ctx);
  return { ctx, sandbox, store, calls };
}

test('G2/G9: a PSTN dial as a guest opens the sign-in sheet', async () => {
  const { ctx, calls } = makeSandbox();
  await vm.runInContext('doCall()', ctx);
  assert.strictEqual(calls.signInSheetOpens.length, 1);
  assert.strictEqual(calls.placeSipCall, 1, 'dial resumes after the sheet succeeds');
});

test('G2/G9: cancelling the sheet leaves dial state unchanged — no call is placed', async () => {
  const { ctx, sandbox, calls } = makeSandbox();
  sandbox.setSignInAnswer(false);
  await vm.runInContext('doCall()', ctx);
  assert.strictEqual(calls.signInSheetOpens.length, 1);
  assert.strictEqual(calls.placeSipCall, 0, 'no call placed after cancel');
  assert.strictEqual(calls.callingScreen.length, 0);
});

test('G2/G9: an existing signed-in user (vault-enrolled) never sees the sheet for a PSTN dial', async () => {
  const { ctx, store, calls } = makeSandbox();
  store.ocp_vault_enrolled = '1';
  await vm.runInContext('doCall()', ctx);
  assert.strictEqual(calls.signInSheetOpens.length, 0);
  assert.strictEqual(calls.placeSipCall, 1);
});

test('G2/G9: a free-first OCP lookup hit never opens the sign-in sheet, even as a guest', async () => {
  const { ctx, sandbox, calls } = makeSandbox();
  sandbox.setDhtReady(true, async () => 'ocp:' + 'cd'.repeat(32));
  await vm.runInContext('doCall()', ctx);
  assert.strictEqual(calls.signInSheetOpens.length, 0);
  assert.ok(calls.callWithOcp, 'routed as a free OCP call instead');
  assert.strictEqual(calls.placeSipCall, 0);
});

test('G2/G9: _isGuest reflects ocp_vault_enrolled', () => {
  const { ctx, store } = makeSandbox();
  assert.strictEqual(vm.runInContext('_isGuest()', ctx), true);
  store.ocp_vault_enrolled = '1';
  assert.strictEqual(vm.runInContext('_isGuest()', ctx), false);
});
