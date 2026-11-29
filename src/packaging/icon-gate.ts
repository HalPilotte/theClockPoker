import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { retiredEnvNames } from './retired.js';
import { createBuilderConfig } from './builder-config.js';

export const ICON_SOURCE = 'build/icon-source.svg';
export const ICON_PNG = 'build/icon.png';
export const ICON_ICNS = 'build/icon.icns';
export const ICON_ICO = 'build/icon.ico';
export const PWA_192 = 'public/icon-192.png';
export const PWA_512 = 'public/icon-512.png';
export const PWA_APPLE = 'public/apple-touch-icon.png';
export const ICON_PREVIEW = 'docs/assets/icon-preview.png';
export const ICON_APPROVAL = 'docs/assets/icon-approval.json';

export const TRACKED_ICON_FILES = [
  ICON_SOURCE,
  ICON_PNG,
  ICON_ICNS,
  ICON_ICO,
  PWA_192,
  PWA_512,
  PWA_APPLE,
  ICON_PREVIEW,
  ICON_APPROVAL,
] as const;

export const APPROVAL_SHA_PATHS = [
  ICON_PREVIEW,
  ICON_SOURCE,
  ICON_PNG,
  ICON_ICNS,
  ICON_ICO,
  PWA_192,
  PWA_512,
  PWA_APPLE,
] as const;

export const DEFAULT_ELECTRON_ICON_LOG = 'default Electron icon is used';

export const ICNS_TYPES = [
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
] as const;

export const ICO_SIZES = [16, 24, 32, 48, 64, 128, 256] as const;

const APPROVAL_FIELDS = ['quote', 'approvedBy', 'approvedAt', 'channel'] as const;

export type IconGatePhase = 'test' | 'release';

export type IconApprovalRecord = {
  status?: string;
  quote?: string;
  approvedBy?: string;
  approvedAt?: string;
  channel?: string;
  sha256?: Record<string, string>;
};

export function sha256File(file: string): string {
  return createHash('sha256').update(readFileSync(file)).digest('hex');
}

export function pngSize(buf: Buffer): { width: number; height: number } | null {
  if (buf.length < 24 || buf.toString('ascii', 1, 4) !== 'PNG') return null;
  return { width: buf.readUInt32BE(16), height: buf.readUInt32BE(20) };
}

export function icnsEntries(buf: Buffer): Array<{ type: string; size: number }> {
  if (buf.length < 8 || buf.toString('ascii', 0, 4) !== 'icns') return [];
  const total = buf.readUInt32BE(4);
  const entries: Array<{ type: string; size: number }> = [];
  let offset = 8;
  while (offset + 8 <= buf.length && offset < total) {
    const type = buf.toString('ascii', offset, offset + 4);
    const length = buf.readUInt32BE(offset + 4);
    if (length < 8 || offset + length > buf.length) break;
    const data = buf.subarray(offset + 8, offset + length);
    const size = pngSize(data)?.width ?? 0;
    entries.push({ type, size });
    offset += length;
  }
  return entries;
}

export function icoSizes(buf: Buffer): number[] | null {
  if (buf.length < 6 || buf.readUInt16LE(0) !== 0 || buf.readUInt16LE(2) !== 1) return null;
  const count = buf.readUInt16LE(4);
  const sizes: number[] = [];
  for (let i = 0; i < count; i += 1) {
    const entry = 6 + i * 16;
    if (entry + 16 > buf.length) return null;
    sizes.push(buf[entry] || 256);
  }
  return sizes;
}

export function svgProblems(svg: string): string[] {
  const problems: string[] = [];
  for (const tag of ['<text', '<image', '<script', '<foreignObject']) {
    if (svg.includes(tag)) problems.push(`svg contains ${tag}`);
  }
  if (/href\s*=\s*["']https?:/i.test(svg)) problems.push('svg contains an http href');
  const colors = new Set(
    [...svg.matchAll(/(?:fill|stroke)\s*=\s*["']([^"']+)["']/gi)]
      .map((match) => match[1]?.toLowerCase() ?? '')
      .filter((color) => color !== 'none'),
  );
  if (colors.size > 3) problems.push(`svg has ${colors.size} colors`);
  return problems;
}

export function untrackedIconFiles(root: string, files: readonly string[] = TRACKED_ICON_FILES): string[] {
  return files.filter((rel) => {
    const result = spawnSync('git', ['ls-files', '--error-unmatch', '--', rel], {
      cwd: root,
      encoding: 'utf8',
    });
    return result.status !== 0;
  });
}

const SHA256_HEX = /^[0-9a-f]{64}$/;

export function approvalProblems(record: IconApprovalRecord, digests: Record<string, string>): string[] {
  const problems: string[] = [];
  if (record.status !== 'approved') problems.push('approval status must be approved');
  if (record.approvedBy !== 'maintainer') problems.push('approvedBy must be maintainer');
  for (const name of APPROVAL_FIELDS) {
    if (name === 'approvedBy') continue;
    const value = record[name];
    if (typeof value !== 'string' || value.trim() === '') problems.push(`empty approval ${name}`);
  }
  const hashes = record.sha256;
  const keys = hashes && typeof hashes === 'object' ? Object.keys(hashes) : [];
  const expected = [...APPROVAL_SHA_PATHS];
  const keySet = new Set(keys);
  const expectedSet = new Set<string>(expected);
  const sameKeys = keys.length === expected.length
    && expected.every((key) => keySet.has(key))
    && keys.every((key) => expectedSet.has(key));
  if (!sameKeys) problems.push('approval sha256 must have exactly 8 keys');
  for (const rel of expected) {
    const value = hashes?.[rel];
    if (typeof value !== 'string' || !SHA256_HEX.test(value)) {
      problems.push(`approval sha256 ${rel} must be 64 lowercase hex characters`);
      continue;
    }
    if (value !== digests[rel]) problems.push(`approval sha256 mismatch ${rel}`);
  }
  return problems;
}

export function retiredEnvProblems(env: NodeJS.ProcessEnv): string[] {
  const hits = retiredEnvNames(env);
  if (hits.length === 0) return [];
  return [`retired environment variable: ${hits.join(', ')}`];
}

export function defaultElectronIconLogFailure(log: string): string | null {
  if (!log.includes(DEFAULT_ELECTRON_ICON_LOG)) return null;
  return `Refusing to accept the pack. The electron-builder log contains "${DEFAULT_ELECTRON_ICON_LOG}".`;
}

export function iconGateFailure(root: string, env: NodeJS.ProcessEnv, phase: IconGatePhase): string | null {
  const problems: string[] = [];
  for (const rel of TRACKED_ICON_FILES) {
    if (!existsSync(join(root, rel))) problems.push(`Missing icon file: ${rel}`);
  }
  if (problems.length > 0) return refuse(problems);

  const missing = untrackedIconFiles(root);
  if (missing.length > 0) problems.push(`Untracked icon file: ${missing.join(', ')}`);

  const png = pngSize(readFileSync(join(root, ICON_PNG)));
  if (png?.width !== 1024 || png.height !== 1024) problems.push('build/icon.png must be 1024x1024');
  const pwa192 = pngSize(readFileSync(join(root, PWA_192)));
  const pwa512 = pngSize(readFileSync(join(root, PWA_512)));
  const apple = pngSize(readFileSync(join(root, PWA_APPLE)));
  if (pwa192?.width !== 192 || pwa192.height !== 192) problems.push('public/icon-192.png must be 192x192');
  if (pwa512?.width !== 512 || pwa512.height !== 512) problems.push('public/icon-512.png must be 512x512');
  if (apple?.width !== 180 || apple.height !== 180) problems.push('public/apple-touch-icon.png must be 180x180');

  const icns = icnsEntries(readFileSync(join(root, ICON_ICNS)));
  for (const [type, size] of ICNS_TYPES) {
    if (!icns.some((entry) => entry.type === type && entry.size === size)) {
      problems.push(`icns missing ${type} at ${size}`);
    }
  }
  const ico = icoSizes(readFileSync(join(root, ICON_ICO)));
  if (ico === null) problems.push('icon.ico is not an ICO');
  else {
    for (const size of ICO_SIZES) {
      if (!ico.includes(size)) problems.push(`ico missing ${size}`);
    }
  }

  problems.push(...svgProblems(readFileSync(join(root, ICON_SOURCE), 'utf8')));

  const config = createBuilderConfig({});
  if (config.mac.icon !== ICON_ICNS) problems.push('mac.icon must be build/icon.icns');
  if (config.win.icon !== ICON_ICO) problems.push('win.icon must be build/icon.ico');
  if (config.linux.icon !== ICON_PNG) problems.push('linux.icon must be build/icon.png');
  if (!config.files.includes('!build/icon-source.svg') && !config.files.includes('!build/**')) {
    problems.push('icon source is not excluded from the app files');
  }
  if (config.extraResources.some((item) => item.from.includes('icon-source'))) {
    problems.push('icon source is an extraResource');
  }

  let record: IconApprovalRecord;
  try {
    record = JSON.parse(readFileSync(join(root, ICON_APPROVAL), 'utf8')) as IconApprovalRecord;
  } catch {
    return refuse([...problems, 'icon approval file is not JSON']);
  }
  const digests: Record<string, string> = {};
  for (const rel of APPROVAL_SHA_PATHS) digests[rel] = sha256File(join(root, rel));
  problems.push(...approvalProblems(record, digests));
  if (phase === 'release') problems.push(...retiredEnvProblems(env));
  return problems.length > 0 ? refuse(problems) : null;
}

export function assertIconGate(root: string, env: NodeJS.ProcessEnv, phase: IconGatePhase): void {
  const failure = iconGateFailure(root, env, phase);
  if (failure) {
    console.error(failure);
    process.exit(1);
  }
}

function refuse(problems: string[]): string {
  return `Refusing to start electron-builder. ${problems.join(' ')}`;
}
