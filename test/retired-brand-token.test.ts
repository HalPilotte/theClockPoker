import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { APP_ID, PRODUCT_NAME } from '../src/packaging/builder-config.js';
import {
  curlyPossessive,
  envPrefixes,
  initialism,
  roomBrand,
  straightPossessive,
  thirdParty,
} from '../src/packaging/retired.js';

const root = join(import.meta.dirname, '..', '..');
const BLOCKED = [roomBrand(), initialism(), thirdParty()];

function tokens(text: string): string[] {
  const marked = text
    .replace(/(?<=[A-Za-z])(?=[0-9])/g, '\n')
    .replace(/(?<=[0-9])(?=[A-Za-z])/g, '\n')
    .replace(/(?<=[a-z0-9])(?=[A-Z])/g, '\n')
    .replace(/(?<=[A-Z])(?=[A-Z][a-z])/g, '\n');
  return marked.split(/[^A-Za-z0-9]+/).filter((part) => part.length > 0);
}

function maximalRuns(text: string): string[] {
  return text.split(/[^A-Za-z0-9]+/).filter((part) => part.length > 0);
}

function hasPossessive(text: string): boolean {
  const lower = text.toLowerCase();
  for (const form of [straightPossessive(), curlyPossessive()]) {
    const needle = form.toLowerCase();
    let start = 0;
    while (start <= lower.length) {
      const at = lower.indexOf(needle, start);
      if (at < 0) break;
      const before = at === 0 ? '' : lower.charAt(at - 1);
      const afterAt = at + needle.length;
      const after = afterAt >= lower.length ? '' : lower.charAt(afterAt);
      const boundary = (char: string) => char === '' || !/[A-Za-z0-9]/.test(char);
      if (boundary(before) && boundary(after)) return true;
      start = at + 1;
    }
  }
  return false;
}

function lineFails(line: string): boolean {
  for (const run of maximalRuns(line)) {
    const lower = run.toLowerCase();
    if (BLOCKED.some((token) => lower.startsWith(token))) return true;
  }
  if (tokens(line).some((part) => BLOCKED.includes(part.toLowerCase()))) return true;
  return hasPossessive(line);
}

function isChangelog(path: string): boolean {
  return path === 'CHANGELOG.md' || path.endsWith('/CHANGELOG.md');
}

type ScannedFile = { path: string; bytes: Buffer | null };

function retiredBrandHits(files: readonly ScannedFile[]): string[] {
  const hits: string[] = [];
  for (const file of files) {
    if (isChangelog(file.path)) continue;
    if (lineFails(file.path)) hits.push(file.path);
    if (!file.bytes || file.bytes.subarray(0, 8192).includes(0)) continue;
    const lines = file.bytes.toString('utf8').split(/\r?\n/);
    for (let index = 0; index < lines.length; index += 1) {
      if (lineFails(lines[index] ?? '')) hits.push(`${file.path}:${index + 1}`);
    }
  }
  return hits;
}

function textFile(path: string, text: string): ScannedFile {
  return { path, bytes: Buffer.from(text, 'utf8') };
}

function trackedFiles(dir: string): ScannedFile[] {
  const listed = execFileSync('git', ['ls-files', '-z'], { cwd: dir, encoding: 'utf8' });
  return listed.split('\0').filter((path) => path.length > 0).map((path) => ({
    path,
    bytes: readFileSync(join(dir, path)),
  }));
}

test('splits keep the product name and ordinary words legal', () => {
  assert.deepEqual(tokens('theClock'), ['the', 'Clock']);
  assert.deepEqual(tokens('XMLParser'), ['XML', 'Parser']);
  assert.deepEqual(tokens('theClockPoker'), ['the', 'Clock', 'Poker']);
  assert.equal(lineFails('theClockPoker'), false);
  assert.equal(lineFails('TheClockPoker'), false);
  assert.equal(lineFails('THECLOCKPOKER_DATA'), false);
  assert.equal(lineFails('theclockpoker-high-hand-clock'), false);
  assert.equal(lineFails('theclockpoker:bridge'), false);
  assert.equal(lineFails('clock_session'), false);
  assert.deepEqual(envPrefixes(), [`${roomBrand().toUpperCase()}_`, `${initialism().toUpperCase()}_`]);
  for (const prefix of envPrefixes()) {
    assert.equal(prefix.includes("'"), false);
    assert.equal(prefix.includes('\u2019'), false);
  }
  const words = ['places', 'spaces', 'interfaces', 'traces', 'namespaces', 'replaces', 'faces', 'races', 'graces'];
  for (const word of words) {
    assert.equal(lineFails(word), false, word);
    assert.deepEqual(retiredBrandHits([textFile('sample.txt', word)]), [], word);
  }
});

test('each blocked form is reported from a temp file outside the tree', () => {
  const word = roomBrand();
  const pascal = `${word.charAt(0).toUpperCase()}${word.slice(1)}Room`;
  const samples = [
    word,
    `${word}-room`,
    pascal,
    `${word}room`,
    `${envPrefixes()[0]}DATA_DIR`,
    `${word}2`,
    `1${word}`,
    straightPossessive(),
    curlyPossessive(),
    initialism(),
    `${envPrefixes()[1]}DATA_DIR`,
    `${initialism()}-tmp`,
    thirdParty(),
    `${thirdParty()}.example`,
    `${word.toUpperCase()}ROOM`,
    `${initialism().toUpperCase()}TMP`,
    `the${word.charAt(0).toUpperCase()}${word.slice(1)}`,
    `go${thirdParty().charAt(0).toUpperCase()}${thirdParty().slice(1)}`,
  ];
  const dir = mkdtempSync(join(tmpdir(), 'theclockpoker-token-'));
  try {
    for (const sample of samples) {
      const file = join(dir, 'sample.txt');
      writeFileSync(file, `${sample}\n`);
      assert.deepEqual(retiredBrandHits([{ path: file, bytes: readFileSync(file) }]), [`${file}:1`], sample);
    }
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('a path hit has no line number, binary bytes are skipped, and only CHANGELOG.md is excluded', () => {
  const word = roomBrand();
  assert.deepEqual(retiredBrandHits([{ path: `assets/${word}.png`, bytes: null }]), [`assets/${word}.png`]);
  const binary = Buffer.concat([Buffer.from([0]), Buffer.from(word, 'utf8')]);
  assert.deepEqual(retiredBrandHits([{ path: 'assets/icon.png', bytes: binary }]), []);
  const hits = retiredBrandHits([
    textFile('CHANGELOG.md', word),
    textFile('docs/CHANGELOG.md', word),
    textFile('CHANGELOG.md.txt', word),
    textFile('docs/changelog.md', word),
  ]);
  assert.deepEqual(hits, ['CHANGELOG.md.txt:1', 'docs/changelog.md:1']);
});

test('productName and appId stay, and package name fields are clean', () => {
  assert.equal(PRODUCT_NAME, 'theClockPoker');
  assert.equal(APP_ID, 'com.theclockpoker.highhandclock');
  const expected = 'theclockpoker-high-hand-clock';
  for (const path of ['package.json', 'package-lock.json']) {
    const parsed = JSON.parse(readFileSync(join(root, path), 'utf8')) as { name?: string };
    assert.equal(parsed.name, expected, path);
    assert.equal(lineFails(parsed.name ?? ''), false);
  }
});

test('tracked paths and text do not contain a blocked token', () => {
  const files = trackedFiles(root);
  assert.equal(files.some((file) => file.path === 'package-lock.json'), true);
  assert.equal(files.some((file) => file.path === 'package.json'), true);
  const hits = retiredBrandHits(files);
  if (hits.length > 0) {
    for (const hit of hits) console.error(hit);
  }
  assert.deepEqual(hits, []);
});
