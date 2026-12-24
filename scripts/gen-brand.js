// Renders the existing OpenCall mark (the ice-blue ring on #060a10, see gen-icons.js) at every size the
// site needs. Pure node (zlib), no dependencies:  node scripts/gen-brand.js
'use strict';
const zlib = require('zlib');
const fs = require('fs');
const path = require('path');

const BG = [6, 10, 16];
const FG = [99, 180, 255];
const OUT = path.join(__dirname, '..', 'pwa');

function crc32(buf) {
  let c = 0xFFFFFFFF;
  for (let i = 0; i < buf.length; i++) { c ^= buf[i]; for (let j = 0; j < 8; j++) c = (c & 1) ? (c >>> 1) ^ 0xEDB88320 : c >>> 1; }
  return (c ^ 0xFFFFFFFF) >>> 0;
}
function u32(n) { const b = Buffer.alloc(4); b.writeUInt32BE(n >>> 0); return b; }
function chunk(type, data) { const t = Buffer.from(type, 'ascii'); return Buffer.concat([u32(data.length), t, data, u32(crc32(Buffer.concat([t, data])))]); }

// ring: outer/inner radius as a fraction of min(w,h); 4x4 supersampling for smooth edges.
function png(w, h, outerFrac, innerFrac) {
  const stride = 1 + w * 3, raw = Buffer.alloc(h * stride), m = Math.min(w, h), SS = 4;
  const cx = w / 2, cy = h / 2, ro = m * outerFrac, ri = m * innerFrac;
  for (let y = 0; y < h; y++) {
    raw[y * stride] = 0;
    for (let x = 0; x < w; x++) {
      let hit = 0;
      for (let sy = 0; sy < SS; sy++) for (let sx = 0; sx < SS; sx++) {
        const d = Math.hypot(x + (sx + 0.5) / SS - cx, y + (sy + 0.5) / SS - cy);
        if (d <= ro && d >= ri) hit++;
      }
      const a = hit / (SS * SS), p = y * stride + 1 + x * 3;
      for (let k = 0; k < 3; k++) raw[p + k] = Math.round(BG[k] + (FG[k] - BG[k]) * a);
    }
  }
  const ihdr = Buffer.alloc(13); ihdr.writeUInt32BE(w, 0); ihdr.writeUInt32BE(h, 4); ihdr[8] = 8; ihdr[9] = 2;
  return Buffer.concat([Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]), chunk('IHDR', ihdr), chunk('IDAT', zlib.deflateSync(raw, { level: 9 })), chunk('IEND', Buffer.alloc(0))]);
}

// ICO container holding PNG images (supported by every current browser).
function ico(images) {
  const head = Buffer.alloc(6); head.writeUInt16LE(1, 2); head.writeUInt16LE(images.length, 4);
  let off = 6 + 16 * images.length; const dir = [], data = [];
  for (const im of images) {
    const e = Buffer.alloc(16); e[0] = im.size === 256 ? 0 : im.size; e[1] = e[0]; e.writeUInt16LE(1, 4); e.writeUInt16LE(24, 6);
    e.writeUInt32LE(im.buf.length, 8); e.writeUInt32LE(off, 12); off += im.buf.length; dir.push(e); data.push(im.buf);
  }
  return Buffer.concat([head, ...dir, ...data]);
}

function put(name, buf) { fs.writeFileSync(path.join(OUT, name), buf); console.log(name, buf.length, 'bytes'); }
const sq = (s, o, i) => png(s, s, o, i);
put('favicon-32.png', sq(32, 0.44, 0.30));
put('icon-192.png', sq(192, 0.44, 0.30));
put('icon-512.png', sq(512, 0.44, 0.30));
put('apple-touch-icon.png', sq(180, 0.44, 0.30));
put('icon-maskable-512.png', sq(512, 0.34, 0.23));            // ring inside the 80% maskable safe zone
put('favicon.ico', ico([{ size: 16, buf: sq(16, 0.44, 0.28) }, { size: 32, buf: sq(32, 0.44, 0.30) }, { size: 48, buf: sq(48, 0.44, 0.30) }]));
put('og-image.png', png(1200, 630, 0.30, 0.205));              // 1200x630, ring centred
