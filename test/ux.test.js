'use strict';
const test = require('node:test');
const assert = require('node:assert');
const U = require('../pwa/ocp-ux.js');

test('L2: emergency numbers are refused, in any common spelling', () => {
  for (const n of ['112', '911', '999', '100', '101', '102', '108', ' 911 ', '+112', '9-1-1', 'tel:112', '(999)'])
    assert.strictEqual(U.isEmergencyNumber(n), true, n);
});
test('L2: ordinary numbers are not blocked (Canada and US +1 included)', () => {
  for (const n of ['+14165551234', '+12125551234', '+919876543210', '1120', '+44112', '', null, undefined, '+1', '1000'])
    assert.strictEqual(U.isEmergencyNumber(n), false, String(n));
});
test('L2: message text', () => {
  assert.strictEqual(U.EMERGENCY_MSG, "OpenCall can't place emergency calls. Use your phone's dialer.");
});
test('L2: a rejected US call says it is not available; Canada does not', () => {
  assert.strictEqual(U.humanError({ sip: 403 }, { number: '+12125551234' }), "Calling the US isn't available yet.");
  assert.strictEqual(U.humanError({ cause: 'Rejected' }, { number: '+13105551234' }), "Calling the US isn't available yet.");
  assert.notStrictEqual(U.humanError({ sip: 403 }, { number: '+14165551234' }), "Calling the US isn't available yet.");
  assert.strictEqual(U.isUsNumber('+16045551234'), false);
  assert.strictEqual(U.isUsNumber('+442071234567'), false);
});

test('L9: humanError maps every listed failure to a plain sentence', () => {
  const n = { number: '+919876543210' };
  const cases = [
    [{ sip: 404 }, /can't be reached/],
    [{ sip: 480 }, /not available right now/],
    [{ sip: 486 }, /busy/],
    [{ sip: 487 }, /Call ended/],
    [{ sip: 503 }, /service is busy/],
    [{ sip: 603 }, /declined/],
    [{ name: 'NotAllowedError' }, /Microphone access is blocked/],
    [{ code: 'offline' }, /offline/],
    [{ message: 'Failed to fetch' }, /offline/],
    [{ code: 'insufficient_balance' }, /Not enough balance/],
    [{ sip: 402 }, /Not enough balance/],
    [{ code: 'dir_unreachable' }, /Directory unreachable/],
    [{ sip: 500 }, /Something went wrong/],
    [{}, /Something went wrong/],
    [null, /Something went wrong/],
  ];
  for (const [e, re] of cases) assert.match(U.humanError(e, n), re, JSON.stringify(e));
});
test('L9: JsSIP causes (no status code) map like the codes', () => {
  assert.match(U.humanError({ cause: 'Not Found' }, { number: '+919876543210' }), /can't be reached/);
  assert.match(U.humanError({ cause: 'Busy' }), /busy/);
  assert.match(U.humanError({ cause: 'Unavailable' }), /not available right now/);
  assert.match(U.humanError({ cause: 'Canceled' }), /Call ended/);
  assert.match(U.humanError({ cause: 'Rejected' }, { number: '+919876543210' }), /declined/);
});
test('L9: no technical text leaks into a message', () => {
  for (const e of [{ sip: 503 }, { cause: 'SIP Failure Code' }, { message: 'TypeError: x is undefined' }, { sip: 488 }])
    assert.doesNotMatch(U.humanError(e, { number: '+919876543210' }), /undefined|TypeError|SIP|\b\d{3}\b/);
});

test('L12: strict E.164', () => {
  for (const ok of ['+919876543210', '+14165551234', '+12345678', '+123456789012345']) assert.strictEqual(U.isE164(ok), true, ok);
  for (const bad of ['919876543210', '+1234567', '+1234567890123456', '+91 98765 43210', '+91-9876543210', '+91abc43210', '++9198765432', '+', '', null, undefined, '+٩١٩٨٧٦٥٤٣٢١٠'])
    assert.strictEqual(U.isE164(bad), false, String(bad));
});
test('L12: cleanDial strips separators from numbers only', () => {
  assert.strictEqual(U.cleanDial(' +91 (98) 765-43210 '), '+919876543210');
  assert.strictEqual(U.cleanDial('+1.416.555.1234'), '+14165551234');
  assert.strictEqual(U.cleanDial('OCP-ABCD-EFGH'), 'OCP-ABCD-EFGH');
  assert.strictEqual(U.cleanDial('@alice'), '@alice');
});
test('L12: username rule matches the sign-up form', () => {
  for (const ok of ['abc', 'a_b_c', 'user_123', 'a'.repeat(20)]) assert.strictEqual(U.usernameProblem(ok), '', ok);
  for (const bad of ['ab', 'a'.repeat(21), 'Alice', 'a-b', 'a b', 'ä€x', '', '@alice']) assert.notStrictEqual(U.usernameProblem(bad), '', bad);
});
test('L12: password rule matches the sign-up form', () => {
  const common = new Set(['password123']);
  assert.match(U.passwordProblem('short', 'bob', common), /at least 10/);
  assert.match(U.passwordProblem('Password123', 'bob', common), /too common/);
  assert.match(U.passwordProblem('Bobsaccount', 'bobsaccount', common), /cannot be your username/);
  assert.strictEqual(U.passwordProblem('correct horse battery', 'bob', common), '');
});
test('L12: escapeHtml neutralises markup, quotes and attribute breakouts', () => {
  assert.strictEqual(U.escapeHtml('<img src=x onerror=alert(1)>'), '&lt;img src=x onerror=alert(1)&gt;');
  assert.strictEqual(U.escapeHtml('" onmouseover="x'), '&quot; onmouseover=&quot;x');
  assert.strictEqual(U.escapeHtml("it's & <b>"), 'it&#39;s &amp; &lt;b&gt;');
  assert.strictEqual(U.escapeHtml(null), '');
  assert.strictEqual(U.escapeHtml(5), '5');
  // escaped output never contains a raw angle bracket or quote
  assert.doesNotMatch(U.escapeHtml('<script>"\'</script>'), /[<>"']/);
});
