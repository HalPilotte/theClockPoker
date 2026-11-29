import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { request as httpClient } from 'node:http';
import { connect } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { existsSync } from 'node:fs';
import { parseDesktopPort, resolveDesktopPorts } from '../src/desktop/ports.js';
import { startDesktop } from '../src/desktop/runtime.js';
import type { DesktopHandle } from '../src/server.js';
import { fixedPorts } from './helpers/fixed-ports.js';

test('parseDesktopPort rejects 0', async () => {
  assert.throws(() => parseDesktopPort('0', 'THECLOCKPOKER_LOCAL_PORT'), /1024 through 65535/);
  const dir = mkdtempSync(join(tmpdir(), 'theclockpoker-port0-'));
  try {
    await assert.rejects(
      () => startDesktop({
        env: {
          THECLOCKPOKER_DATA_DIR: dir,
          THECLOCKPOKER_LOCAL_PORT: '0',
          THECLOCKPOKER_TUNNEL_PORT: String(fixedPorts.desktopPortsTunnel),
          THECLOCKPOKER_LAN_PORT: String(fixedPorts.desktopPortsLan),
        },
      }),
      /1024 through 65535/,
    );
    assert.equal(existsSync(join(dir, 'theclockpoker.sqlite')), false);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('desktop ports default to 8080, 8081, and 8082', () => {
  assert.deepEqual(resolveDesktopPorts({}), { localPort: 8080, tunnelPort: 8081, lanPort: 8082 });
  assert.equal(parseDesktopPort('1024', 'THECLOCKPOKER_LOCAL_PORT'), 1024);
  assert.equal(parseDesktopPort('65535', 'THECLOCKPOKER_LOCAL_PORT'), 65535);
});

test('desktop ports refuse 5000, 7000, 20241-20245, and collisions before listen', async () => {
  for (const port of ['80', '1023', '5000', '7000', '20241', '20242', '20243', '20244', '20245', '65536', '0', '8080.5', 'abc', '']) {
    assert.throws(() => resolveDesktopPorts({ THECLOCKPOKER_LOCAL_PORT: port }), Error, port);
  }
  assert.throws(() => resolveDesktopPorts({ THECLOCKPOKER_LOCAL_PORT: '8080', THECLOCKPOKER_TUNNEL_PORT: '8080', THECLOCKPOKER_LAN_PORT: '8082' }));
  assert.throws(() => resolveDesktopPorts({ THECLOCKPOKER_LOCAL_PORT: '8080', THECLOCKPOKER_TUNNEL_PORT: '8081', THECLOCKPOKER_LAN_PORT: '8080' }));
  assert.throws(() => resolveDesktopPorts({ THECLOCKPOKER_LOCAL_PORT: '8080', THECLOCKPOKER_TUNNEL_PORT: '8081', THECLOCKPOKER_LAN_PORT: '8081' }));

  const dir = mkdtempSync(join(tmpdir(), 'theclockpoker-port-'));
  try {
    await assert.rejects(() =>
      startDesktop({
        env: {
          THECLOCKPOKER_DATA_DIR: dir,
          THECLOCKPOKER_LOCAL_PORT: String(fixedPorts.desktopPortsRefuseLocal),
          THECLOCKPOKER_TUNNEL_PORT: '5000',
          THECLOCKPOKER_LAN_PORT: String(fixedPorts.desktopPortsRefuseLan),
        },
      }),
    );
    assert.equal(existsSync(join(dir, 'theclockpoker.sqlite')), false);
    await assert.rejects(() =>
      startDesktop({
        env: {
          THECLOCKPOKER_DATA_DIR: dir,
          THECLOCKPOKER_LOCAL_PORT: String(fixedPorts.desktopPortsRefuseLocal),
          THECLOCKPOKER_TUNNEL_PORT: String(fixedPorts.desktopPortsRefuseLocal),
          THECLOCKPOKER_LAN_PORT: String(fixedPorts.desktopPortsRefuseLan),
        },
      }),
    );
    assert.equal(existsSync(join(dir, 'theclockpoker.sqlite')), false);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('SEC-19 startDesktop({ port: 0 }) reports the assigned local port', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'theclockpoker-ephemeral-'));
  const configured = fixedPorts.desktopPortsConfiguredLocal;
  let running: DesktopHandle | undefined;
  try {
    running = await startDesktop({
      port: 0,
      env: {
        THECLOCKPOKER_DATA_DIR: dir,
        THECLOCKPOKER_LOCAL_PORT: String(configured),
        THECLOCKPOKER_TUNNEL_PORT: String(fixedPorts.desktopPortsTunnel),
        THECLOCKPOKER_LAN_PORT: String(fixedPorts.desktopPortsLan),
      },
    });
    const address = running.local.server.address();
    assert.equal(address && typeof address === 'object' ? address.address : '', '127.0.0.1');
    const bound = address && typeof address === 'object' ? address.port : 0;
    assert.equal(running.localPort, bound);
    assert.notEqual(bound, 0);
    assert.notEqual(bound, configured, 'programmatic port 0 must not bind the env port');
    assert.equal(running.tunnelPort, fixedPorts.desktopPortsTunnel);
    const display = await get(bound, `127.0.0.1:${bound}`, '/display');
    assert.equal(display.status, 200);
    const control = await get(bound, `127.0.0.1:${bound}`, '/control');
    assert.equal(control.status, 200);
    const localhost = await get(bound, `localhost:${bound}`, '/control');
    assert.equal(localhost.status, 200);
    const staleHost = await get(bound, '127.0.0.1:0', '/display');
    assert.equal(staleHost.status, 421);
    const origin = await post(bound, `127.0.0.1:${bound}`, `http://127.0.0.1:${bound}`);
    assert.equal(origin.status, 503);
    const badOrigin = await post(bound, `127.0.0.1:${bound}`, 'http://127.0.0.1:0');
    assert.equal(badOrigin.status, 403);
  } finally {
    await running?.close();
    rmSync(dir, { recursive: true, force: true });
  }
});

test('SEC-19 rejects a programmatic port other than 0 before listen', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'theclockpoker-port-other-'));
  try {
    await assert.rejects(
      () => startDesktop({
        port: fixedPorts.desktopPortsRefusedProgrammatic,
        env: {
          THECLOCKPOKER_DATA_DIR: dir,
          THECLOCKPOKER_TUNNEL_PORT: String(fixedPorts.desktopPortsTunnel),
          THECLOCKPOKER_LAN_PORT: String(fixedPorts.desktopPortsLan),
        },
      }),
      /only port 0/,
    );
    assert.equal(existsSync(join(dir, 'theclockpoker.sqlite')), false);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('SEC-19 rejects port 0 before listen when a tunnel token is configured', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'theclockpoker-port-tunnel-'));
  const tunnel = fixedPorts.desktopPortsTokenTunnel;
  writeFileSync(join(dir, 'tunnel-token'), 'example-token\n', { mode: 0o600 });
  try {
    await assert.rejects(
      () => startDesktop({
        port: 0,
        env: {
          THECLOCKPOKER_DATA_DIR: dir,
          THECLOCKPOKER_TUNNEL_PORT: String(tunnel),
          THECLOCKPOKER_LAN_PORT: String(fixedPorts.desktopPortsTokenLan),
        },
      }),
      /tunnel token/,
    );
    assert.equal(existsSync(join(dir, 'theclockpoker.sqlite')), false);
    await closedPort(tunnel);
  } finally {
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

function post(port: number, host: string, origin: string): Promise<{ status: number; body: string }> {
  return new Promise((resolve, reject) => {
    const payload = JSON.stringify({ pin: '000000' });
    const req = httpClient(
      {
        hostname: '127.0.0.1',
        port,
        method: 'POST',
        path: '/api/login',
        headers: {
          host,
          origin,
          'content-type': 'application/json',
          'content-length': Buffer.byteLength(payload),
          connection: 'close',
        },
      },
      (res) => {
        const chunks: Buffer[] = [];
        res.on('data', (chunk: Buffer) => chunks.push(chunk));
        res.on('end', () => resolve({ status: res.statusCode ?? 0, body: Buffer.concat(chunks).toString('utf8') }));
      },
    );
    req.on('error', reject);
    req.end(payload);
  });
}

function closedPort(port: number): Promise<void> {
  return new Promise((resolve, reject) => {
    const socket = connect(port, '127.0.0.1');
    socket.on('connect', () => {
      socket.end();
      reject(new Error(`port ${port} accepted a connection`));
    });
    socket.on('error', () => resolve());
  });
}
