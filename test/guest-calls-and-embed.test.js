'use strict';
// G6/G7: no production code changes were needed for either — this just
// records, as tests, what the G0 investigation found already true, so a
// future change can't silently regress it.
//
// G6: a guest with no SIP credentials must register for OCP-to-OCP/link/
// incoming calls (covered by G1's _startGuestOrSignedInSession, tested in
// guest-first-startup.test.js) and must never log a console error for
// having no SIP credentials — initSipUA() already used console.info.
//
// G7: the Android embed path (?app=1&name=...&number=...) already shows
// the dialer directly with no onboarding/claim screen, and (after G2)
// doCall()'s new sign-in-sheet gate explicitly excludes APP_EMBED, so a
// PSTN attempt there still never shows a login wall.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');

const SRC = fs.readFileSync(path.join(__dirname, '../pwa/index.html'), 'utf8');

test('G6: missing SIP credentials are logged with console.info, never console.error', () => {
  const m = /function initSipUA\(\) \{[\s\S]*?\n\}/.exec(SRC);
  assert.ok(m, 'initSipUA not found');
  const body = m[0];
  assert.match(body, /console\.info\('\[IDT\] No stored SIP credentials/);
  assert.doesNotMatch(body, /console\.error\(.*No stored SIP credentials/);
});

test('G7: the sign-in sheet gate in doCall() never applies under APP_EMBED', () => {
  const m = /if \(USE_IDT_DIALOUT\) \{\s*if \(!APP_EMBED && _isGuest\(\)\) \{/.exec(SRC);
  assert.ok(m, 'doCall()\'s PSTN sign-in gate must short-circuit on APP_EMBED before checking guest state');
});

test('G7: APP_EMBED still returns straight to the dialer, with no onboarding/claim screen, before initFlow\'s guest branch', () => {
  const appEmbedIdx = SRC.indexOf('if (APP_EMBED) {');
  const guestBranchIdx = SRC.indexOf('_startGuestOrSignedInSession(server);');
  assert.ok(appEmbedIdx > -1 && guestBranchIdx > -1);
  assert.ok(appEmbedIdx < guestBranchIdx, 'the APP_EMBED branch (with its own unconditional return) must run, and return, before the guest branch');
});
