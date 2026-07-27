const fs = require('fs');
const path = require('path');
const zlib = require('zlib');

function crc32(buf) {
  let c;
  const table = crc32.table || (crc32.table = (() => {
    const t = new Uint32Array(256);
    for (let n = 0; n < 256; n++) {
      c = n;
      for (let k = 0; k < 8; k++) c = (c & 1) ? (0xEDB88320 ^ (c >>> 1)) : (c >>> 1);
      t[n] = c >>> 0;
    }
    return t;
  })());
  let crc = 0xFFFFFFFF;
  for (let i = 0; i < buf.length; i++) {
    crc = table[(crc ^ buf[i]) & 0xFF] ^ (crc >>> 8);
  }
  return (crc ^ 0xFFFFFFFF) >>> 0;
}

function chunk(type, data) {
  const typeBuf = Buffer.from(type, 'ascii');
  const len = Buffer.alloc(4);
  len.writeUInt32BE(data.length, 0);
  const crcBuf = Buffer.alloc(4);
  crcBuf.writeUInt32BE(crc32(Buffer.concat([typeBuf, data])), 0);
  return Buffer.concat([len, typeBuf, data, crcBuf]);
}

function encodePNG(width, height, rgba) {
  const sig = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]);
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(width, 0);
  ihdr.writeUInt32BE(height, 4);
  ihdr[8] = 8;
  ihdr[9] = 6;
  ihdr[10] = 0; ihdr[11] = 0; ihdr[12] = 0;

  const stride = width * 4;
  const raw = Buffer.alloc((stride + 1) * height);
  for (let y = 0; y < height; y++) {
    raw[y * (stride + 1)] = 0;
    rgba.copy(raw, y * (stride + 1) + 1, y * stride, y * stride + stride);
  }
  const idat = zlib.deflateSync(raw, { level: 9 });

  return Buffer.concat([
    sig,
    chunk('IHDR', ihdr),
    chunk('IDAT', idat),
    chunk('IEND', Buffer.alloc(0)),
  ]);
}

function hexToRgb(hex) {
  const n = parseInt(hex.slice(1), 16);
  return [(n >> 16) & 255, (n >> 8) & 255, n & 255];
}

function setPx(rgba, width, x, y, r, g, b, a) {
  x = Math.round(x); y = Math.round(y);
  if (x < 0 || y < 0 || x >= width || y >= width) return;
  const i = (y * width + x) * 4;
  if (i < 0 || i + 3 >= rgba.length) return;
  const srcA = a / 255;
  rgba[i] = rgba[i] * (1 - srcA) + r * srcA;
  rgba[i + 1] = rgba[i + 1] * (1 - srcA) + g * srcA;
  rgba[i + 2] = rgba[i + 2] * (1 - srcA) + b * srcA;
  rgba[i + 3] = 255;
}

function fillRoundedRect(rgba, width, height, r, color) {
  const [cr, cg, cb] = color;
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      let inside = true;
      if (r > 0) {
        let cx = null, cy = null;
        if (x < r && y < r) { cx = r; cy = r; }
        else if (x > width - r && y < r) { cx = width - r; cy = r; }
        else if (x < r && y > height - r) { cx = r; cy = height - r; }
        else if (x > width - r && y > height - r) { cx = width - r; cy = height - r; }
        if (cx !== null) {
          const d = Math.hypot(x + 0.5 - cx, y + 0.5 - cy);
          inside = d <= r;
        }
      }
      if (inside) setPx(rgba, width, x, y, cr, cg, cb, 255);
    }
  }
}

function fillRectAbs(rgba, width, x0, y0, x1, y1, color) {
  const [r, g, b] = color;
  for (let y = Math.floor(y0); y < Math.ceil(y1); y++) {
    for (let x = Math.floor(x0); x < Math.ceil(x1); x++) {
      setPx(rgba, width, x, y, r, g, b, 255);
    }
  }
}

function drawPageIcon(rgba, size, cx, cy, pageW, pageH, fold, pageColor, lineColor) {
  const x0 = cx - pageW / 2, x1 = cx + pageW / 2;
  const y0 = cy - pageH / 2, y1 = cy + pageH / 2;

  // page body (skip the folded corner triangle region)
  const [pr, pg, pb] = pageColor;
  for (let y = Math.floor(y0); y < Math.ceil(y1); y++) {
    for (let x = Math.floor(x0); x < Math.ceil(x1); x++) {
      const inFold = (x >= x1 - fold) && (y < y0 + fold) && ((x - (x1 - fold)) > (y0 + fold - y));
      if (!inFold) setPx(rgba, size, x, y, pr, pg, pb, 255);
    }
  }
  // fold triangle (slightly darker/accent to suggest a dog-ear)
  const [lr, lg, lb] = lineColor;
  for (let y = Math.floor(y0); y < Math.ceil(y0 + fold); y++) {
    for (let x = Math.floor(x1 - fold); x < Math.ceil(x1); x++) {
      const relX = x - (x1 - fold), relY = y - y0;
      if (relX + relY >= fold * 0.98) setPx(rgba, size, x, y, lr, lg, lb, 200);
    }
  }

  // text lines
  const lineH = pageH * 0.085;
  const gap = pageH * 0.14;
  const lineX0 = x0 + pageW * 0.16;
  let ly = y0 + pageH * 0.28;
  const widths = [0.68, 0.5, 0.6, 0.38];
  widths.forEach((wf) => {
    fillRectAbs(rgba, size, lineX0, ly, lineX0 + pageW * wf, ly + lineH, lineColor);
    ly += gap;
  });
}

function drawIcon(size, maskableSafe) {
  const rgba = Buffer.alloc(size * size * 4, 0);
  const bg = hexToRgb('#16181C');
  const accent = hexToRgb('#E8A33D');
  const pageColor = hexToRgb('#25292E');
  const bgRadius = maskableSafe ? 0 : Math.round(size * 0.22);

  fillRoundedRect(rgba, size, size, bgRadius, bg);

  const cx = size / 2;
  const cy = maskableSafe ? size * 0.53 : size * 0.5;
  const pageW = size * (maskableSafe ? 0.42 : 0.5);
  const pageH = size * (maskableSafe ? 0.52 : 0.62);
  const fold = size * 0.09;

  drawPageIcon(rgba, size, cx, cy, pageW, pageH, fold, pageColor, accent);

  return encodePNG(size, size, rgba);
}

const outDir = path.join(__dirname, 'icons');
fs.mkdirSync(outDir, { recursive: true });
fs.writeFileSync(path.join(outDir, 'icon-192.png'), drawIcon(192, false));
fs.writeFileSync(path.join(outDir, 'icon-512.png'), drawIcon(512, false));
fs.writeFileSync(path.join(outDir, 'icon-maskable-512.png'), drawIcon(512, true));
console.log('done');
