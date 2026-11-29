import assert from 'node:assert/strict';
import { request as httpRequest } from 'node:http';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { APP_ROUTES, createDesktopServers, type DesktopHandle } from '../src/server.js';

test('the tunnel listener rejects every route until access exists and does not share sessions', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'theclockpoker-tunnel-'));
  let running: DesktopHandle | null = null;
  try {
    running = createDesktopServers({
      dataDir: dir,
      localPort: 0,
      tunnelPort: 0,
      publicHosts: ['clock.example.com'],
      sleep: async () => {},
      log: { info() {}, warn() {}, error() {} },
    });
    await running.listen();
    const ports = listeningPorts(running);
    assert.notEqual(running.sessions.local, running.sessions.tunnel);
    assert.notEqual(running.lockouts.local, running.lockouts.tunnel);
    running.setPin('135790');
    const localHost = `127.0.0.1:${ports.localPort}`;
    const login = await call(ports.localPort, 'POST', '/api/login', {
      host: localHost,
      origin: `http://${localHost}`,
      'content-type': 'application/json',
    }, JSON.stringify({ pin: '135790' }));
    assert.equal(login.status, 200, login.body);
    const cookie = String(login.headers['set-cookie'] ?? '').split(';')[0] ?? '';
    assert.match(cookie, /^sid=/);
    const token = cookie.slice('sid='.length);
    assert.match(token, /^[A-Za-z0-9_-]{43}$/);
    assert.equal(running.sessions.local.has(token), true);
    assert.equal(running.sessions.tunnel.has(token), false);
    const authed = await call(ports.localPort, 'GET', '/api/auth/status', { host: localHost, cookie });
    assert.equal(authed.status, 200);
    assert.match(authed.body, /"authed":true/);

    for (const route of APP_ROUTES) {
      const open = await call(ports.tunnelPort, route.method, route.url, {
        host: 'clock.example.com',
        origin: 'https://clock.example.com',
      }, route.method === 'POST' ? '{}' : undefined);
      const carried = await call(ports.tunnelPort, route.method, route.url, {
        host: 'Clock.Example.com',
        origin: 'https://clock.example.com',
        cookie,
      }, route.method === 'POST' ? '{}' : undefined);
      if (route.method === 'POST' && route.url === '/display/check') {
        assert.equal(open.status, 403, `${route.method} ${route.url}`);
        assert.match(open.body, /"error":"tunnel_blocked"/);
        assert.equal(carried.status, 403, `cookie ${route.method} ${route.url}`);
        assert.match(carried.body, /"error":"tunnel_blocked"/);
        continue;
      }
      assert.equal(open.status, 401, `${route.method} ${route.url}`);
      assert.match(open.body, /"error":"access_required"/);
      assert.equal(carried.status, 401, `cookie ${route.method} ${route.url}`);
      assert.match(carried.body, /"error":"access_required"/);
    }

    const dotted = await call(ports.tunnelPort, 'GET', '/control', {
      host: 'clock.example.com.',
      cookie,
    });
    assert.equal(dotted.status, 421);
    assert.match(dotted.body, /"error":"bad_host"/);
    const localOnTunnel = await call(ports.tunnelPort, 'GET', '/control', {
      host: localHost,
      cookie,
    });
    assert.equal(localOnTunnel.status, 421);

    for (let i = 0; i < 100; i += 1) running.lockouts.local.fail('127.0.0.1', Date.now());
    assert.equal(running.lockouts.local.isHard(), true);
    assert.equal(running.lockouts.tunnel.isHard(), false);
    const stillClosed = await call(ports.tunnelPort, 'POST', '/api/login', {
      host: 'clock.example.com',
      origin: 'https://clock.example.com',
      'content-type': 'application/json',
    }, JSON.stringify({ pin: '000000' }));
    assert.equal(stillClosed.status, 401);
    assert.match(stillClosed.body, /access_required/);
  } finally {
    await running?.close();
    rmSync(dir, { recursive: true, force: true });
  }
});

function call(
  port: number,
  method: string,
  path: string,
  headers: Record<string, string>,
  payload?: string,
): Promise<{ status: number; body: string; headers: Record<string, string | string[] | undefined> }> {
  return new Promise((resolve, reject) => {
    const req = httpRequest(
      {
        hostname: '127.0.0.1',
        port,
        method,
        path,
        headers: { connection: 'close', ...headers, ...(payload ? { 'content-length': Buffer.byteLength(payload) } : {}) },
      },
      (res) => {
        const chunks: Buffer[] = [];
        res.on('data', (chunk: Buffer) => chunks.push(chunk));
        res.on('end', () =>
          resolve({
            status: res.statusCode ?? 0,
            body: Buffer.concat(chunks).toString('utf8'),
            headers: res.headers as Record<string, string | string[] | undefined>,
          }),
        );
      },
    );
    req.on('error', reject);
    req.setTimeout(3000, () => {
      req.destroy();
      reject(new Error(`${method} ${path} timed out`));
    });
    if (payload) req.end(payload);
    else req.end();
  });
}

function listeningPorts(handle: DesktopHandle): { localPort: number; tunnelPort: number } {
  const local = handle.local.server.address();
  const tunnel = handle.tunnel.server.address();
  if (!local || typeof local !== 'object' || !tunnel || typeof tunnel !== 'object' || local.port === 0 || tunnel.port === 0) {
    throw new Error('listeners did not bind an ephemeral port');
  }
  return { localPort: local.port, tunnelPort: tunnel.port };
}
