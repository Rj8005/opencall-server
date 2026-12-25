'use strict';
// X4: the Android app's ?app=1&name=...&number=... bootstrap (pwa/index.html,
// inside the APP_EMBED branch) must validate `number` with the same E.164
// helper used for dialing (OcpUx.isE164) before trusting it, and silently
// ignore an invalid one rather than storing/using it.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');
const vm = require('vm');
const OcpUx = require('../pwa/ocp-ux.js');

const SRC = fs.readFileSync(path.join(__dirname, '../pwa/index.html'), 'utf8');

function extractAppEmbedBlock(src) {
  const marker = "const appQP       = new URLSearchParams(window.location.search);";
  const start = src.indexOf(marker);
  assert.ok(start !== -1, 'APP_EMBED bootstrap block not found in index.html');
  const end = src.indexOf('initSipUA();', start);
  assert.ok(end !== -1);
  return src.slice(start, end);
}

function run(search) {
  const store = new Map();
  const calls = { updateHeaderInfo: null, show: null };
  const sandbox = {
    window: { location: { search } },
    localStorage: {
      getItem: (k) => (store.has(k) ? store.get(k) : null),
      setItem: (k, v) => store.set(k, v),
    },
    OcpUx,
    URLSearchParams,
    show: (s) => { calls.show = s; },
    updateHeaderInfo: (n, num) => { calls.updateHeaderInfo = [n, num]; },
    initSipUA: () => {},
  };
  const ctx = vm.createContext(sandbox);
  vm.runInContext(extractAppEmbedBlock(SRC), ctx);
  return { store, calls };
}

test('X4: a well-formed E.164 number from the URL is accepted and stored', () => {
  const { store, calls } = run('?app=1&name=Alice&number=%2B14165551234');
  assert.strictEqual(store.get('user_number'), '+14165551234');
  assert.deepStrictEqual(calls.updateHeaderInfo, ['Alice', '+14165551234']);
});

test('X4: a malformed number from the URL is ignored silently, not stored', () => {
  const { store, calls } = run('?app=1&name=Alice&number=not-a-number<script>');
  assert.strictEqual(store.get('user_number'), undefined, 'the invalid number must never be stored');
  assert.strictEqual(calls.updateHeaderInfo[1], '', 'no cached fallback existed, so the number stays empty');
});

test('X4: a number missing the + / country code is ignored (not E.164)', () => {
  const { store } = run('?app=1&name=Bob&number=4165551234');
  assert.strictEqual(store.get('user_number'), undefined);
});

test('X4: an invalid URL number falls back to a previously cached valid one, not blank', () => {
  // Simulate an earlier, legitimate load having already cached a number.
  const store = new Map();
  store.set('user_number', '+919876543210');
  const sandbox = {
    window: { location: { search: '?app=1&name=Carol&number=garbage' } },
    localStorage: {
      getItem: (k) => (store.has(k) ? store.get(k) : null),
      setItem: (k, v) => store.set(k, v),
    },
    OcpUx, URLSearchParams,
    show: () => {},
    updateHeaderInfo: (n, num) => { sandbox._seen = [n, num]; },
    initSipUA: () => {},
  };
  const ctx = vm.createContext(sandbox);
  vm.runInContext(extractAppEmbedBlock(SRC), ctx);
  assert.strictEqual(store.get('user_number'), '+919876543210', 'cached valid number must be preserved, not overwritten by garbage');
});
