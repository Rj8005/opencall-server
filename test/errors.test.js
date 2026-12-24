'use strict';
const test = require('node:test');
const assert = require('node:assert');
const E = require('../pwa/ocp-errors.js');

test('L13: report has only message, file:line, version and user agent', () => {
  const r = JSON.parse(E.buildReport({ message: 'x is not a function', file: 'https://opencall.space/index.html?token=abc', line: 4821, col: 3 }, { version: 'web-1', ua: 'UA/1.0' }));
  assert.deepStrictEqual(Object.keys(r).sort(), ['at', 'message', 'ua', 'v']);
  assert.strictEqual(r.at, 'index.html:4821');
  assert.strictEqual(r.v, 'web-1');
  assert.strictEqual(r.ua, 'UA/1.0');
});
test('L13: user content is scrubbed from messages', () => {
  const m = E.scrub('failed for +91 98765 43210, bob@example.com, ocp:' + 'a'.repeat(64) + ' at https://x.io/p?secret=1#h key ' + 'Zm9vYmFy'.repeat(8));
  assert.doesNotMatch(m, /98765|bob@|a{16}|secret=1|Zm9v/);
  assert.match(m, /<num>/); assert.match(m, /<email>/); assert.match(m, /ocp:<id>/);
});
test('L13: a report is never larger than 2 KB', () => {
  const big = JSON.stringify(JSON.parse(E.buildReport({ message: 'e '.repeat(5000), file: 'f'.repeat(5000), line: 1 }, { ua: 'u'.repeat(5000) })));
  assert.ok(Buffer.byteLength(big) <= 2048, String(Buffer.byteLength(big)));
});
test('L13: at most 5 reports per minute, then again after the window', () => {
  let t = 0; const allow = E.makeLimiter(5, 60000, () => t);
  const got = []; for (let i = 0; i < 8; i++) { got.push(allow()); t += 1000; }
  assert.deepStrictEqual(got, [true, true, true, true, true, false, false, false]);
  t += 60000; assert.strictEqual(allow(), true);
});
test('L13: endpoint is the signal server', () => assert.strictEqual(E.ENDPOINT, 'https://signal.opencall.space/client-error'));
