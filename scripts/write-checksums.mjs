#!/usr/bin/env node
import { createHash } from 'node:crypto';
import { readdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { basename, join } from 'node:path';
import { checksumFile, checksumLine } from '../dist/src/packaging/checksums.js';

const root = process.argv[2] ?? 'artifacts';
const found = [];
for (const file of walk(root)) {
  if (!file.endsWith('.dmg') && !file.endsWith('.exe')) continue;
  found.push(file);
}
const names = found.map((file) => basename(file));
const dmgs = names.filter((name) => name.endsWith('.dmg'));
const exes = names.filter((name) => name.endsWith('.exe'));
if (dmgs.length !== 2 || exes.length !== 1) {
  console.error(`expected 2 dmg files and 1 exe, found ${dmgs.length} dmg and ${exes.length} exe`);
  process.exit(1);
}
const lines = found
  .map((file) => checksumLine(basename(file), createHash('sha256').update(readFileSync(file)).digest('hex')))
  .sort();
writeFileSync('SHA256SUMS', checksumFile(lines));
process.stdout.write(checksumFile(lines));

function walk(dir, acc = []) {
  for (const name of readdirSync(dir)) {
    const file = join(dir, name);
    if (statSync(file).isDirectory()) walk(file, acc);
    else acc.push(file);
  }
  return acc;
}
