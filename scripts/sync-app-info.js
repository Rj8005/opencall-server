'use strict';
// pwa/app/version.json is the one source for the Android app's state. /download
// reads it directly; the home screen carries a copy so first open needs no extra
// request. Run this after editing version.json (a test fails if you forget):
//   node scripts/sync-app-info.js
const fs = require('fs');
const path = require('path');

const root = path.join(__dirname, '..', 'pwa');
const info = JSON.parse(fs.readFileSync(path.join(root, 'app', 'version.json'), 'utf8'));
// Optional: e.g. "8.0". /download shows the line only when it is set.
if (info.minAndroid !== undefined && typeof info.minAndroid !== 'string') throw new Error('minAndroid must be a string');
const file = path.join(root, 'index.html');
const html = fs.readFileSync(file, 'utf8');
const line = /^const APP_INFO = .*;(?=\r?$)/m;
if (!line.test(html)) throw new Error('APP_INFO line not found in index.html');
// "<" is escaped so no value can close the script element.
fs.writeFileSync(file, html.replace(line, () => 'const APP_INFO = ' + JSON.stringify(info).replace(/</g, '\\u003c') + ';'));
console.log('index.html updated: available=' + info.available);
