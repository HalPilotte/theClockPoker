import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import test from 'node:test';
import { createBuilderConfig } from '../src/packaging/builder-config.js';
import {
  APPROVAL_SHA_PATHS,
  DEFAULT_ELECTRON_ICON_LOG,
  ICNS_TYPES,
  ICO_SIZES,
  ICON_ICNS,
  ICON_ICO,
  ICON_PNG,
  ICON_SOURCE,
  TRACKED_ICON_FILES,
  approvalProblems,
  defaultElectronIconLogFailure,
  icnsEntries,
  icoSizes,
  iconGateFailure,
  pngSize,
  retiredEnvProblems,
  svgProblems,
} from '../src/packaging/icon-gate.js';
const root = join(import.meta.dirname, '..', '..');
const replacedBlobs: Record<string, string> = {
  'public/icon-192.png': '84c59e2951ad7ca3df36adfe098afaf52ddd2563',
  'public/icon-512.png': '40b3557ff267565a454a4847fab8b68d6f6c8aec',
  'public/apple-touch-icon.png': '51cc2744da065aa078a8580ae100016a08b246c0',
};

test('SEC-16 icon files are tracked and the containers match the contract', () => {
  const listed = execFileSync('git', ['ls-files', 'build/'], { cwd: root, encoding: 'utf8' })
    .trim()
    .split('\n')
    .filter(Boolean)
    .sort();
  assert.deepEqual(listed, [ICON_ICNS, ICON_ICO, ICON_PNG, ICON_SOURCE].sort());
  const ignored = spawnSync('git', ['check-ignore', '--no-index', ICON_SOURCE, ICON_PNG, ICON_ICNS, ICON_ICO], {
    cwd: root,
    encoding: 'utf8',
  });
  assert.equal(ignored.status, 1);
  assert.equal(ignored.stdout, '');
  for (const rel of TRACKED_ICON_FILES) {
    const tracked = spawnSync('git', ['ls-files', '--error-unmatch', '--', rel], { cwd: root, encoding: 'utf8' });
    assert.equal(tracked.status, 0, rel);
  }

  const gitignore = readFileSync(join(root, '.gitignore'), 'utf8');
  assert.match(gitignore, /^build\/\*$/m);
  assert.doesNotMatch(gitignore, /^build\/$/m);
  for (const rel of [ICON_SOURCE, ICON_PNG, ICON_ICNS, ICON_ICO]) {
    assert.match(gitignore, new RegExp(`^!${rel.replace('/', '\\/')}$`, 'm'));
  }

  const png = pngSize(readFileSync(join(root, ICON_PNG)));
  assert.deepEqual(png, { width: 1024, height: 1024 });
  assert.deepEqual(pngSize(readFileSync(join(root, 'public/icon-192.png'))), { width: 192, height: 192 });
  assert.deepEqual(pngSize(readFileSync(join(root, 'public/icon-512.png'))), { width: 512, height: 512 });
  assert.deepEqual(pngSize(readFileSync(join(root, 'public/apple-touch-icon.png'))), { width: 180, height: 180 });

  const icns = icnsEntries(readFileSync(join(root, ICON_ICNS)));
  assert.equal(readFileSync(join(root, ICON_ICNS)).subarray(0, 4).toString('ascii'), 'icns');
  for (const [type, size] of ICNS_TYPES) {
    assert.ok(icns.some((entry) => entry.type === type && entry.size === size), `${type} ${size}`);
  }
  const ico = icoSizes(readFileSync(join(root, ICON_ICO)));
  assert.ok(ico);
  for (const size of ICO_SIZES) assert.ok(ico.includes(size), String(size));

  const config = createBuilderConfig({});
  assert.equal(config.mac.icon, ICON_ICNS);
  assert.equal(config.win.icon, ICON_ICO);
  assert.equal(config.linux.icon, ICON_PNG);
  assert.ok(config.files.includes('!build/icon-source.svg'));
  assert.equal(config.extraResources.some((item) => item.from.includes('icon-source')), false);

  const svg = readFileSync(join(root, ICON_SOURCE), 'utf8');
  assert.deepEqual(svgProblems(svg), []);
  const theme = readFileSync(join(root, 'public/theme.css'), 'utf8');
  const token = (name: string) => {
    const found = theme.match(new RegExp(`${name}:\\s*(#[0-9A-Fa-f]{6})`));
    assert.ok(found?.[1]);
    return found[1].toLowerCase();
  };
  const fills = [...svg.matchAll(/fill="([^"]+)"/g)]
    .map((match) => match[1]?.toLowerCase() ?? '')
    .filter((color) => color !== 'none');
  assert.equal(new Set(fills).size, 3);
  const palette = ['--bg', '--panel', '--divider', '--white', '--card-rank', '--steel', '--gold', '--gold-light', '--steel-soft', '--card-hairline'].map(token);
  assert.equal(token('--card-hairline'), `#${'D8DFE6'.toLowerCase()}`);
  for (const fill of fills) assert.ok(palette.includes(fill), fill);
  const retiredPalette = ['1A1E47', '232859', '3A4180', '8C9EBC', 'CEA155', 'E0C483', 'C6D0E2', 'E8EDF4'].map((hex) => `#${hex}`);
  for (const color of retiredPalette) assert.equal(theme.toLowerCase().includes(color.toLowerCase()), false, color);

  for (const [rel, blob] of Object.entries(replacedBlobs)) {
    const current = execFileSync('git', ['hash-object', rel], { cwd: root, encoding: 'utf8' }).trim();
    assert.notEqual(current, blob, rel);
  }

  const digest = 'a'.repeat(64);
  const digests = Object.fromEntries(APPROVAL_SHA_PATHS.map((rel) => [rel, digest]));
  const approved = {
    status: 'approved',
    quote: 'ok',
    approvedBy: 'maintainer',
    approvedAt: '2026-11-28',
    channel: 'message',
    sha256: { ...digests },
  };
  assert.deepEqual(approvalProblems(approved, digests), []);
  const extra = { ...digests, 'build/extra.png': digest };
  assert.match(approvalProblems({ ...approved, sha256: extra }, digests).join(' '), /exactly 8 keys/);
  const missing = { ...digests };
  delete missing[ICON_PNG];
  assert.match(approvalProblems({ ...approved, sha256: missing }, digests).join(' '), /exactly 8 keys/);
  assert.match(approvalProblems({ ...approved, status: 'awaiting-approval' }, digests).join(' '), /status must be approved/);
  assert.match(approvalProblems({ ...approved, approvedBy: 'Someone Else' }, digests).join(' '), /maintainer/);
  assert.match(
    approvalProblems({ ...approved, sha256: { ...digests, [ICON_PNG]: 'F'.repeat(64) } }, digests).join(' '),
    new RegExp(`64 lowercase hex characters`),
  );
  assert.match(
    approvalProblems({ ...approved, sha256: { ...digests, [ICON_PNG]: 'b'.repeat(64) } }, digests).join(' '),
    new RegExp(`approval sha256 mismatch ${ICON_PNG}`),
  );
});

test('steel text on the panel clears WCAG AA', () => {
  const theme = readFileSync(join(root, 'public/theme.css'), 'utf8');
  assert.ok(wcagFromTheme(theme) >= 4.5);
});

test('a commented-out steel value cannot satisfy the contrast check', () => {
  const passing = 'F4F7FA';
  const failing = '111111';
  const css = `/* --steel: #${passing}; --panel: #${'000000'}; */\n:root { --steel: #${failing}; --panel: #${failing}; }`;
  assert.ok(wcagFromTheme(css) < 4.5);
});

function wcagFromTheme(css: string): number {
  const stripped = css.replace(/\/\*[\s\S]*?\*\//g, '');
  const token = (name: string) => {
    const found = stripped.match(new RegExp(`${name}:\\s*#([0-9A-Fa-f]{6})`));
    assert.ok(found?.[1], name);
    return found[1];
  };
  return wcagContrast(token('--steel'), token('--panel'));
}

function wcagContrast(foreground: string, background: string): number {
  const luminance = (hex: string) => {
    const channel = (pair: string) => {
      const value = parseInt(pair, 16) / 255;
      return value <= 0.04045 ? value / 12.92 : ((value + 0.055) / 1.055) ** 2.4;
    };
    const red = channel(hex.slice(0, 2));
    const green = channel(hex.slice(2, 4));
    const blue = channel(hex.slice(4, 6));
    return 0.2126 * red + 0.7152 * green + 0.0722 * blue;
  };
  const lighter = Math.max(luminance(foreground), luminance(background));
  const darker = Math.min(luminance(foreground), luminance(background));
  return (lighter + 0.05) / (darker + 0.05);
}

test('the rim is 2.5% of the icon and at least 1px', () => {
  const width = (outputPx: number) => Math.max(0.025 * 1024, 1024 / outputPx);
  assert.equal(width(1024), 25.6);
  assert.equal(width(1024) / 1024, 0.025);
  assert.equal((width(16) * 16) / 1024, 1);
  const source = readFileSync(join(root, 'build/icon-source.svg'), 'utf8');
  assert.match(source, /r="460\.8" fill="none" stroke="[^"]+" stroke-width="25\.6"/);
  const script = readFileSync(join(root, 'scripts/export-app-icon.mjs'), 'utf8');
  assert.match(script, /0\.025 \* 1024/);
  assert.match(script, /1024 \/ outputPx/);
});

test('the icon gate rejects an approver that is not the maintainer role', () => {
  const digest = 'a'.repeat(64);
  const digests = Object.fromEntries(APPROVAL_SHA_PATHS.map((rel) => [rel, digest]));
  const record = {
    status: 'approved',
    quote: 'ok',
    approvedBy: 'former-approver',
    approvedAt: '2026-11-28',
    channel: 'message',
    sha256: { ...digests },
  };
  assert.match(approvalProblems(record, digests).join('\n'), /approvedBy must be maintainer/);
});

test('SEC-16 icon approval record is approved by the maintainer', () => {
  assert.equal(iconGateFailure(root, {}, 'release'), null);
  assert.equal(iconGateFailure(root, {}, 'test'), null);
});

test('SEC-16 a missing icon, a default-icon log, and a retired variable fail the gate', () => {
  const missing = iconGateFailure('/tmp/theclockpoker-no-icons', {}, 'test');
  assert.match(missing ?? '', /Missing icon file: build\/icon-source\.svg/);
  assert.match(defaultElectronIconLogFailure(`warn ${DEFAULT_ELECTRON_ICON_LOG}`) ?? '', /default Electron icon is used/);
  assert.equal(defaultElectronIconLogFailure('custom icon'), null);
  assert.deepEqual(retiredEnvProblems({ THECLOCKPOKER_DATA_DIR: '1' }), []);

  const preflight = readFileSync(join(root, 'scripts/release-preflight.mjs'), 'utf8');
  assert.doesNotMatch(preflight, /electron-builder\/cli/);

  const ran = spawnSync(process.execPath, [join(root, 'scripts/release-preflight.mjs')], {
    cwd: root,
    env: {
      PATH: process.env.PATH,
      CSC_LINK: 'c2ln',
      CSC_KEY_PASSWORD: 'pw',
      APPLE_API_KEY_P8_B64: 'eA',
      APPLE_API_KEY_ID: 'KEYID12345',
      APPLE_API_ISSUER: 'issuer',
    },
    encoding: 'utf8',
  });
  assert.equal(ran.status, 0, `${ran.stdout}${ran.stderr}`);
  assert.doesNotMatch(`${ran.stdout}${ran.stderr}`, /Refusing to start electron-builder/);
  assert.doesNotMatch(`${ran.stdout}${ran.stderr}`, /electron-builder\/cli/);
});
