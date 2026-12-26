'use strict';
// H14: the 3D backdrop — loading rules, silent fallbacks and clean-up.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');
const vm = require('vm');

const pwa = path.join(__dirname, '../pwa');
const SRC = fs.readFileSync(path.join(pwa, 'index.html'), 'utf8').replace(/\r\n/g, '\n');
const HERO = fs.readFileSync(path.join(pwa, 'lib/ocp-hero3d.js'), 'utf8').replace(/\r\n/g, '\n');

function extractFunction(name) {
  const m = new RegExp('(?:async\\s+)?function\\s+' + name + '\\s*\\(').exec(SRC);
  assert.ok(m, name + ' not found in index.html');
  let i = SRC.indexOf('{\n', m.index), depth = 0;
  if (SRC.indexOf('\n', m.index) < i || i < 0) i = SRC.indexOf('{', m.index);
  for (; i < SRC.length; i++) {
    if (SRC[i] === '{') depth++;
    else if (SRC[i] === '}' && --depth === 0) break;
  }
  return SRC.slice(m.index, i + 1);
}

// ── shouldLoad3D ────────────────────────────────────────────
const OK = { appEmbed: false, homeShowing: true, saveData: false, deviceMemory: 8, cores: 8, webgl: true, reducedMotion: false };

test('H14: shouldLoad3D truth table', () => {
  const ctx = vm.createContext({});
  vm.runInContext(extractFunction('shouldLoad3D'), ctx);
  const cases = [
    [{}, 'animate'],
    [{ deviceMemory: undefined, cores: undefined }, 'animate'],
    [{ deviceMemory: 4, cores: 4 }, 'animate'],
    [{ reducedMotion: true }, 'still'],
    [{ appEmbed: true }, false],
    [{ homeShowing: false }, false],
    [{ saveData: true }, false],
    [{ deviceMemory: 2 }, false],
    [{ deviceMemory: 0.5 }, false],
    [{ cores: 2 }, false],
    [{ webgl: false }, false],
    [{ webgl: false, reducedMotion: true }, false]
  ];
  for (const [change, want] of cases) {
    ctx.env = Object.assign({}, OK, change);
    assert.strictEqual(vm.runInContext('shouldLoad3D(env)', ctx), want, JSON.stringify(change));
  }
});

// ── loader ──────────────────────────────────────────────────
function loader(opts) {
  opts = opts || {};
  const log = { imports: 0, starts: [], stops: 0, errors: 0, probes: 0 };
  const home = { hidden: false };
  const dialer = { classList: { toggle: (c, on) => { log.band = on; } } };
  const ctx = vm.createContext({
    APP_EMBED: !!opts.app,
    console: { error: () => log.errors++, warn: () => log.errors++, log() {} },
    navigator: opts.navigator || { deviceMemory: 8, hardwareConcurrency: 8 },
    window: {}, requestAnimationFrame: f => f(), setTimeout: f => f(),
    document: {
      getElementById: id => (id === 'home-screen' ? home : id === 'screen-dialer' ? dialer : {}),
      createElement: () => ({ getContext: () => { log.probes++; return opts.noWebGL ? null : { getExtension: () => null }; } })
    }
  });
  vm.runInContext('var _heroGen = 0, _heroModule = null;', ctx);
  for (const fn of ['shouldLoad3D', '_setBand', '_hasWebGL', '_heroEnv', '_loadHero', '_scheduleHero', '_stopHero']) {
    vm.runInContext(extractFunction(fn), ctx);
  }
  ctx._importHero = async () => {
    log.imports++;
    if (opts.importFails) throw new Error('offline');
    return { start: (host, o) => { log.starts.push(o); return opts.drawn !== false; }, stop: () => log.stops++ };
  };
  const run = async code => { vm.runInContext(code, ctx); await new Promise(r => setImmediate(r)); };
  return { log, home, run };
}

test('H14: the module is imported only after a frame and idle time, then started', async () => {
  const l = loader();
  await l.run('_scheduleHero()');
  assert.strictEqual(l.log.imports, 1);
  const { onLost, ...first } = l.log.starts[0];
  assert.deepStrictEqual(first, { still: false, lowEnd: false });
  assert.strictEqual(l.log.band, true);
  onLost();
  assert.strictEqual(l.log.band, false, 'a lost context collapses the band');
  assert.match(extractFunction('_scheduleHero'), /requestAnimationFrame[\s\S]*requestIdleCallback\([\s\S]*timeout/);
});

test('H14: app=1, a hidden home screen, data saver and no WebGL never import it', async () => {
  for (const opts of [{ app: true }, { noWebGL: true }, { navigator: { connection: { saveData: true } } }]) {
    const l = loader(opts);
    await l.run('_scheduleHero()');
    assert.strictEqual(l.log.imports, 0, JSON.stringify(opts));
    assert.strictEqual(l.log.errors, 0);
  }
  const l = loader();
  l.home.hidden = true;
  await l.run('_scheduleHero()');
  assert.strictEqual(l.log.imports, 0);
  assert.strictEqual(l.log.probes, 0, 'nothing probes WebGL when the home screen is not shown');
});

test('H14: skip-rule startup paths never reach the loader', () => {
  // The only caller is showHome(); initFlow calls that for first-time guests only
  // (the skip cases themselves are run in home-screen.test.js).
  assert.strictEqual(SRC.match(/_scheduleHero\(\);/g).length, 1);
  assert.ok(extractFunction('showHome').includes('_scheduleHero();'));
  assert.ok(extractFunction('initFlow').includes('if (_isGuest() && !_hasActed()) showHome();'));
  assert.ok(extractFunction('hideHome').includes('_stopHero();'));
});

test('H14: a failed import is silent', async () => {
  const l = loader({ importFails: true });
  await l.run('_scheduleHero()');
  assert.strictEqual(l.log.starts.length, 0);
  assert.strictEqual(l.log.errors, 0);
});

test('H14: leaving before the import finishes means nothing starts', async () => {
  const l = loader();
  await l.run('_scheduleHero(); _stopHero();');
  assert.strictEqual(l.log.starts.length, 0);
});

test('H14: reduced motion asks for a still frame', async () => {
  const l = loader();
  await l.run('window.matchMedia = () => ({ matches: true }); _scheduleHero()');
  assert.strictEqual(l.log.starts[0].still, true);
});

test('H24: the band collapses whenever the scene is skipped, fails or cannot draw', async () => {
  for (const opts of [{ noWebGL: true }, { importFails: true }, { drawn: false }, { navigator: { connection: { saveData: true } } }]) {
    const l = loader(opts);
    await l.run('_scheduleHero()');
    assert.strictEqual(l.log.band, false, JSON.stringify(opts));
  }
  assert.match(SRC, /#home-band \{ height:0; \}/);
});

// ── the module itself, against a stand-in THREE ─────────────
function scene(opts) {
  opts = opts || {};
  const log = { disposed: 0, made: 0, rendererDisposed: 0, lost: 0, removed: 0, frames: 0, renders: 0, errors: 0 };
  const listeners = new Set();
  const target = () => ({
    addEventListener: (t, f) => listeners.add(f),
    removeEventListener: (t, f) => listeners.delete(f)
  });
  const vec = () => ({ x: 0, y: 0, z: 0, set() {}, setScalar() {} });
  class Thing {
    constructor() {
      this.position = vec(); this.rotation = vec(); this.scale = vec();
      this.attributes = { position: {} };
    }
    add() {} setAttribute() {} setDrawRange() {} lookAt() {} updateProjectionMatrix() {}
  }
  class Owned extends Thing { constructor() { super(); log.made++; } dispose() { log.disposed++; } }
  const THREE = {};
  for (const n of ['Color', 'Mesh', 'Group', 'Points', 'LineSegments', 'AmbientLight', 'DirectionalLight', 'Scene', 'PerspectiveCamera', 'BufferAttribute']) THREE[n] = class extends Thing {};
  for (const n of ['MeshLambertMaterial', 'MeshBasicMaterial', 'PointsMaterial', 'LineBasicMaterial', 'BoxGeometry', 'CylinderGeometry', 'TorusGeometry', 'BufferGeometry']) THREE[n] = class extends Owned {};
  THREE.WebGLRenderer = class {
    constructor() { if (opts.rendererThrows) throw new Error('no gl'); }
    setPixelRatio(r) { log.ratio = r; } setSize() {} render() { log.renders++; }
    dispose() { log.rendererDisposed++; } forceContextLoss() { log.lost++; }
  };
  const element = tag => Object.assign(target(), {
    tag, appendChild() {}, setAttribute() {}, remove: () => log.removed++,
    getContext: () => (opts.noWebGL ? null : {})
  });
  const ctx = vm.createContext({
    THREE,
    console: { error: () => log.errors++, warn: () => log.errors++, log() {} },
    document: Object.assign(target(), { createElement: element, documentElement: {}, hidden: false, getElementById: () => null }),
    window: Object.assign(target(), { innerWidth: 390, innerHeight: 844, devicePixelRatio: 3 }),
    getComputedStyle: () => ({ getPropertyValue: () => '' }),
    requestAnimationFrame: () => ++log.frames,
    cancelAnimationFrame() {}
  });
  vm.runInContext(HERO.replace(/^import .*$/m, '').replace(/^export /gm, ''), ctx);
  ctx.host = { insertBefore: () => { log.inserted = true; }, firstChild: null };
  const run = code => vm.runInContext(code, ctx);
  return { log, listeners, run };
}

test('H14: stop() disposes every geometry and material, the renderer, the listeners and the canvas', () => {
  const s = scene();
  assert.strictEqual(s.run('start(host, {})'), true);
  assert.ok(s.log.inserted && s.log.made > 10 && s.listeners.size >= 4);
  assert.strictEqual(s.log.ratio, 1.5, 'devicePixelRatio is capped');
  s.run('stop(); stop()');
  assert.strictEqual(s.log.disposed, s.log.made);
  assert.strictEqual(s.log.rendererDisposed, 1);
  assert.strictEqual(s.log.lost, 1);
  assert.strictEqual(s.log.removed, 1);
  assert.strictEqual(s.listeners.size, 0);
});

test('H14: a still frame renders once and starts no animation loop', () => {
  const s = scene();
  s.run('start(host, { still: true })');
  assert.strictEqual(s.log.renders, 1);
  assert.strictEqual(s.log.frames, 0);
});

test('H14: no WebGL, or a renderer that throws, returns false with nothing left behind and no errors', () => {
  for (const opts of [{ noWebGL: true }, { rendererThrows: true }]) {
    const s = scene(opts);
    assert.strictEqual(s.run('start(host, {})'), false);
    assert.ok(!s.log.inserted);
    assert.strictEqual(s.log.errors, 0);
    assert.strictEqual(s.listeners.size, 0);
  }
});

// ── service worker ──────────────────────────────────────────
test('H14: the cache version is bumped and the 3D files are never precached', () => {
  const sw = fs.readFileSync(path.join(pwa, 'sw.js'), 'utf8');
  assert.match(sw, /const CACHE = 'ocp-v58';/);
  assert.doesNotMatch(/const ASSETS = \[[^\]]*\]/.exec(sw)[0], /hero3d|three/);
});

test('H15: the vendored bundle exports every THREE name the scene uses', async () => {
  const lib = await import(require('url').pathToFileURL(path.join(pwa, 'lib/three/three.hero.min.js')).href);
  for (const [, name] of HERO.matchAll(/THREE\.(\w+)/g)) assert.strictEqual(typeof lib[name], 'function', name);
});
