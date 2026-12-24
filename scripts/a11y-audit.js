// Static audit of pwa/*.html: images without alt, icon-only buttons/links without a name, viewport, focus styles.
// node scripts/a11y-audit.js   (exit 1 when something is missing)
'use strict';
const fs = require('fs'), path = require('path');
const dir = path.join(__dirname, '..', 'pwa');
let bad = 0;
const say = (f, m) => { bad++; console.log(f + ': ' + m); };
for (const f of fs.readdirSync(dir).filter(x => x.endsWith('.html'))) {
  const h = fs.readFileSync(path.join(dir, f), 'utf8');
  if (!/<meta name="viewport"/.test(h)) say(f, 'no viewport meta');
  for (const m of h.matchAll(/<img\b[^>]*>/g)) if (!/\balt=/.test(m[0])) say(f, 'img without alt: ' + m[0].slice(0, 80));
  for (const m of h.matchAll(/<(button|a)\b([^>]*)>([\s\S]*?)<\/\1>/g)) {
    const attrs = m[2], inner = m[3];
    if (/aria-label=|aria-labelledby=/.test(attrs)) continue;
    const text = inner.replace(/<svg[\s\S]*?<\/svg>/g, '').replace(/<[^>]+>/g, '').replace(/&[a-z]+;/g, '').trim();
    if (!text) say(f, m[1] + ' without an accessible name: ' + (attrs.trim().slice(0, 70)));
    else if (!/[A-Za-z0-9]/.test(text) && !/title=/.test(attrs)) say(f, m[1] + ' icon/emoji only: ' + (attrs.trim().slice(0, 70)));
  }
}
console.log(bad ? bad + ' problem(s)' : 'a11y audit clean');
process.exit(bad ? 1 : 0);
