import assert from 'node:assert/strict';
import { request as httpRequest } from 'node:http';
import { connect, createServer } from 'node:net';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { createDesktopServers, type DesktopHandle } from '../src/server.js';

test('close resolves while an SSE client is still reading', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'theclockpoker-sse-'));
  const ports = await threePorts();
  let running: DesktopHandle | null = null;
  try {
    running = createDesktopServers({ dataDir: dir, ...ports, sleep: async () => {} });
    await running.listen();
    const client = await openSse(ports.localPort);
    assert.match(client.body, /data: /);
    const started = Date.now();
    const closing = running.close();
    const ended = await Promise.race([
      client.ended.then(() => true),
      closing.then(() => false),
    ]);
    await closing;
    const elapsed = Date.now() - started;
    running = null;
    assert.ok(ended && elapsed < 1000, `close took ${elapsed}ms and the client stream stayed open`);
    await client.ended;
    await refused(ports.localPort);
    await refused(ports.tunnelPort);
  } finally {
    await running?.close();
    rmSync(dir, { recursive: true, force: true });
  }
});

function openSse(port: number): Promise<{ body: string; ended: Promise<void> }> {
  return new Promise((resolve, reject) => {
    const req = httpRequest(
      {
        hostname: '127.0.0.1',
        port,
        path: '/events',
        headers: { host: `127.0.0.1:${port}`, connection: 'keep-alive' },
      },
      (res) => {
        let body = '';
        let opened = false;
        const ended = new Promise<void>((done) => {
          res.on('end', () => done());
          res.on('close', () => done());
          res.on('error', () => done());
        });
        res.on('data', (chunk: Buffer) => {
          body += chunk.toString('utf8');
          if (!opened && body.includes('\n\n')) {
            opened = true;
            resolve({ body, ended });
          }
        });
      },
    );
    req.on('error', reject);
    req.setTimeout(3000, () => {
      req.destroy();
      reject(new Error('sse open timed out'));
    });
    req.end();
  });
}

function refused(port: number): Promise<void> {
  return new Promise((resolve, reject) => {
    const socket = connect(port, '127.0.0.1');
    socket.on('connect', () => {
      socket.end();
      reject(new Error(`port ${port} is still listening`));
    });
    socket.on('error', () => resolve());
  });
}

async function threePorts(): Promise<{ localPort: number; tunnelPort: number; lanPort: number }> {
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
}
