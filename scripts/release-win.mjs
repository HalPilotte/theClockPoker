#!/usr/bin/env node
import { spawnSync } from 'node:child_process';

const args = process.argv.slice(2);
const result = spawnSync(process.execPath, ['scripts/electron-builder-run.mjs', ...args], {
  stdio: 'inherit',
  env: process.env,
  shell: false,
});
if (result.status !== 0) process.exit(result.status ?? 1);
