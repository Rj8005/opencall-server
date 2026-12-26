'use strict';
// G8: nothing is collected at first open. _startGuestOrSignedInSession is
// the only thing initFlow's guest branch runs automatically, and it must
// touch nothing but local identity storage and the signal-server socket
// (no fetch/analytics/directory call of its own).
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');

const SRC = fs.readFileSync(path.join(__dirname, '../pwa/index.html'), 'utf8');

function extractFunction(src, name) {
  const re = new RegExp('(?:async\\s+)?function\\s+' + name + '\\s*\\(');
  const m = re.exec(src);
  assert.ok(m, name + ' not found in index.html');
  const start = m.index;
  let i = src.indexOf('{', start);
  let depth = 0;
  for (; i < src.length; i++) {
    if (src[i] === '{') depth++;
    else if (src[i] === '}') { depth--; if (depth === 0) break; }
  }
  return src.slice(start, i + 1);
}

test('G8: the guest-session starter makes no fetch/analytics call of its own', () => {
  const body = extractFunction(SRC, '_startGuestOrSignedInSession');
  assert.doesNotMatch(body, /fetch\(/);
  assert.doesNotMatch(body, /analytics/i);
  assert.doesNotMatch(body, /beacon/i);
});

test('G8: identity creation itself is local-only — no fetch/analytics call', () => {
  const body = extractFunction(SRC, 'createIdentity');
  assert.doesNotMatch(body, /fetch\(/);
  assert.doesNotMatch(body, /analytics/i);
});
