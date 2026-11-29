import assert from 'node:assert/strict';
import { request as httpRequest } from 'node:http';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { HOST, ORIGIN, inject, makeApp } from './helpers.js';

const hand = { cards: ['T', 'J', 'Q', 'K', 'A'], flush: false, table: '8' };
const secret = '918273';

test('writes return 503 PIN not set until a PIN is configured', async () => {
  const fx = makeApp({ lan: true });
  try {
    const res = await inject(fx.app, { method: 'POST', url: '/api/hand/set', payload: hand });
    assert.equal(res.statusCode, 503);
    assert.match(res.json().error, /PIN not set/);
    const display = await inject(fx.app, { method: 'GET', url: '/display' });
    assert.equal(display.statusCode, 200);
  } finally {
    await fx.cleanup();
  }
});

test('wrong PIN is rejected and the delay grows per IP', async () => {
  const fx = makeApp({ lan: true });
  try {
    fx.app.setPin(secret);
    const first = await login(fx, '000000', '10.1.1.1');
    const second = await login(fx, '000000', '10.1.1.1');
    assert.equal(first.statusCode, 401);
    assert.equal(second.statusCode, 401);
    assert.ok(fx.sleeps[1] > fx.sleeps[0]);
    const other = await login(fx, '000000', '10.2.2.2');
    assert.equal(other.statusCode, 401);
    assert.equal(fx.sleeps[2], fx.sleeps[0]);
  } finally {
    await fx.cleanup();
  }
});

test('20 failures in five minutes lock login', async () => {
  const fx = makeApp({ lan: true });
  try {
    fx.app.setPin(secret);
    const codes: number[] = [];
    for (let i = 0; i < 21; i += 1) codes.push((await login(fx, '000000')).statusCode);
    assert.equal(codes[19], 429);
    assert.equal(codes[20], 429);
  } finally {
    await fx.cleanup();
  }
});

test('the 101st failure stays locked', async () => {
  const fx = makeApp({ lan: true });
  try {
    fx.app.setPin(secret);
    const codes: number[] = [];
    for (let i = 0; i < 101; i += 1) codes.push((await login(fx, '000000')).statusCode);
    assert.equal(codes[99], 423);
    assert.equal(codes[100], 423);
    assert.match(fx.logs.join('\n'), /ALERT: 100 failed PIN attempts/);
    const write = await inject(fx.app, { method: 'POST', url: '/api/hand/set', payload: hand });
    assert.equal(write.statusCode, 423);
    fx.app.resetLockout();
    const after = await login(fx, '000000');
    assert.equal(after.statusCode, 401);
  } finally {
    await fx.cleanup();
  }
});

test('session cookie is HttpOnly SameSite Strict Path Max-Age 12h and not Secure', async () => {
  const fx = makeApp({ lan: true });
  try {
    fx.app.setPin(secret);
    const res = await login(fx, secret);
    assert.equal(res.statusCode, 200);
    const cookie = String(res.headers['set-cookie']);
    assert.match(cookie, /^clock_session=/);
    assert.match(cookie, /HttpOnly/);
    assert.match(cookie, /SameSite=Strict/);
    assert.match(cookie, /Path=\//);
    assert.match(cookie, /Max-Age=43200/);
    assert.doesNotMatch(cookie, /Secure/);
    const token = cookie.split(';')[0];
    const denied = await inject(fx.app, { method: 'POST', url: '/api/hand/clear', payload: {} });
    assert.equal(denied.statusCode, 401);
    const allowed = await inject(fx.app, {
      method: 'POST',
      url: '/api/hand/set',
      headers: { cookie: token },
      payload: hand,
    });
    assert.equal(allowed.statusCode, 200);
  } finally {
    await fx.cleanup();
  }
});

test('PIN change and restart invalidate sessions', async () => {
  const fx = makeApp({ lan: true });
  let handed = false;
  try {
    fx.app.setPin(secret);
    const res = await login(fx, secret);
    const token = String(res.headers['set-cookie']).split(';')[0];
    fx.app.setPin('246810');
    const stale = await inject(fx.app, {
      method: 'POST',
      url: '/api/hand/clear',
      headers: { cookie: token },
      payload: {},
    });
    assert.equal(stale.statusCode, 401);
    const fresh = await login(fx, '246810');
    assert.equal(fresh.statusCode, 200);
    const kept = String(fresh.headers['set-cookie']).split(';')[0];
    const dir = fx.dir;
    await fx.app.close();
    handed = true;
    const { createApp } = await import('../src/server.js');
    const next = createApp({ dataDir: dir, lan: true, port: 8080, sleep: async () => {} });
    try {
      const rejected = await next.fastify.inject({
        method: 'POST',
        url: '/api/hand/clear',
        headers: { host: HOST, origin: ORIGIN, cookie: kept, 'content-type': 'application/json' },
        payload: {},
      });
      assert.equal(rejected.statusCode, 401);
    } finally {
      await next.close();
      const { rmSync } = await import('node:fs');
      rmSync(dir, { recursive: true, force: true });
    }
  } finally {
    if (!handed) await fx.cleanup();
  }
});

test('display, state, and SSE do not require a PIN', async () => {
  const fx = makeApp({ lan: true });
  try {
    assert.equal((await inject(fx.app, { method: 'GET', url: '/display' })).statusCode, 200);
    assert.equal((await inject(fx.app, { method: 'GET', url: '/api/state' })).statusCode, 200);
    await fx.app.listen(0);
    const address = fx.app.fastify.server.address();
    const port = address && typeof address === 'object' ? address.port : 0;
    const status = await readSseStatus(port);
    assert.equal(status, 200);
  } finally {
    await fx.cleanup();
  }
});

test('PIN, hash, and cookie are not written to logs', async () => {
  const fx = makeApp({ lan: true });
  try {
    fx.app.setPin(secret);
    const hash = readFileSync(`${fx.dir}/config.json`, 'utf8');
    assert.equal(hash.includes(secret), false);
    await login(fx, '000000', '10.9.8.7', { 'x-forwarded-for': secret });
    const ok = await login(fx, secret);
    const token = String(ok.headers['set-cookie']).split('=')[1]?.split(';')[0] ?? '';
    const blob = fx.logs.join('\n');
    assert.equal(blob.includes(secret), false);
    assert.equal(blob.includes(hash), false);
    assert.equal(blob.includes(token), false);
    assert.match(blob, /WARN pin failed ip=10\.9\.8\.7/);
    assert.doesNotMatch(blob, /x-forwarded-for/i);
  } finally {
    await fx.cleanup();
  }
});

test('write with a missing Origin is rejected', async () => {
  const fx = makeApp();
  try {
    fx.app.setPin(secret);
    const res = await fx.app.fastify.inject({
      method: 'POST',
      url: '/api/hand/set',
      headers: { host: HOST, 'content-type': 'application/json' },
      payload: hand,
    });
    assert.equal(res.statusCode, 403);
  } finally {
    await fx.cleanup();
  }
});

test('write with a mismatched Origin is rejected', async () => {
  const fx = makeApp();
  try {
    fx.app.setPin(secret);
    const res = await inject(fx.app, {
      method: 'POST',
      url: '/api/hand/set',
      headers: { origin: 'http://evil.example:8080' },
      payload: hand,
    });
    assert.equal(res.statusCode, 403);
    assert.equal(res.headers['access-control-allow-origin'], undefined);
  } finally {
    await fx.cleanup();
  }
});

test('bad Host is rejected', async () => {
  const fx = makeApp();
  try {
    const page = await fx.app.fastify.inject({
      method: 'GET',
      url: '/display',
      headers: { host: 'evil.example:8080' },
    });
    assert.equal(page.statusCode, 421);
    const state = await fx.app.fastify.inject({
      method: 'GET',
      url: '/api/state',
      headers: { host: 'evil.example:8080' },
    });
    assert.equal(state.statusCode, 421);
  } finally {
    await fx.cleanup();
  }
});

test('SSE with a bad Host is rejected', async () => {
  const fx = makeApp();
  try {
    const res = await fx.app.fastify.inject({
      method: 'GET',
      url: '/events',
      headers: { host: 'evil.example:8080' },
    });
    assert.equal(res.statusCode, 421);
  } finally {
    await fx.cleanup();
  }
});

test('GET has no side effects and display SSE does not change state', async () => {
  const fx = makeApp({ now: new Date(2026, 10, 25, 9, 10, 0) });
  try {
    fx.app.setPin(secret);
    await inject(fx.app, { method: 'POST', url: '/api/hand/set', payload: hand });
    fx.setNow(new Date(2026, 10, 25, 9, 20, 0));
    const before = dump(fx);
    await inject(fx.app, { method: 'GET', url: '/api/state' });
    await inject(fx.app, { method: 'GET', url: '/display' });
    await inject(fx.app, { method: 'GET', url: '/api/auth/status' });
    await inject(fx.app, { method: 'GET', url: '/api/history' });
    const missing = await inject(fx.app, { method: 'GET', url: '/api/hand/set' });
    assert.equal(missing.statusCode, 404);
    assert.deepEqual(dump(fx), before);
    await fx.app.listen(0);
    const address = fx.app.fastify.server.address();
    const port = address && typeof address === 'object' ? address.port : 0;
    const sse = await readSseBody(port);
    assert.equal(sse.status, 200);
    assert.match(sse.body, /data: /);
    assert.equal(sse.cors, undefined);
    assert.deepEqual(dump(fx), before);
    fx.app.tick();
    assert.equal(count(fx), before.history + 1);
  } finally {
    await fx.cleanup();
  }
});

test('display check rejects a body of 4KB plus 1 byte', async () => {
  const fx = makeApp();
  try {
    const payload = 'x'.repeat(4097);
    const res = await inject(fx.app, {
      method: 'POST',
      url: '/display/check',
      headers: { 'content-type': 'application/json' },
      payload,
    });
    assert.equal(res.statusCode, 413);
  } finally {
    await fx.cleanup();
  }
});

test('display check rejects unknown keys', async () => {
  const fx = makeApp();
  try {
    const res = await inject(fx.app, {
      method: 'POST',
      url: '/display/check',
      payload: { status: 'ok', extra: true },
    });
    assert.equal(res.statusCode, 400);
  } finally {
    await fx.cleanup();
  }
});

test('POST /display/check with no Origin returns 2xx', async () => {
  const fx = makeApp();
  try {
    const res = await fx.app.fastify.inject({
      method: 'POST',
      url: '/display/check',
      headers: { host: HOST, 'content-type': 'application/json' },
      payload: { status: 'ok' },
    });
    assert.ok(res.statusCode >= 200 && res.statusCode < 300);
    assert.equal(res.json().accepted, true);
  } finally {
    await fx.cleanup();
  }
});

test('POST /display/check with a foreign Origin returns 403', async () => {
  const fx = makeApp();
  try {
    const res = await inject(fx.app, {
      method: 'POST',
      url: '/display/check',
      headers: { origin: 'http://evil.example:8080' },
      payload: { status: 'ok' },
    });
    assert.equal(res.statusCode, 403);
  } finally {
    await fx.cleanup();
  }
});

test('POST /display/check with a matching Origin returns 2xx', async () => {
  const fx = makeApp();
  try {
    const res = await inject(fx.app, {
      method: 'POST',
      url: '/display/check',
      payload: { status: 'ok' },
    });
    assert.ok(res.statusCode >= 200 && res.statusCode < 300);
  } finally {
    await fx.cleanup();
  }
});

test('ruling 7 sends frame denial headers and no-store on authenticated responses', async () => {
  const fx = makeApp({ lan: true });
  try {
    fx.app.setPin(secret);
    const loggedIn = await login(fx, secret);
    const cookie = String(loggedIn.headers['set-cookie']).split(';')[0];
    for (const url of ['/control', '/control/history', '/setup']) {
      const page = await inject(fx.app, { method: 'GET', url, headers: { cookie } });
      assert.equal(page.statusCode, 200);
      assert.equal(page.headers['x-frame-options'], 'DENY');
      assert.match(String(page.headers['content-security-policy']), /frame-ancestors 'none'/);
      assert.match(String(page.headers['cache-control']), /no-store/);
    }
    const sessions = await inject(fx.app, { method: 'GET', url: '/api/sessions', headers: { cookie } });
    assert.equal(sessions.statusCode, 200);
    assert.match(String(sessions.headers['cache-control']), /no-store/);
    const status = await inject(fx.app, { method: 'GET', url: '/api/auth/status' });
    assert.equal(status.statusCode, 200);
    assert.match(String(status.headers['cache-control']), /no-store/);
  } finally {
    await fx.cleanup();
  }
});

test('a control write with no Origin returns 403', async () => {
  const fx = makeApp();
  try {
    fx.app.setPin(secret);
    const res = await fx.app.fastify.inject({
      method: 'POST',
      url: '/api/hand/clear',
      headers: { host: HOST, 'content-type': 'application/json' },
      payload: {},
    });
    assert.equal(res.statusCode, 403);
  } finally {
    await fx.cleanup();
  }
});

test('display check does not change hand state and does not echo HTML', async () => {
  const fx = makeApp({ now: new Date(2026, 10, 25, 9, 10, 0) });
  try {
    fx.app.setPin(secret);
    await inject(fx.app, { method: 'POST', url: '/api/hand/set', payload: hand });
    const before = dump(fx);
    const detail = '<script>alert(1)</script>';
    const res = await inject(fx.app, {
      method: 'POST',
      url: '/display/check',
      payload: { status: 'ok', detail },
    });
    assert.equal(res.statusCode, 200);
    assert.deepEqual(res.json(), { accepted: true });
    assert.equal(res.body.includes(detail), false);
    const after = dump(fx);
    assert.equal(after.history, before.history);
    assert.equal(after.live, before.live);
    assert.equal(fx.app.diagnostics().length, 1);
    assert.equal(fx.app.diagnostics()[0]?.detail, detail);
  } finally {
    await fx.cleanup();
  }
});

test('display check ring holds about 50 entries', async () => {
  const fx = makeApp();
  try {
    for (let i = 0; i < 51; i += 1) {
      const res = await inject(fx.app, {
        method: 'POST',
        url: '/display/check',
        payload: { status: 'ok', detail: `n${i}` },
      });
      assert.equal(res.statusCode, 200);
    }
    const items = fx.app.diagnostics();
    assert.equal(items.length, 50);
    assert.equal(items[0]?.detail, 'n1');
    assert.equal(items.at(-1)?.detail, 'n50');
  } finally {
    await fx.cleanup();
  }
});

function readSseStatus(port: number): Promise<number> {
  return readSseBody(port).then((result) => result.status);
}

function readSseBody(port: number): Promise<{ status: number; body: string; cors: string | undefined }> {
  return new Promise((resolve, reject) => {
    const req = httpRequest(
      { hostname: '127.0.0.1', port, path: '/events', headers: { host: `127.0.0.1:${port}` } },
      (res) => {
        let body = '';
        res.on('data', (chunk: Buffer) => {
          body += chunk.toString();
          if (body.includes('\n\n')) {
            req.destroy();
            resolve({
              status: res.statusCode ?? 0,
              body,
              cors: res.headers['access-control-allow-origin'] as string | undefined,
            });
          }
        });
      },
    );
    req.on('error', (error: NodeJS.ErrnoException) => {
      if (error.code !== 'ECONNRESET') reject(error);
    });
    req.setTimeout(3000, () => {
      req.destroy();
      reject(new Error('sse timeout'));
    });
    req.end();
  });
}

function login(
  fx: ReturnType<typeof makeApp>,
  pin: string,
  remoteAddress = '127.0.0.1',
  extra: Record<string, string> = {},
) {
  return fx.app.fastify.inject({
    method: 'POST',
    url: '/api/login',
    remoteAddress,
    headers: { ...{ host: HOST, origin: ORIGIN, 'content-type': 'application/json' }, ...extra },
    payload: { pin },
  });
}

function dump(fx: ReturnType<typeof makeApp>) {
  const history = fx.app.db.prepare('SELECT COUNT(*) AS n FROM history').get() as { n: number };
  const live = fx.app.db.prepare('SELECT ranks, phase, logged FROM live WHERE id = 1').get();
  return { history: history.n, live: JSON.stringify(live) };
}

function count(fx: ReturnType<typeof makeApp>): number {
  return dump(fx).history;
}
