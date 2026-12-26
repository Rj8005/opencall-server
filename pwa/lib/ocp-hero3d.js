/* ocp-hero3d.js — the decorative scene behind the home screen: a desk-phone
   handset on its cradle, signal rings and a small drifting network, all built
   from primitives (no models, no textures, no requests of its own).

   start(host, { still, lowEnd }) -> true when something was drawn
   stop()                         -> frees everything and removes the canvas

   It is decoration: every failure ends in "no canvas", silently. */
import * as THREE from './three/three.hero.min.js';

const FRAME_MS = 1000 / 30;
const MAX_DPR = 1.5;
const DOTS = 26;
const LINK_DIST = 2.4;

let live = null;   // the running scene, or null

function cssColor(name, fallback) {
  const v = getComputedStyle(document.documentElement).getPropertyValue(name).trim();
  return v || fallback;
}

function build(scene, keep) {
  const accent = new THREE.Color(cssColor('--ui-accent', '#c8f55a'));
  const info = new THREE.Color(cssColor('--ui-info', '#7cc0ff'));
  const body = keep(new THREE.MeshLambertMaterial({ color: 0x35679f, emissive: info, emissiveIntensity: 0.28 }));
  const glow = keep(new THREE.MeshLambertMaterial({ color: accent, emissive: accent, emissiveIntensity: 0.55 }));

  function mesh(parent, geometry, material, x, y, z) {
    const m = new THREE.Mesh(keep(geometry), material);
    m.position.set(x || 0, y || 0, z || 0);
    parent.add(m);
    return m;
  }

  const phone = new THREE.Group();

  // cradle: base, two prongs, dial ring
  mesh(phone, new THREE.BoxGeometry(3.2, 0.7, 1.7), body, 0, -1.15, 0);
  mesh(phone, new THREE.BoxGeometry(2.6, 0.35, 1.3), body, 0, -0.65, 0);
  for (const x of [-1.05, 1.05]) mesh(phone, new THREE.CylinderGeometry(0.16, 0.2, 0.6, 16), body, x, -0.3, 0);
  mesh(phone, new THREE.TorusGeometry(0.3, 0.06, 10, 32), glow, 0, -1.15, 0.87);

  // handset: arched grip with an earpiece and a mouthpiece
  const grip = mesh(phone, new THREE.TorusGeometry(1.55, 0.22, 12, 40, Math.PI * 0.6), body, 0, -1.2, 0);
  grip.rotation.z = Math.PI * 0.2;
  for (const side of [-1, 1]) {
    const cup = mesh(phone, new THREE.CylinderGeometry(0.46, 0.55, 0.45, 24), body, side * 1.22, -0.02, 0);
    cup.rotation.z = side * -0.3;
    const rim = mesh(cup, new THREE.TorusGeometry(0.42, 0.04, 8, 32), glow, 0, -0.24, 0);
    rim.rotation.x = Math.PI / 2;
  }
  scene.add(phone);

  // signal rings, each with its own opacity
  const rings = [0, 1, 2].map(i => {
    const material = keep(new THREE.MeshBasicMaterial({ color: accent, transparent: true, opacity: 0, depthWrite: false }));
    const ring = mesh(scene, new THREE.TorusGeometry(1, 0.012, 6, 64), material, 0, 0.1, -0.6);
    return { ring, material, phase: i / 3 };
  });

  // drifting dots joined by faint lines when they are close
  const pos = new Float32Array(DOTS * 3);
  const vel = new Float32Array(DOTS * 3);
  for (let i = 0; i < DOTS; i++) {
    pos.set([(Math.random() - 0.5) * 8, (Math.random() - 0.5) * 10, -1 - Math.random() * 2], i * 3);
    vel.set([(Math.random() - 0.5) * 0.25, (Math.random() - 0.5) * 0.25, 0], i * 3);
  }
  const dotGeo = keep(new THREE.BufferGeometry());
  dotGeo.setAttribute('position', new THREE.BufferAttribute(pos, 3));
  scene.add(new THREE.Points(dotGeo, keep(new THREE.PointsMaterial({ color: info, size: 0.07 }))));

  const linePos = new Float32Array(DOTS * (DOTS - 1) * 3);   // every pair, two ends
  const lineGeo = keep(new THREE.BufferGeometry());
  lineGeo.setAttribute('position', new THREE.BufferAttribute(linePos, 3));
  scene.add(new THREE.LineSegments(lineGeo,
    keep(new THREE.LineBasicMaterial({ color: info, transparent: true, opacity: 0.22 }))));

  scene.add(new THREE.AmbientLight(0xffffff, 1.1));
  const sun = new THREE.DirectionalLight(0xffffff, 1.4);
  sun.position.set(2, 4, 5);
  scene.add(sun);

  // t: seconds since start, dt: seconds since the last frame
  return function update(t, dt) {
    phone.position.y = 0.6 + Math.sin(t * 0.8) * 0.12;
    phone.rotation.set(0.16, -0.25 + Math.sin(t * 0.35) * 0.3, 0);
    for (const r of rings) {
      const p = (t * 0.22 + r.phase) % 1;
      r.ring.scale.setScalar(1.4 + p * 2.6);
      r.ring.position.y = phone.position.y - 0.4;
      r.material.opacity = 0.45 * (1 - p);
    }
    for (let i = 0; i < DOTS * 3; i++) {
      pos[i] += vel[i] * dt;
      const limit = i % 3 === 0 ? 4 : 5;
      if (i % 3 !== 2 && Math.abs(pos[i]) > limit) { pos[i] = Math.sign(pos[i]) * limit; vel[i] = -vel[i]; }
    }
    let n = 0;
    for (let a = 0; a < DOTS; a++) for (let b = a + 1; b < DOTS; b++) {
      if (Math.hypot(pos[a * 3] - pos[b * 3], pos[a * 3 + 1] - pos[b * 3 + 1]) > LINK_DIST) continue;
      for (const k of [a, b]) for (let c = 0; c < 3; c++) linePos[n++] = pos[k * 3 + c];
    }
    lineGeo.setDrawRange(0, n / 3);
    lineGeo.attributes.position.needsUpdate = true;
    dotGeo.attributes.position.needsUpdate = true;
  };
}

export function stop() {
  const s = live;
  if (!s) return;
  live = null;
  cancelAnimationFrame(s.raf);
  for (const [target, type, fn] of s.listeners) target.removeEventListener(type, fn);
  for (const thing of s.owned) { try { thing.dispose(); } catch (e) {} }
  if (s.renderer) {
    try { s.renderer.dispose(); s.renderer.forceContextLoss(); } catch (e) {}
  }
  s.wrap.remove();
}

export function start(host, opts) {
  opts = opts || {};
  stop();
  try {
    // three logs its own WebGL errors; a background must not fill the console.
    if (THREE.setConsoleFunction) THREE.setConsoleFunction(() => {});

    const wrap = document.createElement('div');
    wrap.className = 'ocp-hero3d';
    wrap.setAttribute('aria-hidden', 'true');
    const canvas = document.createElement('canvas');
    // Ask for the context ourselves, so "no WebGL" is a quiet false.
    const context = canvas.getContext('webgl2', { alpha: true, antialias: !opts.lowEnd, powerPreference: 'low-power' });
    if (!context) return false;
    const shade = document.createElement('div');   // keeps text contrast
    shade.className = 'ocp-hero3d-shade';
    wrap.appendChild(canvas);
    wrap.appendChild(shade);

    const owned = [];
    const s = live = { wrap, owned, listeners: [], raf: 0, renderer: null };
    const keep = thing => { owned.push(thing); return thing; };

    const renderer = s.renderer = new THREE.WebGLRenderer({ canvas, context });
    renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, MAX_DPR));
    const scene = new THREE.Scene();
    const camera = new THREE.PerspectiveCamera(45, 1, 0.1, 50);
    const update = build(scene, keep);
    host.insertBefore(wrap, host.firstChild);

    const resize = () => {
      const w = window.innerWidth || 1, h = window.innerHeight || 1;
      renderer.setSize(w, h, false);
      camera.aspect = w / h;
      // Fit the phone (3.5 units wide, centred 0.15 above the origin) into the
      // band the page keeps clear for it above the headline.
      const band = document.getElementById('home-band')?.getBoundingClientRect();
      const centre = band && band.height ? band.top + (window.scrollY || 0) + band.height / 2 : h * 0.22;
      const wide = Math.min(w * 0.64, 270, band && band.height ? band.height * 1.6 : 270);
      const halfTan = Math.tan(22.5 * Math.PI / 180);
      camera.position.z = 3.5 * h / (2 * halfTan * wide);
      scene.position.y = (h / 2 - centre) * 3.5 / wide - 0.15;
      camera.updateProjectionMatrix();
    };
    const listen = (target, type, fn) => { target.addEventListener(type, fn); s.listeners.push([target, type, fn]); };

    const aim = { x: 0, y: 0 };
    let t = 0, last = 0;
    const draw = dt => {
      t += dt;
      update(t, dt);
      camera.position.x += (aim.x - camera.position.x) * 0.08;
      camera.position.y += (aim.y - camera.position.y) * 0.08;
      camera.lookAt(0, 0, 0);
      renderer.render(scene, camera);
    };

    resize();
    draw(0);

    const gone = () => { stop(); if (opts.onLost) opts.onLost(); };
    listen(canvas, 'webglcontextlost', gone);
    listen(window, 'resize', () => { resize(); if (opts.still) draw(0); });
    if (opts.still) return true;

    const frame = now => {
      if (live !== s) return;
      s.raf = requestAnimationFrame(frame);
      if (last && now - last < FRAME_MS - 2) return;
      const dt = last ? Math.min((now - last) / 1000, 0.1) : 0;
      last = now;
      try { draw(dt); } catch (e) { gone(); }
    };
    listen(window, 'pointermove', e => {
      aim.x = (e.clientX / (window.innerWidth || 1) - 0.5) * 1.2;
      aim.y = (0.5 - e.clientY / (window.innerHeight || 1)) * 0.8;
    });
    listen(document, 'visibilitychange', () => {
      cancelAnimationFrame(s.raf);
      last = 0;
      if (!document.hidden) s.raf = requestAnimationFrame(frame);
    });
    if (!document.hidden) s.raf = requestAnimationFrame(frame);
    return true;
  } catch (e) {
    stop();
    return false;
  }
}
