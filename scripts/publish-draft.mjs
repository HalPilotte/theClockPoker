#!/usr/bin/env node
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { copyFileSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, join } from 'node:path';

const fixedNames = {
  'arm64.dmg': 'theClockPoker-mac-arm64.dmg',
  'x64.dmg': 'theClockPoker-mac-x64.dmg',
  'x64.exe': 'theClockPoker-windows-x64.exe',
};

const requiredToPublish = [
  'theClockPoker-windows-x64.exe',
  'theClockPoker-mac-arm64.dmg',
  'theClockPoker-mac-x64.dmg',
  'SHA256SUMS',
];

const args = parseArgs(process.argv.slice(2));
const version = required(args, 'version');
const repo = required(args, 'repo');
const target = required(args, 'target');
const publish = required(args, 'publish');

if (!/^\d+\.\d+\.\d+$/.test(version)) fail('version must be semver');
if (!/^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/.test(repo)) fail('refusing unexpected repository');
if (!/^[0-9a-f]{40}$/.test(target)) fail('target must be a commit sha');
if (publish !== 'true' && publish !== 'false') fail('publish must be true or false');

const pkg = JSON.parse(readFileSync('package.json', 'utf8'));
if (pkg.version !== version) fail(`version does not match package.json (${pkg.version})`);

const artifacts = publish === 'false' ? required(args, 'artifacts') : '';
const checksums = publish === 'false' ? required(args, 'checksums') : '';
const binaries = publish === 'false' ? walk(artifacts).filter((file) => file.endsWith('.dmg') || file.endsWith('.exe')) : [];
const stagedNames = new Map();
for (const file of binaries) {
  const name = basename(file);
  const kind = kindOf(name);
  if (!kind || stagedNames.has(kind)) fail(`unexpected artifact name ${name}`);
  stagedNames.set(kind, { file, name, fixed: fixedNames[kind] });
}
if (publish === 'false' && stagedNames.size === 0) fail('no release artifacts to upload');

const sums = publish === 'false' ? parseSums(readFileSync(checksums, 'utf8')) : new Map();
if (publish === 'false') {
  for (const item of stagedNames.values()) {
    const digest = createHash('sha256').update(readFileSync(item.file)).digest('hex');
    if (sums.get(item.name) !== digest || sums.get(item.fixed) !== digest) {
      fail(`checksum does not match ${item.name}`);
    }
  }
}

if (!process.env.GH_TOKEN) fail('GH_TOKEN is empty');

const tag = `v${version}`;
const view = gh(['release', 'view', tag, '--repo', repo, '--json', 'isDraft,assets,targetCommitish']);
let existing = null;
let draftSha = '';
if (view.status !== 0) {
  const err = `${view.stderr ?? ''}`;
  if (!/not found/i.test(err)) fail(err.trim() || 'gh release view failed');
} else {
  const parsed = JSON.parse(view.stdout);
  if (parsed.isDraft === false) fail('refusing to upload over a published release');
  draftSha = typeof parsed.targetCommitish === 'string' ? parsed.targetCommitish : '';
  existing = new Set((parsed.assets ?? []).map((asset) => asset.name));
}

if (existing !== null && draftSha !== target) {
  fail(`refusing to use a draft built from another commit`);
}

if (publish === 'true') {
  if (existing === null) fail(`refusing to publish; no draft for v${version}`);
  const downloaded = downloadRelease(tag, repo);
  try {
    verifyDownloaded(downloaded, version);
  } finally {
    rmSync(downloaded, { recursive: true, force: true });
  }
  const edited = gh(['release', 'edit', tag, '--repo', repo, '--draft=false']);
  if (edited.status !== 0) fail((edited.stderr || edited.stdout || 'gh release edit failed').trim());
  process.exit(0);
}

const stage = mkdtempSync(join(tmpdir(), 'theclockpoker-release-'));
try {
  const uploads = [];
  for (const item of stagedNames.values()) {
    for (const name of [item.name, item.fixed]) {
      const dest = join(stage, name);
      copyFileSync(item.file, dest);
      if (!existing || !existing.has(name)) uploads.push(dest);
    }
  }
  const sumsDest = join(stage, 'SHA256SUMS');
  copyFileSync(checksums, sumsDest);
  if (!existing || !existing.has('SHA256SUMS')) uploads.push(sumsDest);
  uploads.sort((left, right) => basename(left).localeCompare(basename(right)));

  if (!existing) {
    const created = gh([
      'release', 'create', tag,
      '--repo', repo,
      '--draft',
      '--target', target,
      '--title', `theClockPoker ${version}`,
      '--notes', `Draft release of theClockPoker ${version}.`,
      ...uploads,
    ]);
    if (created.status !== 0) fail((created.stderr || created.stdout || 'gh release create failed').trim());
  } else if (uploads.length > 0) {
    const uploaded = gh(['release', 'upload', tag, '--repo', repo, '--clobber=false', ...uploads]);
    if (uploaded.status !== 0) fail((uploaded.stderr || uploaded.stdout || 'gh release upload failed').trim());
  }
  if (existing) replaceDraftChecksums(tag, repo);
} finally {
  rmSync(stage, { recursive: true, force: true });
}

function parseArgs(argv) {
  const out = {};
  for (let i = 0; i < argv.length; i += 2) {
    const key = argv[i];
    if (!key?.startsWith('--')) fail(`unexpected argument ${key ?? ''}`);
    const value = argv[i + 1];
    if (value === undefined) fail(`missing value for ${key}`);
    out[key.slice(2)] = value;
  }
  return out;
}

function required(map, key) {
  const value = map[key];
  if (typeof value !== 'string' || value.length === 0) fail(`missing --${key}`);
  return value;
}

function pairsFor(releaseVersion) {
  return [
    [`theClockPoker-${releaseVersion}-arm64.dmg`, 'theClockPoker-mac-arm64.dmg'],
    [`theClockPoker-${releaseVersion}-x64.dmg`, 'theClockPoker-mac-x64.dmg'],
    [`theClockPoker-${releaseVersion}-x64.exe`, 'theClockPoker-windows-x64.exe'],
  ];
}

function verifyDownloaded(dir, releaseVersion) {
  let text = '';
  try {
    text = readFileSync(join(dir, 'SHA256SUMS'), 'utf8');
  } catch {
    fail('SHA256SUMS is missing from the draft');
  }
  const recorded = parseSums(text);
  const expected = new Map();
  for (const [versioned, fixed] of pairsFor(releaseVersion)) {
    let versionedBytes;
    let fixedBytes;
    try {
      versionedBytes = readFileSync(join(dir, versioned));
      fixedBytes = readFileSync(join(dir, fixed));
    } catch {
      fail(`SHA256SUMS is missing ${versioned}`);
    }
    const versionedDigest = sha256(versionedBytes);
    const fixedDigest = sha256(fixedBytes);
    if (versionedDigest !== fixedDigest || recorded.get(versioned) !== versionedDigest || recorded.get(fixed) !== fixedDigest) {
      fail(`SHA256SUMS does not match ${versioned}`);
    }
    expected.set(versioned, versionedDigest);
    expected.set(fixed, fixedDigest);
  }
  if (recorded.size !== expected.size) fail('SHA256SUMS does not list every release name');
  for (const [name, digest] of recorded) {
    if (expected.get(name) !== digest) fail(`SHA256SUMS does not match ${name}`);
  }
}

function replaceDraftChecksums(releaseTag, releaseRepo) {
  const dir = downloadRelease(releaseTag, releaseRepo);
  try {
    const lines = [];
    for (const name of readdirSync(dir)) {
      if (!name.endsWith('.dmg') && !name.endsWith('.exe')) continue;
      lines.push(`${sha256(readFileSync(join(dir, name)))}  ${name}`);
    }
    lines.sort();
    const dest = join(dir, 'SHA256SUMS');
    writeFileSync(dest, `${lines.join('\n')}\n`);
    const uploaded = gh(['release', 'upload', releaseTag, '--repo', releaseRepo, '--clobber', dest]);
    if (uploaded.status !== 0) fail((uploaded.stderr || uploaded.stdout || 'gh release upload failed').trim());
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

function downloadRelease(releaseTag, releaseRepo) {
  const dir = mkdtempSync(join(tmpdir(), 'theclockpoker-draft-'));
  const result = gh(['release', 'download', releaseTag, '--repo', releaseRepo, '--dir', dir]);
  if (result.status !== 0) {
    rmSync(dir, { recursive: true, force: true });
    fail((result.stderr || result.stdout || 'gh release download failed').trim());
  }
  return dir;
}

function sha256(bytes) {
  return createHash('sha256').update(bytes).digest('hex');
}

function kindOf(name) {
  const match = /^theClockPoker-.+-(arm64\.dmg|x64\.dmg|x64\.exe)$/.exec(name);
  return match ? match[1] : null;
}

function parseSums(text) {
  const map = new Map();
  for (const line of text.split('\n')) {
    if (line.length === 0) continue;
    const match = /^([a-f0-9]{64})  (\S+)$/.exec(line);
    if (!match) fail('checksum line is not sha256sum format');
    map.set(match[2], match[1]);
  }
  return map;
}

function walk(dir, acc = []) {
  let entries = [];
  try {
    entries = readdirSync(dir);
  } catch {
    return acc;
  }
  for (const name of entries) {
    const file = join(dir, name);
    let info;
    try {
      info = statSync(file);
    } catch {
      continue;
    }
    if (info.isDirectory()) walk(file, acc);
    else acc.push(file);
  }
  return acc;
}

function gh(ghArgs) {
  return spawnSync('gh', ghArgs, { encoding: 'utf8' });
}

function fail(message) {
  console.error(message);
  process.exit(1);
}
