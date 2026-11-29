import assert from 'node:assert/strict';
import { createServer, connect } from 'node:net';
import { request as httpClient } from 'node:http';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { desktopHostAllowed, normalizeHost, PUBLIC_HOSTS, readHostHeader } from '../src/desktop/host.js';
import { startDesktop } from '../src/desktop/runtime.js';
import type { DesktopHandle } from '../src/server.js';

const configuredHosts = ['clock.example.com'];

test('host comparison lowercases, rejects a trailing dot, userinfo, whitespace, and multiple values', () => {
  const ports = { localPort: 8080, tunnelPort: 8081 };
  assert.deepEqual(PUBLIC_HOSTS, []);
  assert.equal(desktopHostAllowed(normalizeHost('Clock.Example.com'), 'tunnel', ports), false);
  assert.equal(desktopHostAllowed(normalizeHost('Clock.Example.com'), 'tunnel', ports, configuredHosts), true);
  assert.equal(desktopHostAllowed(normalizeHost('clock.example.com:443'), 'tunnel', ports, configuredHosts), true);
  assert.equal(desktopHostAllowed(normalizeHost('clock.example.com.'), 'tunnel', ports, configuredHosts), false);
  assert.equal(desktopHostAllowed(normalizeHost('clock.example.com.:443'), 'tunnel', ports, configuredHosts), false);
  assert.equal(desktopHostAllowed(normalizeHost('user@clock.example.com'), 'tunnel', ports, configuredHosts), false);
  assert.equal(desktopHostAllowed(normalizeHost(' clock.example.com'), 'tunnel', ports, configuredHosts), false);
  assert.equal(desktopHostAllowed(normalizeHost('clock.example.com '), 'tunnel', ports, configuredHosts), false);
  assert.equal(readHostHeader(['clock.example.com', '127.0.0.1:8080']), null);
  assert.equal(readHostHeader(undefined, ['Host', 'clock.example.com', 'Host', 'evil.example']), null);
  assert.equal(desktopHostAllowed(normalizeHost('127.0.0.1:8080'), 'local', ports), true);
  assert.equal(desktopHostAllowed(normalizeHost('localhost:8080'), 'local', ports), true);
  assert.equal(desktopHostAllowed(normalizeHost('clock.example.com'), 'local', ports), false);
  assert.equal(desktopHostAllowed(normalizeHost('127.0.0.1:8080'), 'tunnel', ports), false);
  assert.equal(desktopHostAllowed(normalizeHost('127.0.0.1:8081'), 'tunnel', ports), false);
  assert.equal(desktopHostAllowed(normalizeHost('localhost:8081'), 'tunnel', ports), false);
});

test('desktop argv binds two loopback sockets and does not open 0.0.0.0', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'theclockpoker-bind-'));
  const sibling = join(dir, 'trial-sibling');
  mkdirSync(sibling);
  const clockDb = Buffer.from('clock-db-fixture-v1\n'.repeat(8));
  const clockWal = Buffer.from('clock-wal-fixture-v1\n'.repeat(4));
  writeFileSync(join(sibling, 'clock.db'), clockDb);
  writeFileSync(join(sibling, 'clock.db-wal'), clockWal);
  const dataDir = join(dir, 'theClockPoker');
  writeFileSync(join(dir, 'ignored.json'), '{"lan":true}\n');
  const ports = await threePorts();
  let running: DesktopHandle | null = null;
  try {
    const log = { info() {}, warn() {}, error() {} };
    running = await startDesktop({
      log,
      publicHosts: configuredHosts,
      env: {
        THECLOCKPOKER_DATA_DIR: dataDir,
        THECLOCKPOKER_LOCAL_PORT: String(ports.local),
        THECLOCKPOKER_TUNNEL_PORT: String(ports.tunnel),
        THECLOCKPOKER_LAN_PORT: String(ports.lan),
        LAN: '1',
      },
    });
    const localAddr = running.local.server.address();
    const tunnelAddr = running.tunnel.server.address();
    assert.equal(localAddr && typeof localAddr === 'object' ? localAddr.address : '', '127.0.0.1');
    assert.equal(tunnelAddr && typeof tunnelAddr === 'object' ? tunnelAddr.address : '', '127.0.0.1');
    assert.equal(localAddr && typeof localAddr === 'object' ? localAddr.port : 0, ports.local);
    assert.equal(tunnelAddr && typeof tunnelAddr === 'object' ? tunnelAddr.port : 0, ports.tunnel);
    assertNoWildcard([ports.local, ports.tunnel, ports.lan]);
    await probe(ports.lan);
    assert.deepEqual(readFileSync(join(sibling, 'clock.db')), clockDb);
    assert.deepEqual(readFileSync(join(sibling, 'clock.db-wal')), clockWal);
    const sessions = running.db.prepare('SELECT COUNT(*) AS n FROM sessions').get() as { n: number };
    assert.equal(sessions.n, 0);
    assert.equal(running.db.pragma('journal_mode', { simple: true }), 'wal');
    assert.equal(running.db.pragma('foreign_keys', { simple: true }), 1);
    assert.equal(running.db.pragma('busy_timeout', { simple: true }), 5000);
    writeFileSync(join(dataDir, 'config.json'), '{"lan":true,"LAN":"1"}\n');
    running.db.prepare(`INSERT INTO settings (key, value) VALUES ('lan', '1')`).run();
    await running.close();
    running = await startDesktop({
      log,
      publicHosts: configuredHosts,
      env: {
        THECLOCKPOKER_DATA_DIR: dataDir,
        THECLOCKPOKER_LOCAL_PORT: String(ports.local),
        THECLOCKPOKER_TUNNEL_PORT: String(ports.tunnel),
        THECLOCKPOKER_LAN_PORT: String(ports.lan),
        LAN: '1',
      },
    });
    const again = running.local.server.address();
    assert.equal(again && typeof again === 'object' ? again.address : '', '127.0.0.1');
    assertNoWildcard([ports.local, ports.tunnel]);

    const localOk = await get(ports.local, `127.0.0.1:${ports.local}`, '/display');
    assert.equal(localOk.status, 200);
    assert.match(localOk.body, /<html/i);
    const localHost = await get(ports.local, 'localhost:' + ports.local, '/control');
    assert.equal(localHost.status, 200);
    const localPublic = await get(ports.local, 'clock.example.com', '/control');
    assert.equal(localPublic.status, 421);
    assert.match(localPublic.body, /"error":"bad_host"/);
    assert.doesNotMatch(localPublic.body, /<html/i);

    const tunnelPublic = await get(ports.tunnel, 'clock.example.com', '/display');
    assert.equal(tunnelPublic.status, 401);
    assert.match(tunnelPublic.body, /"error":"access_required"/);
    const tunnelPorted = await get(ports.tunnel, 'clock.example.com:443', '/display');
    assert.equal(tunnelPorted.status, 401);
    const tunnelCase = await rawGet(ports.tunnel, 'Clock.Example.COM', '/display');
    assert.equal(tunnelCase.status, 401);
    assert.match(tunnelCase.body, /access_required/);
    for (const host of [
      `127.0.0.1:${ports.local}`,
      `127.0.0.1:${ports.tunnel}`,
      `localhost:${ports.tunnel}`,
      'clock.example.com.',
      'user@clock.example.com',
      'theclock poker.com',
    ]) {
      const denied = await rawGet(ports.tunnel, host, '/control');
      assert.equal(denied.status, 421, host);
      assert.match(denied.body, /bad_host/);
      assert.doesNotMatch(denied.body, /<html/i);
    }
    const localDot = await rawGet(ports.local, 'clock.example.com.', '/display');
    assert.equal(localDot.status, 421);
    const multi = await rawRequest(
      ports.tunnel,
      `GET /control HTTP/1.1\r\nHost: clock.example.com\r\nHost: 127.0.0.1:${ports.local}\r\nConnection: close\r\n\r\n`,
    );
    assert.notEqual(multi.status, 200);
    assert.doesNotMatch(multi.body, /<html/i);
  } finally {
    await running?.close();
    rmSync(dir, { recursive: true, force: true });
  }
});

function get(port: number, host: string, path: string): Promise<{ status: number; body: string }> {
  return new Promise((resolve, reject) => {
    const req = httpClient({ hostname: '127.0.0.1', port, path, headers: { host, connection: 'close' } }, (res) => {
      const chunks: Buffer[] = [];
      res.on('data', (chunk: Buffer) => chunks.push(chunk));
      res.on('end', () => resolve({ status: res.statusCode ?? 0, body: Buffer.concat(chunks).toString('utf8') }));
    });
    req.on('error', reject);
    req.end();
  });
}

function rawGet(port: number, host: string, path: string): Promise<{ status: number; body: string }> {
  return rawRequest(port, `GET ${path} HTTP/1.1\r\nHost: ${host}\r\nConnection: close\r\n\r\n`);
}

function rawRequest(port: number, payload: string): Promise<{ status: number; body: string }> {
  return new Promise((resolve, reject) => {
    const socket = connect(port, '127.0.0.1', () => socket.write(payload));
    const chunks: Buffer[] = [];
    socket.on('data', (chunk: Buffer | string) => {
      chunks.push(typeof chunk === 'string' ? Buffer.from(chunk) : chunk);
    });
    socket.on('end', () => {
      const body = Buffer.concat(chunks).toString('utf8');
      const status = Number(/^HTTP\/1\.[01] (\d+)/.exec(body)?.[1] ?? 0);
      resolve({ status, body });
    });
    socket.on('error', reject);
  });
}

function probe(port: number): Promise<void> {
  return new Promise((resolve, reject) => {
    const socket = connect(port, '127.0.0.1');
    socket.on('connect', () => {
      socket.end();
      reject(new Error(`port ${port} accepted a connection`));
    });
    socket.on('error', () => resolve());
  });
}

function assertNoWildcard(ports: number[]): void {
  if (process.platform !== 'linux') return;
  const text = `${readFileSync('/proc/net/tcp', 'utf8')}\n${readFileSync('/proc/net/tcp6', 'utf8')}`;
  for (const line of text.split('\n').slice(1)) {
    const parts = line.trim().split(/\s+/);
    if (parts.length < 4) continue;
    const [ip, portHex] = (parts[1] ?? '').split(':');
    const port = Number.parseInt(portHex ?? '', 16);
    if (!ports.includes(port) || parts[3] !== '0A') continue;
    assert.notEqual(ip, '00000000', `wildcard listener on ${port}`);
    assert.notEqual(ip, '00000000000000000000000000000000');
  }
}

async function threePorts(): Promise<{ local: number; tunnel: number; lan: number }> {
  const servers: Array<ReturnType<typeof createServer>> = [];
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
