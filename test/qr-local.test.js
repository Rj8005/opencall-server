'use strict';
// X5: pwa/lib/qr.js can generate QR codes locally (it's qrcode-generator,
// vendored, with an encode() adapter). showQRCode/_invRenderQR must render
// via that local encoder, never via a third-party QR image service.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');

const INDEX = fs.readFileSync(path.join(__dirname, '../pwa/index.html'), 'utf8');
const QR_LIB = fs.readFileSync(path.join(__dirname, '../pwa/lib/qr.js'), 'utf8');

test('X5: pwa/lib/qr.js exports a local QR-generating encode() function', () => {
  assert.match(QR_LIB, /export function encode\(/);
  assert.match(QR_LIB, /QR Code Generator for JavaScript/i);
});

test('X5: index.html never references a third-party QR rendering service', () => {
  assert.doesNotMatch(INDEX, /qrserver\.com/);
  assert.doesNotMatch(INDEX, /cdnjs\.cloudflare\.com/);
});

test('X5: showQRCode and _invRenderQR render via the local _makeQrCanvas helper', () => {
  const showQr = INDEX.slice(INDEX.indexOf('async function showQRCode'), INDEX.indexOf('async function showQRCode') + 800);
  assert.match(showQr, /_makeQrCanvas\(/);
  const invRenderQr = INDEX.slice(INDEX.indexOf('async function _invRenderQR'), INDEX.indexOf('async function _invRenderQR') + 500);
  assert.match(invRenderQr, /_makeQrCanvas\(/);
});
