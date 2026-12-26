'use strict';
// H-series: the action home screen. Functions are extracted from
// pwa/index.html and run against mocks — no DOM library, no network.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');
const vm = require('vm');

const SRC = fs.readFileSync(path.join(__dirname, '../pwa/index.html'), 'utf8').replace(/\r\n/g, '\n');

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

function fakeEl() {
  const classes = new Set();
  return {
    style: {}, hidden: false, value: '', textContent: '', children: [],
    classList: {
      add: c => classes.add(c), remove: c => classes.delete(c), contains: c => classes.has(c),
      toggle: (c, on) => { if (on) classes.add(c); else classes.delete(c); }
    },
    appendChild(c) { this.children.push(c); }, focus() { this.focused = true; }
  };
}

function sandbox(fns, extra) {
  const store = Object.assign({}, (extra && extra.storage) || {});
  const elements = {};
  const box = Object.assign({
    console,
    APP_EMBED: false,
    localStorage: {
      getItem: k => (k in store ? store[k] : null),
      setItem: (k, v) => { store[k] = String(v); },
      removeItem: k => { delete store[k]; }
    },
    document: { getElementById: id => (elements[id] = elements[id] || fakeEl()) },
    fetch: () => { throw new Error('unexpected network call'); },
    WebSocket: function () { throw new Error('unexpected network call'); }
  }, extra);
  const ctx = vm.createContext(box);
  for (const fn of fns) vm.runInContext(extractFunction(fn), ctx);
  const run = code => vm.runInContext(code, ctx);
  return { box, store, elements, run, el: id => box.document.getElementById(id) };
}

const homeOn = s => s.el('screen-dialer').classList.contains('home-on');

// ── H1 ──────────────────────────────────────────────────────
test('H1: the markup has the headline, three cards, the trust line and a Sign in link', () => {
  assert.ok(SRC.includes('<h1 id="home-title">Call anyone. No account needed.</h1>'));
  for (const label of ['Call a phone number', 'Create a call link', 'Call an OpenCall ID']) {
    assert.ok(SRC.includes('<strong>' + label + '</strong>'), label);
  }
  assert.ok(SRC.includes('Private by default · Free between OpenCall users'));
  assert.match(SRC, /id="home-signin"[^>]*onclick="homeSignIn\(\)">Sign in</);
  assert.match(SRC, /<section id="home-screen"[^>]*hidden>/);
});

test('H1: showHome reveals the cards without any request or overlay', () => {
  const s = sandbox(['showHome', 'hideHome', '_isGuest']);
  s.run('showHome()');
  assert.ok(homeOn(s));
  assert.strictEqual(s.el('home-screen').hidden, false);
  assert.doesNotMatch(extractFunction('showHome'), /fetch|wsSend|showModal|_onbShell|openSignInSheet/);
});

test('H1: cancelling the sign-in sheet keeps the home screen; success leaves it', async () => {
  let answer = false;
  const s = sandbox(['showHome', 'hideHome', '_isGuest', 'homeSignIn'], { openSignInSheet: async () => answer });
  s.run('showHome()');
  await s.run('homeSignIn()');
  assert.ok(homeOn(s), 'cancel loses nothing');
  answer = true;
  await s.run('homeSignIn()');
  assert.ok(!homeOn(s));
});

// ── H2 ──────────────────────────────────────────────────────
test('H2: the phone card opens the dialer and asks for nothing', () => {
  const s = sandbox(['showHome', 'hideHome', '_isGuest', 'homePhone'], {
    openSignInSheet: () => { throw new Error('the sheet belongs to the PSTN dial, not the card'); }
  });
  s.run('showHome(); homePhone()');
  assert.ok(!homeOn(s));
  assert.match(SRC, /id="home-card-phone" onclick="homePhone\(\)"/);
  assert.match(extractFunction('doCall'), /if \(!APP_EMBED && _isGuest\(\)\) \{[\s\S]*openSignInSheet\('Create a free account to call phone numbers'\)/);
});
