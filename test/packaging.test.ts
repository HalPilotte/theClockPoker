import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, readdirSync, rmSync, statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { FuseV1Options } from '@electron/fuses';
import { CLOUDFLARED_PINS } from '../src/desktop/cloudflared-pin.js';
import { sizeSummary } from '../src/packaging/artifacts.js';
import {
  AFTER_PACK,
  APP_ID,
  ENTITLEMENTS_PLIST,
  PRODUCT_NAME,
  SIGN_IGNORE,
  createBuilderConfig,
  signIgnoreMatches,
} from '../src/packaging/builder-config.js';
import { checksumLine, sha256Hex } from '../src/packaging/checksums.js';
import { packedDigestFailure } from '../src/packaging/cloudflared-pack.js';
import { fuseFlipConfig } from '../src/packaging/fuses.js';
import { ENTITLEMENTS_CODESIGN_ARGS, entitlementsMismatch } from '../src/packaging/mac-verify.js';
import { selectUnpackedAddons } from '../src/packaging/native-addons.js';
import { loopbackListeners, parseProcNet, wildcardListeners } from '../src/packaging/listeners.js';
import {
  PACK_ENV_NAMES,
  PACK_STEP_ENV_KEYS,
  isDeveloperIdIdentity,
  missingReleaseSecrets,
  packGuardFailure,
  parseDeveloperIdSubject,
  releaseGuardFailure,
  retiredPrefixFailure,
  writeOwnerOnly,
} from '../src/packaging/release-preflight.js';
import { envPrefixes } from '../src/packaging/retired.js';
import {
  forbiddenCommittedPaths,
  forbiddenSecretReferences,
  pullRequestAttachesRelease,
  secretValueHits,
} from '../src/packaging/secret-scan.js';

const root = join(import.meta.dirname, '..', '..');
const filled = {
  CSC_LINK: 'c2lnbmluZy1saW5r',
  CSC_KEY_PASSWORD: 'key-password-value',
  APPLE_API_KEY_P8_B64: 'cDgtYnl0ZXMtdmFsdWU',
  APPLE_API_KEY_ID: 'KEYID12345',
  APPLE_API_ISSUER: 'issuer-id-value',
};

test('electron-builder config is the v26 release matrix', () => {
  const pkg = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8')) as {
    devDependencies: Record<string, string>;
    build?: unknown;
  };
  assert.equal(pkg.devDependencies['electron-builder'], '26.18.1');
  assert.equal(pkg.devDependencies['@electron/fuses'], '1.8.0');
  assert.equal(pkg.devDependencies['@electron/notarize'], '2.5.0');
  assert.equal(Object.hasOwn(pkg, 'build'), false);

  const config = createBuilderConfig({});
  assert.equal(APP_ID, 'com.theclockpoker.highhandclock');
  assert.equal(PRODUCT_NAME, 'theClockPoker');
  assert.equal(config.appId, APP_ID);
  assert.equal(config.productName, PRODUCT_NAME);
  assert.equal(config.asar, true);
  assert.deepEqual(config.asarUnpack, ['**/node_modules/better-sqlite3/**', '**/node_modules/koffi/**']);
  assert.equal(config.afterPack, AFTER_PACK);
  assert.equal(config.npmRebuild, false);
  assert.equal(config.mac.hardenedRuntime, true);
  assert.equal(config.mac.gatekeeperAssess, false);
  assert.equal(config.mac.notarize, false);
  assert.equal(Object.hasOwn(config.mac, 'identity'), false);
  assert.equal(config.mac.entitlements, ENTITLEMENTS_PLIST);
  assert.equal(config.mac.entitlementsInherit, ENTITLEMENTS_PLIST);
  assert.deepEqual(config.mac.signIgnore, [...SIGN_IGNORE]);
  assert.deepEqual(config.mac.target.map((target) => target.target), ['dmg', 'dmg']);
  assert.deepEqual(config.mac.target.map((target) => target.arch), [['x64'], ['arm64']]);
  assert.equal(JSON.stringify(config).includes('universal'), false);
  assert.equal(config.win.signAndEditExecutable, false);
  assert.deepEqual(config.win.target, [{ target: 'nsis', arch: ['x64'] }]);
  assert.equal(config.nsis.perMachine, false);
  assert.deepEqual(config.extraResources, []);
  assert.deepEqual(createBuilderConfig({ BUILD_ARCH: 'arm64' }).mac.target, [{ target: 'dmg', arch: ['arm64'] }]);
  assert.deepEqual(createBuilderConfig({ BUILD_ARCH: 'x64' }).mac.target, [{ target: 'dmg', arch: ['x64'] }]);
  assert.deepEqual(createBuilderConfig({ BUILD_TARGET: 'darwin' }).extraResources, [
    { from: 'build/cloudflared/cloudflared', to: 'cloudflared' },
  ]);
  assert.deepEqual(createBuilderConfig({ BUILD_TARGET: 'win32' }).extraResources, [
    { from: 'build/cloudflared/cloudflared.exe', to: 'cloudflared.exe' },
  ]);
  assert.equal(signIgnoreMatches('theClockPoker.app/Contents/Resources/cloudflared'), true);
  assert.equal(signIgnoreMatches('/Contents/Resources/cloudflared'), true);
  assert.equal(signIgnoreMatches('Contents/Resources/cloudflared'), false);
  assert.equal(signIgnoreMatches('Resources/Cloudflared'), false);
  assert.equal(signIgnoreMatches('theClockPoker.app/Contents/MacOS/theClockPoker'), false);
  assert.equal(signIgnoreMatches('theClockPoker.app/Contents/Resources/cloudflared.exe'), false);

  const identity = 'Example Person (TEAMID1234)';
  const release = createBuilderConfig({ ...filled, THECLOCKPOKER_RELEASE: '1', CSC_NAME: identity, BUILD_TARGET: 'darwin' });
  assert.equal(release.mac.identity, identity);
  assert.equal(release.mac.notarize, true);
  assert.equal(release.forceCodeSigning, true);
  for (const bad of [
    undefined,
    '',
    '-',
    'null',
    'Developer ID Application: Example (TEAMID1234)',
    'Apple Development: Example (TEAMID1234)',
    'Developer ID Installer: Example (TEAMID1234)',
  ]) {
    assert.throws(() => createBuilderConfig({ ...filled, THECLOCKPOKER_RELEASE: '1', CSC_NAME: bad }), String(bad));
  }
});

test('entitlements are the one-key allow-jit plist and fuses match the ADR table', () => {
  const plist = readFileSync(join(root, ENTITLEMENTS_PLIST), 'utf8');
  assert.deepEqual([...plist.matchAll(/<key>([^<]+)<\/key>/g)].map((match) => match[1]), [
    'com.apple.security.cs.allow-jit',
  ]);
  for (const forbidden of ['disable-library-validation', 'allow-unsigned-executable-memory', 'allow-dyld-environment-variables', 'app-sandbox']) {
    assert.equal(plist.includes(forbidden), false, forbidden);
  }
  const fuses = fuseFlipConfig();
  assert.equal(fuses.resetAdHocDarwinSignature, false);
  assert.equal(fuses[FuseV1Options.RunAsNode], false);
  assert.equal(fuses[FuseV1Options.EnableNodeCliInspectArguments], false);
  assert.equal(fuses[FuseV1Options.EnableNodeOptionsEnvironmentVariable], false);
  assert.equal(fuses[FuseV1Options.OnlyLoadAppFromAsar], true);
  assert.equal(fuses[FuseV1Options.EnableEmbeddedAsarIntegrityValidation], true);
  assert.equal(fuses[FuseV1Options.EnableCookieEncryption], true);
  assert.equal(fuses[FuseV1Options.GrantFileProtocolExtraPrivileges], false);
  const hook = readFileSync(join(root, AFTER_PACK), 'utf8');
  assert.match(hook, /flipPackagedApp/);
  assert.doesNotMatch(hook, /resetAdHocDarwinSignature:\s*true/);
  assert.deepEqual(ENTITLEMENTS_CODESIGN_ARGS, ['-d', '--entitlements', '-', '--xml']);
  const details = readFileSync(join(root, 'scripts/verify-macos-details.mjs'), 'utf8');
  assert.match(details, /ENTITLEMENTS_CODESIGN_ARGS/);
  assert.match(details, /--xml/);
  const xml = '<plist><dict><key>com.apple.security.cs.allow-jit</key><true/></dict></plist>';
  assert.equal(entitlementsMismatch(xml, plist), null);
  assert.match(entitlementsMismatch('binary-blob-without-keys', plist) ?? '', /one-key plist/);
  const unpacked = [
    'App.app/Contents/Resources/app.asar.unpacked/node_modules/better-sqlite3/build/Release/better_sqlite3.node',
    'App.app/Contents/Resources/app.asar.unpacked/node_modules/better-sqlite3/prebuilds/linux-x64.node',
    'App.app/Contents/Resources/app.asar.unpacked/node_modules/better-sqlite3/prebuilds/darwin-arm64.node',
    'App.app/Contents/Resources/app.asar.unpacked/node_modules/koffi/prebuilds/darwin-arm64.node',
    'App.app/Contents/Resources/app.asar.unpacked/node_modules/@koromix/koffi-darwin-x64/darwin_x64/koffi.node',
  ];
  const arm = selectUnpackedAddons(unpacked, 'darwin-arm64');
  assert.match(arm.sqlite ?? '', /better-sqlite3\/prebuilds\/darwin-arm64\.node$/);
  assert.match(arm.koffi ?? '', /koffi\/prebuilds\/darwin-arm64\.node$/);
  assert.equal((arm.sqlite ?? '').includes('better_sqlite3.node'), false);
  const x64 = selectUnpackedAddons(unpacked, 'darwin-x64');
  assert.equal(x64.sqlite, null);
  assert.match(x64.koffi ?? '', /koffi-darwin-x64\/darwin_x64\/koffi\.node$/);
});

test('a packed cloudflared digest must stay on the ADR binary column', () => {
  assert.equal(packedDigestFailure(CLOUDFLARED_PINS['darwin-arm64'].binarySha256, 'darwin-arm64'), null);
  assert.equal(packedDigestFailure(CLOUDFLARED_PINS['darwin-x64'].binarySha256, 'darwin-x64'), null);
  assert.equal(packedDigestFailure(CLOUDFLARED_PINS['win32-x64'].binarySha256, 'win32-x64'), null);
  assert.match(packedDigestFailure(`${'a'.repeat(64)}`, 'darwin-arm64') ?? '', /darwin-arm64/);
  assert.notEqual(CLOUDFLARED_PINS['darwin-arm64'].assetSha256, CLOUDFLARED_PINS['darwin-arm64'].binarySha256);
});

test('release secrets fail closed before electron-builder and identity is a Developer ID', () => {
  assert.deepEqual(missingReleaseSecrets({}), [
    'CSC_LINK',
    'CSC_KEY_PASSWORD',
    'APPLE_API_KEY_P8_B64',
    'APPLE_API_KEY_ID',
    'APPLE_API_ISSUER',
  ]);
  const missing = releaseGuardFailure({ ...filled, APPLE_API_KEY_P8_B64: '   ' });
  assert.match(missing ?? '', /APPLE_API_KEY_P8_B64/);
  assert.match(missing ?? '', /Refusing to start electron-builder/);
  assert.equal(releaseGuardFailure(filled), null);
  assert.equal(isDeveloperIdIdentity('Example Person (TEAMID1234)'), true);
  assert.equal(isDeveloperIdIdentity('-'), false);
  assert.equal(isDeveloperIdIdentity('null'), false);
  assert.equal(isDeveloperIdIdentity(''), false);
  assert.equal(isDeveloperIdIdentity(undefined), false);
  assert.equal(isDeveloperIdIdentity('Developer ID Application: Example (TEAMID1234)'), false);
  assert.equal(isDeveloperIdIdentity('Apple Development: Example (TEAMID1234)'), false);
  assert.equal(isDeveloperIdIdentity('Developer ID Installer: Example (TEAMID1234)'), false);
  assert.equal(isDeveloperIdIdentity('Example (SHORT)'), false);
  assert.match(releaseGuardFailure(filled, { requireIdentity: true }) ?? '', /bare identity/);
  assert.equal(releaseGuardFailure({ ...filled, CSC_NAME: 'Example Person (TEAMID1234)' }, { requireIdentity: true }), null);
  const subject = parseDeveloperIdSubject('subject=UID=1, CN=Developer ID Application: Example Person (TEAMID1234), OU=TEAMID1234, O=Example, C=US');
  assert.equal(subject, 'Example Person (TEAMID1234)');
  assert.equal(parseDeveloperIdSubject('CN=Apple Development: Someone (TEAMID1234)'), null);
  assert.equal(parseDeveloperIdSubject('CN=Developer ID Installer: Someone (TEAMID1234)'), null);
  const packEnv = {
    CSC_LINK: 'c2lnbmluZy1saW5r',
    CSC_KEY_PASSWORD: 'key-password-value',
    APPLE_API_KEY: '/tmp/AuthKey.p8',
    APPLE_API_KEY_ID: 'KEYID12345',
    APPLE_API_ISSUER: 'issuer-id-value',
    CSC_NAME: 'Example Person (TEAMID1234)',
  };
  assert.equal(packGuardFailure(packEnv, 0o100600), null);
  assert.match(packGuardFailure(packEnv, 0o100644) ?? '', /0600/);
  assert.match(packGuardFailure(packEnv, null) ?? '', /not a file/);
  assert.match(packGuardFailure({ ...packEnv, CSC_NAME: 'Developer ID Application: Example (TEAMID1234)' }, 0o100600) ?? '', /bare identity/);
  assert.equal((PACK_ENV_NAMES as readonly string[]).includes('APPLE_API_KEY_P8_B64'), false);
  const dir = mkdtempSync(join(tmpdir(), 'theclockpoker-mode-'));
  try {
    const file = join(dir, 'secret.bin');
    writeOwnerOnly(file, Buffer.from('not-a-real-key'));
    assert.equal(statSync(file).mode & 0o777, 0o600);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
  const preflight = readFileSync(join(root, 'scripts/release-preflight.mjs'), 'utf8');
  assert.match(preflight, /APPLE_API_KEY_P8_B64|assertReleaseSecrets/);
  assert.doesNotMatch(preflight, /spawn|electron-builder\/cli/);
  const ran = spawnSync(process.execPath, ['scripts/release-preflight.mjs'], {
    cwd: root,
    env: { PATH: process.env.PATH },
    encoding: 'utf8',
  });
  assert.notEqual(ran.status, 0);
  assert.match(`${ran.stdout}${ran.stderr}`, /APPLE_API_KEY_P8_B64/);
  assert.match(`${ran.stdout}${ran.stderr}`, /Refusing to start electron-builder/);
});

test('release identity deletes the p12 temp dir when the certificate is not Developer ID', () => {
  const work = mkdtempSync(join(tmpdir(), 'theclockpoker-id-'));
  const before = new Set(readdirSync(tmpdir()).filter((name) => name.startsWith('theclockpoker-p12-')));
  try {
    const key = join(work, 'key.pem');
    const cert = join(work, 'cert.pem');
    const p12 = join(work, 'id.p12');
    execFileSync('openssl', [
      'req', '-x509', '-newkey', 'rsa:2048', '-keyout', key, '-out', cert,
      '-days', '1', '-nodes', '-subj', '/CN=Apple Development: Someone (TEAMID1234)',
    ], { stdio: 'pipe' });
    execFileSync('openssl', [
      'pkcs12', '-export', '-out', p12, '-inkey', key, '-in', cert, '-passout', 'pass:test-pass',
    ], { stdio: 'pipe' });
    const result = spawnSync(process.execPath, ['scripts/release-identity.mjs'], {
      cwd: root,
      env: {
        ...process.env,
        CSC_LINK: readFileSync(p12).toString('base64'),
        CSC_KEY_PASSWORD: 'test-pass',
      },
      encoding: 'utf8',
    });
    assert.equal(result.status, 1, `${result.stdout}\n${result.stderr}`);
    assert.match(result.stderr, /not a Developer ID Application identity/);
    const leaked = readdirSync(tmpdir()).filter((name) => name.startsWith('theclockpoker-p12-') && !before.has(name));
    assert.deepEqual(leaked, []);
  } finally {
    rmSync(work, { recursive: true, force: true });
  }
});

test('checksum lines are sha256sum format and oversized artifacts are noted', () => {
  const digest = sha256Hex('abc');
  assert.equal(digest, 'ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad');
  assert.equal(checksumLine('theClockPoker-0.1.0-arm64.dmg', digest), `${digest}  theClockPoker-0.1.0-arm64.dmg`);
  const small = sizeSummary([{ name: 'app.dmg', bytes: 1024 }]);
  assert.match(small, /1024/);
  assert.doesNotMatch(small, /over 250 MiB/);
  const large = sizeSummary([{ name: 'app.dmg', bytes: 250 * 1024 * 1024 + 1 }]);
  assert.match(large, /over 250 MiB/);
  assert.match(large, /does not fail for size/);
});

test('secret scan rejects a secret value and a forbidden secret name, and keeps names', () => {
  assert.deepEqual(forbiddenSecretReferences('env:\n  APPLE_API_KEY: ${{ secrets.APPLE_API_KEY }}\n'), ['secrets.APPLE_API_KEY']);
  assert.deepEqual(forbiddenSecretReferences('APPLE_API_KEY_P8_B64: ${{ secrets.APPLE_API_KEY_P8_B64 }}'), []);
  assert.deepEqual(forbiddenCommittedPaths(['packaging/macos/entitlements.mac.plist', 'secrets/AuthKey.p8', 'cert.P12']), [
    'secrets/AuthKey.p8',
    'cert.P12',
  ]);
  const value = 'p8-body-value-that-must-not-appear';
  assert.deepEqual(secretValueHits(`names APPLE_API_KEY_P8_B64 are fine\n${value}\n`, [
    { name: 'APPLE_API_KEY_P8_B64', value },
  ]), ['APPLE_API_KEY_P8_B64']);
  assert.deepEqual(secretValueHits('APPLE_API_KEY_P8_B64 is only a name', [
    { name: 'APPLE_API_KEY_P8_B64', value },
  ]), []);
});

test('the release workflow has the three runners, the app verification commands, and the secret split', () => {
  const workflowDir = join(root, '.github', 'workflows');
  const release = readFileSync(join(workflowDir, 'release.yml'), 'utf8');
  const jobs = workflowJobs(release);
  assert.deepEqual(Object.keys(jobs).sort(), ['checksums', 'e2e', 'macos-arm64', 'macos-x64', 'publish', 'windows']);
  assert.match(jobs['macos-arm64'] ?? '', /runs-on:\s*macos-15\s*$/m);
  assert.match(jobs['macos-x64'] ?? '', /runs-on:\s*macos-15-intel/);
  assert.match(jobs['windows'] ?? '', /runs-on:\s*windows-latest/);
  for (const name of ['macos-arm64', 'macos-x64']) {
    const job = jobs[name] ?? '';
    assert.match(job, /environment:\s*release/);
    assert.match(job, /codesign --verify --deep --strict --verbose=2 "\$APP"/);
    assert.match(job, /spctl --assess --type execute --verbose "\$APP"/);
    assert.match(job, /xcrun stapler validate "\$APP"/);
    assert.match(job, /APP="\$mount_dir\/theClockPoker\.app"/);
    assert.doesNotMatch(job, /stapler validate[^\n]*\.dmg/);
    assert.match(job, /APPLE_API_KEY_P8_B64/);
    assert.match(job, /chmod 0600/);
    assert.match(job, /APPLE_API_KEY=\$\{key_path\}/);
    assert.match(job, /APPLE_API_KEY_PATH=\$\{key_path\}/);
    assert.match(job, /if: always\(\)/);
    assert.match(job, /packaged-smoke\.mjs/);
    assert.match(job, /record-artifact-size\.mjs/);
    const preflightAt = job.indexOf('scripts/release-preflight.mjs');
    const packAt = job.indexOf('scripts/release-mac.mjs');
    assert.ok(preflightAt >= 0 && packAt > preflightAt);
    assert.deepEqual(stepEnvKeys(job, 'Pack and notarize').sort(), [...PACK_STEP_ENV_KEYS].sort());
    const packBlock = stepBlock(job, 'Pack and notarize');
    assert.match(packBlock, /APPLE_API_KEY: \$\{\{ env\.APPLE_API_KEY \}\}/);
    assert.match(packBlock, /CSC_NAME: \$\{\{ env\.CSC_NAME \}\}/);
    assert.doesNotMatch(packBlock, /APPLE_API_KEY_P8_B64/);
    assert.doesNotMatch(packBlock, /secrets\.APPLE_API_KEY(?!_)/);
    assert.doesNotMatch(job, /codesign --sign|codesign --force|codesign -s/);
  }
  const windows = jobs.windows ?? '';
  assert.doesNotMatch(windows, /CSC_LINK/);
  assert.doesNotMatch(windows, /APPLE_API/);
  assert.doesNotMatch(windows, /environment:\s*release/);
  assert.match(windows, /Get-AuthenticodeSignature/);
  assert.match(windows, /NotSigned/);
  assert.match(windows, /packaged-smoke\.mjs/);
  assert.match(release, /sha256sum|write-checksums\.mjs/);
  assert.doesNotMatch(release, /secrets\.APPLE_API_KEY(?!_)/);
  assert.equal(/(^|\n)\s*pull_request\s*:/.test(release), false);
  assert.doesNotMatch(release, /codesign --sign|codesign --force/);
  for (const name of readdirSync(workflowDir)) {
    if (!name.endsWith('.yml') && !name.endsWith('.yaml')) continue;
    const text = readFileSync(join(workflowDir, name), 'utf8');
    assert.equal(pullRequestAttachesRelease(text), false, name);
  }
  const guard = readFileSync(join(root, 'scripts/release-mac.mjs'), 'utf8');
  const guardAt = guard.indexOf('assertPackReady');
  const builderAt = guard.indexOf('electron-builder-run.mjs');
  assert.ok(guardAt >= 0 && builderAt > guardAt);
  const runner = readFileSync(join(root, 'scripts/electron-builder-run.mjs'), 'utf8');
  assert.match(runner, /electron-builder\/cli\.js/);
  assert.match(runner, /defaultElectronIconLogFailure/);
  assert.equal(guard.includes('APPLE_API_KEY_P8_B64'), false);
  for (const name of PACK_ENV_NAMES) assert.match(readFileSync(join(root, 'src/packaging/release-preflight.ts'), 'utf8'), new RegExp(name));
  const sockets = parseProcNet('  sl local_address rem_address st\n   0: 0100007F:1F90 00000000:0000 0A\n   1: 00000000:1F91 00000000:0000 0A\n', false);
  assert.deepEqual(loopbackListeners(sockets, [8080, 8081]), [8080]);
  assert.deepEqual(wildcardListeners(sockets, [8080, 8081]), [8081]);
});

test('the ci macos job runs on macos-15', () => {
  const ci = readFileSync(join(root, '.github/workflows/ci.yml'), 'utf8');
  assert.match(workflowJobs(ci).macos ?? '', /runs-on:\s*macos-15\s*$/m);
});

const macosLatestLabel = ['macos', 'latest'].join('-');

test(`no workflow runs-on value or matrix entry is ${macosLatestLabel}`, () => {
  const workflowDir = join(root, '.github/workflows');
  const hits: string[] = [];
  for (const name of readdirSync(workflowDir).sort()) {
    if (!name.endsWith('.yml') && !name.endsWith('.yaml')) continue;
    const lines = readFileSync(join(workflowDir, name), 'utf8').split('\n');
    for (let index = 0; index < lines.length; index += 1) {
      const line = lines[index] ?? '';
      if (lineUsesMacosLatestRunner(line)) hits.push(`${name}:${index + 1}: ${line.trim()}`);
    }
  }
  assert.deepEqual(hits, []);
});

function lineUsesMacosLatestRunner(line: string): boolean {
  const code = line.replace(/\s+#.*$/, '');
  const exact = `['"]?${macosLatestLabel}['"]?`;
  if (new RegExp(String.raw`^\s*(?:-\s*)?(?:[\w.-]+:\s*)?${exact}\s*,?\s*$`).test(code)) return true;
  const flow = /^\s*(?:-\s*)?[\w.-]+:\s*\[(.*)\]\s*$/.exec(code);
  const part = new RegExp(`^${exact}$`);
  return flow?.[1]?.split(',').some((item) => part.test(item.trim())) ?? false;
}

function stepBlock(job: string, stepName: string): string {
  const marker = `- name: ${stepName}\n`;
  const start = job.indexOf(marker);
  assert.notEqual(start, -1, stepName);
  const rest = job.slice(start);
  const next = rest.slice(marker.length).search(/\n {6}- name:/);
  return next === -1 ? rest : rest.slice(0, marker.length + next);
}

function stepEnvKeys(job: string, stepName: string): string[] {
  const keys: string[] = [];
  let inEnv = false;
  for (const line of stepBlock(job, stepName).split('\n')) {
    if (/^ {8}env:\s*$/.test(line)) {
      inEnv = true;
      continue;
    }
    if (!inEnv) continue;
    const key = /^ {10}([A-Z0-9_]+):/.exec(line);
    if (key?.[1]) keys.push(key[1]);
    else if (line.trim().length > 0) break;
  }
  return keys;
}

test('release preflight fails when a retired environment prefix is set and the workflow does not set one', () => {
  for (const prefix of envPrefixes()) {
    const name = `${prefix}RELEASE`;
    const failure = retiredPrefixFailure({ [name]: '1' });
    assert.match(failure ?? '', new RegExp(name));
    assert.match(releaseGuardFailure({ ...filled, [name]: '1' }) ?? '', /Retired environment variable/);
  }
  const workflow = readFileSync(join(root, '.github/workflows/release.yml'), 'utf8');
  for (const prefix of envPrefixes()) assert.equal(workflow.includes(prefix), false);
});

function workflowJobs(yaml: string): Record<string, string> {
  const start = yaml.indexOf('\njobs:\n');
  assert.notEqual(start, -1);
  const lines = yaml.slice(start + '\njobs:\n'.length).split('\n');
  const jobs: Record<string, string> = {};
  let name = '';
  let buf: string[] = [];
  const flush = () => {
    if (name) jobs[name] = buf.join('\n');
  };
  for (const line of lines) {
    const match = /^  ([a-z0-9-]+):\s*$/.exec(line);
    if (match?.[1]) {
      flush();
      name = match[1];
      buf = [line];
      continue;
    }
    buf.push(line);
  }
  flush();
  return jobs;
}
