'use strict';
// G5: the header menu shows exactly one of Sign in / Sign out, matching
// guest-vs-signed-in state, and signing out/removing the identity always
// asks for confirmation first. doSignOut/_refreshAccountMenu live inline
// in pwa/index.html, so this extracts their source and runs it in a
// sandbox with every external reference mocked — no network, no reload.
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

function fakeEl() { return { style: {}, _t: '', set textContent(v) { this._t = v; }, get textContent() { return this._t; } }; }

function makeSandbox(storage) {
  const store = Object.assign({}, storage || {});
  const elements = {};
  const calls = { confirms: [], reload: 0 };
  let confirmAnswer = true;
  const sandbox = {
    console,
    confirm: (msg) => { calls.confirms.push(msg); return confirmAnswer; },
    setConfirmAnswer(v) { confirmAnswer = v; },
    localStorage: {
      getItem: (k) => (k in store ? store[k] : null),
      setItem: (k, v) => { store[k] = v; },
      removeItem: (k) => { delete store[k]; },
    },
    document: { getElementById: (id) => (elements[id] = elements[id] || fakeEl()) },
    OCP_KEY_STORAGE: 'ocp_identity_v1',
    myIdentity: { ocp_address: 'ocp:aa' },
    ws: { close() {} },
    location: { reload: () => { calls.reload++; } },
    _clearAccountState() { delete store.ocp_sip_creds_v1; delete store.ocp_pending_order; },
  };
  const ctx = vm.createContext(sandbox);
  vm.runInContext(extractFunction(SRC, '_isGuest') + '\nthis._isGuest = _isGuest;', ctx);
  vm.runInContext(extractFunction(SRC, '_refreshAccountMenu') + '\nthis._refreshAccountMenu = _refreshAccountMenu;', ctx);
  vm.runInContext(extractFunction(SRC, 'doSignOut') + '\nthis.doSignOut = doSignOut;', ctx);
  return { ctx, sandbox, store, elements, calls };
}

test('G5: a guest sees Sign in and a "remove this device identity" label', () => {
  const { ctx, elements } = makeSandbox();
  vm.runInContext('_refreshAccountMenu()', ctx);
  assert.notStrictEqual(elements['menu-signin-item'].style.display, 'none');
  assert.strictEqual(elements['menu-signout-label'].textContent, 'Remove this device identity');
});

test('G5: a signed-in user sees no Sign in item and a plain "Sign out" label', () => {
  const { ctx, elements } = makeSandbox({ ocp_vault_enrolled: '1' });
  vm.runInContext('_refreshAccountMenu()', ctx);
  assert.strictEqual(elements['menu-signin-item'].style.display, 'none');
  assert.strictEqual(elements['menu-signout-label'].textContent, 'Sign out');
});

test('G5: signing out always asks for confirmation first, and does nothing if declined', () => {
  const { ctx, sandbox, store, calls } = makeSandbox({ ocp_vault_enrolled: '1', ocp_identity_v1: '{"x":1}' });
  sandbox.setConfirmAnswer(false);
  vm.runInContext('doSignOut()', ctx);
  assert.strictEqual(calls.confirms.length, 1);
  assert.strictEqual(calls.reload, 0);
  assert.ok(store.ocp_identity_v1, 'identity untouched after a declined confirmation');
});

test('G5: confirming removes the local identity and every account flag', () => {
  const { ctx, sandbox, store, calls } = makeSandbox({
    ocp_vault_enrolled: '1', ocp_vault_username: 'alice', ocp_identity_v1: '{"x":1}', ocp_backed_up: 'true',
  });
  sandbox.setConfirmAnswer(true);
  vm.runInContext('doSignOut()', ctx);
  assert.strictEqual(calls.confirms.length, 1);
  assert.strictEqual(store.ocp_identity_v1, undefined);
  assert.strictEqual(store.ocp_vault_enrolled, undefined);
  assert.strictEqual(store.ocp_vault_username, undefined);
  assert.strictEqual(calls.reload, 1);
});
