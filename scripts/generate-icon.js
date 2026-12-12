/**
 * Generate a crisp multi-resolution Windows .ico and .png icon for Stock Management.
 * Pure Node.js (uses built-in zlib, no native dependencies).
 */
const fs = require('fs');
const path = require('path');
const zlib = require('zlib');

const BUILD_DIR = path.join(__dirname, '..', 'build');
const PUBLIC_DIR = path.join(__dirname, '..', 'public');
const PUBLIC_ICONS_DIR = path.join(PUBLIC_DIR, 'icons');
fs.mkdirSync(BUILD_DIR, { recursive: true });
fs.mkdirSync(PUBLIC_ICONS_DIR, { recursive: true });

// CRC32 table for PNG encoding
const crcTable = new Uint32Array(256);
for (let n = 0; n < 256; n++) {
  let c = n;
  for (let k = 0; k < 8; k++) {
    c = (c & 1) ? (0xedb88320 ^ (c >>> 1)) : (c >>> 1);
  }
  crcTable[n] = c >>> 0;
}

function crc32(buf) {
  let c = 0xffffffff;
  for (let i = 0; i < buf.length; i++) {
    c = crcTable[(c ^ buf[i]) & 0xff] ^ (c >>> 8);
  }
  return (c ^ 0xffffffff) >>> 0;
}

function pngChunk(type, data) {
  const len = Buffer.alloc(4);
  len.writeUInt32BE(data.length, 0);
  const typeBuf = Buffer.from(type, 'ascii');
  const crcBuf = Buffer.alloc(4);
  crcBuf.writeUInt32BE(crc32(Buffer.concat([typeBuf, data])), 0);
  return Buffer.concat([len, typeBuf, data, crcBuf]);
}

function encodePng(width, height, rgba) {
  const signature = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]);
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(width, 0);
  ihdr.writeUInt32BE(height, 4);
  ihdr[8] = 8; // bit depth
  ihdr[9] = 6; // RGBA
  ihdr[10] = 0;
  ihdr[11] = 0;
  ihdr[12] = 0;

  const raw = Buffer.alloc((width * 4 + 1) * height);
  for (let y = 0; y < height; y++) {
    raw[y * (width * 4 + 1)] = 0; // filter none
    rgba.copy(raw, y * (width * 4 + 1) + 1, y * width * 4, (y + 1) * width * 4);
  }
  const compressed = zlib.deflateSync(raw, { level: 9 });

  return Buffer.concat([
    signature,
    pngChunk('IHDR', ihdr),
    pngChunk('IDAT', compressed),
    pngChunk('IEND', Buffer.alloc(0))
  ]);
}

function blendPixel(buf, size, x, y, r, g, b, a) {
  if (x < 0 || y < 0 || x >= size || y >= size || a <= 0) return;
  const idx = (y * size + x) * 4;
  const alpha = Math.min(1, Math.max(0, a));
  const inv = 1 - alpha;
  const dstA = buf[idx + 3] / 255;
  const outA = alpha + dstA * inv;
  if (outA <= 0) return;
  buf[idx] = Math.round((r * alpha + buf[idx] * dstA * inv) / outA);
  buf[idx + 1] = Math.round((g * alpha + buf[idx + 1] * dstA * inv) / outA);
  buf[idx + 2] = Math.round((b * alpha + buf[idx + 2] * dstA * inv) / outA);
  buf[idx + 3] = Math.round(outA * 255);
}

// Signed distance to a rounded rectangle
function sdRoundedBox(px, py, cx, cy, hw, hh, r) {
  const qx = Math.abs(px - cx) - hw + r;
  const qy = Math.abs(py - cy) - hh + r;
  return Math.min(Math.max(qx, qy), 0) + Math.hypot(Math.max(qx, 0), Math.max(qy, 0)) - r;
}

// Point in convex polygon (clockwise or ccw)
function pointInPoly(px, py, pts) {
  let inside = false;
  for (let i = 0, j = pts.length - 1; i < pts.length; j = i++) {
    const xi = pts[i][0], yi = pts[i][1];
    const xj = pts[j][0], yj = pts[j][1];
    const intersect = ((yi > py) !== (yj > py)) &&
      (px < ((xj - xi) * (py - yi)) / (yj - yi + 1e-9) + xi);
    if (intersect) inside = !inside;
  }
  return inside;
}

function renderIcon(size, options = {}) {
  const fullBleed = Boolean(options.fullBleed);
  const scale = options.boxScale || (fullBleed ? 0.84 : 1.0);
  const buf = Buffer.alloc(size * size * 4);
  const s = size;

  const scalePt = ([px, py]) => [0.5 + (px - 0.5) * scale, 0.5 + (py - 0.5) * scale];

  // Isometric 3D warehouse box vertices (normalized 0..1)
  const topFace = [
    [0.50, 0.19],
    [0.80, 0.34],
    [0.50, 0.49],
    [0.20, 0.34]
  ].map(scalePt);
  const leftFace = [
    [0.20, 0.34],
    [0.50, 0.49],
    [0.50, 0.80],
    [0.20, 0.65]
  ].map(scalePt);
  const rightFace = [
    [0.80, 0.34],
    [0.80, 0.65],
    [0.50, 0.80],
    [0.50, 0.49]
  ].map(scalePt);
  // Tape strip across top face
  const tapeFace = [
    [0.33, 0.275],
    [0.42, 0.23],
    [0.67, 0.355],
    [0.58, 0.40]
  ].map(scalePt);

  // 2x2 supersampling for crisp edges
  const samples = 2;
  for (let y = 0; y < s; y++) {
    for (let x = 0; x < s; x++) {
      let rAcc = 0, gAcc = 0, bAcc = 0, aAcc = 0;
      for (let sy = 0; sy < samples; sy++) {
        for (let sx = 0; sx < samples; sx++) {
          const u = (x + (sx + 0.5) / samples) / s;
          const v = (y + (sy + 0.5) / samples) / s;

          // Rounded square badge background (or full-bleed for maskable/iOS icons)
          const dBg = fullBleed ? -1 : sdRoundedBox(u, v, 0.5, 0.5, 0.46, 0.46, 0.18);
          if (dBg > 0) continue;

          // Rich royal-blue -> deep-navy gradient matching brand (#2563eb -> #1e3a8a)
          const t = (u * 0.45 + v * 0.55);
          let r = 37 - t * 12;
          let g = 99 - t * 38;
          let b = 235 - t * 75;

          // Subtle inner highlight on rounded badge
          if (!fullBleed && dBg > -0.025) {
            r = Math.min(255, r + 40);
            g = Math.min(255, g + 55);
            b = Math.min(255, b + 65);
          }

          // Isometric box faces
          const su = 0.5 + (u - 0.5) / scale;
          const sv = 0.5 + (v - 0.5) / scale;
          if (pointInPoly(u, v, topFace)) {
            r = 253; g = 224; b = 71; // Warm amber-gold top
            if (pointInPoly(u, v, tapeFace)) {
              r = 255; g = 251; b = 235; // Crisp cream packing tape
            }
          } else if (pointInPoly(u, v, leftFace)) {
            r = 245; g = 158; b = 11; // Amber left face
          } else if (pointInPoly(u, v, rightFace)) {
            r = 217; g = 119; b = 6; // Deeper amber right face
            // Barcode lines badge on right face
            if (su >= 0.56 && su <= 0.74 && sv >= 0.54 && sv <= 0.68) {
              r = 255; g = 255; b = 255;
              const bx = (su - 0.575) / 0.15;
              const barIdx = Math.floor(bx * 12);
              const pattern = [1, 0, 1, 1, 0, 1, 0, 0, 1, 1, 0, 1];
              if (bx >= 0 && bx <= 1 && sv >= 0.565 && sv <= 0.655 && pattern[barIdx]) {
                r = 15; g = 23; b = 42;
              }
            }
          }

          rAcc += r;
          gAcc += g;
          bAcc += b;
          aAcc += 1;
        }
      }

      if (aAcc > 0) {
        const idx = (y * s + x) * 4;
        buf[idx] = Math.round(rAcc / aAcc);
        buf[idx + 1] = Math.round(gAcc / aAcc);
        buf[idx + 2] = Math.round(bAcc / aAcc);
        buf[idx + 3] = Math.round((aAcc / (samples * samples)) * 255);
      }
    }
  }

  return encodePng(s, s, buf);
}

function buildIco(pngBuffers, sizes) {
  const count = pngBuffers.length;
  const header = Buffer.alloc(6);
  header.writeUInt16LE(0, 0);     // reserved
  header.writeUInt16LE(1, 2);     // type = ICO
  header.writeUInt16LE(count, 4); // count

  const entries = Buffer.alloc(count * 16);
  let offset = 6 + count * 16;

  for (let i = 0; i < count; i++) {
    const sz = sizes[i];
    const png = pngBuffers[i];
    const base = i * 16;
    entries[base + 0] = sz >= 256 ? 0 : sz;
    entries[base + 1] = sz >= 256 ? 0 : sz;
    entries[base + 2] = 0; // palette
    entries[base + 3] = 0; // reserved
    entries.writeUInt16LE(1, base + 4);  // color planes
    entries.writeUInt16LE(32, base + 6); // bpp
    entries.writeUInt32LE(png.length, base + 8);
    entries.writeUInt32LE(offset, base + 12);
    offset += png.length;
  }

  return Buffer.concat([header, entries, ...pngBuffers]);
}

const sizes = [16, 32, 48, 64, 128, 256];
const pngs = sizes.map((sz) => renderIcon(sz));
const ico = buildIco(pngs, sizes);

fs.writeFileSync(path.join(BUILD_DIR, 'icon.ico'), ico);
fs.writeFileSync(path.join(BUILD_DIR, 'icon.png'), pngs[pngs.length - 1]);

// PWA & Browser Favicon assets in public/
fs.writeFileSync(path.join(PUBLIC_DIR, 'favicon.ico'), ico);
fs.writeFileSync(path.join(PUBLIC_ICONS_DIR, 'icon-32.png'), pngs[1]);
fs.writeFileSync(path.join(PUBLIC_ICONS_DIR, 'apple-touch-icon.png'), renderIcon(180, { fullBleed: true, boxScale: 0.86 }));
fs.writeFileSync(path.join(PUBLIC_ICONS_DIR, 'icon-192.png'), renderIcon(192));
fs.writeFileSync(path.join(PUBLIC_ICONS_DIR, 'icon-512.png'), renderIcon(512));
fs.writeFileSync(path.join(PUBLIC_ICONS_DIR, 'icon-maskable-512.png'), renderIcon(512, { fullBleed: true, boxScale: 0.78 }));

console.log('✅ Generated build/icon.ico, build/icon.png, public/favicon.ico, and public/icons/* (32, 180, 192, 512, maskable-512)');
