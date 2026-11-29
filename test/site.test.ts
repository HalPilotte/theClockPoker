import assert from 'node:assert/strict';
import { spawnSync, type SpawnSyncReturns } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';

const root = join(import.meta.dirname, '..', '..');
const site = join(root, 'site');

const REPO = 'https://github.com/HalPilotte/theClockPoker';
const ASSET_NAMES = {
  windows: 'theClockPoker-windows-x64.exe',
  'mac-arm64': 'theClockPoker-mac-arm64.dmg',
  'mac-x64': 'theClockPoker-mac-x64.dmg',
  checksums: 'SHA256SUMS',
} as const;

type Anchor = { href: string; text: string };

function readSite(name: string): string {
  const path = join(site, name);
  assert.equal(existsSync(path), true, `missing site/${name}`);
  return readFileSync(path, 'utf8');
}

function packageVersion(): string {
  const pkg = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8')) as { version: string };
  return pkg.version;
}

function constants(html: string): Map<string, string> {
  const block = /<!--\s*release-constants\b([\s\S]*?)-->/.exec(html);
  assert.ok(block, 'index.html is missing the release-constants block');
  const map = new Map<string, string>();
  for (const line of (block[1] ?? '').split(/\r?\n/)) {
    const trimmed = line.trim();
    if (trimmed.length === 0) continue;
    const match = /^([a-z0-9-]+):\s+(\S+)$/.exec(trimmed);
    assert.ok(match, `bad release-constants line: ${trimmed}`);
    map.set(match[1] ?? '', match[2] ?? '');
  }
  return map;
}

function anchors(html: string): Anchor[] {
  const found: Anchor[] = [];
  for (const match of html.matchAll(/<a\b([^>]*)>([\s\S]*?)<\/a>/gi)) {
    const href = /\bhref="([^"]*)"/.exec(match[1] ?? '');
    assert.ok(href, `anchor is missing href: ${match[0]}`);
    const text = (match[2] ?? '').replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim();
    found.push({ href: href[1] ?? '', text });
  }
  return found;
}

function assetUrl(map: Map<string, string>, key: keyof typeof ASSET_NAMES): string {
  return `${map.get('repo')}/releases/latest/download/${map.get(key)}`;
}

function codeBlocks(html: string): string[] {
  return [...html.matchAll(/<code>([^<]*)<\/code>/gi)].map((match) => (match[1] ?? '').trim());
}

function macVerifyCommands(html: string): string[] {
  return codeBlocks(html).filter((command) => /\bshasum\b/.test(command));
}

function assetNamesIn(command: string): string[] {
  const plain = command.replace(/\\\./g, '.');
  return [...plain.matchAll(/(?:theClockPoker-[A-Za-z0-9._-]+|SHA256SUMS)\b/g)].map((match) => match[0] ?? '');
}

const MAC_DISKS = [ASSET_NAMES['mac-arm64'], ASSET_NAMES['mac-x64']] as const;

function macVerifyCommand(name: string): string {
  return `grep -E '[ *]${name.replaceAll('.', '\\.')}$' SHA256SUMS | shasum -a 256 -c -`;
}

test('landing page download links use the fixed release asset names', () => {
  const html = readSite('index.html');
  const map = constants(html);
  const version = packageVersion();
  assert.deepEqual([...map.keys()].sort(), ['checksums', 'mac-arm64', 'mac-x64', 'repo', 'version', 'windows']);
  assert.equal(map.get('repo'), REPO);
  assert.equal(map.get('version'), version);
  for (const [key, name] of Object.entries(ASSET_NAMES)) {
    assert.equal(map.get(key), name);
  }

  const links = anchors(html);
  const expected = [
    { label: 'Download for Windows', key: 'windows' as const },
    { label: 'Download for Mac (Apple Silicon)', key: 'mac-arm64' as const },
    { label: 'Download for Mac (Intel)', key: 'mac-x64' as const },
  ];
  for (const item of expected) {
    const link = links.find((anchor) => anchor.text.includes(item.label));
    assert.ok(link, item.label);
    assert.equal(link.href, assetUrl(map, item.key));
    assert.equal(link.text.includes(ASSET_NAMES[item.key]), true);
  }

  const checksum = links.find((anchor) => anchor.text === 'SHA256SUMS');
  assert.ok(checksum);
  assert.equal(checksum.href, assetUrl(map, 'checksums'));

  const releases = `${REPO}/releases`;
  const versionLink = links.find((anchor) => anchor.text === `Version ${version}`);
  assert.ok(versionLink);
  assert.equal(versionLink.href, releases);
  const allReleases = links.find((anchor) => anchor.text === 'All releases');
  assert.ok(allReleases);
  assert.equal(allReleases.href, releases);

  const source = links.find((anchor) => anchor.text === 'Source');
  assert.ok(source);
  assert.equal(source.href, REPO);
  const license = links.find((anchor) => anchor.text === 'MIT License');
  assert.ok(license);
  assert.equal(license.href, `${REPO}/blob/main/LICENSE`);
  const security = links.find((anchor) => anchor.text === 'Security');
  assert.ok(security);
  assert.equal(security.href, `${REPO}/blob/main/SECURITY.md`);

  const allowed = new Set<string>([
    REPO,
    releases,
    `${REPO}/blob/main/LICENSE`,
    `${REPO}/blob/main/SECURITY.md`,
    ...Object.keys(ASSET_NAMES).map((key) => assetUrl(map, key as keyof typeof ASSET_NAMES)),
  ]);
  for (const url of html.matchAll(/\b(?:href|src)="([^"]*)"/gi)) {
    const value = url[1] ?? '';
    if (allowed.has(value)) continue;
    assert.match(value, /^(?:#[A-Za-z0-9_-]+|[A-Za-z0-9._/-]+)$/, value);
  }
});

test('landing page loads no external script or style', () => {
  const html = readSite('index.html');
  const css = readSite('site.css');
  assert.equal(/<script\b/i.test(html), false);
  assert.equal(/<style\b/i.test(html), false);
  assert.equal(/\sstyle="/i.test(html), false);
  assert.equal(/<form\b/i.test(html), false);
  assert.equal(/document\.cookie/i.test(html), false);
  assert.equal(/set-cookie/i.test(`${html}\n${css}`), false);
  assert.equal(/fonts\.googleapis|fonts\.gstatic|googletagmanager|google-analytics|cloudflareinsights|plausible|umami/i.test(`${html}\n${css}`), false);
  assert.match(html, /<link rel="stylesheet" href="site.css">/);
  assert.equal(/@import/i.test(css), false);

  const urls = [...css.matchAll(/url\(\s*['"]?([^'")]+)['"]?\s*\)/gi)].map((match) => match[1] ?? '');
  assert.ok(urls.length >= 3);
  for (const url of urls) {
    assert.match(url, /^fonts\/[A-Za-z0-9._-]+$/);
    assert.equal(/^https?:|^\/\//i.test(url), false, url);
    assert.equal(existsSync(join(site, url)), true, url);
  }

  for (const tag of html.matchAll(/<(script|link)\b[^>]*>/gi)) {
    const element = tag[0] ?? '';
    const isScript = /^<script\b/i.test(element);
    const isStyle = /\brel="[^"]*stylesheet/i.test(element);
    if (!isScript && !isStyle) continue;
    const ref = /\b(?:src|href)="([^"]*)"/i.exec(element);
    assert.ok(ref);
    assert.equal(/^https?:|^\/\//i.test(ref[1] ?? ''), false, element);
  }
});

test('landing page _headers sends a self-only content security policy', () => {
  const headers = readSite('_headers');
  assert.match(headers, /Content-Security-Policy:[^\n]*default-src 'self'/);
  assert.match(headers, /frame-ancestors 'none'/);
  assert.doesNotMatch(headers, /unsafe-inline/);
  assert.doesNotMatch(headers, /unsafe-eval/);
  assert.match(headers, /X-Content-Type-Options:\s*nosniff/);
  assert.match(headers, /Referrer-Policy:\s*no-referrer/);
  const html = readSite('index.html');
  assert.equal(/<script\b/i.test(html), false);
});

test('macOS verify commands check one fixed asset and not the whole checksum file', () => {
  const html = readSite('index.html');
  const commands = macVerifyCommands(html);
  const allowed = new Set<string>(Object.values(ASSET_NAMES));
  assert.deepEqual(commands, MAC_DISKS.map((name) => macVerifyCommand(name)));
  for (const command of commands) {
    const names = assetNamesIn(command);
    assert.ok(names.length > 0, command);
    for (const name of names) assert.equal(allowed.has(name), true, name);
    assert.equal(names.filter((name) => name.endsWith('.dmg')).length, 1, command);
  }
  assert.equal(/shasum\b[^\n]*-c\s+SHA256SUMS\b/.test(html), false);
  assert.equal(html.includes('--ignore-missing'), false);
  for (const name of MAC_DISKS) {
    assert.equal(html.includes(`${name}: OK`), true, name);
  }
});

test('one downloaded Mac disk image checks OK', { skip: process.platform === 'win32' }, () => {
  const commands = macVerifyCommands(readSite('index.html'));
  const others = [ASSET_NAMES['mac-arm64'], ASSET_NAMES['mac-x64'], ASSET_NAMES.windows];
  for (const name of MAC_DISKS) {
    const command = commands.find((line) => assetNamesIn(line).includes(name));
    if (!command) assert.fail(`missing command for ${name}`);
    for (const binary of [false, true]) {
      const dir = mkdtempSync(join(tmpdir(), 'theclockpoker-sums-'));
      try {
        const bytes = Buffer.from(`present-${name}-${binary}`);
        writeFileSync(join(dir, name), bytes);
        const lines = others.map((entry) => {
          const body = entry === name ? bytes : Buffer.from(`absent-${entry}`);
          const hash = createHash('sha256').update(body).digest('hex');
          return binary ? `${hash} *${entry}` : `${hash}  ${entry}`;
        });
        writeFileSync(join(dir, ASSET_NAMES.checksums), `${lines.join('\n')}\n`);
        const checked: SpawnSyncReturns<string> = spawnSync('sh', ['-c', command], { cwd: dir, encoding: 'utf8' });
        assert.equal(checked.status, 0, `${name} binary=${binary}\n${checked.stderr}`);
        assert.equal(checked.stdout, `${name}: OK\n`);
      } finally {
        rmSync(dir, { recursive: true, force: true });
      }
    }
  }
});
