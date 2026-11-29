import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, join } from 'node:path';
import test from 'node:test';
import { bindHost, lanEnabled, resolvePort } from '../src/bind.js';
import { resolveDataDir } from '../src/paths.js';
import { makeApp } from './helpers.js';
import { envPrefixes } from '../src/packaging/retired.js';
import { cliBindFailure, fixedPorts } from './helpers/fixed-ports.js';

test('no-flag start binds 127.0.0.1 and never 0.0.0.0', async () => {
  assert.equal(lanEnabled(['node', 'dist/server.js'], {}), false);
  assert.equal(bindHost(false), '127.0.0.1');
  assert.notEqual(bindHost(false), '0.0.0.0');
  const fx = makeApp({ lan: false });
  try {
    await fx.app.listen(0);
    const address = fx.app.fastify.server.address();
    assert.equal(address && typeof address === 'object' ? address.address : '', '127.0.0.1');
  } finally {
    await fx.cleanup();
  }
});

test('LAN flag is only --lan or LAN=1', () => {
  assert.equal(lanEnabled(['node', 'server.js', '--lan'], {}), true);
  assert.equal(lanEnabled(['node', 'server.js'], { LAN: '1' }), true);
  assert.equal(lanEnabled(['node', 'server.js'], { LAN: 'true' }), false);
  assert.equal(lanEnabled(['node', 'server.js'], { LAN: '0' }), false);
  assert.equal(bindHost(true), '0.0.0.0');
  assert.throws(() => resolvePort({ PORT: '0' }));
  assert.throws(() => resolvePort({ PORT: '5000' }));
  assert.throws(() => resolvePort({ PORT: '7000' }));
  assert.equal(resolvePort({}), 8080);
});

test('LAN is not read from sqlite or config', async () => {
  const source = readFileSync(new URL('../../src/bind.ts', import.meta.url), 'utf8');
  assert.match(source, /--lan/);
  assert.match(source, /LAN === '1'/);
  assert.doesNotMatch(source, /better-sqlite|readFileSync|configFile/);
  const fx = makeApp({ lan: lanEnabled(['node', 'server.js'], {}) });
  try {
    fx.app.db.prepare(`INSERT INTO settings (key, value) VALUES ('lan', '1')`).run();
    assert.equal(fx.app.lan, false);
    await fx.app.listen(0);
    const address = fx.app.fastify.server.address();
    assert.equal(address && typeof address === 'object' ? address.address : '', '127.0.0.1');
  } finally {
    await fx.cleanup();
  }
});

test('data dir uses path.join and can be overridden', () => {
  const home = join(tmpdir(), 'room');
  assert.equal(
    resolveDataDir({}, 'darwin', home),
    join(home, 'Library', 'Application Support', 'theclockpoker-high-hand-clock'),
  );
  assert.equal(resolveDataDir({ THECLOCKPOKER_DATA_DIR: '/tmp/clock-data' }, 'darwin', home), '/tmp/clock-data');
  assert.equal(
    basename(resolveDataDir({ XDG_DATA_HOME: '/var/xdg' }, 'linux', home)),
    'theclockpoker-high-hand-clock',
  );
  assert.ok(resolveDataDir({ XDG_DATA_HOME: '/var/xdg' }, 'linux', home).includes(`${join('/var/xdg', 'theclockpoker-high-hand-clock')}`));
  const windows = resolveDataDir({ APPDATA: 'D:\\Roaming' }, 'win32', join(home, 'win')).replace(/\\/g, '/');
  assert.equal(basename(windows), 'theclockpoker-high-hand-clock');
  assert.ok(windows.includes('D:/Roaming') || windows.includes('D:\\Roaming'.replace(/\\/g, '/')));
  for (const prefix of envPrefixes()) {
    assert.equal(
      resolveDataDir({ [`${prefix}DATA_DIR`]: '/tmp/ignored-retired' }, 'darwin', home),
      join(home, 'Library', 'Application Support', 'theclockpoker-high-hand-clock'),
    );
  }
});

test('CLI startup warns once per retired variable and omits the value', async () => {
  const secret = 'cli-retired-secret-9f3c';
  const dir = mkdtempSync(join(tmpdir(), 'theclockpoker-cli-'));
  const names = envPrefixes().map((prefix) => `${prefix.toLowerCase()}data_dir`);
  const port = String(fixedPorts.cliRetiredEnv);
  const env: NodeJS.ProcessEnv = {
    ...process.env,
    THECLOCKPOKER_DATA_DIR: dir,
    PORT: port,
  };
  for (const name of names) env[name] = secret;
  const child = spawn(process.execPath, [join(import.meta.dirname, '..', 'src', 'server.js')], {
    env,
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  let output = '';
  child.stdout?.on('data', (chunk: Buffer) => { output += chunk.toString('utf8'); });
  child.stderr?.on('data', (chunk: Buffer) => { output += chunk.toString('utf8'); });
  try {
    const ready = await new Promise<string>((resolve, reject) => {
      const timer = setTimeout(() => {
        child.kill('SIGKILL');
        reject(new Error(cliBindFailure(fixedPorts.cliRetiredEnv, output)));
      }, 15000);
      const watch = () => {
        if (!output.includes('Bound:')) return;
        clearTimeout(timer);
        resolve(output);
      };
      child.stdout?.on('data', watch);
      child.stderr?.on('data', watch);
      child.on('exit', () => {
        clearTimeout(timer);
        reject(new Error(cliBindFailure(fixedPorts.cliRetiredEnv, output || 'exited before Bound:')));
      });
    });
    assert.match(ready, new RegExp(`Bound: http://127\\.0\\.0\\.1:${fixedPorts.cliRetiredEnv}\\b`));
    assert.equal(ready.includes(secret), false);
    for (const name of names) {
      const hits = ready.split('\n').filter((line) => line.includes(name));
      assert.equal(hits.length, 1, name);
    }
  } finally {
    child.kill('SIGKILL');
    rmSync(dir, { recursive: true, force: true });
  }
});
