'use strict';
// Reads pwa/vercel.json against a list of paths. Supports the pattern forms used there:
//   exact paths, :name(regex), :name, and :name* (headers).
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');

const root = path.join(__dirname, '..', 'pwa');
const cfg = JSON.parse(fs.readFileSync(path.join(root, 'vercel.json'), 'utf8'));

function toRe(src) {
  const parts = [];
  let rest = src;
  const tok = /:([a-zA-Z_]+)(\((?:[^()]|\([^()]*\))*\)|\*)?/g;
  let out = '', last = 0, m;
  while ((m = tok.exec(src))) {
    out += src.slice(last, m.index).replace(/[.+?^${}|[\]\\]/g, '\\$&');
    const n = m[1], q = m[2];
    out += q === '*' ? '(?<' + n + '>.*)' : q ? '(?<' + n + '>' + q.slice(1, -1) + ')' : '(?<' + n + '>[^/]+)';
    last = tok.lastIndex;
  }
  out += src.slice(last).replace(/[.+?^${}|[\]\\]/g, '\\$&');
  return new RegExp('^' + out + '$');
}
function rewrite(p) {
  for (const r of cfg.rewrites) {
    const m = toRe(r.source).exec(p);
    if (m) return r.destination.replace(/:([a-zA-Z_]+)/g, (x, n) => (m.groups && m.groups[n]) || '');
  }
  return null;
}
function resolves(p) {
  const dest = rewrite(p) || p;
  const file = dest.split('?')[0];
  if (file === '/') return fs.existsSync(path.join(root, 'index.html'));
  return fs.existsSync(path.join(root, file));
}
const redirects = cfg.redirects || [];
function redirectFor(host, p) {
  for (const r of redirects) {
    const h = (r.has || []).find(x => x.type === 'host');
    if (h && h.value !== host) continue;
    const m = toRe(r.source.replace('/(.*)', '/:rest*')).exec(p);
    if (m && m.groups) return { status: r.permanent ? 308 : 307, to: r.destination.replace('$1', m.groups.rest || '').replace(':rest*', m.groups.rest || '') };
  }
  return null;
}

test('L7: PWA entry points and guest call pages still resolve', () => {
  for (const p of ['/', '/index.html', '/answer', '/u/alice', '/u/bob_123', '/u/OCP-ABCD-EFGH', '/u/x1', '/terms', '/privacy', '/aup', '/manifest.json', '/sw.js', '/ui.css'])
    assert.ok(resolves(p), p);
});
test('L7: /u/<name> goes to the username page, other /u/<id> to connect', () => {
  assert.strictEqual(rewrite('/u/alice'), '/u.html?u=alice');
  assert.strictEqual(rewrite('/u/AB-12'), '/connect.html?id=AB-12');
  assert.strictEqual(rewrite('/answer'), '/answer.html');
});
test('L7: unknown paths match no rewrite and no file, so Vercel serves 404.html with status 404', () => {
  assert.ok(fs.existsSync(path.join(root, '404.html')));
  for (const p of ['/nope', '/wp-admin', '/download.php', '/u', '/u/', '/a/b/c'])
    assert.ok(!resolves(p), p);
  assert.ok(!cfg.rewrites.some(r => r.source === '/(.*)' || r.source === '/:path*'), 'no catch-all rewrite (it would hide the 404)');
});
test('L7: 404.html links home and is noindex', () => {
  const h = fs.readFileSync(path.join(root, '404.html'), 'utf8');
  assert.match(h, /href="\/"/);
  assert.match(h, /noindex/);
});

test('L8: www.opencall.space redirects permanently to the apex, keeping the path', () => {
  const r = redirects.find(x => (x.has || []).some(h => h.type === 'host' && h.value === 'www.opencall.space'));
  assert.ok(r, 'redirect rule exists');
  assert.strictEqual(r.permanent, true);
  assert.strictEqual(r.destination, 'https://opencall.space/$1');
  assert.deepStrictEqual(redirectFor('www.opencall.space', '/privacy'), { status: 308, to: 'https://opencall.space/privacy' });
  assert.deepStrictEqual(redirectFor('www.opencall.space', '/u/alice'), { status: 308, to: 'https://opencall.space/u/alice' });
  assert.deepStrictEqual(redirectFor('www.opencall.space', '/'), { status: 308, to: 'https://opencall.space/' });
  assert.strictEqual(redirectFor('opencall.space', '/privacy'), null);
});

test('L15: public pages resolve, /refunds redirects to /refund, version.json is no-store', () => {
  for (const p of ['/download', '/support', '/emergency', '/refund', '/privacy', '/terms', '/app/version.json', '/404.html'])
    assert.ok(resolves(p), p);
  assert.strictEqual(rewrite('/refund'), '/refunds.html');
  const r = redirects.find(x => x.source === '/refunds');
  assert.ok(r && r.permanent && r.destination === '/refund');
  const hdr = cfg.headers.find(x => x.source === '/app/version.json');
  assert.ok(hdr && hdr.headers.some(k => k.key === 'Cache-Control' && k.value === 'no-store'));
  const v = JSON.parse(fs.readFileSync(path.join(root, 'app', 'version.json'), 'utf8'));
  assert.deepStrictEqual(Object.keys(v).filter(k => k !== 'minAndroid').sort(), ['available', 'sha256', 'sizeBytes', 'url', 'versionCode', 'versionName']);
  if ('minAndroid' in v) assert.strictEqual(typeof v.minAndroid, 'string');
  if (v.available) {
    assert.ok(v.url.startsWith('https://github.com/Rj8005/'));
    assert.match(v.sha256, /^[0-9a-f]{64}$/i);
    assert.ok(v.versionName && v.sizeBytes > 0);
  } else assert.strictEqual(v.url, '');
});
test('L15: sitemap lists exactly the public pages and robots keeps /u/ out', () => {
  const sm = fs.readFileSync(path.join(root, 'sitemap.xml'), 'utf8');
  const locs = [...sm.matchAll(/<loc>([^<]+)<\/loc>/g)].map(m => m[1].replace('https://opencall.space', '') || '/');
  assert.deepStrictEqual(locs, ['/', '/download', '/privacy', '/terms', '/refund', '/support', '/emergency']);
  for (const p of locs) assert.ok(resolves(p), p);
  const rb = fs.readFileSync(path.join(root, 'robots.txt'), 'utf8');
  assert.match(rb, /Disallow: \/u\//); assert.match(rb, /Sitemap: https:\/\/opencall\.space\/sitemap\.xml/);
});

test('L5: an enforced CSP exists, is origin-limited, and allows what the app loads', () => {
  const g = cfg.headers.find(x => x.source === '/((?!u/).*)');
  const csp = (g.headers.find(k => k.key === 'Content-Security-Policy') || {}).value;
  assert.ok(csp, 'enforced header present');
  const d = n => (csp.split(';').map(s => s.trim()).find(s => s.startsWith(n + ' ')) || '');
  assert.doesNotMatch(csp, /\shttp:|\*\s|script-src[^;]*\*[^.]|data:[^;]*script/);
  assert.match(d('script-src'), /'self'/);
  assert.match(d('connect-src'), /https:\/\/signal\.opencall\.space/);   // L13 beacon and signalling
  assert.match(d('connect-src'), /wss:\/\/signal\.opencall\.space/);
  assert.match(d('connect-src'), /wss:\/\/sbc\.opencall\.space:4443/);    // SIP
  assert.match(d('script-src'), /accounts\.google\.com/);                  // lazy Google sign-in
  assert.match(d('script-src'), /www\.paypal\.com/);                       // lazy PayPal
  assert.match(d('frame-ancestors'), /'none'/);
  assert.match(d('object-src'), /'none'/);
});
