#!/usr/bin/env node
import { spawnSync } from 'node:child_process';
import { statSync } from 'node:fs';
import { assertPackReady } from '../dist/src/packaging/release-preflight.js';

let keyMode = null;
const keyPath = process.env.APPLE_API_KEY;
if (typeof keyPath === 'string' && keyPath.trim() !== '') {
  try {
    keyMode = statSync(keyPath).mode;
  } catch {
    keyMode = null;
  }
}
assertPackReady(process.env, keyMode);
const args = process.argv.slice(2);
if (args[0] === '--') args.shift();
const result = spawnSync(process.execPath, ['scripts/electron-builder-run.mjs', '--', ...args], {
  stdio: 'inherit',
  env: process.env,
  shell: false,
});
if (result.status !== 0) process.exit(result.status ?? 1);
