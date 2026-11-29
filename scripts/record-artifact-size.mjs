#!/usr/bin/env node
import { readdirSync, statSync, appendFileSync } from 'node:fs';
import { join } from 'node:path';
import { sizeSummary } from '../dist/src/packaging/artifacts.js';

const root = process.argv[2] ?? 'out';
const files = [];
for (const name of walk(root)) {
  if (!name.endsWith('.dmg') && !name.endsWith('.exe')) continue;
  files.push({ name: name.slice(root.length + 1), bytes: statSync(name).size });
}
files.sort((a, b) => a.name.localeCompare(b.name));
const summary = sizeSummary(files);
process.stdout.write(summary);
if (process.env.GITHUB_STEP_SUMMARY) appendFileSync(process.env.GITHUB_STEP_SUMMARY, summary);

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
