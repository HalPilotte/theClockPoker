import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { join } from 'node:path';
import test from 'node:test';
import { RELEASE_SECRET_NAMES } from '../src/packaging/release-preflight.js';
import { forbiddenSecretReferences } from '../src/packaging/secret-scan.js';

const root = join(import.meta.dirname, '..', '..');
const forbiddenReference = ['secrets', 'APPLE_API_KEY'].join('.');

test('the secret scan exits 0 when release secrets are unset', () => {
  const env: NodeJS.ProcessEnv = { ...process.env };
  for (const name of [...RELEASE_SECRET_NAMES, 'RELEASES_REPO_TOKEN']) delete env[name];
  const ran = spawnSync(process.execPath, ['scripts/scan-release-secrets.mjs'], {
    cwd: root,
    env,
    encoding: 'utf8',
  });
  assert.equal(ran.status, 0, `${ran.stdout}\n${ran.stderr}`);
});

test('a workflow forbidden reference fails and a secret in a scanner-named file is still caught', async () => {
  const scanned = (await import('../src/packaging/secret-scan.js')) as {
    releaseFileScanHits?: (file: string, text: string, secrets: ReadonlyArray<{ name: string; value: string }>) => string[];
  };
  const releaseFileScanHits = scanned.releaseFileScanHits;
  assert.equal(typeof releaseFileScanHits, 'function');
  const hits = releaseFileScanHits!;
  assert.deepEqual(hits('.github/workflows/release.yml', `${forbiddenReference}\n`, []), [forbiddenReference]);
  assert.deepEqual(hits('src/packaging/secret-scan.ts', `${forbiddenReference}\n`, []), []);
  assert.deepEqual(hits('docs/adr/0003-public-distribution.md', `${forbiddenReference}\n`, []), []);
  assert.deepEqual(forbiddenSecretReferences(['secrets', 'APPLE_API_KEY_P8_B64'].join('.')), []);
  assert.deepEqual(forbiddenSecretReferences('APPLE_API_KEY_ID\nAPPLE_API_ISSUER\n'), []);
  const value = 'fixture-secret-value';
  assert.deepEqual(hits('scripts/scan-release-secrets.mjs', `token=${value}\n`, [{ name: 'CSC_LINK', value }]), ['CSC_LINK']);
  assert.deepEqual(hits('src/packaging/secret-scan.ts', `token=${value}\n`, [{ name: 'CSC_LINK', value }]), ['CSC_LINK']);
});
