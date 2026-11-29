import assert from 'node:assert/strict';
import { request as httpRequest } from 'node:http';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { createDesktopServers, type DesktopHandle } from '../src/server.js';

test('the desktop clock logs a period rollover and rings the bell without a manual tick', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'theclockpoker-tick-'));
  let now = new Date(2026, 10, 25, 9, 10, 0);
  const cues: string[] = [];
  let running: DesktopHandle | null = null;
  try {
    running = createDesktopServers({
      dataDir: dir,
      localPort: 0,
      tunnelPort: 0,
      now: () => now,
      sleep: async () => {},
      player: { play: (kind) => cues.push(kind) },
    });
    await running.listen();
    const ports = listeningPorts(running);
    running.setPin('135790');
    const origin = `http://127.0.0.1:${ports.localPort}`;
    const host = `127.0.0.1:${ports.localPort}`;
    const login = await send(ports.localPort, 'POST', '/api/login', host, origin, { pin: '135790' });
    assert.equal(login.status, 200, login.body);
    const cookie = login.cookie.split(';')[0] ?? '';
    const created = await send(ports.localPort, 'POST', '/api/sessions', host, origin, {
      name: 'Morning',
      start: '09:00',
      end: '12:00',
      intervalMin: 20,
      payout: 100,
    }, cookie);
    assert.equal(created.status, 200, created.body);
    const hand = await send(ports.localPort, 'POST', '/api/hand/set', host, origin, {
      cards: ['A', 'A', 'A', 'K', 'K'],
      flush: true,
      table: '4',
    }, cookie);
    assert.equal(hand.status, 200, hand.body);
    assert.equal(historyCount(running), 0);
    assert.equal(cues.length, 0);
    now = new Date(2026, 10, 25, 9, 20, 0);
    const logged = await waitFor(() => historyCount(running!) === 1 && cues.includes('period'), 1500);
    assert.equal(logged, true);
    assert.equal(historyCount(running), 1);
    assert.deepEqual(cues, ['period']);
  } finally {
    await running?.close();
    rmSync(dir, { recursive: true, force: true });
  }
});

function historyCount(running: DesktopHandle): number {
  const row = running.db.prepare('SELECT COUNT(*) AS n FROM history').get() as { n: number };
  return row.n;
}

function waitFor(ready: () => boolean, timeoutMs: number): Promise<boolean> {
  const started = Date.now();
  return new Promise((resolve) => {
    const timer = setInterval(() => {
      if (ready()) {
        clearInterval(timer);
        resolve(true);
        return;
      }
      if (Date.now() - started > timeoutMs) {
        clearInterval(timer);
        resolve(false);
      }
    }, 40);
  });
}

function send(
  port: number,
  method: string,
  path: string,
  host: string,
  origin: string,
  payload: unknown,
  cookie = '',
): Promise<{ status: number; body: string; cookie: string }> {
  const body = JSON.stringify(payload);
  return new Promise((resolve, reject) => {
    const req = httpRequest(
      {
        hostname: '127.0.0.1',
        port,
        method,
        path,
        headers: {
          host,
          origin,
          'content-type': 'application/json',
          'content-length': Buffer.byteLength(body),
          ...(cookie ? { cookie } : {}),
        },
      },
      (res) => {
        const chunks: Buffer[] = [];
        res.on('data', (chunk: Buffer) => chunks.push(chunk));
        res.on('end', () =>
          resolve({
            status: res.statusCode ?? 0,
            body: Buffer.concat(chunks).toString('utf8'),
            cookie: String(res.headers['set-cookie'] ?? ''),
          }),
        );
      },
    );
    req.on('error', reject);
    req.end(body);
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
