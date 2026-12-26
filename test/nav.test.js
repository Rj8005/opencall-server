'use strict';
// H16: back arrow and browser back, with a mock history stack.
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

const FNS = ['_inCall', '_renderBack', '_syncNav', '_navSyncSoon', '_onPopState', '_closeViews', '_enterSub', '_returnHome',
  'goBackHome', '_onBackKey', 'showHome', 'hideHome', 'homePhone', 'homeShowOcp',
  'showActiveCallOverlay', 'hideActiveCallOverlay', 'showIncomingOverlay', 'hideIncomingOverlay'];

function app(opts) {
  opts = opts || {};
  const elements = {}, log = { left: 0, scenes: 0, stops: 0 };
  const el = id => elements[id] || (elements[id] = (() => {
    const classes = new Set();
    return {
      id, style: {}, hidden: id.startsWith('home-view') || id === 'nav-back', value: '', textContent: '',
      classList: { add: c => classes.add(c), remove: c => classes.delete(c), contains: c => classes.has(c),
        toggle: (c, on) => { if (on) classes.add(c); else classes.delete(c); } },
      focus() {}
    };
  })());
  // Entry 0 is the page as it was opened; back from it leaves the site.
  const stack = [null]; let at = 0; const queue = [];
  const history = {
    pushState: state => { stack.splice(at + 1); stack.push(state); at++; },
    back: () => queue.push(-1)
  };
  const ctx = vm.createContext({
    APP_EMBED: !!opts.app, history, location: { hash: '' }, window: {}, queueMicrotask,
    document: { getElementById: el, querySelector: () => null },
    _setCallPrivacy() {},
    _isGuest: () => true, _scheduleHero: () => log.scenes++, _stopHero: () => log.stops++
  });
  vm.runInContext('var _homeSub = null, _navPushed = false, _navIgnorePop = false;', ctx);
  for (const f of FNS) vm.runInContext(extractFunction(f), ctx);
  const flush = async () => {
    await new Promise(r => setImmediate(r));
    while (queue.length) {
      queue.shift();
      if (at === 0) { log.left++; continue; }
      at--;
      ctx._e = { state: stack[at] };
      vm.runInContext('_onPopState(_e)', ctx);
      await new Promise(r => setImmediate(r));
    }
  };
  const run = async code => { vm.runInContext(code, ctx); await flush(); };
  const swipe = () => run('history.back()');
  const onHome = () => el('screen-dialer').classList.contains('home-on') && !el('screen-dialer').classList.contains('home-sub');
  const arrow = () => !el('nav-back').hidden;
  return { run, swipe, el, onHome, arrow, log, depth: () => at };
}

for (const [card, open] of [['dialer', 'homePhone()'], ['link', "_enterSub('link')"], ['ocp', 'homeShowOcp()']]) {
  test('H16: ' + card + ' screen shows the arrow; arrow returns home with the scene restarted and input kept', async () => {
    const a = app();
    await a.run('showHome()');
    assert.ok(!a.arrow() && a.depth() === 0);
    await a.run(open);
    assert.ok(a.arrow() && !a.onHome());
    assert.strictEqual(a.depth(), 1);
    a.el('inp-dial').value = '+9198';
    a.el('home-ocp-input').value = '@ali';
    const scenes = a.log.scenes;
    await a.run('goBackHome()');
    assert.ok(a.onHome() && !a.arrow());
    assert.strictEqual(a.depth(), 0, 'the entry is consumed');
    assert.strictEqual(a.log.scenes, scenes + 1);
    assert.strictEqual(a.el('inp-dial').value, '+9198');
    assert.strictEqual(a.el('home-ocp-input').value, '@ali');
  });
}

test('H16: entering a screen keeps the header, and so the arrow, on screen', () => {
  assert.match(extractFunction('_enterSub'), /window\.scrollTo\?\.\(0, 0\)/);
  assert.match(extractFunction('homePhone'), /focus\(\{ preventScroll: true \}\)/);
});

test('H16: popstate returns home, and the next back leaves the site', async () => {
  const a = app();
  await a.run('showHome(); homePhone()');
  await a.swipe();
  assert.ok(a.onHome());
  assert.strictEqual(a.log.left, 0);
  await a.swipe();
  assert.strictEqual(a.log.left, 1);
});

test('H16: back is ignored while ringing or in a call, and the arrow is hidden', async () => {
  for (const show of ["showIncomingOverlay('A', '1')", 'showActiveCallOverlay()']) {
    const a = app();
    await a.run('showHome(); homePhone()');
    await a.run(show);
    assert.ok(!a.arrow());
    await a.swipe();
    await a.swipe();
    await a.run('goBackHome()');
    assert.ok(!a.onHome());
    assert.strictEqual(a.depth(), 1, 're-pushed');
    assert.strictEqual(a.log.left, 0);
    await a.run('hideIncomingOverlay(); hideActiveCallOverlay()');
    assert.ok(a.arrow(), 'the arrow comes back when the call ends');
  }
});

test('H16: a call with no home screen open is guarded too, and leaves no history trap behind', async () => {
  const a = app();   // a skip-rule user on the dialer
  await a.run('showActiveCallOverlay()');
  await a.swipe();
  assert.strictEqual(a.log.left, 0);
  await a.run('hideActiveCallOverlay()');
  assert.strictEqual(a.depth(), 0);
  assert.ok(!a.arrow());
});

test('H16: ringing -> answered keeps a single entry', async () => {
  const a = app();
  await a.run("showIncomingOverlay('A', '1')");
  await a.run('hideIncomingOverlay(); showActiveCallOverlay()');
  assert.strictEqual(a.depth(), 1);
});

test('H16: Escape goes back; a skip-rule user has no arrow; app=1 has neither arrow nor entry', async () => {
  const a = app();
  await a.run('showHome(); homePhone()');
  await a.run("_onBackKey({ key: 'Escape', preventDefault() {} })");
  assert.ok(a.onHome());
  assert.ok(!app().arrow());
  const e = app({ app: true });
  await e.run('showHome(); _enterSub("dialer"); showActiveCallOverlay()');
  assert.ok(!e.arrow());
  assert.strictEqual(e.depth(), 0);
});

test('H16: the arrow is a labelled 44px button and the listeners are registered', () => {
  assert.match(SRC, /id="nav-back" class="nav-back" aria-label="Back to home"/);
  assert.match(SRC, /\.nav-back \{[^}]*width:44px; height:44px;/);
  assert.match(SRC, /addEventListener\('popstate', _onPopState\)/);
  assert.match(SRC, /addEventListener\('keydown', _onBackKey\)/);
});
