'use strict';
const test = require('node:test');
const assert = require('node:assert');
const R = require('../pwa/ocp-route.js');

const ME = 'ocp:' + 'a'.repeat(64);
const OTHER = 'ocp:' + 'b'.repeat(64);

test('a claimed phone number is still SIP (never resolved to an account)', () => {
  const phoneMap = { '+919876543210': OTHER };
  assert.deepStrictEqual(R.decide('+919876543210', { myOcp: ME, phoneMap }), { route: 'sip', e164: '+919876543210' });
  assert.deepStrictEqual(R.decide('+91 98765-43210', { myOcp: ME, phoneMap }), { route: 'sip', e164: '+919876543210' });
});

test('a number that maps to my own account is SIP, not a self call', () => {
  assert.strictEqual(R.decide('+14155550123', { myOcp: ME, phoneMap: { '+14155550123': ME } }).route, 'sip');
});

test('own ocp address aborts, other address routes free', () => {
  assert.deepStrictEqual(R.decide(ME, { myOcp: ME }), { route: 'abort', reason: 'self' });
  assert.deepStrictEqual(R.decide(ME.toUpperCase().replace('OCP:', 'ocp:'), { myOcp: ME }), { route: 'abort', reason: 'self' });
  assert.deepStrictEqual(R.decide(OTHER, { myOcp: ME }), { route: 'ocp', ocp: OTHER });
});

test('@handle needs a lookup; once resolved to my own ocp it aborts', () => {
  assert.deepStrictEqual(R.decide('@Alice', { myOcp: ME }), { route: 'handle', handle: 'alice' });
  assert.deepStrictEqual(R.afterResolve(ME, { myOcp: ME }), { route: 'abort', reason: 'self' });
  assert.deepStrictEqual(R.afterResolve(OTHER, { myOcp: ME }), { route: 'ocp', ocp: OTHER });
  assert.strictEqual(R.afterResolve('nope', { myOcp: ME }).route, 'abort');
});

test('garbage and short numbers abort', () => {
  for (const x of ['', '  ', '12345678', '+123', 'alice', '@a', '+1234567890123456']) assert.strictEqual(R.decide(x, { myOcp: ME }).route, 'abort', x);
});

test('S12 contact link: writer and parsers', () => {
  const link = R.contactLink(OTHER, 'Alice');
  assert.strictEqual(link, 'ocp://contact?o=' + encodeURIComponent(OTHER) + '&u=alice');
  assert.deepStrictEqual(R.parseContact(link), { ocp: OTHER, username: 'alice' });
  assert.strictEqual(R.contactLink(OTHER, null), 'ocp://contact?o=' + encodeURIComponent(OTHER));
  assert.deepStrictEqual(R.parseContact('ocp://contact?o=' + OTHER + '&u=bob'), { ocp: OTHER, username: 'bob' });
  assert.deepStrictEqual(R.parseContact('ocp://contact?u=bob'), { username: 'bob' });
  assert.strictEqual(R.parseContact('ocp://contact?o=zzz'), null);
  assert.strictEqual(R.contactLink('nope', 'x'), null);
});

test('older contact formats still parse', () => {
  assert.deepStrictEqual(R.parseContact('@Alice'), { username: 'alice' });
  assert.deepStrictEqual(R.parseContact('alice'), { username: 'alice' });
  assert.deepStrictEqual(R.parseContact(OTHER), { ocp: OTHER });
  assert.deepStrictEqual(R.parseContact('https://opencall.space/?add=%40alice'), { username: 'alice' });
  assert.deepStrictEqual(R.parseContact('https://opencall.space/?add=' + OTHER), { ocp: OTHER });
  assert.deepStrictEqual(R.parseContact('https://opencall.space/u/alice'), { username: 'alice' });
  assert.strictEqual(R.parseContact('https://evil.example/x'), null);
  assert.strictEqual(R.parseContact(''), null);
});
