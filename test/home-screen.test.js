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

const FIRST_ACTION_DECL = /const FIRST_ACTION_KEY = [^\n]*;/.exec(SRC)?.[0] || '';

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
    _scheduleHero() {}, _stopHero() {},   // the 3D backdrop has its own file of tests
    _setCallPrivacy() {},   // call labels: call-labels.test.js
    _closeViews() {}, _syncNav() {}, _enterSub() {},   // back navigation: nav.test.js
    WebSocket: function () { throw new Error('unexpected network call'); }
  }, extra);
  const ctx = vm.createContext(box);
  vm.runInContext(FIRST_ACTION_DECL, ctx);
  for (const fn of fns) vm.runInContext(extractFunction(fn), ctx);
  const run = code => vm.runInContext(code, ctx);
  return { box, store, elements, run, el: id => box.document.getElementById(id) };
}

const homeOn = s => s.el('screen-dialer').classList.contains('home-on');

// ── H1 ──────────────────────────────────────────────────────
test('H1: the markup has the headline, three cards, the trust line and a Sign in link', () => {
  assert.ok(SRC.includes('<h1 id="home-title">Talk to anyone. Start in seconds.</h1>'));
  const cards = [...SRC.matchAll(/<em class="home-tag">(\w+)<\/em>\s*<strong>([^<]+)<\/strong>/g)].map(m => [m[2], m[1]]);
  assert.deepStrictEqual(cards, [['Call an OpenCall friend', 'Free'], ['Share a call link', 'Free'], ['Call a phone number', 'Paid']]);
  assert.ok(SRC.includes('Calls between OpenCall users are always free and encrypted.'));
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

// ── H3 ──────────────────────────────────────────────────────
const LINK_FNS = ['_isGuest', '_whenRegistered', '_claimLinkHandle', '_guestCallLink', 'homeCreateLink'];

function linkSandbox(opts) {
  opts = opts || {};
  const sent = [], saved = [], texts = [], buttons = [], opened = [];
  const s = sandbox([], Object.assign({
    setTimeout, clearTimeout, Uint8Array, Array, Promise,
    crypto: { getRandomValues: a => a.fill(10) },
    location: { origin: 'https://opencall.space' },
    navigator: opts.navigator || {},
    myIdentity: { ocp_address: 'ocp:' + 'ab'.repeat(32) },
    ws: { readyState: 1, _ocpRegistered: true },
    _signRaw: async () => 'sig',
    _linkInbox: async () => ({ username: opts.username || null, settings: opts.settings || { enabled: false, blocklist: [] } }),
    _linkSaveSettings: async (id, settings) => saved.push(settings),
    _onbText: (p, t) => { texts.push(t); return {}; },
    _onbButton: (p, label, style, fn) => { buttons.push({ label, fn }); return {}; },
    _ONB: {}, _copyText: () => {},
    openCallLink: () => opened.push('full'),
    _markFirstAction: () => s.box.localStorage.setItem('ocp_first_action', '1'),
    _showOnboardingGate: () => { throw new Error('no gate'); },
    _enrollExistingIdentity: () => { throw new Error('no enrolment'); }
  }, opts.extra));
  s.run('let _linkClaim = null;');
  for (const fn of LINK_FNS) s.run(extractFunction(fn));
  s.box.wsSend = msg => { sent.push(msg); s.run('_linkClaim.done(true)'); };
  return Object.assign(s, { sent, saved, texts, buttons, opened });
}

test('H3: a guest gets a link with no account — random handle claimed, link switched on', async () => {
  const s = linkSandbox();
  await s.run('homeCreateLink()');
  assert.deepStrictEqual(s.sent.map(m => m.type), ['claim_handle']);
  assert.match(s.sent[0].handle, /^g_[0-9a-f]{10}$/);
  assert.strictEqual(s.saved[0].enabled, true);
  assert.ok(s.texts.includes('https://opencall.space/u/' + s.sent[0].handle));
  assert.ok(s.texts.some(t => /needs no account/.test(t)));
  assert.strictEqual(s.store.ocp_first_action, '1');
  assert.deepStrictEqual(s.buttons.map(b => b.label), ['Copy']);
});

test('H3: an existing handle is reused, an enabled link is not rewritten, Share shows when available', async () => {
  const s = linkSandbox({ username: 'alice', settings: { enabled: true }, navigator: { share: async () => {} } });
  await s.run('homeCreateLink()');
  assert.strictEqual(s.sent.length, 0);
  assert.strictEqual(s.saved.length, 0);
  assert.ok(s.texts.includes('https://opencall.space/u/alice'));
  assert.deepStrictEqual(s.buttons.map(b => b.label), ['Share', 'Copy']);
});

test('H3: a signed-in user gets the existing call-link panel', async () => {
  const s = linkSandbox({ extra: {} });
  s.box.localStorage.setItem('ocp_vault_enrolled', '1');
  await s.run('homeCreateLink()');
  assert.deepStrictEqual(s.opened, ['full']);
  assert.strictEqual(s.sent.length, 0);
});

test('H3: the signed-in panel prefers the account username over an earlier guest link handle', () => {
  assert.match(extractFunction('openCallLink'), /localStorage\.getItem\('ocp_vault_username'\) \|\| data\.username/);
});

// ── H4 ──────────────────────────────────────────────────────
function ocpSandbox() {
  const calls = [], lookups = [];
  const s = sandbox(['_parseOcpTarget', '_homeOcpMsg', 'homeShowOcp', 'homeCallOcp'], {
    ws: { readyState: 1, _ocpRegistered: true },
    myIdentity: { ocp_address: 'ocp:' + 'ab'.repeat(32) },
    callWithOcp: ocp => calls.push(ocp),
    _resolveAndAct: (raw, action) => lookups.push([raw, action])
  });
  const dial = v => { s.el('home-ocp-input').value = v; s.run('homeCallOcp()'); };
  return Object.assign(s, { calls, lookups, dial, msg: () => s.el('home-ocp-msg').textContent });
}

test('H4: an ocp: address and an @handle start the existing free call', () => {
  const s = ocpSandbox();
  s.dial('  OCP:' + 'CD'.repeat(32) + ' ');
  s.dial('@Alice');
  assert.deepStrictEqual(s.calls, ['ocp:' + 'cd'.repeat(32)]);
  assert.deepStrictEqual(s.lookups, [['@alice', 'call']]);
});

test('H4: invalid input shows an inline message and sends nothing', () => {
  const s = ocpSandbox();
  for (const bad of ['', 'alice', '@ab', 'ocp:123', '+919876543210', '112']) {
    s.dial(bad);
    assert.match(s.msg(), /@name or an ocp: address/, bad);
  }
  s.dial('ocp:' + 'ab'.repeat(32));
  assert.match(s.msg(), /your own/);
  s.box.ws._ocpRegistered = false;
  s.dial('@alice');
  assert.match(s.msg(), /still connecting/);
  assert.strictEqual(s.calls.length + s.lookups.length, 0);
});

// The home screen may now load exactly these, all same-origin, after first paint.
const HOME_MAY_LOAD = [/^\/lib\/ocp-hero3d\.js$/, /^\.\/three\/[\w.-]+\.js$/];

test('H7/H14: the only things the home screen loads are the local 3D files', () => {
  const read = f => fs.readFileSync(path.join(__dirname, '../pwa/lib', f), 'utf8');
  const specifiers = code => [...code.matchAll(/(?:\bfrom\s*|\bimport\s*\(\s*|^import\s*)(['"])([^'"\n]+)\1/gm)].map(m => m[2]);
  const loader = SRC.slice(SRC.indexOf('// ── home: 3D backdrop loader'), SRC.indexOf('// The dialer as it always was'));
  const hero = read('ocp-hero3d.js');
  const seen = [...specifiers(loader), ...specifiers(hero)];
  assert.ok(seen.length >= 2);
  for (const spec of seen) assert.ok(HOME_MAY_LOAD.some(ok => ok.test(spec)), spec);
  for (const code of [loader, hero]) assert.doesNotMatch(code, /https?:|fetch\(|XMLHttpRequest|WebSocket|sendBeacon|new Image|importScripts/);
  // three's own files import only their siblings.
  for (const f of fs.readdirSync(path.join(__dirname, '../pwa/lib/three')).filter(f => f.endsWith('.js'))) {
    for (const spec of specifiers(read('three/' + f))) assert.match(spec, /^\.\/three\.[\w.]+\.js$/, f);
  }
});

test('H24: narrow phones get a one-row header and a compact dialer', () => {
  assert.match(SRC, /@media \(max-width: 380px\) \{\s*#screen-dialer:not\(\.home-on\) \.app-header \{ flex-wrap:nowrap;/);
  assert.match(SRC, /@media \(max-width: 380px\) and \(max-height: 700px\)[\s\S]*?\.key \{ min-height:54px;/);
});

// ── H5 ──────────────────────────────────────────────────────
test('H5: the flag holds only "1", and placing a call sets it and leaves the home screen', () => {
  const s = sandbox(['_hasActed', '_markFirstAction', 'showHome', 'hideHome', '_isGuest', 'showCallingScreen'], {
    showActiveCallOverlay() {}, startRingback() {}
  });
  s.run('showHome()');
  assert.strictEqual(s.run('_hasActed()'), false);
  s.run('showCallingScreen("+919876543210")');
  assert.deepStrictEqual(s.store, { ocp_first_action: '1' });
  assert.ok(!homeOn(s));
  assert.strictEqual(s.run('_hasActed()'), true);
});

test('H5: a free invite link counts, and the header menu has a Home entry', () => {
  assert.match(SRC, /msg\.type === 'free_invite_ready'\) \{\n\s*_markFirstAction\(\);/);
  assert.match(SRC, /id="menu-home-item"[^>]*onclick="closeProfileSheet\(\);showHome\(\)"/);
});

// ── H6 ──────────────────────────────────────────────────────
test('H6: app=1 never shows the home screen and never sets the flag', () => {
  const s = sandbox(['showHome', '_markFirstAction', '_isGuest'], { APP_EMBED: true });
  s.run('showHome(); _markFirstAction()');
  assert.ok(!homeOn(s));
  assert.deepStrictEqual(s.store, {});
  assert.ok(SRC.includes('html.app-embed #home-screen { display: none !important; }'));
  assert.doesNotMatch(SRC.slice(SRC.indexOf('window.ocpDial = function'), SRC.indexOf('function _normalizeE164')), /showHome|home-/);
});

// ── H7 ──────────────────────────────────────────────────────
test('H7: the home markup and styles load nothing — no images, links, fonts or other origins', () => {
  const markup = SRC.slice(SRC.indexOf('<section id="home-screen"'), SRC.indexOf('</section>', SRC.indexOf('<section id="home-screen"')));
  const css = SRC.slice(SRC.indexOf('/* ── home screen'), SRC.indexOf('</style>', SRC.indexOf('/* ── home screen')));
  for (const part of [markup, css]) {
    assert.ok(part.length > 100);
    assert.doesNotMatch(part, /https?:|<img|<script|<link|<iframe|url\(|@import|@font-face/i);
  }
  for (const fn of ['showHome', 'hideHome', 'homePhone', 'homeShowOcp', '_hasActed', '_markFirstAction']) {
    assert.doesNotMatch(extractFunction(fn), /fetch|wsSend|WebSocket|sendBeacon|analytics|Image\(/i, fn);
  }
});

// ── H8: startup end to end, real initFlow ───────────────────
function boot(opts) {
  opts = opts || {};
  const sockets = [], overlays = [];
  const s = sandbox(['_isGuest', '_hasActed', 'showHome', 'hideHome', 'initFlow'], Object.assign({
    URLSearchParams, URL,
    window: { location: { search: opts.search || '' } },
    history: { replaceState() {} },
    OcpUx: { isE164: () => true },
    loadContacts() {}, renderContacts() {}, show() {}, updateHeaderInfo() {}, initSipUA() {},
    initSignalServer: () => sockets.push('legacy'),
    _startGuestOrSignedInSession: () => sockets.push('session'),
    openSignInSheet: () => overlays.push('signin'),
    _showOnboardingGate: () => overlays.push('gate'),
    _onbShell: () => overlays.push('shell')
  }, { storage: opts.storage, APP_EMBED: !!opts.app }));
  s.run('initFlow()');
  return Object.assign(s, { sockets, overlays });
}

test('H8: first open shows the cards, with no overlay and no request of its own', () => {
  const s = boot();
  assert.ok(homeOn(s));
  assert.deepStrictEqual(s.overlays, []);
  // Only the G1 presence session, as before; fetch and WebSocket throw if the home screen touches them.
  assert.deepStrictEqual(s.sockets, ['session']);
});

test('H8: after a first action a reload goes to the dialer', () => {
  assert.ok(!homeOn(boot({ storage: { ocp_first_action: '1' } })));
});

test('H8: signed-in users (vault or legacy) see no home screen', () => {
  assert.ok(!homeOn(boot({ storage: { ocp_vault_enrolled: '1', ocp_vault_username: 'alice' } })));
  assert.ok(!homeOn(boot({ storage: { claimed: 'true', user_name: 'Bob', user_number: '+15551234567' } })));
});

test('H8: app=1 shows no home screen', () => {
  assert.ok(!homeOn(boot({ app: true, search: '?app=1&number=%2B15551234567' })));
});

// ── H10 ─────────────────────────────────────────────────────
test('H10: honest copy — required statements present, no overclaiming', () => {
  const from = SRC.indexOf('<section id="home-screen"');
  const home = SRC.slice(from, SRC.indexOf('</section>', from));
  assert.match(home, /How it works/);
  // The five facts, in plain words.
  assert.match(home, /free account and an OpenCall number first, and these calls are charged/);
  assert.match(home, /normal phone network, so they aren't end-to-end private/);
  assert.match(home, /OpenCall can't reach emergency services/);
  assert.match(home, /No sign-up needed to begin\./);
  assert.match(home, /The person calling needs no account/);
  assert.match(home, /Your privacy/);
  // No jargon on the three cards.
  for (const card of home.match(/<button type="button" class="home-card"[\s\S]*?<\/button>/g)) {
    assert.doesNotMatch(card.replace(/<[^>]+>/g, ' '), /WebRTC|end-to-end|ocp:/);
  }
  assert.ok(home.includes('href="/privacy"') && home.includes('href="/terms"'));
  const tiles = home.slice(home.indexOf('class="home-grid"'), home.indexOf('</ul>', home.indexOf('class="home-grid"'))).match(/<li>/g);
  assert.ok(tiles.length >= 4 && tiles.length <= 6);
  assert.doesNotMatch(home, /anonym|unhack|military|untraceable|\boffline\b|\bmesh\b|\bAPK\b|iPhone/i);
});
