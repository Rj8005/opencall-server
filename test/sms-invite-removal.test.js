'use strict';
// X6: the SMS-invite server call sites (/reach/sms, /reach/fast2sms, and
// the dead /invite/send textbelt/waapi path) and their UI are removed.
// WhatsApp, Telegram, email and QR/link invites must keep working.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');

const INDEX = fs.readFileSync(path.join(__dirname, '../pwa/index.html'), 'utf8');

test('X6: the three SMS-invite server endpoints are never called', () => {
  assert.doesNotMatch(INDEX, /\/reach\/sms/);
  assert.doesNotMatch(INDEX, /\/reach\/fast2sms/);
  assert.doesNotMatch(INDEX, /sendViaTextBelt|sendViaFast2SMS|invSendAuto/);
});

test('X6: no leftover UI for the removed SMS-invite buttons', () => {
  for (const id of ['fast2sms-btn', 'fast2sms-status', 'textbelt-btn', 'textbelt-status', 'inv-tbelt-btn', 'inv-waapi-btn']) {
    assert.doesNotMatch(INDEX, new RegExp(id));
  }
});

test('X6: email invite (/invite/send, channel=email) still works', () => {
  assert.match(INDEX, /async function invSendEmail/);
  assert.match(INDEX, /function invToggleEmail/);
  assert.match(INDEX, /\/invite\/send/);
  const fn = INDEX.slice(INDEX.indexOf('async function invSendEmail'), INDEX.indexOf('async function invSendEmail') + 1500);
  assert.match(fn, /channel:\s*'email'/);
});

test('X6: WhatsApp, Telegram, QR/link invite deeplinks still work', () => {
  assert.match(INDEX, /case 'whatsapp':\s*return 'https:\/\/wa\.me\//);
  assert.match(INDEX, /case 'telegram':\s*return 'https:\/\/t\.me\/share\/url/);
  assert.match(INDEX, /function renderChannelButtons/);
  assert.match(INDEX, /function invCopyLink/);
});

test('X6: ocp-account.js documents why an empty HKDF salt is safe here', () => {
  const acct = fs.readFileSync(path.join(__dirname, '../pwa/ocp-account.js'), 'utf8');
  const fn = acct.slice(acct.indexOf('async function sipKey'), acct.indexOf('async function sipKey') + 800);
  assert.match(fn, /salt: new Uint8Array\(0\)/);
  assert.match(fn, /full-entropy|per-account secret/i);
});
