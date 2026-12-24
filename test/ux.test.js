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
