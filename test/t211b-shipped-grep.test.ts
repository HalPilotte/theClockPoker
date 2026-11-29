import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import test from 'node:test';

const root = join(import.meta.dirname, '..', '..');
const publicHost = ['theclockpoker', 'com'].join('.');
const tunnelName = ['the', 'clock', 'poker'].join('');

test('shipped deployment-specific values fail the release preflight grep', async () => {
  const mod = (await import('../src/packaging/release-preflight.js')) as {
    shippedHalValueFailure?: (dir: string) => string | null;
  };
  const shippedHalValueFailure = mod.shippedHalValueFailure;
  assert.equal(typeof shippedHalValueFailure, 'function');
  const failure = shippedHalValueFailure!;

  const hostHit = tree({ 'dist/app.js': `host ${publicHost}\n` });
  try {
    const message = failure(hostHit);
    assert.equal(typeof message, 'string');
    assert.match(message ?? '', /dist\/app\.js/);
  } finally {
    rmSync(hostHit, { recursive: true, force: true });
  }

  const tunnelHit = tree({ 'electron/main.js': `tunnelName: '${tunnelName}'\n` });
  try {
    const message = failure(tunnelHit);
    assert.equal(typeof message, 'string');
    assert.match(message ?? '', /electron\/main\.js/);
  } finally {
    rmSync(tunnelHit, { recursive: true, force: true });
  }

  const tunnelDefault = tree({ 'dist/tunnel.js': `const tunnel_name = '${tunnelName}'\n` });
  try {
    assert.match(failure(tunnelDefault) ?? '', /dist\/tunnel\.js/);
  } finally {
    rmSync(tunnelDefault, { recursive: true, force: true });
  }

  const runArg = tree({ 'electron/args.js': `cloudflared tunnel run ${tunnelName}\n` });
  try {
    assert.match(failure(runArg) ?? '', /electron\/args\.js/);
  } finally {
    rmSync(runArg, { recursive: true, force: true });
  }

  const nameArg = tree({ 'dist/args.js': `cloudflared --name ${tunnelName} tunnel run\n` });
  try {
    assert.match(failure(nameArg) ?? '', /dist\/args\.js/);
  } finally {
    rmSync(nameArg, { recursive: true, force: true });
  }

  const bridge = tree({
    'electron/preload-control.cjs': `contextBridge.exposeInMainWorld('${tunnelName}', {\n});\nwindow.${tunnelName}\n`,
  });
  try {
    assert.equal(failure(bridge), null);
  } finally {
    rmSync(bridge, { recursive: true, force: true });
  }

  const teamHit = tree({ 'dist/settings.js': `teamDomain: 'example-team'\n` });
  try {
    assert.equal(typeof failure(teamHit), 'string');
  } finally {
    rmSync(teamHit, { recursive: true, force: true });
  }

  const audienceHit = tree({ 'package.json': `{"audienceTag": "aud-example"}\n` });
  try {
    assert.equal(typeof failure(audienceHit), 'string');
  } finally {
    rmSync(audienceHit, { recursive: true, force: true });
  }

  const urlHit = tree({ 'dist/jwt.js': 'const url = "https://example-team.cloudflareaccess.com/cdn-cgi/access/certs"\n' });
  try {
    assert.equal(typeof failure(urlHit), 'string');
  } finally {
    rmSync(urlHit, { recursive: true, force: true });
  }

  const concrete = tree({
    'dist/settings.js': "teamDomain: 'concrete-label'\naudienceTag: 'aud-concrete'\n",
    'electron/jwt.js': 'const url = "https://concrete-label.cloudflareaccess.com/cdn-cgi/access/certs"\n',
  });
  try {
    const message = failure(concrete);
    assert.equal(typeof message, 'string');
    assert.match(message ?? '', /dist\/settings\.js/);
    assert.match(message ?? '', /electron\/jwt\.js/);
  } finally {
    rmSync(concrete, { recursive: true, force: true });
  }

  const placeholders = tree({
    'dist/settings.js': [
      "teamDomain: 'example'",
      "team_domain: '<team>'",
      'audienceTag: "your-team"',
      "audience: 'example'",
      "audienceTag: '<team>'",
      'const a = "https://example.cloudflareaccess.com/cdn-cgi/access/certs"',
      'const b = "https://your-team.cloudflareaccess.com/cdn-cgi/access/certs"',
      'const c = "https://<team>.cloudflareaccess.com/cdn-cgi/access/certs"',
    ].join('\n'),
    'electron/preload-control.cjs': `window.${tunnelName}\n`,
    'package.json': '"theclockpoker.sqlite"\n"theClockPoker"\n"com.theclockpoker.highhandclock"\n"THECLOCKPOKER_DATA_DIR"\n',
  });
  try {
    assert.equal(failure(placeholders), null);
  } finally {
    rmSync(placeholders, { recursive: true, force: true });
  }

  const clean = tree({
    'package.json': [
      '"theclockpoker.sqlite"',
      '"theClockPoker"',
      '"com.theclockpoker.highhandclock"',
      '"THECLOCKPOKER_DATA_DIR"',
      '"theclockpoker-high-hand-clock"',
    ].join('\n'),
    'dist/settings.js': "teamDomain: ''\naudienceTag: \"\"\naudience: ''\n",
    'dist/test/copied-test.js': `host ${publicHost}\n`,
    'docs/note.md': `host ${publicHost}\n`,
    'test/note.js': `host ${publicHost}\n`,
    'scripts/note.js': `tunnelName: '${tunnelName}'\n`,
  });
  try {
    assert.equal(failure(clean), null);
  } finally {
    rmSync(clean, { recursive: true, force: true });
  }

  assert.equal(failure(root), null);
});

test('team-domain URLs, equals-form names, and backtick literals follow the review', async () => {
  const mod = (await import('../src/packaging/release-preflight.js')) as {
    shippedHalValueFailure?: (dir: string) => string | null;
  };
  const failure = mod.shippedHalValueFailure;
  assert.equal(typeof failure, 'function');
  const hit = failure!;
  const tick = '`';

  const mixed = tree({ 'dist/a.js': 'const url = "https://ConcreteLabel.cloudflareaccess.com/x"\n' });
  try {
    assert.match(hit(mixed) ?? '', /dist\/a\.js/);
  } finally {
    rmSync(mixed, { recursive: true, force: true });
  }

  const upper = tree({ 'dist/b.js': 'const url = "HTTPS://concrete-label.cloudflareaccess.com"\n' });
  try {
    assert.match(hit(upper) ?? '', /dist\/b\.js/);
  } finally {
    rmSync(upper, { recursive: true, force: true });
  }

  const placeholders = tree({
    'dist/c.js': [
      'const url = "HTTPS://Example.cloudflareaccess.com/x"',
      "teamDomain: 'Your-Team'",
      "audienceTag: '<TEAM>'",
    ].join('\n'),
  });
  try {
    assert.equal(hit(placeholders), null);
  } finally {
    rmSync(placeholders, { recursive: true, force: true });
  }

  const equalsName = tree({ 'electron/args.js': `cloudflared --name=${tunnelName}\n` });
  try {
    assert.match(hit(equalsName) ?? '', /electron\/args\.js/);
  } finally {
    rmSync(equalsName, { recursive: true, force: true });
  }

  const backtick = tree({
    'dist/settings.js': [
      `teamDomain: ${tick}concrete-label${tick}`,
      `team_domain: ${tick}concrete-label${tick}`,
      `audience: ${tick}aud-concrete${tick}`,
      `audienceTag: ${tick}aud-concrete${tick}`,
    ].join('\n'),
  });
  try {
    const message = hit(backtick);
    assert.equal(typeof message, 'string');
    assert.match(message ?? '', /dist\/settings\.js/);
  } finally {
    rmSync(backtick, { recursive: true, force: true });
  }

  const backtickName = tree({
    'dist/tunnel.js': `tunnelName: ${tick}${tunnelName}${tick}\ntunnel_name: ${tick}${tunnelName}${tick}\n`,
  });
  try {
    const message = hit(backtickName);
    assert.equal(typeof message, 'string');
    assert.match(message ?? '', /dist\/tunnel\.js/);
  } finally {
    rmSync(backtickName, { recursive: true, force: true });
  }

  const emptyTicks = tree({
    'dist/empty.js': [
      `teamDomain: ${tick}${tick}`,
      `team_domain: ${tick}${tick}`,
      `audience: ${tick}${tick}`,
      `audienceTag: ${tick}${tick}`,
    ].join('\n'),
  });
  try {
    assert.equal(hit(emptyTicks), null);
  } finally {
    rmSync(emptyTicks, { recursive: true, force: true });
  }
});

function tree(files: Record<string, string>): string {
  const dir = mkdtempSync(join(tmpdir(), 'shipped-grep-'));
  for (const [rel, text] of Object.entries(files)) {
    const file = join(dir, rel);
    mkdirSync(dirname(file), { recursive: true });
    writeFileSync(file, text);
  }
  return dir;
}
