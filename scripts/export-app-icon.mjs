/**
 * Export theClockPoker app icon from build/icon-source.svg.
 *
 * Rasterizer: @resvg/resvg-js 2.6.2 (exact devDependency).
 * One run rewrites build/icon.png, build/icon.icns, build/icon.ico,
 * public/icon-192.png, public/icon-512.png, public/apple-touch-icon.png,
 * and docs/assets/icon-preview.png. PNG bytes are encoded in this file.
 * Re-running on the same tree writes the same bytes.
 */
import { createRequire } from 'node:module';
import { readFileSync, mkdirSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { deflateSync } from 'node:zlib';
import { Resvg } from '@resvg/resvg-js';

const RASTERIZER = '@resvg/resvg-js';
const RASTERIZER_VERSION = '2.6.2';

const require = createRequire(import.meta.url);
const installed = require(`${RASTERIZER}/package.json`).version;
if (installed !== RASTERIZER_VERSION) {
  console.error(`${RASTERIZER} ${installed} does not match pinned ${RASTERIZER_VERSION}`);
  process.exit(1);
}

const root = fileURLToPath(new URL('..', import.meta.url));
const pkg = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8'));
if (pkg.devDependencies[RASTERIZER] !== RASTERIZER_VERSION) {
  console.error(`package.json ${RASTERIZER} must be pinned to ${RASTERIZER_VERSION}`);
  process.exit(1);
}

const svgPath = join(root, 'build/icon-source.svg');
const svg = readFileSync(svgPath, 'utf8');

const ICNS_ENTRIES = [
  ['icp4', 16],
  ['ic11', 32],
  ['icp5', 32],
  ['ic12', 64],
  ['ic07', 128],
  ['ic13', 256],
  ['ic08', 256],
  ['ic14', 512],
  ['ic09', 512],
  ['ic10', 1024],
];
const ICO_SIZES = [16, 24, 32, 48, 64, 128, 256];
const PREVIEW_SIZES = [1024, 256, 64, 32, 16];

const pngAt = new Map();
const CHIP_RADIUS = 448;

/** Rim width in viewBox units: 2.5% of 1024, and at least one output pixel. */
export function rimWidth(outputPx) {
  return Math.max(0.025 * 1024, 1024 / outputPx);
}

function svgForSize(source, outputPx) {
  const found = source.match(/<circle cx="512" cy="512" r="[^"]*" fill="none" stroke="([^"]+)" stroke-width="[^"]*"\/>/);
  if (!found) throw new Error('rim circle was not found in the icon source');
  const width = rimWidth(outputPx);
  const radius = CHIP_RADIUS + width / 2;
  const rim = `<circle cx="512" cy="512" r="${String(radius)}" fill="none" stroke="${found[1]}" stroke-width="${String(width)}"/>`;
  return source.replace(found[0], rim);
}

function main() {
  writeFile(join(root, 'build/icon.png'), renderPng(1024));
  writeFile(join(root, 'build/icon.icns'), encodeIcns(ICNS_ENTRIES.map(([type, size]) => ({ type, png: renderPng(size) }))));
  writeFile(join(root, 'build/icon.ico'), encodeIco(ICO_SIZES.map((size) => ({ size, png: renderPng(size) }))));
  writeFile(join(root, 'public/icon-192.png'), renderPng(192));
  writeFile(join(root, 'public/icon-512.png'), renderPng(512));
  writeFile(join(root, 'public/apple-touch-icon.png'), renderPng(180));
  writeFile(join(root, 'docs/assets/icon-preview.png'), previewSheet());
}

function renderPng(size) {
  const cached = pngAt.get(size);
  if (cached) return cached;
  const image = new Resvg(svgForSize(svg, size), {
    fitTo: { mode: 'width', value: size },
    background: 'rgba(0, 0, 0, 0)',
    shapeRendering: 2,
    font: { loadSystemFonts: false },
    logLevel: 'off',
  }).render();
  if (image.width !== size || image.height !== size) {
    throw new Error(`render ${size} produced ${image.width}x${image.height}`);
  }
  const png = encodePng(size, size, image.pixels);
  pngAt.set(size, png);
  return png;
}

function previewSheet() {
  const pad = 48;
  const gap = 36;
  const labelH = 36;
  const minCol = 112;
  const cols = PREVIEW_SIZES.map((size) => Math.max(size, minCol));
  const width = pad * 2 + cols.reduce((sum, col) => sum + col, 0) + gap * (cols.length - 1);
  const rowH = 1024;
  const block = pad + rowH + 12 + labelH + pad;
  const height = block * 2;
  const pixels = Buffer.alloc(width * height * 4);
  fillRect(pixels, width, 0, 0, width, block, [255, 255, 255, 255]);
  fillRect(pixels, width, 0, block, width, block, [0, 0, 0, 255]);
  const lightInk = [18, 22, 27, 255];
  const darkInk = [244, 247, 250, 255];
  PREVIEW_SIZES.forEach((size, index) => {
    const colX = pad + cols.slice(0, index).reduce((sum, col) => sum + col, 0) + gap * index;
    const iconX = colX + Math.floor((cols[index] - size) / 2);
    const png = renderPng(size);
    const rgba = pngRgba(png);
    blit(pixels, width, rgba, size, size, iconX, pad + Math.floor((rowH - size) / 2));
    blit(pixels, width, rgba, size, size, iconX, block + pad + Math.floor((rowH - size) / 2));
    const label = String(size);
    const scale = 4;
    const labelW = label.length * (5 * scale + scale) - scale;
    drawLabel(pixels, width, label, colX + Math.floor((cols[index] - labelW) / 2), pad + rowH + 12, scale, lightInk);
    drawLabel(pixels, width, label, colX + Math.floor((cols[index] - labelW) / 2), block + pad + rowH + 12, scale, darkInk);
  });
  return encodePng(width, height, pixels);
}

const DIGITS = {
  0: ['11111', '10001', '10001', '10001', '10001', '10001', '11111'],
  1: ['00100', '01100', '00100', '00100', '00100', '00100', '01110'],
  2: ['11111', '00001', '00001', '11111', '10000', '10000', '11111'],
  3: ['11111', '00001', '00001', '11111', '00001', '00001', '11111'],
  4: ['10001', '10001', '10001', '11111', '00001', '00001', '00001'],
  5: ['11111', '10000', '10000', '11111', '00001', '00001', '11111'],
  6: ['11111', '10000', '10000', '11111', '10001', '10001', '11111'],
  7: ['11111', '00001', '00010', '00100', '01000', '01000', '01000'],
  8: ['11111', '10001', '10001', '11111', '10001', '10001', '11111'],
  9: ['11111', '10001', '10001', '11111', '00001', '00001', '11111'],
};

function drawLabel(dst, dstW, text, x, y, scale, color) {
  let cursor = x;
  for (const char of text) {
    const rows = DIGITS[char];
    rows.forEach((row, rowIndex) => {
      for (let col = 0; col < row.length; col += 1) {
        if (row[col] !== '1') continue;
        fillRect(dst, dstW, cursor + col * scale, y + rowIndex * scale, scale, scale, color);
      }
    });
    cursor += 5 * scale + scale;
  }
}

function fillRect(dst, dstW, x, y, w, h, color) {
  for (let row = 0; row < h; row += 1) {
    for (let col = 0; col < w; col += 1) {
      const i = ((y + row) * dstW + (x + col)) * 4;
      dst[i] = color[0];
      dst[i + 1] = color[1];
      dst[i + 2] = color[2];
      dst[i + 3] = color[3];
    }
  }
}

function blit(dst, dstW, src, srcW, srcH, dx, dy) {
  for (let y = 0; y < srcH; y += 1) {
    for (let x = 0; x < srcW; x += 1) {
      const si = (y * srcW + x) * 4;
      const alpha = src[si + 3] / 255;
      if (alpha === 0) continue;
      const di = ((dy + y) * dstW + (dx + x)) * 4;
      const inv = 1 - alpha;
      dst[di] = Math.round(src[si] * alpha + dst[di] * inv);
      dst[di + 1] = Math.round(src[si + 1] * alpha + dst[di + 1] * inv);
      dst[di + 2] = Math.round(src[si + 2] * alpha + dst[di + 2] * inv);
      dst[di + 3] = 255;
    }
  }
}

function pngRgba(png) {
  const width = png.readUInt32BE(16);
  const height = png.readUInt32BE(20);
  const inflated = inflatePng(png);
  const rowBytes = width * 4;
  const out = Buffer.alloc(width * height * 4);
  for (let y = 0; y < height; y += 1) {
    inflated.copy(out, y * rowBytes, y * (rowBytes + 1) + 1, (y + 1) * (rowBytes + 1));
  }
  return out;
}

function inflatePng(png) {
  const { inflateSync } = require('node:zlib');
  const parts = [];
  let offset = 8;
  while (offset < png.length) {
    const length = png.readUInt32BE(offset);
    const type = png.toString('ascii', offset + 4, offset + 8);
    if (type === 'IDAT') parts.push(png.subarray(offset + 8, offset + 8 + length));
    offset += 12 + length;
  }
  return inflateSync(Buffer.concat(parts));
}

function encodePng(width, height, rgba) {
  const raw = Buffer.alloc((width * 4 + 1) * height);
  for (let y = 0; y < height; y += 1) {
    const start = y * (width * 4 + 1);
    raw[start] = 0;
    rgba.copy(raw, start + 1, y * width * 4, (y + 1) * width * 4);
  }
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(width, 0);
  ihdr.writeUInt32BE(height, 4);
  ihdr[8] = 8;
  ihdr[9] = 6;
  const signature = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]);
  return Buffer.concat([
    signature,
    chunk('IHDR', ihdr),
    chunk('IDAT', deflateSync(raw, { level: 9 })),
    chunk('IEND', Buffer.alloc(0)),
  ]);
}

function chunk(type, data) {
  const length = Buffer.alloc(4);
  length.writeUInt32BE(data.length);
  const name = Buffer.from(type, 'ascii');
  const crc = Buffer.alloc(4);
  crc.writeUInt32BE(crc32(Buffer.concat([name, data])));
  return Buffer.concat([length, name, data, crc]);
}

function crc32(buf) {
  let c = ~0;
  for (let i = 0; i < buf.length; i += 1) {
    c ^= buf[i];
    for (let k = 0; k < 8; k += 1) c = (c >>> 1) ^ (0xedb88320 & -(c & 1));
  }
  return ~c >>> 0;
}

function encodeIco(images) {
  const count = images.length;
  const header = Buffer.alloc(6 + count * 16);
  header.writeUInt16LE(0, 0);
  header.writeUInt16LE(1, 2);
  header.writeUInt16LE(count, 4);
  let offset = header.length;
  const parts = [header];
  images.forEach((image, index) => {
    const entry = 6 + index * 16;
    const dim = image.size >= 256 ? 0 : image.size;
    header.writeUInt8(dim, entry);
    header.writeUInt8(dim, entry + 1);
    header.writeUInt16LE(1, entry + 4);
    header.writeUInt16LE(32, entry + 6);
    header.writeUInt32LE(image.png.length, entry + 8);
    header.writeUInt32LE(offset, entry + 12);
    offset += image.png.length;
    parts.push(image.png);
  });
  return Buffer.concat(parts);
}

function encodeIcns(images) {
  const parts = [];
  for (const image of images) {
    const header = Buffer.alloc(8);
    header.write(image.type, 0, 4, 'ascii');
    header.writeUInt32BE(8 + image.png.length, 4);
    parts.push(header, image.png);
  }
  const body = Buffer.concat(parts);
  const file = Buffer.alloc(8);
  file.write('icns', 0, 4, 'ascii');
  file.writeUInt32BE(8 + body.length, 4);
  return Buffer.concat([file, body]);
}

function writeFile(path, bytes) {
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, bytes);
}

if (process.argv[1] !== undefined && import.meta.url === pathToFileURL(process.argv[1]).href) main();
