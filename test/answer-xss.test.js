'use strict';
// X1: answer.html's AI-transcript line must never let a peer's speaker/text
// become parsed HTML. _appendAiLine lives inline in pwa/answer.html (not a
// standalone module), so this extracts the function source and runs it in a
// minimal fake DOM that distinguishes "built with createElement/textContent"
// from "built by assigning innerHTML" (which would parse "<img ...>" into a
// real element node).
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');
const vm = require('vm');

const SRC = fs.readFileSync(path.join(__dirname, '../pwa/answer.html'), 'utf8');

function extractFunction(src, name) {
  const start = src.indexOf('function ' + name + '(');
  assert.ok(start !== -1, name + ' not found in answer.html');
  let depth = 0, i = src.indexOf('{', start);
  const bodyStart = i;
  for (; i < src.length; i++) {
    if (src[i] === '{') depth++;
    else if (src[i] === '}') { depth--; if (depth === 0) break; }
  }
  return src.slice(start, i + 1);
}

// A fake DOM node. innerHTML is the only path that can turn markup text into
// element children — createElement/createTextNode/appendChild never do.
class FakeNode {
  constructor(kind) { this.kind = kind; this.children = []; }
  appendChild(c) { this.children.push(c); return c; }
  get scrollHeight() { return 0; }
  set scrollTop(_) {}
}
class FakeElement extends FakeNode {
  constructor(tag) { super('element'); this.tag = tag; this.className = ''; this.style = { cssText: '' }; this._text = ''; }
  set textContent(v) { this._text = String(v); this.children = []; } // literal text, never parsed
  get textContent() { return this._text; }
  set innerHTML(v) {
    // Simulate what a real DOM would do: parse tag names out of the string
    // and materialize them as element children — this is the unsafe path.
    this._innerHTMLRaw = v;
    const tagRe = /<([a-zA-Z][a-zA-Z0-9]*)/g;
    let m;
    while ((m = tagRe.exec(v))) this.children.push(new FakeElement(m[1].toLowerCase()));
  }
}

function collectTags(node, out) {
  if (node.tag) out.push(node.tag);
  for (const c of node.children || []) collectTags(c, out);
  return out;
}

function callAppendAiLine(speaker, text, ts) {
  const fnSrc = extractFunction(SRC, '_appendAiLine');
  const box = new FakeElement('div');
  const panel = new FakeElement('div');
  const sandbox = {
    document: {
      createElement: (t) => new FakeElement(t),
      createTextNode: (d) => ({ kind: 'text', data: String(d) }),
      getElementById: (id) => (id === 'ai-transcript' ? box : id === 'ai-notes-panel' ? panel : null),
    },
    Date,
    aiPanelVisible: false,
    speaker, text, ts,
  };
  const ctx = vm.createContext(sandbox);
  vm.runInContext(fnSrc + '\n_appendAiLine(speaker, text, ts);', ctx);
  return box;
}

test('X1: _appendAiLine exists in answer.html', () => {
  assert.ok(SRC.includes('function _appendAiLine'));
});

test('X1: a speaker/text of "<img src=x onerror=1>" produces no element nodes from that payload', () => {
  const payload = '<img src=x onerror=1>';
  const box = callAppendAiLine(payload, payload, Date.now());
  const tags = collectTags(box, []);
  assert.ok(!tags.includes('img'), 'an <img> element was created from attacker-controlled text: ' + JSON.stringify(tags));
  // Only the line wrapper + its own span/br scaffolding may exist — never a
  // tag that came from the payload.
  for (const t of tags) {
    assert.ok(['div', 'span', 'br'].includes(t), 'unexpected element tag: ' + t);
  }
});

test('X1: the payload text is preserved as literal text, not dropped', () => {
  const payload = '<img src=x onerror=1>';
  const box = callAppendAiLine('Alice', payload, Date.now());
  function allText(node, out) {
    if (node.kind === 'text') out.push(node.data);
    if (node._text) out.push(node._text);
    for (const c of node.children || []) allText(c, out);
    return out;
  }
  const texts = allText(box, []);
  assert.ok(texts.some((t) => t.includes(payload)), 'payload text was not rendered at all: ' + JSON.stringify(texts));
});
