import { createHash } from 'node:crypto';
import { existsSync, readFileSync, statSync, unlinkSync } from 'node:fs';
import { relative, resolve } from 'node:path';
import { atomicWriteFile, type AtomicHooks } from './atomic.js';
import { applyRestrictiveAcl } from './desktop/acl.js';
import { HttpError } from './http-error.js';

/** 512 KiB. Enforced before the body is accepted. */
export const BRANDING_LIMIT = 524288;
export const BRANDING_MAX_EDGE = 2048;

export const BRANDING_SLOTS = ['top-left', 'top-right'] as const;
export type BrandingSlot = (typeof BRANDING_SLOTS)[number];

const EXTS = ['png', 'jpg', 'webp'] as const;
type BrandingExt = (typeof EXTS)[number];

export type RasterKind = {
  ext: BrandingExt;
  contentType: 'image/png' | 'image/jpeg' | 'image/webp';
  width: number;
  height: number;
};

export type BrandingHashes = Record<BrandingSlot, string | null>;

export type StoredLogo = {
  bytes: Buffer;
  contentType: RasterKind['contentType'];
  hash: string;
  ext: BrandingExt;
};

const PNG_MAGIC = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
const MARKUP = ['<svg', '<html', '<!doctype', '<script', '<iframe', '<body'];

export function parseSlot(value: string | undefined): BrandingSlot | null {
  if (value === 'top-left' || value === 'top-right') return value;
  return null;
}

export function contentHash(bytes: Buffer): string {
  return createHash('sha256').update(bytes).digest('hex').slice(0, 8);
}

/** Canonical `<dataDir>/branding/<slot>.<ext>`. No client string is concatenated. */
export function slotFile(dataDir: string, slot: BrandingSlot, ext: BrandingExt): string {
  if (!parseSlot(slot) || !EXTS.includes(ext)) throw new Error('branding path rejected');
  const dir = resolve(dataDir, 'branding');
  const name = `${slot}.${ext}`;
  const file = resolve(dir, name);
  if (relative(dir, file) !== name) throw new Error('branding path escaped');
  return file;
}

export function brandingHashes(dataDir: string): BrandingHashes {
  return {
    'top-left': readSlot(dataDir, 'top-left')?.hash ?? null,
    'top-right': readSlot(dataDir, 'top-right')?.hash ?? null,
  };
}

export function readSlot(dataDir: string, slot: BrandingSlot): StoredLogo | null {
  let best: { logo: StoredLogo; mtime: number } | null = null;
  for (const ext of EXTS) {
    const file = slotFile(dataDir, slot, ext);
    if (!existsSync(file)) continue;
    let bytes: Buffer;
    let mtime = 0;
    try {
      bytes = readFileSync(file);
      mtime = statSync(file).mtimeMs;
    } catch {
      continue;
    }
    const inspected = inspectRaster(bytes);
    if (!inspected.ok || inspected.image.ext !== ext) continue;
    const logo: StoredLogo = {
      bytes,
      contentType: inspected.image.contentType,
      hash: contentHash(bytes),
      ext,
    };
    if (!best || mtime >= best.mtime) best = { logo, mtime };
  }
  return best?.logo ?? null;
}

export function writeSlot(
  dataDir: string,
  slot: BrandingSlot,
  bytes: Buffer,
  hooks?: AtomicHooks,
): { hash: string; ext: BrandingExt } {
  if (bytes.length > BRANDING_LIMIT) throw new HttpError(413, 'Body too large');
  const inspected = inspectRaster(bytes);
  if (!inspected.ok) {
    if (inspected.error === 'dimensions' || inspected.error === 'malformed') {
      throw new HttpError(400, 'Invalid image');
    }
    throw new HttpError(415, 'Unsupported media type');
  }
  const target = slotFile(dataDir, slot, inspected.image.ext);
  atomicWriteFile(target, bytes, {
    onTemp(tmp, mode) {
      applyRestrictiveAcl(tmp);
      hooks?.onTemp?.(tmp, mode);
    },
    afterTempSync() {
      hooks?.afterTempSync?.();
    },
  });
  for (const ext of EXTS) {
    if (ext === inspected.image.ext) continue;
    removeFile(slotFile(dataDir, slot, ext));
  }
  return { hash: contentHash(bytes), ext: inspected.image.ext };
}

export function clearSlot(dataDir: string, slot: BrandingSlot): void {
  for (const ext of EXTS) removeFile(slotFile(dataDir, slot, ext));
}

export function inspectRaster(
  bytes: Buffer,
): { ok: true; image: RasterKind } | { ok: false; error: 'unsupported' | 'malformed' | 'dimensions' } {
  if (containsMarkup(bytes)) return { ok: false, error: 'unsupported' };
  const found = detectRaster(bytes);
  if (!found.ok) return found;
  if (found.image.width < 1 || found.image.height < 1 || found.image.width > BRANDING_MAX_EDGE || found.image.height > BRANDING_MAX_EDGE) {
    return { ok: false, error: 'dimensions' };
  }
  return found;
}

function detectRaster(
  bytes: Buffer,
): { ok: true; image: RasterKind } | { ok: false; error: 'unsupported' | 'malformed' } {
  if (bytes.length >= 8 && bytes.subarray(0, 8).equals(PNG_MAGIC)) {
    const size = pngSize(bytes);
    if (!size) return { ok: false, error: 'malformed' };
    return { ok: true, image: { ext: 'png', contentType: 'image/png', ...size } };
  }
  if (bytes.length >= 3 && bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff) {
    const size = jpegSize(bytes);
    if (!size) return { ok: false, error: 'malformed' };
    return { ok: true, image: { ext: 'jpg', contentType: 'image/jpeg', ...size } };
  }
  if (bytes.length >= 4 && bytes.toString('ascii', 0, 4) === 'RIFF') {
    if (bytes.length < 12 || bytes.toString('ascii', 8, 12) !== 'WEBP') return { ok: false, error: 'unsupported' };
    const size = webpSize(bytes);
    if (!size) return { ok: false, error: 'malformed' };
    return { ok: true, image: { ext: 'webp', contentType: 'image/webp', ...size } };
  }
  return { ok: false, error: 'unsupported' };
}

function containsMarkup(bytes: Buffer): boolean {
  const text = bytes.toString('latin1').toLowerCase();
  return MARKUP.some((needle) => text.includes(needle));
}

function pngSize(bytes: Buffer): { width: number; height: number } | null {
  if (bytes.length < 8 + 4 + 4 + 13 + 4) return null;
  const length = bytes.readUInt32BE(8);
  if (length !== 13 || bytes.toString('ascii', 12, 16) !== 'IHDR') return null;
  const dataEnd = 16 + 13;
  const expected = crc32(bytes.subarray(12, dataEnd));
  if (bytes.readUInt32BE(dataEnd) !== expected) return null;
  const width = bytes.readUInt32BE(16);
  const height = bytes.readUInt32BE(20);
  const bitDepth = bytes[24] ?? 0;
  const colorType = bytes[25] ?? 0;
  const compression = bytes[26] ?? 1;
  const filter = bytes[27] ?? 1;
  const interlace = bytes[28] ?? 2;
  if (compression !== 0 || filter !== 0 || (interlace !== 0 && interlace !== 1)) return null;
  const allowed: Record<number, readonly number[]> = {
    0: [1, 2, 4, 8, 16],
    2: [8, 16],
    3: [1, 2, 4, 8],
    4: [8, 16],
    6: [8, 16],
  };
  if (!allowed[colorType]?.includes(bitDepth)) return null;
  return { width, height };
}

function jpegSize(bytes: Buffer): { width: number; height: number } | null {
  let i = 2;
  while (i < bytes.length) {
    if (bytes[i] !== 0xff) return null;
    while (i < bytes.length && bytes[i] === 0xff) i += 1;
    if (i >= bytes.length) return null;
    const marker = bytes[i] ?? 0;
    i += 1;
    if (marker === 0xd8) continue;
    if (marker === 0x00 || marker === 0x01 || (marker >= 0xd0 && marker <= 0xd7)) continue;
    if (marker === 0xd9 || marker === 0xda) return null;
    if (i + 2 > bytes.length) return null;
    const len = bytes.readUInt16BE(i);
    if (len < 2 || i + len > bytes.length) return null;
    const sof = marker >= 0xc0 && marker <= 0xcf && marker !== 0xc4 && marker !== 0xc8 && marker !== 0xcc;
    if (sof) {
      if (len < 7) return null;
      return { height: bytes.readUInt16BE(i + 3), width: bytes.readUInt16BE(i + 5) };
    }
    i += len;
  }
  return null;
}

function webpSize(bytes: Buffer): { width: number; height: number } | null {
  if (bytes.length < 16) return null;
  const fourcc = bytes.toString('ascii', 12, 16);
  if (fourcc === 'VP8X') {
    if (bytes.length < 30) return null;
    const width = 1 + (bytes[24]! | (bytes[25]! << 8) | (bytes[26]! << 16));
    const height = 1 + (bytes[27]! | (bytes[28]! << 8) | (bytes[29]! << 16));
    return { width, height };
  }
  if (fourcc === 'VP8 ') {
    if (bytes.length < 30) return null;
    const start = 20;
    if ((bytes[start]! & 1) !== 0) return null;
    if (bytes[start + 3] !== 0x9d || bytes[start + 4] !== 0x01 || bytes[start + 5] !== 0x2a) return null;
    return {
      width: bytes.readUInt16LE(start + 6) & 0x3fff,
      height: bytes.readUInt16LE(start + 8) & 0x3fff,
    };
  }
  if (fourcc === 'VP8L') {
    if (bytes.length < 25 || bytes[20] !== 0x2f) return null;
    const bits = bytes.readUInt32LE(21);
    return { width: (bits & 0x3fff) + 1, height: ((bits >>> 14) & 0x3fff) + 1 };
  }
  return null;
}

function crc32(buf: Buffer): number {
  let crc = 0xffffffff;
  for (const byte of buf) {
    crc ^= byte;
    for (let bit = 0; bit < 8; bit += 1) {
      const mask = -(crc & 1);
      crc = (crc >>> 1) ^ (0xedb88320 & mask);
    }
  }
  return (crc ^ 0xffffffff) >>> 0;
}

function removeFile(file: string): void {
  try {
    unlinkSync(file);
  } catch (error) {
    const code = (error as NodeJS.ErrnoException).code;
    if (code === 'ENOENT') return;
    throw error;
  }
}
