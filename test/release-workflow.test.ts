import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { spawnSync } from 'node:child_process';
import { chmodSync, mkdtempSync, mkdirSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { checksumFile, checksumLine } from '../src/packaging/checksums.js';
import { pullRequestAttachesRelease } from '../src/packaging/secret-scan.js';

const root = join(import.meta.dirname, '..', '..');
const releasePath = join(root, '.github', 'workflows', 'release.yml');

test('release dispatch selects win, mac, or all and keeps signing off Windows', () => {
  const release = readFileSync(releasePath, 'utf8');
  assert.match(release, /^on:\n  workflow_dispatch:\n/m);
  assert.doesNotMatch(release, /pull_request/);
  assert.doesNotMatch(release, /\n\s*push:\s*$/m);
  assert.match(release, /^permissions:\n  contents: read\n/m);
  const inputs = release.slice(release.indexOf('\n    inputs:\n'), release.indexOf('\njobs:\n'));
  assert.match(inputs, /targets:[\s\S]*type:\s*choice[\s\S]*- win[\s\S]*- mac[\s\S]*- all[\s\S]*default:\s*all/);
  const version = inputs.slice(inputs.indexOf('\n      version:\n'), inputs.indexOf('\n      publish:\n'));
  assert.match(version, /required:\s*true/);
  assert.match(version, /type:\s*string/);
  const publish = inputs.slice(inputs.indexOf('\n      publish:\n'));
  assert.match(publish, /type:\s*boolean/);
  assert.match(publish, /default:\s*false/);

  const jobs = workflowJobs(release);
  for (const name of ['macos-arm64', 'macos-x64']) {
    const job = jobs[name] ?? '';
    assert.match(job, /inputs\.publish != true && \(inputs\.targets == 'mac' \|\| inputs\.targets == 'all'\)/);
    const packAt = job.indexOf('name: Pack and notarize');
    const removeAt = job.indexOf('name: Remove the App Store Connect API key');
    const verifyAt = job.indexOf('name: Verify theClockPoker.app');
    const smokeAt = job.indexOf('packaged-smoke.mjs');
    assert.ok(packAt >= 0 && removeAt > packAt && verifyAt > removeAt && smokeAt > verifyAt);
    assert.match(job, /echo "APPLE_API_KEY=" >> "\$GITHUB_ENV"/);
    assert.match(job, /if: always\(\)/);
    assert.match(job, /environment:\s*release/);
    assert.match(job, /release-preflight\.mjs/);
    assert.match(job, /THECLOCKPOKER_RELEASE: '1'/);
  }
  const windows = jobs.windows ?? '';
  assert.match(windows, /inputs\.publish != true && \(inputs\.targets == 'win' \|\| inputs\.targets == 'all'\)/);
  assert.doesNotMatch(windows, /environment:/);
  assert.doesNotMatch(windows, /release-preflight\.mjs/);
  assert.doesNotMatch(windows, /CSC_LINK|CSC_KEY_PASSWORD|APPLE_API|RELEASES_REPO_TOKEN|github\.token/);
  assert.match(windows, /NotSigned/);
});

test('checksums runs for the jobs that succeeded and ignores skipped jobs', () => {
  const jobs = workflowJobs(readFileSync(releasePath, 'utf8'));
  const checksums = jobs.checksums ?? '';
  assert.match(checksums, /needs:\s*\[macos-arm64, macos-x64, windows, e2e\]/);
  assert.match(checksums, /needs\.e2e\.result == 'success'/);
  assert.doesNotMatch(checksums, /needs\.e2e\.result == 'skipped'/);
  assert.match(checksums, /always\(\)/);
  for (const name of ['macos-arm64', 'macos-x64', 'windows']) {
    assert.match(checksums, new RegExp(`needs\\.${name}\\.result == 'success'`));
    assert.match(checksums, new RegExp(`needs\\.${name}\\.result == 'skipped'`));
  }
  assert.match(checksums, /needs\.macos-arm64\.result == 'success' \|\|/);
  assert.match(checksums, /RELEASE_TARGETS: \$\{\{ inputs\.targets \}\}/);
  assert.match(checksums, /write-checksums\.mjs artifacts "\$RELEASE_TARGETS"/);
  assert.doesNotMatch(checksums, /write-checksums\.mjs artifacts "\$\{\{ inputs\.targets \}\}"/);
});

test('publish creates a draft on this repo and does not clear it unless asked', () => {
  const release = readFileSync(releasePath, 'utf8');
  assert.doesNotMatch(release, /RELEASES_REPO_TOKEN|theClockPoker-releases/);
  assert.equal([...release.matchAll(/contents: write/g)].length, 1);
  const jobs = workflowJobs(release);
  const publish = jobs.publish ?? '';
  assert.match(publish, /needs:\s*\[macos-arm64, macos-x64, windows, e2e, checksums\]/);
  assert.match(publish, /always\(\)/);
  assert.match(publish, /needs\.checksums\.result == 'success'/);
  assert.match(publish, /needs\.e2e\.result == 'success'/);
  assert.match(publish, /environment:\s*release/);
  assert.match(publish, /contents: write/);
  assert.match(publish, /github\.token/);
  assert.match(publish, /publish-draft\.mjs/);
  assert.match(publish, /inputs\.publish/);
  assert.doesNotMatch(publish, /CSC_LINK|APPLE_API|RELEASES_REPO_TOKEN/);
  assert.equal(pullRequestAttachesRelease(release), false);
  for (const name of readdirSync(join(root, '.github', 'workflows'))) {
    if (!name.endsWith('.yml') && !name.endsWith('.yaml')) continue;
    const text = readFileSync(join(root, '.github', 'workflows', name), 'utf8');
    assert.equal(pullRequestAttachesRelease(text), false, name);
    assert.doesNotMatch(text, /pull_request_target/);
  }
});

test('a release for one version does not cancel another release for that version', () => {
  const release = readFileSync(releasePath, 'utf8');
  assert.match(release, /^concurrency:\n {2}group: release-\$\{\{ inputs\.version \}\}\n {2}cancel-in-progress: false\n/m);
});

test('third-party actions in the release workflow are pinned to commit SHAs', () => {
  const release = readFileSync(releasePath, 'utf8');
  const uses = [...release.matchAll(/^\s*- uses:\s*(\S+)/gm)].map((match) => match[1] ?? '');
  assert.ok(uses.length >= 4);
  for (const use of uses) assert.match(use, /^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+@[0-9a-f]{40}$/, use);
  assert.doesNotMatch(release, /uses:\s*\S+@v\d/);
});

test('packaged no-tunnel smoke gates the draft on each platform that built', () => {
  const release = readFileSync(releasePath, 'utf8');
  const jobs = workflowJobs(release);
  assert.doesNotMatch(release, /TUNNEL_TOKEN/);
  for (const name of ['macos-arm64', 'macos-x64', 'windows']) {
    const job = jobs[name] ?? '';
    const smokeAt = job.indexOf('packaged-smoke.mjs');
    const uploadAt = job.indexOf('upload-artifact');
    assert.ok(smokeAt >= 0 && uploadAt > smokeAt, name);
  }
  const smoke = readFileSync(join(root, 'scripts/packaged-smoke.mjs'), 'utf8');
  assert.match(smoke, /createWindowsJob\(\) returned null on win32/);
  assert.match(smoke, /firstRunSmokeProblems/);
  assert.match(jobs.publish ?? '', /needs:\s*\[macos-arm64, macos-x64, windows, e2e, checksums\]/);
  assert.match(jobs.publish ?? '', /needs\.e2e\.result == 'success'/);
});

test('publish=true builds nothing and refuses when no draft exists', () => {
  const jobs = workflowJobs(readFileSync(releasePath, 'utf8'));
  for (const name of ['macos-arm64', 'macos-x64', 'windows', 'e2e', 'checksums']) {
    assert.match(jobs[name] ?? '', /inputs\.publish != true/, name);
  }
  const publish = jobs.publish ?? '';
  assert.match(publish, /inputs\.publish == true/);
  assert.match(publish, /!cancelled\(\)/);
  const sha = 'b'.repeat(40);
  const ran = runPublish({
    mode: 'absent',
    publish: 'true',
    files: {
      'theClockPoker-0.1.0-arm64.dmg': 'arm-bytes',
      'theClockPoker-0.1.0-x64.dmg': 'intel-bytes',
      'theClockPoker-0.1.0-x64.exe': 'win-bytes',
    },
    version: '0.1.0',
    sha,
  });
  assert.notEqual(ran.status, 0);
  assert.match(ran.stderr, /no draft/);
  assert.equal(ran.args.includes('create'), false);
  assert.equal(ran.args.includes('upload'), false);
  assert.equal(ran.args.includes('edit'), false);
});

test('checksums needs the unsigned e2e caller and a skipped click-through cannot draft', () => {
  const jobs = workflowJobs(readFileSync(releasePath, 'utf8'));
  const e2e = jobs.e2e ?? '';
  assert.match(e2e, /uses:\s*\.\/\.github\/workflows\/e2e-packaged\.yml/);
  assert.match(e2e, /full:\s*true/);
  assert.doesNotMatch(e2e, /secrets:|inherit|environment:|CSC_LINK|APPLE_API|THECLOCKPOKER_RELEASE|inputs\.targets/);
  assert.match(jobs.checksums ?? '', /needs:\s*\[macos-arm64, macos-x64, windows, e2e\]/);
  assert.match(jobs.publish ?? '', /needs\.e2e\.result == 'success'/);
});

const FIXED_ASSET_NAMES = [
  'theClockPoker-windows-x64.exe',
  'theClockPoker-mac-arm64.dmg',
  'theClockPoker-mac-x64.dmg',
  'SHA256SUMS',
] as const;

test('unversioned asset names match the landing page download links', () => {
  const script = readFileSync(join(root, 'scripts/publish-draft.mjs'), 'utf8');
  const checksums = readFileSync(join(root, 'scripts/write-checksums.mjs'), 'utf8');
  const runbook = readFileSync(join(root, 'docs/runbooks/public-release.md'), 'utf8');
  for (const name of FIXED_ASSET_NAMES) {
    assert.equal(script.includes(name), true, name);
    assert.equal(runbook.includes(name), true, name);
  }
  for (const name of FIXED_ASSET_NAMES) {
    if (name === 'SHA256SUMS') continue;
    assert.equal(checksums.includes(name), true, name);
  }
});

test('a partial checksum file cannot publish and an incremental draft rewrites it', () => {
  const sha = 'c'.repeat(40);
  const versioned = {
    'theClockPoker-0.1.0-arm64.dmg': 'arm-bytes',
    'theClockPoker-0.1.0-x64.dmg': 'intel-bytes',
    'theClockPoker-0.1.0-x64.exe': 'win-bytes',
  };
  const twins = {
    ...versioned,
    'theClockPoker-mac-arm64.dmg': 'arm-bytes',
    'theClockPoker-mac-x64.dmg': 'intel-bytes',
    'theClockPoker-windows-x64.exe': 'win-bytes',
  };
  const stale = runPublish({
    mode: 'draft',
    publish: 'true',
    files: {},
    draftFiles: { ...twins, SHA256SUMS: sumsFor({ 'theClockPoker-0.1.0-x64.exe': 'win-bytes' }) },
    version: '0.1.0',
    sha,
  });
  assert.notEqual(stale.status, 0);
  assert.match(stale.stderr, /SHA256SUMS/);
  assert.equal(stale.args.includes('--draft=false'), false);
  assert.equal(stale.args.includes('upload'), false);

  const mismatched = runPublish({
    mode: 'draft',
    publish: 'true',
    files: {},
    draftFiles: {
      ...twins,
      'theClockPoker-windows-x64.exe': 'other-bytes',
      SHA256SUMS: sumsFor(versioned),
    },
    version: '0.1.0',
    sha,
  });
  assert.notEqual(mismatched.status, 0);
  assert.equal(mismatched.args.includes('--draft=false'), false);

  const published = runPublish({
    mode: 'draft',
    publish: 'true',
    files: {},
    draftFiles: { ...twins, SHA256SUMS: sumsFor(versioned) },
    version: '0.1.0',
    sha,
  });
  assert.equal(published.status, 0, published.stderr);
  assert.ok(published.args.includes('--draft=false'));
  assert.equal(published.args.includes('upload'), false);
  assert.equal(published.args.includes('create'), false);

  const added = runPublish({
    mode: 'draft',
    publish: 'false',
    files: {
      'theClockPoker-0.1.0-arm64.dmg': 'arm-bytes',
      'theClockPoker-0.1.0-x64.dmg': 'intel-bytes',
    },
    draftFiles: {
      'theClockPoker-0.1.0-x64.exe': 'win-bytes',
      'theClockPoker-windows-x64.exe': 'win-bytes',
      SHA256SUMS: sumsFor({ 'theClockPoker-0.1.0-x64.exe': 'win-bytes' }),
    },
    version: '0.1.0',
    sha,
  });
  assert.equal(added.status, 0, added.stderr);
  assert.ok(added.args.includes('--clobber'));
  assert.equal(added.files.SHA256SUMS, sumsFor(versioned));
});

test('a draft from another commit cannot be uploaded to or published', () => {
  const sha = 'd'.repeat(40);
  const other = 'e'.repeat(40);
  const versioned = {
    'theClockPoker-0.1.0-arm64.dmg': 'arm-bytes',
    'theClockPoker-0.1.0-x64.dmg': 'intel-bytes',
    'theClockPoker-0.1.0-x64.exe': 'win-bytes',
  };
  const twins = {
    ...versioned,
    'theClockPoker-mac-arm64.dmg': 'arm-bytes',
    'theClockPoker-mac-x64.dmg': 'intel-bytes',
    'theClockPoker-windows-x64.exe': 'win-bytes',
  };
  const upload = runPublish({
    mode: 'draft',
    publish: 'false',
    files: {
      'theClockPoker-0.1.0-arm64.dmg': 'arm-bytes',
      'theClockPoker-0.1.0-x64.dmg': 'intel-bytes',
    },
    draftFiles: {
      'theClockPoker-0.1.0-x64.exe': 'win-bytes',
      'theClockPoker-windows-x64.exe': 'win-bytes',
      SHA256SUMS: sumsFor({ 'theClockPoker-0.1.0-x64.exe': 'win-bytes' }),
    },
    draftSha: other,
    version: '0.1.0',
    sha,
  });
  assert.notEqual(upload.status, 0);
  assert.match(upload.stderr, /commit/);
  assert.equal(upload.args.includes('upload'), false);
  assert.equal(upload.args.includes('create'), false);

  const publish = runPublish({
    mode: 'draft',
    publish: 'true',
    files: {},
    draftFiles: { ...twins, SHA256SUMS: sumsFor(versioned) },
    draftSha: other,
    version: '0.1.0',
    sha,
  });
  assert.notEqual(publish.status, 0);
  assert.match(publish.stderr, /commit/);
  assert.equal(publish.args.includes('--draft=false'), false);
  assert.equal(publish.args.includes('upload'), false);
});

test('checksum lines follow the targets that ran and repeat the fixed names', () => {
  const exe = 'theClockPoker-0.1.0-x64.exe';
  const arm = 'theClockPoker-0.1.0-arm64.dmg';
  const intel = 'theClockPoker-0.1.0-x64.dmg';
  const win = runChecksums('win', { [exe]: 'win-bytes' });
  assert.equal(win.status, 0, win.stderr);
  assert.equal(win.sums, sumsFor({ [exe]: 'win-bytes' }));
  assert.equal(win.sums.includes('.dmg'), false);

  const mac = runChecksums('mac', { [arm]: 'arm-bytes', [intel]: 'intel-bytes' });
  assert.equal(mac.status, 0, mac.stderr);
  assert.equal(mac.sums, sumsFor({ [arm]: 'arm-bytes', [intel]: 'intel-bytes' }));
  assert.equal(mac.sums.includes('.exe'), false);

  const all = runChecksums('all', { [arm]: 'arm-bytes', [intel]: 'intel-bytes', [exe]: 'win-bytes' });
  assert.equal(all.status, 0, all.stderr);
  assert.equal(all.sums, sumsFor({ [arm]: 'arm-bytes', [intel]: 'intel-bytes', [exe]: 'win-bytes' }));

  assert.notEqual(runChecksums('all', { [arm]: 'arm-bytes', [intel]: 'intel-bytes' }).status, 0);
  assert.notEqual(runChecksums('mac', { [arm]: 'arm-bytes' }).status, 0);
  assert.notEqual(runChecksums('win', { [exe]: 'win-bytes', [arm]: 'arm-bytes' }).status, 0);
  const unknown = runChecksums('linux', { [exe]: 'win-bytes' });
  assert.notEqual(unknown.status, 0);
  assert.match(unknown.stderr, /unknown targets/);
});

test('publish-draft uploads fixed names onto a draft and refuses a published release', () => {
  const sha = 'a'.repeat(40);
  const dry = runPublish({
    mode: 'absent',
    publish: 'false',
    files: { 'theClockPoker-0.1.0-x64.exe': 'win-bytes' },
    version: '0.1.0',
    sha,
  });
  assert.equal(dry.status, 0, dry.stderr);
  assert.ok(dry.args.includes('--draft'));
  assert.equal(dry.args.includes('--draft=false'), false);
  assert.ok(dry.args.some((arg) => arg.endsWith('theClockPoker-windows-x64.exe')));
  assert.ok(dry.args.some((arg) => arg.endsWith('theClockPoker-0.1.0-x64.exe')));
  assert.ok(dry.args.some((arg) => arg.endsWith('SHA256SUMS')));
  assert.ok(dry.args.includes('example/theClockPoker'));
  assert.ok(dry.args.includes(sha));

  const published = runPublish({
    mode: 'published',
    publish: 'false',
    files: { 'theClockPoker-0.1.0-x64.exe': 'win-bytes' },
    version: '0.1.0',
    sha,
  });
  assert.notEqual(published.status, 0);
  assert.match(published.stderr, /published/);
  assert.equal(published.args.includes('create'), false);
  assert.equal(published.args.includes('upload'), false);
  assert.equal(published.args.includes('edit'), false);

  const mismatch = runPublish({
    mode: 'absent',
    publish: 'false',
    files: { 'theClockPoker-0.1.0-x64.exe': 'win-bytes' },
    version: '9.9.9',
    sha,
  });
  assert.notEqual(mismatch.status, 0);
  assert.match(mismatch.stderr, /package\.json/);
  assert.equal(mismatch.args.length, 0);
});

function workflowJobs(yaml: string): Record<string, string> {
  const start = yaml.indexOf('\njobs:\n');
  assert.notEqual(start, -1);
  const lines = yaml.slice(start + '\njobs:\n'.length).split('\n');
  const jobs: Record<string, string> = {};
  let name = '';
  let buf: string[] = [];
  const flush = () => {
    if (name) jobs[name] = buf.join('\n');
  };
  for (const line of lines) {
    const match = /^  ([a-z0-9-]+):\s*$/.exec(line);
    if (match?.[1]) {
      flush();
      name = match[1];
      buf = [line];
      continue;
    }
    buf.push(line);
  }
  flush();
  return jobs;
}

function fixedName(name: string): string {
  if (name.endsWith('-arm64.dmg')) return 'theClockPoker-mac-arm64.dmg';
  if (name.endsWith('-x64.dmg')) return 'theClockPoker-mac-x64.dmg';
  if (name.endsWith('-x64.exe')) return 'theClockPoker-windows-x64.exe';
  throw new Error(`unexpected artifact ${name}`);
}

function sumsFor(files: Record<string, string>): string {
  const lines: string[] = [];
  for (const [name, body] of Object.entries(files)) {
    const digest = createHash('sha256').update(body).digest('hex');
    lines.push(checksumLine(name, digest), checksumLine(fixedName(name), digest));
  }
  lines.sort();
  return checksumFile(lines);
}

function runChecksums(target: string, files: Record<string, string>): { status: number | null; stderr: string; sums: string } {
  const dir = mkdtempSync(join(tmpdir(), 'theclockpoker-sums-'));
  const artifacts = join(dir, 'artifacts');
  mkdirSync(artifacts);
  for (const [name, body] of Object.entries(files)) writeFileSync(join(artifacts, name), body);
  const ran = spawnSync(process.execPath, [join(root, 'scripts/write-checksums.mjs'), artifacts, target], {
    cwd: dir,
    encoding: 'utf8',
  });
  let sums = '';
  try {
    sums = readFileSync(join(dir, 'SHA256SUMS'), 'utf8');
  } catch {
    sums = '';
  }
  rmSync(dir, { recursive: true, force: true });
  return { status: ran.status, stderr: ran.stderr ?? '', sums };
}

function runPublish(input: {
  mode: 'absent' | 'published' | 'draft';
  publish: 'true' | 'false';
  files: Record<string, string>;
  version: string;
  sha: string;
  draftFiles?: Record<string, string>;
  draftSha?: string;
}): { status: number | null; stderr: string; args: string[]; files: Record<string, string> } {
  const dir = mkdtempSync(join(tmpdir(), 'theclockpoker-publish-'));
  const bin = join(dir, 'bin');
  mkdirSync(bin);
  const log = join(dir, 'gh.log');
  const statePath = join(dir, 'gh-state.json');
  writeFileSync(statePath, JSON.stringify({
    mode: input.mode,
    sha: input.draftSha ?? input.sha,
    files: input.draftFiles ?? {},
  }));
  writeFileSync(join(bin, 'gh'), `#!/usr/bin/env node
const fs = require('node:fs');
const path = require('node:path');
const args = process.argv.slice(2);
fs.appendFileSync(process.env.GH_LOG, JSON.stringify(args) + '\\n');
const statePath = process.env.GH_STATE;
function load() { return JSON.parse(fs.readFileSync(statePath, 'utf8')); }
function save(state) { fs.writeFileSync(statePath, JSON.stringify(state)); }
function value(flag) {
  const index = args.indexOf(flag);
  return index === -1 ? '' : (args[index + 1] || '');
}
if (args[0] === 'release' && args[1] === 'view') {
  const state = load();
  if (state.mode === 'absent') {
    console.error('release not found');
    process.exit(1);
  }
  console.log(JSON.stringify({
    isDraft: state.mode !== 'published',
    targetCommitish: state.sha,
    assets: Object.keys(state.files).map((name) => ({ name })),
  }));
  process.exit(0);
}
if (args[0] === 'release' && args[1] === 'download') {
  const state = load();
  const dest = value('--dir');
  fs.mkdirSync(dest, { recursive: true });
  for (const [name, body] of Object.entries(state.files)) fs.writeFileSync(path.join(dest, name), body);
  process.exit(0);
}
if (args[0] === 'release' && (args[1] === 'upload' || args[1] === 'create')) {
  const state = load();
  const clobber = args.includes('--clobber');
  for (const file of args) {
    if (!file.startsWith('/')) continue;
    const name = path.basename(file);
    if (args[1] === 'upload' && state.files[name] !== undefined && !clobber) {
      console.error('asset exists');
      process.exit(1);
    }
    state.files[name] = fs.readFileSync(file, 'utf8');
  }
  if (args[1] === 'create') state.mode = 'draft';
  save(state);
  process.exit(0);
}
process.exit(0);
`);
  chmodSync(join(bin, 'gh'), 0o755);
  writeFileSync(join(dir, 'package.json'), '{"version":"0.1.0"}\n');
  const artifacts = join(dir, 'artifacts', 'pack');
  mkdirSync(artifacts, { recursive: true });
  const lines: string[] = [];
  for (const [name, body] of Object.entries(input.files)) {
    writeFileSync(join(artifacts, name), body);
    const digest = createHash('sha256').update(body).digest('hex');
    lines.push(checksumLine(name, digest), checksumLine(fixedName(name), digest));
  }
  lines.sort();
  const sums = join(dir, 'SHA256SUMS');
  writeFileSync(sums, checksumFile(lines));
  const command = [
    join(root, 'scripts/publish-draft.mjs'),
    '--version', input.version,
    '--repo', 'example/theClockPoker',
    '--target', input.sha,
    '--publish', input.publish,
  ];
  if (input.publish === 'false') command.push('--artifacts', join(dir, 'artifacts'), '--checksums', sums);
  const ran = spawnSync(process.execPath, command, {
    cwd: dir,
    encoding: 'utf8',
    env: {
      ...process.env,
      PATH: `${bin}:${process.env.PATH ?? ''}`,
      GH_TOKEN: 'fake-token',
      GH_LOG: log,
      GH_STATE: statePath,
    },
  });
  let args: string[] = [];
  try {
    args = readFileSync(log, 'utf8').trim().split('\n').filter(Boolean).flatMap((line) => JSON.parse(line) as string[]);
  } catch {
    args = [];
  }
  let files: Record<string, string> = {};
  try {
    files = JSON.parse(readFileSync(statePath, 'utf8')).files ?? {};
  } catch {
    files = {};
  }
  rmSync(dir, { recursive: true, force: true });
  return { status: ran.status, stderr: ran.stderr ?? '', args, files };
}
