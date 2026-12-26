'use strict';
// H23: call screens say "Encrypted" only for OpenCall and link calls.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');
const vm = require('vm');

const pwa = path.join(__dirname, '../pwa');
const read = f => fs.readFileSync(path.join(pwa, f), 'utf8').replace(/\r\n/g, '\n');
const SRC = read('index.html');
const PHONE = 'Phone network - not end-to-end private';

function extractFunction(name) {
  const m = new RegExp('(?:async\\s+)?function\\s+' + name + '\\s*\\(').exec(SRC);
  assert.ok(m, name + ' not found in index.html');
  let i = SRC.indexOf('{', m.index), depth = 0;
  for (; i < SRC.length; i++) {
    if (SRC[i] === '{') depth++;
    else if (SRC[i] === '}' && --depth === 0) break;
  }
  return SRC.slice(m.index, i + 1);
}

function screen() {
  const els = {};
  const el = id => els[id] || (els[id] = { style: {}, textContent: '' });
  const ctx = vm.createContext({
    document: { getElementById: el },
    _markFirstAction() {}, hideHome() {}, showActiveCallOverlay() {}, startRingback() {}, _syncNav() {}
  });
  for (const f of ['_setCallPrivacy', 'showCallingScreen', 'showIncomingOverlay']) vm.runInContext(extractFunction(f), ctx);
  return { el, run: c => vm.runInContext(c, ctx) };
}

test('H23: outgoing and incoming labels follow the call type; unknown is never "Encrypted"', () => {
  const s = screen();
  for (const [code, want] of [["showCallingScreen('bob', 'ocp')", 'Encrypted'], ["showCallingScreen('+9198')", PHONE]]) {
    s.run(code);
    assert.strictEqual(s.el('call-privacy').textContent, want, code);
  }
  s.run("showIncomingOverlay('Bob', 'ocp:1', 'ocp')");
  assert.strictEqual(s.el('inc-privacy').textContent, 'Encrypted');
  assert.strictEqual(s.el('inc-route').textContent, 'via OCP network · free');
  s.run("showIncomingOverlay('+9198', '+9198')");
  assert.strictEqual(s.el('inc-privacy').textContent, PHONE);
  assert.strictEqual(s.el('call-privacy').textContent, PHONE, 'answering an incoming phone call keeps the phone label');
  assert.strictEqual(s.el('inc-route').textContent, 'via phone network');
});

test('H23: every call path passes the right type', () => {
  assert.match(extractFunction('callWithOcp'), /showCallingScreen\([^\n]*'ocp'\)/);
  for (const phonePath of [SRC.slice(SRC.indexOf('window.ocpDial = function'), SRC.indexOf('function _normalizeE164')), extractFunction('doCall')]) {
    assert.doesNotMatch(phonePath, /'ocp'\)/);
  }
  assert.match(SRC, /showIncomingOverlay\(callerNumber, callerNumber\);/);   // SIP: no type, so phone
  assert.match(SRC, /showIncomingOverlay\(msg\.fromName \|\| 'Unknown', msg\.from, 'ocp'\)/);
  assert.match(SRC, /callMode = 'link';[^\n]*\n\s*_setCallPrivacy\('ocp'\)/);
  assert.match(SRC, /callMode = 'relay';\n\s*_setCallPrivacy\('phone'\)/);
});

test('H23: no screen says "End-to-end encrypted"', () => {
  for (const f of ['index.html', 'answer.html']) assert.doesNotMatch(read(f), /End-to-end encrypted/i, f);
});

test('H23: privacy page is accurate about phone calls and backups, and keeps its DRAFT marker', () => {
  const p = read('privacy.html').replace(/\s+/g, ' ');
  assert.match(p, /listen to calls between OpenCall users; phone-number calls also pass through our phone-network providers/);
  assert.match(p, /stay on it unless you back them up; backups are encrypted before they leave your device/);
  assert.doesNotMatch(p, /never transmitted|never sent to us|listen to your calls/);
  assert.match(p, /DRAFT for lawyer review/);
});

// ── /download: minimum Android version ──────────────────────
async function download(info) {
  const els = {};
  const el = id => els[id] || (els[id] = { hidden: true, textContent: '' });
  const ctx = vm.createContext({ document: { getElementById: el }, fetch: async () => ({ json: async () => info }) });
  vm.runInContext(read('download.js'), ctx);
  await new Promise(r => setImmediate(r));
  return el;
}

test('H23: the minimum-version line shows only when minAndroid is set', async () => {
  for (const info of [{}, { minAndroid: '' }]) assert.strictEqual((await download(info))('dl-min').hidden, true);
  const el = await download({ minAndroid: '8.0' });
  assert.strictEqual(el('dl-min').hidden, false);
  assert.strictEqual(el('dl-min-v').textContent, '8.0');
  const page = read('download.html');
  assert.match(page, /<div id="dl-min" hidden>/);
  assert.doesNotMatch(page, /\[[A-Z][A-Z0-9 ]+\]/, 'no placeholder can render');
});
