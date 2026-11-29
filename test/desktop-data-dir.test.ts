import assert from 'node:assert/strict';
import { chmodSync, existsSync, lstatSync, mkdirSync, readdirSync, readFileSync, readlinkSync, symlinkSync, writeFileSync } from 'node:fs';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, win32 } from 'node:path';
import test from 'node:test';
import { requireDesktopSqlite } from '../src/config-file.js';
import { assertNoTrialFiles, bindDesktopUserData, desktopFs, finalPathSegment, resolveDesktopDataDir, type DesktopFs } from '../src/desktop/data-dir.js';
import { readPin, saveDesktopPin } from '../src/pin.js';
import { writeTunnelFields } from '../src/desktop/tunnel-config.js';
import { startDesktop } from '../src/desktop/runtime.js';
import { envPrefixes } from '../src/packaging/retired.js';

const root = join(import.meta.dirname, '..', '..');

test('desktop defaults end in theClockPoker', () => {
  const source = readFileSync(join(root, 'src/desktop/data-dir.ts'), 'utf8');
  assert.match(source, /THECLOCKPOKER_DATA_DIR/);
  const home = join(tmpdir(), 'room');
  const darwin = resolveDesktopDataDir({ APPDATA: '/nope' }, 'darwin', home);
  assert.equal(darwin, join(home, 'Library', 'Application Support', 'theClockPoker'));
  assert.equal(finalPathSegment(darwin, 'darwin'), 'theClockPoker');
  const windows = resolveDesktopDataDir(
    {
      APPDATA: join(home, 'Roaming'),
      PROGRAMDATA: join(home, 'ProgramData'),
      LOCALAPPDATA: join(home, 'Local'),
    },
    'win32',
    home,
  );
  assert.equal(windows, win32.join(home, 'Local', 'theClockPoker'));
  assert.equal(finalPathSegment(windows, 'win32'), 'theClockPoker');
  assert.equal(
    resolveDesktopDataDir({ THECLOCKPOKER_DATA_DIR: '/tmp/custom-clock' }, 'darwin', home),
    '/tmp/custom-clock',
  );
});

test('desktop ignores a retired data-dir environment variable', async () => {
  for (const prefix of envPrefixes()) {
    const rootDir = mkdtempSync(join(tmpdir(), 'theclockpoker-retired-'));
    const retiredDir = join(rootDir, 'retired');
    const home = join(rootDir, 'home');
    mkdirSync(retiredDir);
    mkdirSync(home);
    const marker = Buffer.from(`marker-${prefix}`);
    writeFileSync(join(retiredDir, 'marker.bin'), marker);
    const { local, tunnel, lan } = await reservePorts();
    const name = `${prefix.toLowerCase()}data_dir`;
    try {
      const running = await startDesktop({
        env: {
          [name]: retiredDir,
          THECLOCKPOKER_LOCAL_PORT: String(local),
          THECLOCKPOKER_TUNNEL_PORT: String(tunnel),
          THECLOCKPOKER_LAN_PORT: String(lan),
        },
        platform: 'linux',
        home,
      });
      await running.close();
      assert.deepEqual(readFileSync(join(retiredDir, 'marker.bin')), marker);
      assert.equal(existsSync(join(retiredDir, 'theclockpoker.sqlite')), false);
      assert.equal(existsSync(join(home, '.local', 'share', 'theClockPoker', 'theclockpoker.sqlite')), true);
    } finally {
      rmSync(rootDir, { recursive: true, force: true });
    }
  }
});

test('desktop ignores an upper-case retired data-dir name', () => {
  for (const prefix of envPrefixes()) {
    const name = `${prefix}DATA_DIR`;
    const home = join(tmpdir(), 'room');
    const resolved = resolveDesktopDataDir({ [name]: '/tmp/retired-upper' }, 'linux', home);
    assert.equal(resolved, join(home, '.local', 'share', 'theClockPoker'));
  }
});

test('empty LOCALAPPDATA on Windows refuses start', () => {
  const home = join(tmpdir(), 'room');
  const env = { APPDATA: join(home, 'Roaming'), PROGRAMDATA: join(home, 'ProgramData') };
  assert.throws(() => resolveDesktopDataDir(env, 'win32', home), /LOCALAPPDATA/);
  assert.throws(() => resolveDesktopDataDir({ ...env, LOCALAPPDATA: '' }, 'win32', home), /LOCALAPPDATA/);
  assert.throws(() => resolveDesktopDataDir({ ...env, LOCALAPPDATA: '   ' }, 'win32', home), /LOCALAPPDATA/);
});

test('a neighboring trial folder is not opened', async () => {
  const rootDir = mkdtempSync(join(tmpdir(), 'theclockpoker-data-'));
  const trial = join(rootDir, 'trial');
  const desktop = join(rootDir, 'desk');
  mkdirSync(trial);
  const marker = Buffer.from('trial-marker-do-not-open');
  const clock = Buffer.from('not-a-real-clock-db');
  writeFileSync(join(trial, 'marker.txt'), marker);
  writeFileSync(join(trial, 'clock.db'), clock);
  const { local, tunnel, lan } = await reservePorts();
  try {
    const running = await startDesktop({
      env: {
        THECLOCKPOKER_DATA_DIR: desktop,
        THECLOCKPOKER_LOCAL_PORT: String(local),
        THECLOCKPOKER_TUNNEL_PORT: String(tunnel),
        THECLOCKPOKER_LAN_PORT: String(lan),
        LAN: '1',
      },
      platform: 'linux',
      home: rootDir,
    });
    try {
      assert.deepEqual(readFileSync(join(trial, 'marker.txt')), marker);
      assert.deepEqual(readFileSync(join(trial, 'clock.db')), clock);
      const { existsSync } = await import('node:fs');
      assert.equal(existsSync(join(trial, 'theclockpoker.sqlite')), false);
      assert.equal(existsSync(join(desktop, 'theclockpoker.sqlite')), true);
      const count = running.db.prepare('SELECT COUNT(*) AS n FROM sessions').get() as { n: number };
      assert.equal(count.n, 0);
    } finally {
      await running.close();
    }
  } finally {
    rmSync(rootDir, { recursive: true, force: true });
  }
});

test('startup refuses each trial clock file and does not read config.json', async () => {
  for (const name of ['clock.db', 'clock.db-wal', 'clock.db-shm'] as const) {
    const dir = mkdtempSync(join(tmpdir(), 'theclockpoker-trial-'));
    const payload = Buffer.from(`trial-bytes-${name}`);
    const config = Buffer.from('{"canary":"do-not-read"}\n');
    const configPath = join(dir, 'config.json');
    writeFileSync(join(dir, name), payload);
    writeFileSync(configPath, config);
    const before = snapshot(dir);
    chmodSync(configPath, 0);
    const { local, tunnel, lan } = await reservePorts();
    try {
      await assert.rejects(
        () => startDesktop({
          env: {
            THECLOCKPOKER_DATA_DIR: dir,
            THECLOCKPOKER_LOCAL_PORT: String(local),
            THECLOCKPOKER_TUNNEL_PORT: String(tunnel),
            THECLOCKPOKER_LAN_PORT: String(lan),
          },
          platform: 'linux',
          home: dir,
        }),
        (error: unknown) => {
          const message = error instanceof Error ? error.message : String(error);
          assert.match(message, new RegExp(`Refusing to start: data directory contains ${name}`));
          assert.equal(/EACCES|EPERM|permission/i.test(message), false);
          return true;
        },
      );
      assert.equal(existsSync(join(dir, 'theclockpoker.sqlite')), false);
    } finally {
      chmodSync(configPath, 0o600);
      assert.deepEqual(snapshot(dir), before);
      rmSync(dir, { recursive: true, force: true });
    }
  }
  const both = mkdtempSync(join(tmpdir(), 'theclockpoker-both-'));
  const db = Buffer.from('both-db');
  const wal = Buffer.from('both-wal');
  const bothConfig = Buffer.from('{"canary":"both"}\n');
  writeFileSync(join(both, 'clock.db'), db);
  writeFileSync(join(both, 'clock.db-wal'), wal);
  writeFileSync(join(both, 'config.json'), bothConfig);
  const before = snapshot(both);
  const reserved = await reservePorts();
  try {
    await assert.rejects(
      () => startDesktop({
        env: {
          THECLOCKPOKER_DATA_DIR: both,
          THECLOCKPOKER_LOCAL_PORT: String(reserved.local),
          THECLOCKPOKER_TUNNEL_PORT: String(reserved.tunnel),
          THECLOCKPOKER_LAN_PORT: String(reserved.lan),
        },
        platform: 'linux',
        home: both,
      }),
      /clock\.db/,
    );
    assert.deepEqual(snapshot(both), before);
  } finally {
    rmSync(both, { recursive: true, force: true });
  }
});

test('only a wal or shm trial file refuses startup', () => {
  for (const name of ['clock.db-wal', 'clock.db-shm']) {
    const dir = mkdtempSync(join(tmpdir(), 'theclockpoker-one-'));
    writeFileSync(join(dir, name), Buffer.from(`only-${name}`));
    try {
      assert.throws(() => assertNoTrialFiles(dir, 'linux'), new RegExp(`contains ${name}`));
      assert.equal(existsSync(join(dir, 'theclockpoker.sqlite')), false);
      assert.equal(existsSync(join(dir, 'config.json')), false);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  }
});

test('macOS and Windows match trial file names without case', () => {
  const dir = mkdtempSync(join(tmpdir(), 'theclockpoker-case-'));
  writeFileSync(join(dir, 'CLOCK.DB-WAL'), Buffer.from('wal'));
  try {
    assert.throws(() => assertNoTrialFiles(dir, 'darwin'), /contains CLOCK\.DB-WAL/);
    assert.throws(() => assertNoTrialFiles(dir, 'win32'), /contains CLOCK\.DB-WAL/);
    assert.equal(assertNoTrialFiles(dir, 'linux'), dir);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('a missing data directory is allowed', () => {
  const dir = mkdtempSync(join(tmpdir(), 'theclockpoker-list-'));
  const missing = join(dir, 'absent');
  assert.equal(assertNoTrialFiles(missing, 'linux'), missing);
  rmSync(dir, { recursive: true, force: true });
});

test('a listing error other than ENOENT refuses startup', (t) => {
  if (process.getuid?.() === 0) {
    t.skip('EACCES is not observable when the process uid is 0');
    return;
  }
  const dir = mkdtempSync(join(tmpdir(), 'theclockpoker-list-'));
  chmodSync(dir, 0);
  try {
    assert.throws(() => assertNoTrialFiles(dir, 'linux'), /cannot list data directory \(EACCES\)/);
  } finally {
    chmodSync(dir, 0o700);
    rmSync(dir, { recursive: true, force: true });
  }
});

test('SEC-17 a lone config.json refuses both starts and is only listed', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'theclockpoker-lone-'));
  const secret = 'lone-config-secret-9f3c';
  const configPath = join(dir, 'config.json');
  writeFileSync(configPath, `{"canary":"${secret}"}\n`);
  try {
    await refuseBothStarts(dir, configPath, secret);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('SEC-17 a config.json symlink or directory refuses both starts and is only listed', async () => {
  const secret = 'kind-secret-9f3c';
  for (const kind of ['symlink', 'directory'] as const) {
    const dir = mkdtempSync(join(tmpdir(), 'theclockpoker-kind-'));
    const configPath = join(dir, 'config.json');
    if (kind === 'symlink') symlinkSync(join(dir, 'missing-target'), configPath);
    if (kind === 'directory') {
      mkdirSync(configPath);
      writeFileSync(join(configPath, 'inside.txt'), secret);
    }
    try {
      await refuseBothStarts(dir, configPath, secret);
      if (kind === 'directory') assert.equal(readFileSync(join(configPath, 'inside.txt'), 'utf8'), secret);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  }
});

test('SEC-17 case folding follows the injected platform', async () => {
  const configOnly = mkdtempSync(join(tmpdir(), 'theclockpoker-casecfg-'));
  writeFileSync(join(configOnly, 'CONFIG.JSON'), '{"canary":"unread"}\n');
  const foldedSqlite = mkdtempSync(join(tmpdir(), 'theclockpoker-casesql-'));
  writeFileSync(join(foldedSqlite, 'config.json'), '{}\n');
  writeFileSync(join(foldedSqlite, 'THECLOCKPOKER.SQLITE'), Buffer.from('db'));
  const foldedClock = mkdtempSync(join(tmpdir(), 'theclockpoker-caseclk-'));
  writeFileSync(join(foldedClock, 'CLOCK.DB'), Buffer.from('trial'));
  writeFileSync(join(foldedClock, 'Clock.db-shm'), Buffer.from('shm'));
  try {
    for (const platform of ['darwin', 'win32'] as const) {
      const recorded = recordingFs();
      const { local, tunnel, lan } = await reservePorts();
      await assert.rejects(
        () => startDesktop({
          env: {
            THECLOCKPOKER_DATA_DIR: configOnly,
            THECLOCKPOKER_LOCAL_PORT: String(local),
            THECLOCKPOKER_TUNNEL_PORT: String(tunnel),
            THECLOCKPOKER_LAN_PORT: String(lan),
          },
          platform,
          home: configOnly,
          fs: recorded.fs,
        }),
        (error: unknown) => {
          const message = error instanceof Error ? error.message : String(error);
          assert.ok(message.includes(join(configOnly, 'CONFIG.JSON')));
          assert.ok(message.includes('Upgrading a CLI or trial install'));
          return true;
        },
      );
      assertListingOnly(recorded.calls, configOnly, join(configOnly, 'CONFIG.JSON'));
      assert.equal(assertNoTrialFiles(foldedSqlite, platform), foldedSqlite);
      assert.throws(() => assertNoTrialFiles(foldedClock, platform), /CLOCK\.DB/);
    }
    assert.equal(assertNoTrialFiles(configOnly, 'linux'), configOnly);
    assert.throws(() => assertNoTrialFiles(foldedSqlite, 'linux'), /config\.json/);
    assert.equal(assertNoTrialFiles(foldedClock, 'linux'), foldedClock);
    const { local, tunnel, lan } = await reservePorts();
    const running = await startDesktop({
      env: {
        THECLOCKPOKER_DATA_DIR: configOnly,
        THECLOCKPOKER_LOCAL_PORT: String(local),
        THECLOCKPOKER_TUNNEL_PORT: String(tunnel),
        THECLOCKPOKER_LAN_PORT: String(lan),
      },
      platform: 'linux',
      home: configOnly,
    });
    await running.close();
    const names = readdirSync(configOnly);
    assert.equal(names.includes('theclockpoker.sqlite'), true);
    assert.equal(names.includes('config.json'), false);
    assert.equal(names.includes('CONFIG.JSON'), true);
    assert.equal(readFileSync(join(configOnly, 'CONFIG.JSON'), 'utf8'), '{"canary":"unread"}\n');
  } finally {
    rmSync(configOnly, { recursive: true, force: true });
    rmSync(foldedSqlite, { recursive: true, force: true });
    rmSync(foldedClock, { recursive: true, force: true });
  }
});

test('SEC-17 two starts on an empty directory succeed with no PIN', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'theclockpoker-two-'));
  try {
    for (const _attempt of [1, 2]) {
      const { local, tunnel, lan } = await reservePorts();
      const running = await startDesktop({
        env: {
          THECLOCKPOKER_DATA_DIR: dir,
          THECLOCKPOKER_LOCAL_PORT: String(local),
          THECLOCKPOKER_TUNNEL_PORT: String(tunnel),
          THECLOCKPOKER_LAN_PORT: String(lan),
        },
        platform: 'linux',
        home: dir,
      });
      assert.equal(existsSync(join(dir, 'theclockpoker.sqlite')), true);
      assert.equal(existsSync(join(dir, 'config.json')), false);
      assert.equal(readPin(join(dir, 'config.json')), null);
      await running.close();
    }
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('SEC-17 a file, symlink, or directory counts for config, sqlite, and clock names', () => {
  const watched = ['config.json', 'theclockpoker.sqlite', 'clock.db', 'clock.db-wal', 'clock.db-shm'] as const;
  for (const name of watched) {
    for (const kind of ['file', 'symlink', 'directory'] as const) {
      const dir = mkdtempSync(join(tmpdir(), 'theclockpoker-entry-'));
      const entry = join(dir, name);
      try {
        if (kind === 'file') writeFileSync(entry, `bytes-${name}`);
        if (kind === 'symlink') symlinkSync('missing-target', entry);
        if (kind === 'directory') {
          mkdirSync(entry);
          writeFileSync(join(entry, 'inside.txt'), 'inner');
        }
        const recorded = recordingFs();
        if (name === 'config.json') {
          assert.throws(() => assertNoTrialFiles(dir, 'linux', recorded.fs), /Upgrading a CLI or trial install/);
        } else if (name === 'theclockpoker.sqlite') {
          assert.equal(assertNoTrialFiles(dir, 'linux', recorded.fs), dir);
          writeFileSync(join(dir, 'config.json'), '{}\n');
          const beside = recordingFs();
          assert.equal(assertNoTrialFiles(dir, 'linux', beside.fs), dir);
          assertListingOnly(beside.calls, dir, join(dir, 'config.json'));
        } else {
          assert.throws(() => assertNoTrialFiles(dir, 'linux', recorded.fs), new RegExp(name.split('.').join('\\.')));
        }
        assertListingOnly(recorded.calls, dir, entry);
      } finally {
        rmSync(dir, { recursive: true, force: true });
      }
    }
  }
  const typed = mkdtempSync(join(tmpdir(), 'theclockpoker-dirent-'));
  writeFileSync(join(typed, 'config.json'), '{}\n');
  try {
    const calls: { method: string; args: unknown[] }[] = [];
    assert.throws(
      () => assertNoTrialFiles(typed, 'linux', {
        ...desktopFs,
        readdirSync(dir) {
          calls.push({ method: 'readdirSync', args: [dir, { withFileTypes: true }] });
          return readdirSync(dir, { withFileTypes: true });
        },
      }),
      /Upgrading a CLI or trial install/,
    );
    assertListingOnly(calls, typed, join(typed, 'config.json'));
  } finally {
    rmSync(typed, { recursive: true, force: true });
  }
});

test('startup logs each ignored retired variable name and not its value', async () => {
  const secret = 'retired-value-9f3c1d9e';
  const names = envPrefixes().map((prefix) => `${prefix.toLowerCase()}data_dir`);
  const dir = mkdtempSync(join(tmpdir(), 'theclockpoker-env-'));
  const logs: string[] = [];
  const { local, tunnel, lan } = await reservePorts();
  const env: NodeJS.ProcessEnv = {
    THECLOCKPOKER_DATA_DIR: dir,
    THECLOCKPOKER_LOCAL_PORT: String(local),
    THECLOCKPOKER_TUNNEL_PORT: String(tunnel),
    THECLOCKPOKER_LAN_PORT: String(lan),
  };
  for (const name of names) env[name] = secret;
  try {
    const running = await startDesktop({
      env,
      platform: 'linux',
      home: dir,
      log: {
        info(message) { logs.push(message); },
        warn(message) { logs.push(message); },
        error(message) { logs.push(message); },
      },
    });
    await running.close();
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
  const text = logs.join('\n');
  assert.equal(text.includes(secret), false);
  for (const name of names) {
    assert.equal(logs.filter((line) => line.includes(name)).length, 1, name);
  }
});

test('the trial guard runs before Electron binds userData', () => {
  const dir = mkdtempSync(join(tmpdir(), 'theclockpoker-order-'));
  writeFileSync(join(dir, 'clock.db'), Buffer.from('trial'));
  const calls: string[] = [];
  try {
    assert.throws(
      () => bindDesktopUserData({
        setName() { calls.push('setName'); },
        setPath() { calls.push('setPath'); },
      }, { THECLOCKPOKER_DATA_DIR: dir }, 'linux', dir),
      /clock\.db/,
    );
    assert.deepEqual(calls, []);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('config writers do not create config.json before the sqlite exists', () => {
  const dir = mkdtempSync(join(tmpdir(), 'theclockpoker-writer-'));
  const config = join(dir, 'config.json');
  requireDesktopSqlite();
  try {
    assert.throws(() => saveDesktopPin(config, '135790'), /theclockpoker\.sqlite/);
    assert.throws(
      () => writeTunnelFields(config, { teamDomain: 'room', audienceTag: 'audTag1', displayPublic: false }),
      /theclockpoker\.sqlite/,
    );
    assert.equal(existsSync(config), false);
    writeFileSync(join(dir, 'theclockpoker.sqlite'), Buffer.from('db'));
    saveDesktopPin(config, '135790');
    assert.equal(existsSync(join(dir, 'theclockpoker.sqlite')), true);
    assert.equal(existsSync(config), true);
  } finally {
    requireDesktopSqlite(false);
    rmSync(dir, { recursive: true, force: true });
  }
});

type DirSnapshot = {
  name: string;
  size: number;
  mtimeMs: number;
  bytes: Buffer | string;
  children?: DirSnapshot[];
};

function snapshot(dir: string): DirSnapshot[] {
  return readdirSync(dir).sort().map((name) => {
    const full = join(dir, name);
    const stat = lstatSync(full);
    if (stat.isSymbolicLink()) {
      return { name, size: stat.size, mtimeMs: stat.mtimeMs, bytes: readlinkSync(full) };
    }
    if (stat.isDirectory()) {
      return { name, size: stat.size, mtimeMs: stat.mtimeMs, bytes: Buffer.alloc(0), children: snapshot(full) };
    }
    return { name, size: stat.size, mtimeMs: stat.mtimeMs, bytes: readFileSync(full) };
  });
}

function assertListingOnly(
  calls: { method: string; args: unknown[] }[],
  dir: string,
  configPath: string,
): void {
  const forbidden = ['open', 'openSync', 'read', 'readSync', 'readFile', 'readFileSync', 'stat', 'statSync', 'lstat', 'lstatSync', 'createReadStream'];
  assert.ok(calls.length > 0);
  for (const call of calls) {
    assert.ok(call.method === 'readdir' || call.method === 'readdirSync', call.method);
    assert.equal(call.args[0], dir);
    assert.notEqual(call.args[0], configPath);
    const options = call.args[1] as { recursive?: boolean } | undefined;
    assert.notEqual(options?.recursive, true);
    assert.equal(forbidden.includes(call.method), false);
  }
}

function recordingFs(): { fs: DesktopFs; calls: { method: string; args: unknown[] }[] } {
  const calls: { method: string; args: unknown[] }[] = [];
  const fs = {} as DesktopFs;
  for (const method of Object.keys(desktopFs) as (keyof DesktopFs)[]) {
    const original = desktopFs[method] as (...args: never[]) => unknown;
    (fs as Record<keyof DesktopFs, (...args: never[]) => unknown>)[method] = (...args: never[]) => {
      calls.push({ method, args });
      return original(...args);
    };
  }
  return { fs, calls };
}

async function refuseBothStarts(dir: string, configPath: string, secret: string): Promise<void> {
  const before = snapshot(dir);
  const bound: string[] = [];
  const bindSpy = recordingFs();
  assert.throws(
    () => bindDesktopUserData({
      setName() { bound.push('setName'); },
      setPath() { bound.push('setPath'); },
    }, { THECLOCKPOKER_DATA_DIR: dir }, 'linux', dir, bindSpy.fs),
    (error: unknown) => {
      const message = error instanceof Error ? error.message : String(error);
      assert.ok(message.includes(configPath), message);
      assert.ok(message.includes('Upgrading a CLI or trial install'), message);
      assert.equal(message.includes(secret), false);
      return true;
    },
  );
  assert.deepEqual(bound, []);
  assertListingOnly(bindSpy.calls, dir, configPath);
  assert.deepEqual(snapshot(dir), before);
  const recorded = recordingFs();
  for (let attempt = 1; attempt <= 2; attempt += 1) {
    const { local, tunnel, lan } = await reservePorts();
    await assert.rejects(
      () => startDesktop({
        env: {
          THECLOCKPOKER_DATA_DIR: dir,
          THECLOCKPOKER_LOCAL_PORT: String(local),
          THECLOCKPOKER_TUNNEL_PORT: String(tunnel),
          THECLOCKPOKER_LAN_PORT: String(lan),
        },
        platform: 'linux',
        home: dir,
        fs: recorded.fs,
      }),
      (error: unknown) => {
        const message = error instanceof Error ? error.message : String(error);
        assert.ok(message.includes(configPath), message);
        assert.ok(message.includes('Upgrading a CLI or trial install'), message);
        assert.equal(message.includes(secret), false);
        return true;
      },
    );
    assert.deepEqual(snapshot(dir), before);
    assert.equal(recorded.calls.filter((call) => call.method === 'readdirSync').length, attempt);
    assertListingOnly(recorded.calls, dir, configPath);
  }
}

async function reservePorts(): Promise<{ local: number; tunnel: number; lan: number }> {
  const { createServer } = await import('node:net');
  const servers: import('node:net').Server[] = [];
  const open = () =>
    new Promise<void>((resolve, reject) => {
      const server = createServer();
      servers.push(server);
      server.on('error', reject);
      server.listen(0, '127.0.0.1', () => resolve());
    });
  try {
    await open();
    await open();
    await open();
    const ports = servers.map((server) => {
      const address = server.address();
      return address && typeof address === 'object' ? address.port : 0;
    });
    if (ports.some((port) => port === 0) || new Set(ports).size !== ports.length) {
      throw new Error('listeners did not bind three distinct ephemeral ports');
    }
    return { local: ports[0] ?? 0, tunnel: ports[1] ?? 0, lan: ports[2] ?? 0 };
  } finally {
    await Promise.all(servers.map((server) => new Promise<void>((done) => server.close(() => done()))));
  }
}
