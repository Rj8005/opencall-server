'use strict';
// H18: text over the 3D scene keeps 4.5:1 even if a frame were pure white.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');

const SRC = fs.readFileSync(path.join(__dirname, '../pwa/index.html'), 'utf8').replace(/\r\n/g, '\n');
const css = re => { const m = re.exec(SRC); assert.ok(m, String(re)); return Number(m[1]); };

const BG = [6, 10, 16];
const over = (under, alpha) => under.map((c, i) => alpha * BG[i] + (1 - alpha) * c);
const lum = rgb => rgb.map(c => c / 255).map(c => (c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4))
  .reduce((s, c, i) => s + c * [0.2126, 0.7152, 0.0722][i], 0);
const ratio = (a, b) => (Math.max(lum(a), lum(b)) + 0.05) / (Math.min(lum(a), lum(b)) + 0.05);

const TEXT = [232, 244, 255], MUTED = [155, 184, 209], INFO = [124, 192, 255];

test('H18: worst-case contrast behind the header, headline and body text', () => {
  const shade = css(/\.ocp-hero3d-shade \{[^}]*linear-gradient\(180deg, rgba\(6,10,16,([\d.]+)\)/);   // the lighter stop
  const behind = over([255, 255, 255], shade);
  const header = over(behind, css(/\.home-on \.app-header \{ background:rgba\(6,10,16,([\d.]+)\)/));
  const title = over(behind, css(/#home-screen h1 \{[^}]*background:rgba\(6,10,16,([\d.]+)\)/));
  const body = over(behind, css(/\.home-body \{ background:rgba\(6,10,16,([\d.]+)\)/));
  for (const [name, fg, bg] of [['sign-in link', INFO, header], ['logo', TEXT, header], ['headline', TEXT, title],
    ['body text', MUTED, body], ['footer links', INFO, body]]) {
    assert.ok(ratio(fg, bg) >= 4.5, name + ' ' + ratio(fg, bg).toFixed(2));
  }
});

test('H18: a band is reserved above the headline and the canvas never takes taps', () => {
  assert.ok(SRC.indexOf('<div id="home-band"') < SRC.indexOf('<h1 id="home-title">'));
  assert.match(SRC, /#screen-dialer\.has-3d #home-band \{ height:clamp\(150px, 24vh, 210px\); \}/);
  assert.match(SRC, /\.ocp-hero3d \{[^}]*pointer-events:none;/);
});
