#!/usr/bin/env node
import { createHash } from 'node:crypto';
import { readdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { basename, join } from 'node:path';
import { checksumFile, checksumLine } from '../dist/src/packaging/checksums.js';

const expectedByTarget = {
  all: { dmg: 2, exe: 1, kinds: ['arm64.dmg', 'x64.dmg', 'x64.exe'] },
  mac: { dmg: 2, exe: 0, kinds: ['arm64.dmg', 'x64.dmg'] },
  win: { dmg: 0, exe: 1, kinds: ['x64.exe'] },
};

const fixedNames = {
  'arm64.dmg': 'theClockPoker-mac-arm64.dmg',
  'x64.dmg': 'theClockPoker-mac-x64.dmg',
  'x64.exe': 'theClockPoker-windows-x64.exe',
};

const root = process.argv[2] ?? 'artifacts';
const target = process.argv[3] ?? 'all';
const expected = expectedByTarget[target];
if (!expected) {
  console.error(`unknown targets value ${target}`);
  process.exit(1);
}

const found = [];
for (const file of walk(root)) {
  if (!file.endsWith('.dmg') && !file.endsWith('.exe')) continue;
  found.push(file);
}
const names = found.map((file) => basename(file));
const kinds = names.map(kindOf);
if (kinds.some((kind) => kind === null) || new Set(kinds).size !== kinds.length) {
  console.error(`unexpected artifact names: ${names.join(', ')}`);
  process.exit(1);
}
const dmgs = names.filter((name) => name.endsWith('.dmg'));
const exes = names.filter((name) => name.endsWith('.exe'));
if (dmgs.length !== expected.dmg || exes.length !== expected.exe || !sameKinds(kinds, expected.kinds)) {
  console.error(`expected ${expected.dmg} dmg files and ${expected.exe} exe, found ${dmgs.length} dmg and ${exes.length} exe`);
  process.exit(1);
}

const lines = [];
for (const file of found) {
  const name = basename(file);
  const digest = createHash('sha256').update(readFileSync(file)).digest('hex');
  lines.push(checksumLine(name, digest));
  lines.push(checksumLine(fixedNames[kindOf(name)], digest));
}
lines.sort();
const text = checksumFile(lines);
writeFileSync('SHA256SUMS', text);
process.stdout.write(text);

function kindOf(name) {
  const match = /^theClockPoker-.+-(arm64\.dmg|x64\.dmg|x64\.exe)$/.exec(name);
  return match ? match[1] : null;
}

function sameKinds(actual, wanted) {
  const left = [...actual].sort();
  const right = [...wanted].sort();
  return left.length === right.length && left.every((kind, index) => kind === right[index]);
}

function walk(dir, acc = []) {
  for (const name of readdirSync(dir)) {
    const file = join(dir, name);
    if (statSync(file).isDirectory()) walk(file, acc);
    else acc.push(file);
  }
  return acc;
}
