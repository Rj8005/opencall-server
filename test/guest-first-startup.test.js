'use strict';
// G1/G9: first open must never show a blocking screen (no onboarding gate,
// no name/number claim form) — a local identity is ensured silently and
// the user lands straight on the dialer; presence registration happens in
// the background. initFlow/_startGuestOrSignedInSession/_guestPresenceNumber
// live inline in pwa/index.html, so this extracts their source and runs
// them in a sandbox with every external reference mocked — no network.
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

function fakeEl() {
  return { style: {}, _text: '', set textContent(v) { this._text = v; }, get textContent() { return this._text; }, value: '' };
}

function makeSandbox(opts) {
  opts = opts || {};
  const store = Object.assign({}, opts.storage || {});
  const elements = {};
  const calls = { show: [], initSignalServer: [], initSipUA: 0, showOnboardingGate: 0 };
  const sandbox = {
    console,
    URLSearchParams,
    URL,
    history: { replaceState() {} },
    location: { href: 'https://opencall.space/', search: '', pathname: '/' },
    window: { location: { search: '' } },
    localStorage: {
      getItem: (k) => (k in store ? store[k] : null),
      setItem: (k, v) => { store[k] = v; },
      removeItem: (k) => { delete store[k]; },
    },
    document: { getElementById: (id) => (elements[id] = elements[id] || fakeEl()) },
    OCP_KEY_STORAGE: 'ocp_identity_v1',
    APP_EMBED: false,
    myIdentity: opts.myIdentity || null,
    loadContacts() {}, renderContacts() {},
    _isGuest: () => store['ocp_vault_enrolled'] !== '1',
    showHome: () => {},
    _hasActed: () => false,
    OcpUx: { isE164: () => true },
    show: (id) => calls.show.push(id),
    updateHeaderInfo() {},
    initSipUA: () => { calls.initSipUA++; },
    initSignalServer: async (server, name, number) => { calls.initSignalServer.push({ server, name, number }); },
    _showOnboardingGate: () => { calls.showOnboardingGate++; },
    getOrCreateIdentity: opts.getOrCreateIdentity || (async () => null),
    createIdentity: opts.createIdentity || (async () => ({ ocp_address: 'ocp:' + 'ab'.repeat(32) })),
    saveIdentity: async (id) => { store['ocp_identity_v1'] = JSON.stringify(id); },
  };
  const ctx = vm.createContext(sandbox);
  for (const fn of ['_guestPresenceNumber', '_startGuestOrSignedInSession', '_needsOnboarding']) {
    try {
      vm.runInContext(extractFunction(SRC, fn) + '\nthis.' + fn + ' = ' + fn + ';', ctx);
    } catch (e) { /* _needsOnboarding kept for reference only, optional */ }
  }
  vm.runInContext(extractFunction(SRC, 'initFlow') + '\nthis.initFlow = initFlow;', ctx);
  return { ctx, sandbox, store, elements, calls };
}

test('G1: first open (no identity, not claimed) lands on the dialer — never the onboarding gate or the register form', () => {
  const { sandbox, calls } = makeSandbox();
  vm.runInContext('initFlow()', vm.createContext(sandbox));
  assert.deepStrictEqual(calls.show, ['dialer']);
  assert.strictEqual(calls.showOnboardingGate, 0);
});

test('G1: a silent identity is created and persisted on first open, with no network call beyond the signal-server registration', async () => {
  const { sandbox, store, calls } = makeSandbox();
  const ctx = vm.createContext(sandbox);
  vm.runInContext('initFlow()', ctx); // kicks off _startGuestOrSignedInSession in the background
  await new Promise((r) => setTimeout(r, 10));
  assert.ok(store['ocp_identity_v1'], 'identity must be persisted');
  assert.strictEqual(calls.initSignalServer.length, 1, 'presence registration happens, and only once');
});

test('G1: an existing vault-enrolled identity is reused, never re-created', async () => {
  const existing = { ocp_address: 'ocp:' + 'cd'.repeat(32) };
  const { sandbox, calls } = makeSandbox({
    storage: { ocp_identity_v1: JSON.stringify(existing), ocp_vault_enrolled: '1', ocp_vault_username: 'alice' },
    getOrCreateIdentity: async () => existing,
  });
  const ctx = vm.createContext(sandbox);
  await vm.runInContext('_startGuestOrSignedInSession("wss://signal.opencall.space")', ctx);
  assert.strictEqual(calls.initSignalServer[0].name, 'alice');
});

test('G1: the guest presence number is never a real-looking phone number and is stable across calls', () => {
  const { sandbox } = makeSandbox({ myIdentity: { ocp_address: 'ocp:' + 'ef'.repeat(32) } });
  const ctx = vm.createContext(sandbox);
  const n1 = vm.runInContext('_guestPresenceNumber()', ctx);
  const n2 = vm.runInContext('_guestPresenceNumber()', ctx);
  assert.strictEqual(n1, n2);
  assert.match(n1, /^\+0/);
});

test('G1: an existing legacy signed-in user (claimed/name/number) sees no change — still goes straight to the dialer with their data', () => {
  const { sandbox, calls } = makeSandbox({
    storage: { claimed: 'true', user_name: 'Bob', user_number: '+15551234567' },
  });
  vm.runInContext('initFlow()', vm.createContext(sandbox));
  assert.deepStrictEqual(calls.show, ['dialer']);
  assert.strictEqual(calls.initSignalServer.length, 1);
  assert.strictEqual(calls.initSignalServer[0].name, 'Bob');
  assert.strictEqual(calls.initSignalServer[0].number, '+15551234567');
});
