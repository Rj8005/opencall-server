// Lists images in pwa/ over 100 KB and, when sharp is installed (devDependency), recompresses them in place.
//   node scripts/compress-images.js          report + compress
//   node scripts/compress-images.js --dry    report only
'use strict';
const fs = require('fs'), path = require('path');
const LIMIT = 100 * 1024, DRY = process.argv.includes('--dry');
const root = path.join(__dirname, '..', 'pwa');
function walk(d) { return fs.readdirSync(d, { withFileTypes: true }).flatMap(e => e.isDirectory() ? walk(path.join(d, e.name)) : [path.join(d, e.name)]); }
const big = walk(root).filter(f => /\.(png|jpe?g|webp)$/i.test(f) && fs.statSync(f).size > LIMIT);
if (!big.length) { console.log('No image over 100 KB in pwa/. Nothing to do.'); process.exit(0); }
let sharp = null;
try { sharp = require('sharp'); } catch (e) {}
(async () => {
  for (const f of big) {
    const before = fs.statSync(f).size, rel = path.relative(root, f);
    if (DRY || !sharp) { console.log(rel, before, 'bytes' + (sharp ? '' : '  (sharp not installed: npm i -D sharp)')); continue; }
    const ext = path.extname(f).toLowerCase();
    let pipe = sharp(f).rotate();
    pipe = ext === '.png' ? pipe.png({ compressionLevel: 9, palette: true, quality: 90 }) : ext === '.webp' ? pipe.webp({ quality: 82 }) : pipe.jpeg({ quality: 82, mozjpeg: true });
    const out = await pipe.toBuffer();
    if (out.length < before) fs.writeFileSync(f, out);
    console.log(rel, before, '->', Math.min(before, out.length), 'bytes');
  }
})();
