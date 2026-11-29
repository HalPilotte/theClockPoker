import { chmodSync, writeFileSync } from 'node:fs';
import { retiredEnvNames } from './retired.js';

export { firstRunSmokeProblems } from './first-run-smoke.js';
export { assertShippedHalValues, shippedHalValueFailure } from './shipped-values.js';

export const RELEASE_SECRET_NAMES = [
  'CSC_LINK',
  'CSC_KEY_PASSWORD',
  'APPLE_API_KEY_P8_B64',
  'APPLE_API_KEY_ID',
  'APPLE_API_ISSUER',
] as const;

export type ReleaseSecretName = (typeof RELEASE_SECRET_NAMES)[number];

export function missingReleaseSecrets(env: NodeJS.ProcessEnv): ReleaseSecretName[] {
  return RELEASE_SECRET_NAMES.filter((name) => {
    const value = env[name];
    return typeof value !== 'string' || value.trim() === '';
  });
}

/** electron-builder 26.18.1 prepends this and throws if the name already has it. */
export const DEVELOPER_ID_PREFIX = 'Developer ID Application: ';

const CERTIFICATE_PREFIXES = [
  'Developer ID Application:',
  'Developer ID Installer:',
  'Apple Development:',
  'Apple Distribution:',
  'Mac Developer:',
  '3rd Party Mac Developer Application:',
  '3rd Party Mac Developer Installer:',
];

/** Bare CSC_NAME / mac.identity: `<Team Name> (<TEAMID>)`, TEAMID is 10 [A-Z0-9]. */
export function isDeveloperIdIdentity(identity: string | undefined): identity is string {
  if (typeof identity !== 'string') return false;
  const trimmed = identity.trim();
  if (trimmed.length === 0 || trimmed === '-' || trimmed === 'null') return false;
  if (CERTIFICATE_PREFIXES.some((prefix) => trimmed.includes(prefix))) return false;
  const match = /^(.+) \(([A-Z0-9]{10})\)$/.exec(trimmed);
  if (!match?.[1]) return false;
  return match[1].trim().length > 0;
}

export const PACK_ENV_NAMES = [
  'CSC_LINK',
  'CSC_KEY_PASSWORD',
  'APPLE_API_KEY',
  'APPLE_API_KEY_ID',
  'APPLE_API_ISSUER',
  'CSC_NAME',
] as const;

export const PACK_STEP_ENV_KEYS = [
  'THECLOCKPOKER_RELEASE',
  'BUILD_TARGET',
  'BUILD_ARCH',
  ...PACK_ENV_NAMES,
] as const;

export function retiredPrefixFailure(env: NodeJS.ProcessEnv): string | null {
  const hits = retiredEnvNames(env);
  if (hits.length === 0) return null;
  return `Refusing to start electron-builder. Retired environment variable: ${hits.join(', ')}`;
}

export function releaseGuardFailure(env: NodeJS.ProcessEnv, options?: { requireIdentity?: boolean }): string | null {
  const retired = retiredPrefixFailure(env);
  if (retired) return retired;
  const missing = missingReleaseSecrets(env);
  if (missing.length > 0) {
    return `Refusing to start electron-builder. Missing or empty: ${missing.join(', ')}`;
  }
  if (options?.requireIdentity && !isDeveloperIdIdentity(env.CSC_NAME)) {
    return 'Refusing to start electron-builder. CSC_NAME must be the bare identity <Team Name> (<TEAMID>).';
  }
  return null;
}

export function packGuardFailure(env: NodeJS.ProcessEnv, keyMode: number | null): string | null {
  const retired = retiredPrefixFailure(env);
  if (retired) return retired;
  const missing = PACK_ENV_NAMES.filter((name) => {
    const value = env[name];
    return typeof value !== 'string' || value.trim() === '';
  });
  if (missing.length > 0) {
    return `Refusing to start electron-builder. Missing or empty: ${missing.join(', ')}`;
  }
  if (!isDeveloperIdIdentity(env.CSC_NAME)) {
    return 'Refusing to start electron-builder. CSC_NAME must be the bare identity <Team Name> (<TEAMID>).';
  }
  const key = env.APPLE_API_KEY?.trim() ?? '';
  if (key.includes('-----BEGIN') || key.includes('\n')) {
    return 'Refusing to start electron-builder. APPLE_API_KEY must be a file path, not the key body.';
  }
  if (keyMode === null) return 'Refusing to start electron-builder. APPLE_API_KEY is not a file.';
  if ((keyMode & 0o777) !== 0o600) return 'Refusing to start electron-builder. APPLE_API_KEY must be mode 0600.';
  return null;
}

export function assertPackReady(env: NodeJS.ProcessEnv, keyMode: number | null): void {
  const failure = packGuardFailure(env, keyMode);
  if (failure) {
    console.error(failure);
    process.exit(1);
  }
}

export function assertReleaseSecrets(env: NodeJS.ProcessEnv, options?: { requireIdentity?: boolean }): void {
  const failure = releaseGuardFailure(env, options);
  if (failure) {
    console.error(failure);
    process.exit(1);
  }
}

const WINDOWS_SECRET_NAMES = [
  'CSC_LINK',
  'CSC_KEY_PASSWORD',
  'WIN_CSC_LINK',
  'WIN_CSC_KEY_PASSWORD',
  ...RELEASE_SECRET_NAMES,
] as const;

export function windowsSigningSecrets(env: NodeJS.ProcessEnv): string[] {
  return WINDOWS_SECRET_NAMES.filter((name, index) => {
    if (WINDOWS_SECRET_NAMES.indexOf(name) !== index) return false;
    const value = env[name];
    return typeof value === 'string' && value.trim() !== '';
  });
}

export function writeOwnerOnly(file: string, bytes: Buffer): void {
  writeFileSync(file, bytes, { mode: 0o600 });
  chmodSync(file, 0o600);
}

export function parseDeveloperIdSubject(subject: string): string | null {
  for (const raw of subject.split(/\r?\n/)) {
    const line = raw.trim().replace(/^subject=\s*/, '');
    const labeled = line.match(/CN\s*=\s*(.*?)(?:,\s*[A-Za-z][A-Za-z0-9]*\s*=|$)/);
    const cn = labeled?.[1]?.trim() || (line.startsWith('Developer ID Application:') ? line : '');
    if (!cn) continue;
    if (!cn.startsWith(DEVELOPER_ID_PREFIX)) return null;
    const bare = cn.slice(DEVELOPER_ID_PREFIX.length).trim();
    return isDeveloperIdIdentity(bare) ? bare : null;
  }
  return null;
}
