import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';

/** cloudflared 2026.11.2. Asset and binary columns are both gates. They are not interchangeable. */
export const CLOUDFLARED_VERSION = '2026.11.2';
export const CLOUDFLARED_TEAM_ID = '68WVV388M8';

/**
 * Quoted from `cloudflared tunnel run --help` on the official linux binary
 * `cloudflared version 2026.11.2 (built 2026-11-23-13:03 UTC)`.
 * The default value `localhost:0` is what selects the known metrics ports,
 * including `0.0.0.0:20241` through `0.0.0.0:20245` when the binary's runtime
 * is `virtual`. An explicit `--metrics 127.0.0.1:0` is not that default, so
 * the listener binds only that address.
 */
export const CLOUDFLARED_METRICS_HELP =
  '--metrics value          Listen address for metrics reporting. If no address is passed cloudflared will try to bind to [localhost:20241 localhost:20242 localhost:20243 localhost:20244 localhost:20245]. If all are unavailable, a random port will be used. Note that when running cloudflared from an virtual environment the default address binds to all interfaces, hence, it is important to isolate the host and virtualized host network stacks from each other (default: "localhost:0") [$TUNNEL_METRICS]';

/** Placed before `run`. Not the default `localhost:0`, which selects ports 20241–20245. */
export const CLOUDFLARED_METRICS_ARGV = ['--metrics', '127.0.0.1:0'] as const;

export type CloudflaredArch = 'darwin-x64' | 'darwin-arm64' | 'win32-x64';

export type CloudflaredPin = {
  asset: string;
  assetSha256: string;
  binarySha256: string;
};

export const CLOUDFLARED_PINS: Record<CloudflaredArch, CloudflaredPin> = {
  'darwin-x64': {
    asset: 'cloudflared-darwin-amd64.tgz',
    assetSha256: '6153d9ec629174882a3adbff2f7dc5a24b4f3bdd7ccc38eaa84fba26eb890311',
    binarySha256: '870dc2094f98befdd993c455234562be4eee51f8fca6e2e356df4579fa7e6766',
  },
  'darwin-arm64': {
    asset: 'cloudflared-darwin-arm64.tgz',
    assetSha256: 'f6d58eeec91ad1ec5fd1f7e4a587303772929b2625be5d24068033851c36ff55',
    binarySha256: '8654fbdc9057f3e13e95f7892f417f8643113bee1b91ee2388fd0acb05210d55',
  },
  'win32-x64': {
    asset: 'cloudflared-windows-amd64.exe',
    assetSha256: '555b46c85582461d189cac30d14ad05480d612613801be9f110b8ce08c5b2113',
    binarySha256: '555b46c85582461d189cac30d14ad05480d612613801be9f110b8ce08c5b2113',
  },
};

export function cloudflaredArch(platform: NodeJS.Platform, arch: string): CloudflaredArch | null {
  if (platform === 'darwin' && arch === 'x64') return 'darwin-x64';
  if (platform === 'darwin' && arch === 'arm64') return 'darwin-arm64';
  if (platform === 'win32' && arch === 'x64') return 'win32-x64';
  return null;
}

export function pinnedBinaryDigest(platform: NodeJS.Platform, arch: string): string | null {
  const name = cloudflaredArch(platform, arch);
  if (!name) return null;
  return CLOUDFLARED_PINS[name].binarySha256;
}

export function sha256File(file: string): string {
  return createHash('sha256').update(readFileSync(file)).digest('hex');
}

export function sha256Bytes(bytes: Buffer): string {
  return createHash('sha256').update(bytes).digest('hex');
}

/** Both columns must match. The extracted Mach-O digest must not be used as the gzip asset digest. */
export function releaseDigestsMatch(arch: CloudflaredArch, assetSha256: string, binarySha256: string): boolean {
  const pin = CLOUDFLARED_PINS[arch];
  return pin.assetSha256 === assetSha256 && pin.binarySha256 === binarySha256;
}

export function binaryDigestMatches(file: string, expected: string): boolean {
  try {
    return sha256File(file) === expected;
  } catch {
    return false;
  }
}

export const CLOUDFLARED_RELEASE_BASE = `https://github.com/cloudflare/cloudflared/releases/download/${CLOUDFLARED_VERSION}`;
