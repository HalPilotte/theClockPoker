#!/usr/bin/env node
import { spawnSync } from 'node:child_process';
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { CLOUDFLARED_TEAM_ID, packedFileDigestFailure } from '../dist/src/packaging/cloudflared-pack.js';
import { ENTITLEMENTS_CODESIGN_ARGS, entitlementsMismatch } from '../dist/src/packaging/mac-verify.js';
import { selectUnpackedAddons } from '../dist/src/packaging/native-addons.js';

const app = process.argv[2];
const arch = process.argv[3];
if (!app || (arch !== 'darwin-x64' && arch !== 'darwin-arm64')) {
  console.error('usage: verify-macos-details.mjs <theClockPoker.app> <darwin-x64|darwin-arm64>');
  process.exit(1);
}
if (app.endsWith('.dmg')) {
  console.error('Refusing to validate a dmg. Pass theClockPoker.app');
  process.exit(1);
}

const plist = readFileSync(new URL('../packaging/macos/entitlements.mac.plist', import.meta.url), 'utf8');
const entitlementArgs = ['-d', '--entitlements', '-', '--xml', app];
if (entitlementArgs.slice(0, -1).join(' ') !== ENTITLEMENTS_CODESIGN_ARGS.join(' ')) {
  console.error('codesign entitlements args must include --xml');
  process.exit(1);
}
const entitlements = codesignText(entitlementArgs);
const mismatch = entitlementsMismatch(entitlements, plist);
if (mismatch) {
  console.error(mismatch);
  process.exit(1);
}

const appInfo = codesignText(['-dv', '--verbose=4', app]);
const appTeam = teamId(appInfo);
if (!hasRuntime(appInfo) || !appTeam || appTeam === CLOUDFLARED_TEAM_ID) {
  console.error('theClockPoker.app is missing the Hardened Runtime or its Team ID matches Cloudflare');
  process.exit(1);
}

const cloudflared = join(app, 'Contents', 'Resources', 'cloudflared');
if (codesignStatus(['--verify', '--strict', cloudflared]) !== 0) {
  console.error('cloudflared codesign --verify --strict failed. Not re-signing it.');
  process.exit(1);
}
const cloudInfo = codesignText(['-dv', '--verbose=4', cloudflared]);
if (!hasRuntime(cloudInfo) || teamId(cloudInfo) !== CLOUDFLARED_TEAM_ID) {
  console.error('cloudflared lost Cloudflare signature 68WVV388M8. Not re-signing it.');
  process.exit(1);
}
const digestFailure = packedFileDigestFailure(cloudflared, arch);
if (digestFailure) {
  console.error(`${digestFailure}. A re-signed cloudflared fails this job.`);
  process.exit(1);
}

const unpacked = join(app, 'Contents', 'Resources', 'app.asar.unpacked');
const addons = selectUnpackedAddons(walkFiles(unpacked), arch);
if (!addons.sqlite || !addons.koffi) {
  console.error('unpacked better-sqlite3 or koffi prebuild was not found');
  process.exit(1);
}
for (const file of [addons.sqlite, addons.koffi]) {
  if (teamId(codesignText(['-dv', '--verbose=4', file])) !== appTeam) {
    console.error(`${file} is not signed with the app Team ID`);
    process.exit(1);
  }
}
console.log(`verified ${arch}`);

function codesignText(args) {
  const result = spawnSync('/usr/bin/codesign', args, { encoding: 'utf8' });
  return `${result.stdout ?? ''}\n${result.stderr ?? ''}`;
}

function codesignStatus(args) {
  const result = spawnSync('/usr/bin/codesign', args, { encoding: 'utf8' });
  return typeof result.status === 'number' ? result.status : 1;
}

function teamId(text) {
  return text.match(/TeamIdentifier=([A-Z0-9]+)/)?.[1];
}

function hasRuntime(text) {
  const flags = text.match(/flags=0x[0-9a-fA-F]+\(([^)]*)\)/);
  if (!flags?.[1]) return false;
  return flags[1].split(',').map((part) => part.trim()).includes('runtime');
}

function walkFiles(root, acc = []) {
  let entries = [];
  try {
    entries = readdirSync(root);
  } catch {
    return acc;
  }
  for (const name of entries) {
    const file = join(root, name);
    let info;
    try {
      info = statSync(file);
    } catch {
      continue;
    }
    if (info.isDirectory()) walkFiles(file, acc);
    else acc.push(file);
  }
  return acc;
}
