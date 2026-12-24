'use strict';
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');

const root = path.join(__dirname, '..', 'pwa');
function walk(d) { return fs.readdirSync(d, { withFileTypes: true }).flatMap(e => e.isDirectory() ? walk(path.join(d, e.name)) : [path.join(d, e.name)]); }

test('M5: no legal-identity placeholder ships in any page or script', () => {
  const bad = [];
  for (const f of walk(root).filter(x => /\.(html|js|json|xml|txt|css)$/.test(x))) {
    fs.readFileSync(f, 'utf8').split('\n').forEach((ln, i) => {
      if (/\[(LEGAL NAME|ADDRESS|SUPPORT EMAIL|YOUR FULL LEGAL NAME)\]/.test(ln)) bad.push(path.relative(root, f) + ':' + (i + 1));
    });
  }
  assert.deepStrictEqual(bad, []);
});
test('M2: the support form sends to the support address shown on the pages', () => {
  const s = fs.readFileSync(path.join(root, 'support.html'), 'utf8');
  const to = /data-to="([^"]+)"/.exec(s);
  assert.ok(to, 'data-to is set');
  assert.ok(s.includes('mailto:' + to[1]), 'same address is shown on the page');
});
