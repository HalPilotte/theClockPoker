#!/usr/bin/env node
/**
 * Download cloudflared 2026.11.2, check the asset digest, extract when the
 * asset is a gzip, and check the binary digest. Both columns are gates.
 * The binary is written only to the path this script is given. It is not
 * committed.
 *
 *   node scripts/fetch-cloudflared.mjs --all --out-dir build/cloudflared
 *   node scripts/fetch-cloudflared.mjs --arch darwin-arm64 --out /tmp/cloudflared
 */
import { createHash } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { CLOUDFLARED_PINS, CLOUDFLARED_RELEASE_BASE, CLOUDFLARED_VERSION } from '../dist/src/desktop/cloudflared-pin.js';

const args = process.argv.slice(2);

function flag(name) {
  const index = args.indexOf(name);
  return index === -1 ? undefined : args[index + 1];
}

const wanted = flag('--arch');
const outDir = flag('--out-dir');
const outFile = flag('--out');
const arches = wanted ? [wanted] : args.includes('--all') ? Object.keys(CLOUDFLARED_PINS) : [];
if (arches.length === 0) {
  console.error('Pass --all or --arch darwin-x64|darwin-arm64|win32-x64');
  process.exit(1);
}

function sha256(bytes) {
  return createHash('sha256').update(bytes).digest('hex');
}

for (const arch of arches) {
  const pin = CLOUDFLARED_PINS[arch];
  if (!pin) {
    console.error(`No pin for ${arch}`);
    process.exit(1);
  }
  const url = `${CLOUDFLARED_RELEASE_BASE}/${pin.asset}`;
  const response = await fetch(url);
  if (!response.ok) {
    console.error(`Download failed ${response.status} ${url}`);
    process.exit(1);
  }
  const asset = Buffer.from(await response.arrayBuffer());
  const assetHash = sha256(asset);
  if (assetHash !== pin.assetSha256) {
    console.error(`${arch} asset digest mismatch`);
    console.error(` expected ${pin.assetSha256}`);
    console.error(` actual   ${assetHash}`);
    process.exit(1);
  }
  let binary = asset;
  if (pin.asset.endsWith('.tgz')) {
    const dir = mkdtempSync(join(tmpdir(), 'cfld-'));
    const archive = join(dir, pin.asset);
    writeFileSync(archive, asset);
    execFileSync('tar', ['-xzf', archive, '-C', dir], { stdio: 'inherit' });
    binary = readFileSync(join(dir, 'cloudflared'));
    rmSync(dir, { recursive: true, force: true });
  }
  const binaryHash = sha256(binary);
  if (binaryHash !== pin.binarySha256) {
    console.error(`${arch} binary digest mismatch`);
    console.error(` expected ${pin.binarySha256}`);
    console.error(` actual   ${binaryHash}`);
    process.exit(1);
  }
  if (pin.asset.endsWith('.tgz') && pin.assetSha256 === pin.binarySha256) {
    console.error(`${arch} asset digest must not be copied from the binary digest`);
    process.exit(1);
  }
  const destination = outFile && arches.length === 1
    ? outFile
    : join(outDir ?? 'build/cloudflared', arch === 'win32-x64' ? 'cloudflared.exe' : `cloudflared-${arch}`);
  mkdirSync(dirname(destination), { recursive: true });
  writeFileSync(destination, binary, { mode: 0o755 });
  console.log(`${CLOUDFLARED_VERSION} ${arch} asset and binary digests match`);
  console.log(` wrote ${destination}`);
}
