#!/usr/bin/env node
import { spawnSync } from 'node:child_process';
import { assertIconGate, defaultElectronIconLogFailure } from '../dist/src/packaging/icon-gate.js';
import { assertShippedHalValues } from '../dist/src/packaging/release-preflight.js';

const args = process.argv.slice(2);
const dirPack = args.includes('--dir-pack');
const builderArgs = args.filter((arg) => arg !== '--dir-pack');
if (builderArgs[0] === '--') builderArgs.shift();

assertShippedHalValues(process.cwd());
assertIconGate(process.cwd(), process.env, dirPack ? 'test' : 'release');

const result = spawnSync(process.execPath, ['node_modules/electron-builder/cli.js', ...builderArgs], {
  env: process.env,
  encoding: 'utf8',
  shell: false,
  maxBuffer: 64 * 1024 * 1024,
});
const stdout = result.stdout ?? '';
const stderr = result.stderr ?? '';
if (stdout) process.stdout.write(stdout);
if (stderr) process.stderr.write(stderr);
if (result.error) {
  console.error(result.error.message);
  process.exit(1);
}
const iconLog = defaultElectronIconLogFailure(`${stdout}${stderr}`);
if (iconLog) {
  console.error(iconLog);
  process.exit(1);
}
if (result.status !== 0) process.exit(result.status ?? 1);
