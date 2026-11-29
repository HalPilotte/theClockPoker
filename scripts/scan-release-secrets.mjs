#!/usr/bin/env node
import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { forbiddenCommittedPaths, releaseFileScanHits } from '../dist/src/packaging/secret-scan.js';
import { RELEASE_SECRET_NAMES } from '../dist/src/packaging/release-preflight.js';

const listed = execFileSync('git', ['ls-files', '-z'], { encoding: 'utf8' }).split('\0').filter(Boolean);
const forbiddenPaths = forbiddenCommittedPaths(listed);
if (forbiddenPaths.length > 0) {
  console.error(`Refusing committed signing material: ${forbiddenPaths.join(', ')}`);
  process.exit(1);
}

const secrets = RELEASE_SECRET_NAMES.map((name) => ({ name, value: process.env[name] ?? '' }));
const failures = [];
for (const file of listed) {
  let text = '';
  try {
    text = readFileSync(file, 'utf8');
  } catch {
    continue;
  }
  const hits = releaseFileScanHits(file, text, secrets);
  if (hits.length > 0) failures.push(`${file}: ${hits.join(', ')}`);
}
if (failures.length > 0) {
  console.error('Secret scan failed. Names of the hits follow. Values are not printed.');
  for (const line of failures) console.error(line);
  process.exit(1);
}
console.log('secret scan passed');
