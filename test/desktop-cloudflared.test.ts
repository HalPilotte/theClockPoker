import assert from 'node:assert/strict';
import { spawn as nodeSpawn } from 'node:child_process';
import { chmodSync, existsSync, mkdtempSync, readFileSync, readlinkSync, rmSync, writeFileSync } from 'node:fs';
import { request as httpRequest } from 'node:http';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import test from 'node:test';
import {
  CLOUDFLARED_METRICS_ARGV,
  CLOUDFLARED_METRICS_HELP,
  CLOUDFLARED_PINS,
  releaseDigestsMatch,
  sha256Bytes,
} from '../src/desktop/cloudflared-pin.js';
import {
  CODESIGN_BIN,
  LINE_BUFFER_MAX,
  PS_BIN,
  LineBuffer,
  childEnvironment,
  cloudflaredArgv,
  codesignAccepts,
  createCloudflaredSupervisor,
  teamSplitAllowsRun,
  defaultCodesign,
  defaultImage,
  linuxProcImage,
  redactSecrets,
  sameExecutable,
  type CloudflaredChild,
  type SpawnCloudflared,
} from '../src/desktop/cloudflared-supervisor.js';
import { OFFLINE_BADGE, offlineBadge } from '../src/desktop/tunnel-status.js';
import { createDesktopServers } from '../src/server.js';

const TOKEN = 'tunnel-token-value-not-a-secret';
const root = join(import.meta.dirname, '..', '..');

test('ADR digests keep the asset column distinct from the binary column', () => {
  assert.equal(CLOUDFLARED_PINS['darwin-x64'].assetSha256, '6153d9ec629174882a3adbff2f7dc5a24b4f3bdd7ccc38eaa84fba26eb890311');
  assert.equal(CLOUDFLARED_PINS['darwin-x64'].binarySha256, '870dc2094f98befdd993c455234562be4eee51f8fca6e2e356df4579fa7e6766');
  assert.equal(CLOUDFLARED_PINS['darwin-arm64'].assetSha256, 'f6d58eeec91ad1ec5fd1f7e4a587303772929b2625be5d24068033851c36ff55');
  assert.equal(CLOUDFLARED_PINS['darwin-arm64'].binarySha256, '8654fbdc9057f3e13e95f7892f417f8643113bee1b91ee2388fd0acb05210d55');
  assert.equal(CLOUDFLARED_PINS['win32-x64'].assetSha256, '555b46c85582461d189cac30d14ad05480d612613801be9f110b8ce08c5b2113');
  assert.equal(CLOUDFLARED_PINS['win32-x64'].binarySha256, CLOUDFLARED_PINS['win32-x64'].assetSha256);
  assert.equal(
    releaseDigestsMatch('darwin-arm64', CLOUDFLARED_PINS['darwin-arm64'].assetSha256, CLOUDFLARED_PINS['darwin-arm64'].binarySha256),
    true,
  );
  assert.equal(
    releaseDigestsMatch('darwin-arm64', CLOUDFLARED_PINS['darwin-arm64'].binarySha256, CLOUDFLARED_PINS['darwin-arm64'].binarySha256),
    false,
  );
  assert.match(CLOUDFLARED_METRICS_HELP, /localhost:20241 localhost:20242 localhost:20243 localhost:20244 localhost:20245/);
  assert.deepEqual(CLOUDFLARED_METRICS_ARGV, ['--metrics', '127.0.0.1:0']);
  assert.deepEqual(cloudflaredArgv(), ['tunnel', '--no-autoupdate', '--metrics', '127.0.0.1:0', 'run']);
});

test('a flipped byte refuses spawn and a matching digest uses the minimal environment', () => {
  const dir = mkdtempSync(join(tmpdir(), 'cfld-'));
  const binary = join(dir, 'cloudflared');
  const original = Buffer.from('cloudflared-fixture-bytes');
  writeFileSync(binary, original);
  const logs: string[] = [];
  const fake = fakeSpawn();
  try {
    const good = supervisor(dir, binary, {
      digest: sha256Bytes(original),
      spawnImpl: fake.spawn,
      readToken: () => TOKEN,
      logs,
      parentEnv: { PATH: '/usr/bin', HOME: '/home/room', TMPDIR: '/tmp', SYSTEMROOT: 'C:\\Windows', WINDIR: 'C:\\Windows', SECRET: TOKEN },
    });
    good.sync();
    assert.equal(fake.calls.length, 1);
    const call = fake.calls[0];
    assert.ok(call);
    assert.equal(call.options.shell, false);
    assert.equal(call.command, resolve(binary));
    assert.deepEqual(call.args, cloudflaredArgv());
    assert.equal(call.args.includes('--token'), false);
    assert.equal(call.args.some((arg) => arg.includes(TOKEN)), false);
    assert.equal(call.args.some((arg) => arg.includes('tunnel-token')), false);
    assert.deepEqual(call.options.env, { TUNNEL_TOKEN: TOKEN, TMPDIR: '/tmp' });
    assert.deepEqual(childEnvironment('win32', { SYSTEMROOT: 'C:\\Windows', WINDIR: 'C:\\Windows', TMPDIR: '/tmp', PATH: '/bin' }, TOKEN), {
      TUNNEL_TOKEN: TOKEN,
      SYSTEMROOT: 'C:\\Windows',
      WINDIR: 'C:\\Windows',
      TMPDIR: '/tmp',
    });
    fake.children[0]?.push(`hello ${TOKEN} world\nRegistered tunnel connection\n`);
    assert.equal(logs.some((line) => line.includes(TOKEN)), false);
    assert.equal(logs.some((line) => line.includes('[redacted]')), true);
    assert.equal(good.remote(), 'up');
    assert.equal(redactSecrets(`x ${TOKEN} y`, [TOKEN]).includes(TOKEN), false);

    const flipped = Buffer.from(original);
    flipped[0] = flipped[0] === 0x63 ? 0x64 : flipped[0] ^ 0xff;
    writeFileSync(binary, flipped);
    let token = `${TOKEN}-next`;
    const again = supervisor(dir, binary, {
      digest: sha256Bytes(original),
      spawnImpl: fake.spawn,
      readToken: () => token,
      logs,
    });
    again.sync();
    assert.equal(fake.calls.length, 1);
    token = TOKEN;
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('stale pid is killed only when the live image is this binary', () => {
  const dir = mkdtempSync(join(tmpdir(), 'cfld-pid-'));
  const binary = join(dir, 'cloudflared');
  const bytes = Buffer.from('pid-fixture');
  writeFileSync(binary, bytes);
  const killed: Array<[number, NodeJS.Signals]> = [];
  const ours = fakeSpawn();
  const other = fakeSpawn();
  const unrelated = fakeSpawn();
  const retries: number[] = [];
  const sleep = nodeSpawn('/bin/sleep', ['30']);
  try {
    writeFileSync(join(dir, 'cloudflared.pid'), '4242\n');
    const match = supervisor(dir, binary, {
      digest: sha256Bytes(bytes),
      spawnImpl: ours.spawn,
      readToken: () => TOKEN,
      alive: (pid) => pid === 4242,
      imageOf: (pid) => (pid === 4242 ? binary : null),
      killPid: (pid, signal) => {
        killed.push([pid, signal]);
      },
    });
    match.sync();
    assert.deepEqual(killed, [[4242, 'SIGTERM']]);
    assert.equal(ours.calls.length, 1);

    writeFileSync(join(dir, 'cloudflared.pid'), '5252\n');
    const stranger = supervisor(dir, binary, {
      digest: sha256Bytes(bytes),
      spawnImpl: other.spawn,
      readToken: () => TOKEN,
      alive: (pid) => pid === 5252,
      imageOf: () => '/usr/local/bin/cloudflared',
      killPid: (pid, signal) => {
        killed.push([pid, signal]);
      },
      schedule(fn, ms) {
        retries.push(ms);
        return { cancel() { void fn; } };
      },
    });
    stranger.sync();
    assert.deepEqual(killed, [[4242, 'SIGTERM']]);
    assert.equal(other.calls.length, 0);
    assert.equal(readFileSync(join(dir, 'cloudflared.pid'), 'utf8').trim(), '5252');
    assert.equal(retries[0], 1000);

    assert.ok(sleep.pid);
    writeFileSync(join(dir, 'cloudflared.pid'), `${sleep.pid}\n`);
    const sleepPid = sleep.pid;
    const cleared = supervisor(dir, binary, {
      digest: sha256Bytes(bytes),
      spawnImpl: unrelated.spawn,
      readToken: () => TOKEN,
      alive: (pid) => {
        try {
          process.kill(pid, 0);
          return true;
        } catch {
          return false;
        }
      },
      imageOf: (pid) => (pid === sleepPid ? '/bin/sleep' : null),
      killPid: (pid, signal) => {
        killed.push([pid, signal]);
      },
    });
    cleared.sync();
    assert.equal(killed.some(([pid]) => pid === sleepPid), false);
    process.kill(sleepPid, 0);
    assert.equal(unrelated.calls.length, 1);
    assert.notEqual(readFileSync(join(dir, 'cloudflared.pid'), 'utf8').trim(), String(sleepPid));
  } finally {
    try {
      sleep.kill();
    } catch {
      /* already gone */
    }
    rmSync(dir, { recursive: true, force: true });
  }
});

test('backoff doubles to 60 seconds and resets after 60 seconds up', () => {
  const dir = mkdtempSync(join(tmpdir(), 'cfld-back-'));
  const binary = join(dir, 'cloudflared');
  const bytes = Buffer.from('backoff-fixture');
  writeFileSync(binary, bytes);
  const fake = fakeSpawn();
  const timers: Array<{ ms: number; run: () => void; cancelled: boolean }> = [];
  let clock = 1_000;
  try {
    const running = supervisor(dir, binary, {
      digest: sha256Bytes(bytes),
      spawnImpl: fake.spawn,
      readToken: () => TOKEN,
      now: () => clock,
      schedule(fn, ms) {
        const timer = { ms, run: fn, cancelled: false };
        timers.push(timer);
        return { cancel() { timer.cancelled = true; } };
      },
    });
    running.sync();
    assert.equal(fake.calls.length, 1);
    fake.children[0]?.exit();
    assert.equal(timers.at(-1)?.ms, 1000);
    timers.at(-1)?.run();
    assert.equal(fake.calls.length, 2);
    fake.children[1]?.exit();
    assert.equal(timers.at(-1)?.ms, 2000);
    timers.at(-1)?.run();
    fake.children[2]?.exit();
    assert.equal(timers.at(-1)?.ms, 4000);
    clock = 1_000 + 60_000;
    timers.at(-1)?.run();
    clock = clock + 60_000;
    fake.children[3]?.exit();
    assert.equal(timers.at(-1)?.ms, 1000);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('quit sends SIGTERM then SIGKILL and does not stop Fastify', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'cfld-quit-'));
  const binary = join(dir, 'cloudflared');
  const bytes = Buffer.from('quit-fixture');
  writeFileSync(binary, bytes);
  const fake = fakeSpawn();
  const timers: Array<{ ms: number; run: () => void }> = [];
  const ports = await threePorts();
  const desktop = createDesktopServers({
    dataDir: dir,
    ...ports,
    publicHosts: ['clock.example.com'],
    sleep: async () => {},
    log: { info() {}, warn() {}, error() {} },
  });
  try {
    await desktop.listen();
    const local = await get(ports.localPort, `127.0.0.1:${ports.localPort}`, '/display');
    assert.equal(local.status, 200);
    const running = supervisor(dir, binary, {
      digest: sha256Bytes(bytes),
      spawnImpl: fake.spawn,
      readToken: () => TOKEN,
      schedule(fn, ms) {
        const timer = { ms, run: fn };
        timers.push(timer);
        return { cancel() {} };
      },
    });
    running.sync();
    const child = fake.children[0];
    assert.ok(child);
    const signals: Array<NodeJS.Signals | undefined> = [];
    const original = child.kill.bind(child);
    child.kill = (signal) => {
      signals.push(signal);
      return original(signal);
    };
    const done = running.quit();
    assert.equal(signals[0], 'SIGTERM');
    assert.equal(timers.at(-1)?.ms, 2000);
    timers.at(-1)?.run();
    await done;
    assert.equal(signals.at(-1), 'SIGKILL');
    assert.equal(desktop.local.server.listening, true);
    assert.equal(desktop.tunnel.server.listening, true);
    const still = await get(ports.localPort, `127.0.0.1:${ports.localPort}`, '/display');
    assert.equal(still.status, 200);
  } finally {
    await desktop.close();
    rmSync(dir, { recursive: true, force: true });
  }
});

test('no token does not spawn, macOS codesign and a missing job object refuse spawn', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'cfld-none-'));
  const binary = join(dir, 'cloudflared');
  const bytes = Buffer.from('gate-fixture');
  writeFileSync(binary, bytes);
  const fake = fakeSpawn();
  const ports = await threePorts();
  const desktop = createDesktopServers({
    dataDir: dir,
    ...ports,
    publicHosts: ['clock.example.com'],
    sleep: async () => {},
    log: { info() {}, warn() {}, error() {} },
  });
  try {
    await desktop.listen();
    const page = await get(ports.localPort, `127.0.0.1:${ports.localPort}`, '/display');
    assert.equal(page.status, 200);
    const idle = supervisor(dir, binary, {
      digest: sha256Bytes(bytes),
      spawnImpl: fake.spawn,
      readToken: () => null,
    });
    idle.sync();
    assert.equal(fake.calls.length, 0);
    assert.equal(wildcardListeners([20241, 20242, 20243, 20244, 20245]).length, 0);

    const denied = supervisor(dir, binary, {
      digest: sha256Bytes(bytes),
      spawnImpl: fake.spawn,
      readToken: () => TOKEN,
      platform: 'darwin',
      codesign: () => ({ code: 1, stdout: '', stderr: 'failed' }),
    });
    denied.sync();
    assert.equal(fake.calls.length, 0);
    const signed = supervisor(dir, binary, {
      digest: sha256Bytes(bytes),
      spawnImpl: fake.spawn,
      readToken: () => TOKEN,
      platform: 'darwin',
      codesign: (args) => darwinCodesign(args),
    });
    signed.sync();
    assert.equal(fake.calls.length, 1);
    assert.equal(codesignAccepts('TeamIdentifier=AAAAAAAAAA\nflags=0x10000(runtime)'), false);
    assert.equal(codesignAccepts('TeamIdentifier=68WVV388M8\nflags=0x0(none)'), false);

    const noJob = supervisor(dir, binary, {
      digest: sha256Bytes(bytes),
      spawnImpl: fake.spawn,
      readToken: () => TOKEN,
      platform: 'win32',
      createJob: () => null,
    });
    noJob.sync();
    assert.equal(fake.calls.length, 1);
    let assigned = 0;
    const jobbed = supervisor(dir, binary, {
      digest: sha256Bytes(bytes),
      spawnImpl: fake.spawn,
      readToken: () => `${TOKEN}-win`,
      platform: 'win32',
      createJob: () => ({
        assign() {
          assigned += 1;
          return true;
        },
        close() {},
      }),
    });
    jobbed.sync();
    assert.equal(assigned, 1);
    assert.equal(fake.calls.length, 2);
  } finally {
    await desktop.close();
    rmSync(dir, { recursive: true, force: true });
  }
});

test('the controller badge is the offline string and the runbook uses the tunnel port', () => {
  assert.equal(offlineBadge('down'), OFFLINE_BADGE);
  assert.equal(offlineBadge('up'), '');
  assert.equal(OFFLINE_BADGE, 'Remote access offline — local clock active');
  const control = readFileSync(join(root, 'public/control.js'), 'utf8');
  const html = readFileSync(join(root, 'public/control.html'), 'utf8');
  const main = readFileSync(join(root, 'src/desktop/main.ts'), 'utf8');
  assert.equal(control.includes(OFFLINE_BADGE), true);
  assert.equal(html.includes('id="tunnel-badge"'), true);
  assert.equal(main.includes('supervisor.sync()'), true);
  assert.equal(main.includes('supervisor.remote()'), true);
  assert.equal(main.includes('supervisor.quit()'), true);
  const runbook = readFileSync(join(root, 'docs/runbooks/desktop-and-tunnel.md'), 'utf8');
  assert.equal(runbook.includes('http://127.0.0.1:8081'), true);
  assert.equal(runbook.includes('Do not use `8080`'), true);
  assert.equal(CODESIGN_BIN, '/usr/bin/codesign');
  assert.equal(PS_BIN, '/bin/ps');
});

test('codesign details that arrive on stderr still allow spawn', () => {
  const dir = mkdtempSync(join(tmpdir(), 'cfld-sign-'));
  const binary = join(dir, 'cloudflared');
  const bytes = Buffer.from('codesign-stderr-fixture');
  writeFileSync(binary, bytes);
  const fake = fakeSpawn();
  try {
    const running = supervisor(dir, binary, {
      digest: sha256Bytes(bytes),
      spawnImpl: fake.spawn,
      readToken: () => TOKEN,
      platform: 'darwin',
      codesign: (args) => {
        const signed = darwinCodesign(args);
        if (args[0] === '--verify') return signed;
        return {
          code: 0,
          stdout: '',
          stderr: `Executable=${args[args.length - 1] ?? ''}\n${signed.stderr}`,
        };
      },
    });
    running.sync();
    assert.equal(fake.calls.length, 1);
    assert.equal(codesignAccepts('\nTeamIdentifier=68WVV388M8\nflags=0x10000(runtime)\n'), true);
    const missing = defaultCodesign(['-dv', '--verbose=4', binary]);
    assert.equal(typeof missing.stderr, 'string');
    assert.equal(typeof missing.stdout, 'string');
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('the app refuses to spawn when its Team ID is Cloudflare or cloudflared is signed as the app', () => {
  assert.equal(teamSplitAllowsRun('HALTEAM1234', '68WVV388M8'), true);
  assert.equal(teamSplitAllowsRun('68WVV388M8', '68WVV388M8'), false);
  assert.equal(teamSplitAllowsRun('HALTEAM1234', 'HALTEAM1234'), false);
  assert.equal(teamSplitAllowsRun(null, '68WVV388M8'), false);
  assert.equal(teamSplitAllowsRun('HALTEAM1234', null), false);
  const dir = mkdtempSync(join(tmpdir(), 'cfld-team-'));
  const binary = join(dir, 'cloudflared');
  writeFileSync(binary, Buffer.from('team-split-fixture'));
  const fake = fakeSpawn();
  try {
    const blocked = supervisor(dir, binary, {
      digest: sha256Bytes(Buffer.from('team-split-fixture')),
      spawnImpl: fake.spawn,
      readToken: () => TOKEN,
      platform: 'darwin',
      codesign: () => ({ code: 0, stdout: '', stderr: 'TeamIdentifier=68WVV388M8\nflags=0x10000(runtime)\n' }),
    });
    blocked.sync();
    assert.equal(fake.calls.length, 0);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('a line buffer scans only the new chunk and caps a secret-bearing stream', () => {
  const secret = 'token-carry-value-91';
  const buffer = new LineBuffer([secret]);
  const lines: string[] = [];
  const emit = (line: string) => lines.push(redactSecrets(line, [secret]));
  buffer.push('alpha', emit);
  buffer.push(' beta\n', emit);
  assert.equal(lines.join(''), 'alpha beta\n');
  const head = 'x'.repeat(LINE_BUFFER_MAX - 4);
  buffer.push(`${head}${secret.slice(0, 8)}`, emit);
  assert.equal(lines.some((line) => line.includes(secret.slice(0, 8))), false);
  assert.equal(lines.some((line) => line.includes('[truncated]')), true);
  buffer.push(`${secret.slice(8)}\n`, emit);
  assert.equal(lines.some((line) => line.includes(secret)), false);
  assert.equal(lines.some((line) => line.includes('[redacted]')), true);

  const whole = new LineBuffer([secret]);
  const dumped: string[] = [];
  whole.push(`${'y'.repeat(LINE_BUFFER_MAX)}${secret}tail`, (line) => dumped.push(line));
  whole.flush((line) => dumped.push(line));
  assert.equal(dumped.join('').includes(secret), false);
  assert.equal(dumped.join('').includes('[redacted]'), true);
});

test('linux proc image is the symlink target and windows paths compare without case', () => {
  let asked = '';
  assert.equal(linuxProcImage(42, (file) => {
    asked = file;
    return '/usr/bin/cloudflared';
  }), '/usr/bin/cloudflared');
  assert.equal(asked, '/proc/42/exe');
  assert.equal(linuxProcImage(7, () => {
    throw new Error('missing');
  }), null);
  assert.equal(sameExecutable('/tmp/Cloudflared.exe', '/tmp/cloudflared.exe', 'win32'), true);
  assert.equal(sameExecutable('/tmp/Cloudflared.exe', '/tmp/other.exe', 'win32'), false);
  assert.equal(
    sameExecutable(
      'C:\\Program Files\\theClockPoker\\cloudflared.exe',
      'c:\\program files\\theClockPoker\\cloudflared.exe',
      'win32',
    ),
    true,
  );
  assert.equal(
    sameExecutable(
      'C:\\Program Files\\theClockPoker\\cloudflared.exe',
      'D:\\Program Files\\theClockPoker\\cloudflared.exe',
      'win32',
    ),
    false,
  );
  assert.equal(sameExecutable('/tmp/Cloudflared.exe', '/tmp/cloudflared.exe', 'linux'), false);
  if (process.platform === 'linux') {
    const sleep = nodeSpawn('/bin/sleep', ['30']);
    try {
      assert.ok(sleep.pid);
      const image = defaultImage(sleep.pid);
      assert.equal(image, readlinkSync(`/proc/${sleep.pid}/exe`));
      assert.notEqual(image, `/proc/${sleep.pid}/exe`);
    } finally {
      sleep.kill();
    }
  }
});

test('a stale windows image matches the same path with different case', () => {
  const dir = mkdtempSync(join(tmpdir(), 'cfld-case-'));
  const binary = join(dir, 'cloudflared.exe');
  const bytes = Buffer.from('case-fixture');
  writeFileSync(binary, bytes);
  const killed: Array<[number, NodeJS.Signals]> = [];
  try {
    writeFileSync(join(dir, 'cloudflared.pid'), '6161\n');
    const running = supervisor(dir, binary, {
      digest: sha256Bytes(bytes),
      platform: 'win32',
      readToken: () => TOKEN,
      alive: (pid) => pid === 6161,
      imageOf: () => binary.toUpperCase(),
      killPid: (pid, signal) => {
        killed.push([pid, signal]);
      },
      createJob: () => null,
    });
    running.sync();
    assert.deepEqual(killed, [[6161, 'SIGTERM']]);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('a line that arrives after exit is kept when the child closes', () => {
  const dir = mkdtempSync(join(tmpdir(), 'cfld-close-'));
  const binary = join(dir, 'cloudflared');
  const bytes = Buffer.from('close-fixture');
  writeFileSync(binary, bytes);
  const logs: string[] = [];
  const fake = fakeSpawn();
  const timers: number[] = [];
  try {
    const running = supervisor(dir, binary, {
      digest: sha256Bytes(bytes),
      spawnImpl: fake.spawn,
      readToken: () => TOKEN,
      logs,
      schedule(fn, ms) {
        timers.push(ms);
        return { cancel() { void fn; } };
      },
    });
    running.sync();
    const child = fake.children[0];
    assert.ok(child);
    child.exitOnly();
    assert.equal(timers.length, 0);
    child.push('after-exit trailing\n');
    child.push('partial-tail');
    assert.equal(logs.some((line) => line.includes('after-exit trailing')), true);
    assert.equal(logs.some((line) => line.includes('partial-tail')), false);
    child.exit();
    assert.equal(logs.some((line) => line.includes('partial-tail')), true);
    assert.equal(timers[0], 1000);
    assert.equal(running.remote(), 'down');
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('a token split across two reads is redacted with the completed line', () => {
  const dir = mkdtempSync(join(tmpdir(), 'cfld-line-'));
  const binary = join(dir, 'cloudflared');
  const bytes = Buffer.from('line-buffer-fixture');
  writeFileSync(binary, bytes);
  const logs: string[] = [];
  const fake = fakeSpawn();
  const cut = Math.floor(TOKEN.length / 2);
  try {
    const running = supervisor(dir, binary, {
      digest: sha256Bytes(bytes),
      spawnImpl: fake.spawn,
      readToken: () => TOKEN,
      logs,
    });
    running.sync();
    fake.children[0]?.push(`prefix ${TOKEN.slice(0, cut)}`);
    assert.equal(logs.join('\n').includes(TOKEN.slice(0, cut)), false);
    fake.children[0]?.push(`${TOKEN.slice(cut)} suffix\n`);
    const text = logs.join('\n');
    assert.equal(text.includes(TOKEN), false);
    assert.equal(text.includes('[redacted]'), true);
    assert.equal(text.includes('prefix'), true);
    assert.equal(text.includes('suffix'), true);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('a non-executable binary does not crash and schedules a restart', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'cfld-mode-'));
  const binary = join(dir, 'cloudflared');
  const bytes = Buffer.from('not-executable-fixture');
  writeFileSync(binary, bytes);
  chmodSync(binary, 0o644);
  const crashes: unknown[] = [];
  const onCrash = (error: unknown) => {
    crashes.push(error);
  };
  process.on('uncaughtException', onCrash);
  const waits: number[] = [];
  try {
    const running = supervisor(dir, binary, {
      digest: sha256Bytes(bytes),
      readToken: () => TOKEN,
      schedule(fn, ms) {
        waits.push(ms);
        return { cancel() { void fn; } };
      },
    });
    running.sync();
    await new Promise((resolve) => setTimeout(resolve, 50));
    assert.equal(crashes.length, 0);
    assert.equal(running.remote(), 'down');
    assert.equal(existsSync(join(dir, 'cloudflared.pid')), false);
    assert.equal(waits[0], 1000);
  } finally {
    process.off('uncaughtException', onCrash);
    rmSync(dir, { recursive: true, force: true });
  }
});

function darwinCodesign(args: readonly string[]): { code: number; stdout: string; stderr: string } {
  if (args[0] === '--verify') return { code: 0, stdout: '', stderr: '' };
  const target = String(args[args.length - 1] ?? '');
  const team = target.includes('cloudflared') ? '68WVV388M8' : 'HALTEAM1234';
  return { code: 0, stdout: '', stderr: `TeamIdentifier=${team}\nflags=0x10000(runtime)\n` };
}

function supervisor(
  dir: string,
  binary: string,
  options: {
    digest: string;
    spawnImpl?: SpawnCloudflared;
    readToken: () => string | null;
    logs?: string[];
    parentEnv?: NodeJS.ProcessEnv;
    platform?: NodeJS.Platform;
    now?: () => number;
    schedule?: (fn: () => void, ms: number) => { cancel(): void };
    alive?: (pid: number) => boolean;
    imageOf?: (pid: number) => string | null;
    killPid?: (pid: number, signal: NodeJS.Signals) => void;
    codesign?: (args: readonly string[]) => { code: number; stdout: string; stderr: string };
    createJob?: () => { assign(pid: number): boolean; close(): void } | null;
  },
) {
  const logs = options.logs ?? [];
  return createCloudflaredSupervisor({
    binaryPath: binary,
    dataDir: dir,
    platform: options.platform ?? 'linux',
    arch: 'x64',
    log: {
      info: (message) => logs.push(message),
      warn: (message) => logs.push(message),
      error: (message) => logs.push(message),
    },
    readToken: options.readToken,
    parentEnv: options.parentEnv,
    expectedDigest: options.digest,
    spawnImpl: options.spawnImpl,
    now: options.now,
    schedule: options.schedule,
    alive: options.alive,
    imageOf: options.imageOf,
    killPid: options.killPid,
    codesign: options.codesign,
    createJob: options.createJob,
  });
}

function fakeSpawn(): { spawn: SpawnCloudflared; calls: Array<{ command: string; args: readonly string[]; options: { shell: false; env: NodeJS.ProcessEnv } }>; children: FakeChild[] } {
  const calls: Array<{ command: string; args: readonly string[]; options: { shell: false; env: NodeJS.ProcessEnv } }> = [];
  const children: FakeChild[] = [];
  const spawn: SpawnCloudflared = (command, args, options) => {
    calls.push({ command, args, options });
    const out: Array<(chunk: Buffer) => void> = [];
    const err: Array<(chunk: Buffer) => void> = [];
    const exitListeners: Array<(code: number | null, signal: NodeJS.Signals | null) => void> = [];
    const closeListeners: Array<(code: number | null, signal: NodeJS.Signals | null) => void> = [];
    const child: FakeChild = {
      pid: 4100 + children.length,
      exitCode: null,
      signalCode: null,
      stdout: { on(_event, listener) { out.push(listener); } },
      stderr: { on(_event, listener) { err.push(listener); } },
      kill() {
        return true;
      },
      once(event, listener) {
        if (event === 'exit') exitListeners.push(listener as (code: number | null, signal: NodeJS.Signals | null) => void);
        if (event === 'close') closeListeners.push(listener as (code: number | null, signal: NodeJS.Signals | null) => void);
      },
      push(text) {
        for (const listener of out) listener(Buffer.from(text));
      },
      exitOnly() {
        for (const listener of exitListeners) listener(0, null);
      },
      exit() {
        child.exitCode = 0;
        for (const listener of closeListeners) listener(0, null);
      },
    };
    children.push(child);
    return child;
  };
  return { spawn, calls, children };
}

type FakeChild = CloudflaredChild & { push(text: string): void; exit(): void; exitOnly(): void };

function wildcardListeners(ports: number[]): number[] {
  const found: number[] = [];
  for (const name of ['/proc/net/tcp', '/proc/net/tcp6']) {
    let text = '';
    try {
      text = readFileSync(name, 'utf8');
    } catch {
      continue;
    }
    for (const line of text.split('\n').slice(1)) {
      const parts = line.trim().split(/\s+/);
      const local = parts[1];
      const state = parts[3];
      if (!local || state !== '0A') continue;
      const [ip, portHex] = local.split(':');
      const port = Number.parseInt(portHex ?? '', 16);
      if (ip === '00000000' && ports.includes(port)) found.push(port);
    }
  }
  return found;
}

function get(port: number, host: string, path: string): Promise<{ status: number; body: string }> {
  return new Promise((resolve, reject) => {
    const req = httpRequest({ hostname: '127.0.0.1', port, path, headers: { host, connection: 'close' } }, (res) => {
      const chunks: Buffer[] = [];
      res.on('data', (chunk: Buffer) => chunks.push(chunk));
      res.on('end', () => resolve({ status: res.statusCode ?? 0, body: Buffer.concat(chunks).toString('utf8') }));
    });
    req.on('error', reject);
    req.end();
  });
}

function threePorts(): Promise<{ localPort: number; tunnelPort: number; lanPort: number }> {
  return import('node:net').then(async ({ createServer }) => {
    const take = () =>
      new Promise<number>((resolve, reject) => {
        const server = createServer();
        server.listen(0, '127.0.0.1', () => {
          const address = server.address();
          const port = address && typeof address === 'object' ? address.port : 0;
          server.close(() => resolve(port));
        });
        server.on('error', reject);
      });
    return { localPort: await take(), tunnelPort: await take(), lanPort: await take() };
  });
}
