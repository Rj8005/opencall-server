'use strict';
// H17: the Android app chip, menu entry and /download share one source.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');
const vm = require('vm');

const pwa = path.join(__dirname, '../pwa');
const read = f => fs.readFileSync(path.join(pwa, f), 'utf8').replace(/\r\n/g, '\n');
const SRC = read('index.html');
const VERSION = JSON.parse(read('app/version.json'));

function extractFunction(name) {
  const m = new RegExp('function\\s+' + name + '\\s*\\(').exec(SRC);
  assert.ok(m, name + ' not found in index.html');
  let i = SRC.indexOf('{', m.index), depth = 0;
  for (; i < SRC.length; i++) {
    if (SRC[i] === '{') depth++;
    else if (SRC[i] === '}' && --depth === 0) break;
  }
  return SRC.slice(m.index, i + 1);
}

const PUBLISHED = { available: true, versionName: '1.2.0', versionCode: 3, sizeBytes: 12897485,
  url: 'https://github.com/Rj8005/opencall/releases/download/v1.2.0/opencall.apk', sha256: 'a'.repeat(64) };

function render(info, app) {
  const els = {};
  // As in the markup: button hidden, "Coming soon" showing, menu item disabled.
  const el = id => els[id] || (els[id] = { hidden: id === 'app-chip-get', disabled: id === 'menu-app-item', textContent: '' });
  const location = {};
  const ctx = vm.createContext({ APP_EMBED: !!app, document: { getElementById: el }, location });
  for (const f of ['_androidState', '_renderAndroidApp']) vm.runInContext(extractFunction(f), ctx);
  ctx.info = info;
  vm.runInContext('_renderAndroidApp(info)', ctx);
  return { el, location, touched: Object.keys(els).length };
}

test('H17: the copy in index.html matches version.json (node scripts/sync-app-info.js)', () => {
  const m = /^const APP_INFO = (.*);$/m.exec(SRC);
  assert.deepStrictEqual(JSON.parse(m[1]), VERSION);
});

test('H17: unavailable — "Coming soon", no link anywhere', () => {
  const r = render({ ...PUBLISHED, available: false });
  assert.strictEqual(r.touched, 0, 'the static markup is the unavailable state');
  assert.match(SRC, /<span id="app-chip-soon" class="app-chip-soon">Coming soon</);
  assert.match(SRC, /<a id="app-chip-get" class="app-chip-btn" rel="noopener" hidden>/);
  assert.match(SRC, /id="menu-app-item" class="sheet-item" disabled>/);
});

test('H17: available — button with version and size; the menu entry follows', () => {
  const r = render(PUBLISHED);
  assert.strictEqual(r.el('app-chip-get').href, PUBLISHED.url);
  assert.strictEqual(r.el('app-chip-get').hidden, false);
  assert.strictEqual(r.el('app-chip-soon').hidden, true);
  assert.strictEqual(r.el('app-chip-meta').textContent, 'Android only · v1.2.0 · 12.3 MB');
  assert.strictEqual(r.el('menu-app-item').disabled, false);
  r.el('menu-app-item').onclick();
  assert.strictEqual(r.location.href, PUBLISHED.url);
});

test('H17: a download anywhere but our GitHub is never offered', () => {
  for (const url of ['', 'https://example.com/a.apk', 'https://github.com/other/x.apk', 'http://github.com/Rj8005/a.apk', 'https://github.com.evil.test/Rj8005/a']) {
    assert.strictEqual(render({ ...PUBLISHED, url }).touched, 0, url);
  }
});

test('H17: app=1 gets no chip and no menu entry', () => {
  assert.strictEqual(render(PUBLISHED, true).touched, 0);
  assert.ok(SRC.includes('html.app-embed #menu-app-item { display: none !important; }'));
  const chip = SRC.indexOf('<div id="app-chip"');
  assert.ok(chip > SRC.indexOf('<section id="home-screen"') && chip < SRC.indexOf('<p class="home-trust">'), 'inside the home screen, below the cards');
});

test('H17: nothing on first open fetches version.json, and the service worker never caches it', () => {
  assert.doesNotMatch(SRC, /fetch\([^)]*version\.json/);
  assert.match(read('sw.js'), /url\.includes\('\/app\/version\.json'\)\) return;/);
  assert.match(read('download.js'), /fetch\('\/app\/version\.json'/);
});

test('H17: /download says Android only, warns honestly, and claims no more', () => {
  const page = read('download.html');
  assert.match(page, /<strong>Android only\.<\/strong>/);
  assert.match(page, /Play Protect may warn you, because the app is not from the Play Store\./);
  assert.match(page, /id="dl-sha-row" hidden/);
  assert.doesNotMatch(page, /iPhone|emergency calls work|metres|meters|range/i);
});
