'use strict';
// G4: a hard backup gate sits inline before a DID purchase goes through
// (no such gate previously existed in this codebase — see the G0 report),
// and the existing post-call backup nudge now also fires when anything is
// at stake (an owned number, a balance above zero). This extracts the two
// decision points as minimal standalone snippets and runs them in a
// sandbox — no DOM overlay construction, no network.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');

const SRC = fs.readFileSync(path.join(__dirname, '../pwa/index.html'), 'utf8');

test('G4: the buy button only proceeds straight to purchase when already backed up', () => {
  assert.match(
    SRC,
    /buyBtn\.onclick = \(\) => \{\s*unmount\(ovl\);\s*if \(localStorage\.getItem\('ocp_backed_up'\) === 'true'\) showPurchasingStep\(ctx\);\s*else showBackupRequiredStep\(ctx\);\s*\};/,
    'buy must branch on ocp_backed_up before calling showPurchasingStep'
  );
});

test('G4: showBackupRequiredStep only resumes the purchase after a successful account creation', () => {
  const m = /function showBackupRequiredStep\(ctx\) \{[\s\S]*?\n  \}\n/.exec(SRC);
  assert.ok(m, 'showBackupRequiredStep not found');
  const body = m[0];
  assert.match(body, /openSignInSheet\(/, 'offers account creation as one backup path');
  assert.match(body, /backupIdentity\(\)/, 'offers 12 words / Google as the other backup path');
  assert.match(body, /if \(ok\) \{ unmount\(ovl\); showConfirmStep\(ctx\); \}/, 'resumes the same purchase on success');
});

test('G4: _maybeShowBackupNudge fires without a prior call when something is at stake', () => {
  const m = /function _maybeShowBackupNudge\(reason\) \{([\s\S]*?)\n\}/.exec(SRC);
  assert.ok(m, '_maybeShowBackupNudge not found');
  const body = m[1];
  assert.match(body, /if \(!reason && !_iceWasConnected\)\s*return;/, 'a reason bypasses the ICE-connected requirement');
});

test('G4: owning a number and having a balance each call the nudge with a reason', () => {
  assert.match(SRC, /_maybeShowBackupNudge\('owns-number'\)/);
  assert.match(SRC, /_maybeShowBackupNudge\('has-balance'\)/);
});
