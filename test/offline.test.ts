import assert from 'node:assert/strict';
import dns from 'node:dns';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { request as httpRequest } from 'node:http';
import { createServer, isIP as netIsIP } from 'node:net';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import test, { describe } from 'node:test';
import { sha256Bytes } from '../src/desktop/cloudflared-pin.js';
import {
  createCloudflaredSupervisor,
  type CloudflaredChild,
  type SpawnCloudflared,
} from '../src/desktop/cloudflared-supervisor.js';
import { OFFLINE_BADGE, offlineBadge } from '../src/desktop/tunnel-status.js';
import { createDesktopServers, type DesktopHandle } from '../src/server.js';

const PIN = '918273';
const HAND = { cards: ['T', 'J', 'Q', 'K', 'A'], flush: false, table: '8' };

describe('T-206 offline', { concurrency: 1 }, () => {
  test('OFF-1 token absent and DNS blocked still serves a local display and an authenticated hand write', async () => {
    const restore = blockDns();
    const dir = mkdtempSync(join(tmpdir(), 'theclockpoker-off1-'));
    const spawned: string[] = [];
    let running: DesktopHandle | null = null;
    try {
      const ports = await threePorts();
      const fixed = new Date(2026, 10, 27, 12, 0, 0);
      running = createDesktopServers({
        dataDir: dir,
        ...ports,
        publicHosts: ['clock.example.com'],
        now: () => fixed,
        sleep: async () => {},
        log: { info() {}, warn() {}, error() {} },
      });
      running.setPin(PIN);
      await running.listen();
      const supervisor = createCloudflaredSupervisor({
        binaryPath: join(dir, 'cloudflared'),
        dataDir: dir,
        platform: 'linux',
        arch: 'x64',
        log: { info() {}, warn() {}, error() {} },
        readToken: () => null,
        spawnImpl: (command) => {
          spawned.push(command);
          throw new Error('spawn must not be called');
        },
      });
      supervisor.sync();
      assert.equal(spawned.length, 0);
      assert.equal(supervisor.remote(), 'down');

      const display = await call(ports.localPort, 'GET', '/display', { host: `127.0.0.1:${ports.localPort}` });
      assert.equal(display.status, 200, display.body.slice(0, 120));
      assert.equal(display.body.includes('cloudflareaccess.com'), false);

      const login = await call(ports.localPort, 'POST', '/api/login', {
        host: `127.0.0.1:${ports.localPort}`,
        origin: `http://127.0.0.1:${ports.localPort}`,
        'content-type': 'application/json',
      }, JSON.stringify({ pin: PIN }));
      assert.equal(login.status, 200, login.body);
      const cookie = String(login.headers['set-cookie']).split(';')[0] ?? '';
      const saved = await call(ports.localPort, 'POST', '/api/sessions', {
        host: `127.0.0.1:${ports.localPort}`,
        origin: `http://127.0.0.1:${ports.localPort}`,
        cookie,
        'content-type': 'application/json',
      }, JSON.stringify({ name: 'Daily High Hands', start: '11:00', end: '13:00', intervalMin: 30, payout: 100 }));
      assert.equal(saved.status, 200, saved.body);
      const hand = await call(ports.localPort, 'POST', '/api/hand/set', {
        host: `127.0.0.1:${ports.localPort}`,
        origin: `http://127.0.0.1:${ports.localPort}`,
        cookie,
        'content-type': 'application/json',
      }, JSON.stringify(HAND));
      assert.equal(hand.status, 200, hand.body);
      assert.equal(spawned.length, 0);
      assert.equal(spawned.some((command) => command.includes('cloudflare.com')), false);
    } finally {
      await running?.close();
      rmSync(dir, { recursive: true, force: true });
      restore();
    }
  });

  test('OFF-2 a token whose child cannot connect leaves both listeners up and does not exit the parent', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'theclockpoker-off2-'));
    const binary = join(dir, 'cloudflared');
    const bytes = Buffer.from('offline-child');
    writeFileSync(binary, bytes);
    const ports = await threePorts();
    const fake = fakeSpawn();
    const timers: Array<{ ms: number; run: () => void }> = [];
    let running: DesktopHandle | null = null;
    const beforeExit = process.exitCode;
    try {
      running = createDesktopServers({
        dataDir: dir,
        ...ports,
        publicHosts: ['clock.example.com'],
        sleep: async () => {},
        log: { info() {}, warn() {}, error() {} },
      });
      await running.listen();
      const supervisor = createCloudflaredSupervisor({
        binaryPath: binary,
        dataDir: dir,
        platform: 'linux',
        arch: 'x64',
        log: { info() {}, warn() {}, error() {} },
        readToken: () => 'present-token-value',
        expectedDigest: sha256Bytes(bytes),
        spawnImpl: fake.spawn,
        schedule(fn, ms) {
          const timer = { ms, run: fn };
          timers.push(timer);
          return { cancel() {} };
        },
      });
      supervisor.sync();
      assert.equal(fake.calls.length, 1);
      assert.equal(fake.calls[0]?.command.includes('cloudflare.com'), false);
      assert.equal(supervisor.remote(), 'down');
      assert.equal(offlineBadge(supervisor.remote()), OFFLINE_BADGE);
      assert.equal(OFFLINE_BADGE, 'Remote access offline — local clock active');

      const local = await call(ports.localPort, 'GET', '/display', { host: `127.0.0.1:${ports.localPort}` });
      assert.equal(local.status, 200, local.body.slice(0, 80));
      const tunnel = await call(ports.tunnelPort, 'GET', '/display', { host: 'clock.example.com' });
      assert.equal(tunnel.status, 401);
      assert.equal(running.local.server.listening, true);
      assert.equal(running.tunnel.server.listening, true);

      fake.children[0]?.exit();
      assert.equal(timers[0]?.ms, 1000);
      timers[0]?.run();
      assert.equal(fake.calls.length, 2);
      assert.equal(process.exitCode ?? null, beforeExit ?? null);
      assert.equal(running.local.server.listening, true);
      assert.equal(running.tunnel.server.listening, true);
      const again = await call(ports.localPort, 'GET', '/display', { host: `127.0.0.1:${ports.localPort}` });
      assert.equal(again.status, 200, again.body.slice(0, 80));
      const still = await call(ports.tunnelPort, 'GET', '/control', { host: 'clock.example.com' });
      assert.equal(still.status, 401);
      assert.equal(offlineBadge(supervisor.remote()), OFFLINE_BADGE);
    } finally {
      await running?.close();
      rmSync(dir, { recursive: true, force: true });
    }
  });
});

function blockDns(): () => void {
  const lookup = dns.lookup;
  const promisesLookup = dns.promises.lookup;
  const blocked = Object.assign(new Error('dns blocked'), { code: 'EAI_AGAIN' });
  const allow = (hostname: string) => {
    if (hostname.includes('cloudflare') || hostname.includes('cloudflareaccess.com')) return false;
    return hostname === 'localhost' || netIsIP(hostname) !== 0;
  };
  dns.lookup = ((hostname: string, options?: unknown, callback?: unknown) => {
    const host = String(hostname);
    const cb = typeof options === 'function' ? options : callback;
    const opts = typeof options === 'function' ? {} : options;
    if (!allow(host)) {
      if (typeof cb === 'function') {
        cb(blocked);
        return undefined;
      }
      return Promise.reject(blocked);
    }
    return lookup(host, opts as never, cb as never);
  }) as typeof dns.lookup;
  dns.promises.lookup = (async (hostname: string, options?: unknown) => {
    const host = String(hostname);
    if (!allow(host)) throw blocked;
    return promisesLookup(host, options as never);
  }) as typeof dns.promises.lookup;
  const originalFetch = globalThis.fetch;
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input instanceof Request ? input.url : input);
    if (url.includes('cloudflare') || url.includes('cloudflareaccess.com')) {
      throw new Error(`offline test dialed ${url}`);
    }
    return originalFetch(input, init);
  }) as typeof fetch;
  return () => {
    dns.lookup = lookup;
    dns.promises.lookup = promisesLookup;
    globalThis.fetch = originalFetch;
  };
}

function fakeSpawn(): {
  spawn: SpawnCloudflared;
  calls: Array<{ command: string }>;
  children: Array<CloudflaredChild & { exit(): void }>;
} {
  const calls: Array<{ command: string }> = [];
  const children: Array<CloudflaredChild & { exit(): void }> = [];
  const spawn: SpawnCloudflared = (command) => {
    calls.push({ command: resolve(command) });
    const closeListeners: Array<(code: number | null, signal: NodeJS.Signals | null) => void> = [];
    const child = {
      pid: 5200 + children.length,
      exitCode: null as number | null,
      signalCode: null as NodeJS.Signals | null,
      stdout: { on() {} },
      stderr: { on() {} },
      kill() {
        return true;
      },
      once(event: 'exit' | 'close' | 'error', listener: ((code: number | null, signal: NodeJS.Signals | null) => void) | ((error: Error) => void)) {
        if (event === 'close') closeListeners.push(listener as (code: number | null, signal: NodeJS.Signals | null) => void);
      },
      exit() {
        child.exitCode = 1;
        for (const listener of closeListeners) listener(1, null);
      },
    };
    children.push(child);
    return child;
  };
  return { spawn, calls, children };
}

function call(
  port: number,
  method: string,
  path: string,
  headers: Record<string, string>,
  payload?: string,
): Promise<{ status: number; body: string; headers: Record<string, string | string[] | undefined> }> {
  return new Promise((resolvePromise, reject) => {
    const req = httpRequest(
      {
        hostname: '127.0.0.1',
        port,
        method,
        path,
        headers: {
          connection: 'close',
          ...headers,
          ...(payload ? { 'content-length': Buffer.byteLength(payload) } : {}),
        },
      },
      (res) => {
        const chunks: Buffer[] = [];
        res.on('data', (chunk: Buffer) => chunks.push(chunk));
        res.on('end', () =>
          resolvePromise({
            status: res.statusCode ?? 0,
            body: Buffer.concat(chunks).toString('utf8'),
            headers: res.headers as Record<string, string | string[] | undefined>,
          }),
        );
      },
    );
    req.on('error', reject);
    req.setTimeout(5000, () => {
      req.destroy();
      reject(new Error(`${method} ${path} timed out`));
    });
    if (payload) req.end(payload);
    else req.end();
  });
}

async function threePorts(): Promise<{ localPort: number; tunnelPort: number; lanPort: number }> {
  const take = () =>
    new Promise<number>((resolvePort, reject) => {
      const server = createServer();
      server.listen(0, '127.0.0.1', () => {
        const address = server.address();
        const port = address && typeof address === 'object' ? address.port : 0;
        server.close(() => resolvePort(port));
      });
      server.on('error', reject);
    });
  return { localPort: await take(), tunnelPort: await take(), lanPort: await take() };
}
