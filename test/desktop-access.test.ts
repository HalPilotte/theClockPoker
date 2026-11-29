import assert from 'node:assert/strict';
import { createSign, generateKeyPairSync, webcrypto, type KeyObject } from 'node:crypto';

type RsaJwk = webcrypto.JsonWebKey;
import { Agent, createServer, request as httpRequest, type Server } from 'node:http';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { configFile } from '../src/paths.js';
import { writeTunnelFields } from '../src/desktop/tunnel-config.js';
import { fetchJwksDocument, JWKS_MAX_BYTES } from '../src/desktop/access-jwt.js';
import { sseHeartbeatMs } from '../src/desktop/sse.js';
import { fixedPorts } from './helpers/fixed-ports.js';
import { DOCUMENT_CSP, HSTS } from '../src/desktop/tunnel-policy.js';
import { APP_ROUTES, createDesktopServers, type DesktopHandle } from '../src/server.js';

const closedAgent = new Agent({ keepAlive: false });

function releaseSockets(server: Server): void {
  server.closeIdleConnections();
  server.closeAllConnections();
}

function shutServer(server: Server): Promise<void> {
  releaseSockets(server);
  return new Promise((done) => {
    if (!server.listening) {
      done();
      return;
    }
    server.close(() => done());
  });
}

const PIN = '135790';
const AUD = 'audTag1';
const ISS = 'https://theclockpoker.cloudflareaccess.com';

test('sse heartbeat is 15 seconds and rejects a value above 30 seconds', () => {
  assert.equal(sseHeartbeatMs(), 15_000);
  assert.equal(sseHeartbeatMs(30_000), 30_000);
  assert.throws(() => sseHeartbeatMs(30_001), /30 seconds or less/);
  const dir = mkdtempSync(join(tmpdir(), 'theclockpoker-beat-'));
  try {
    assert.throws(
      () => createDesktopServers({ dataDir: dir, localPort: fixedPorts.heartbeatAccessLocal, tunnelPort: fixedPorts.heartbeatAccessTunnel, heartbeatMs: 31_000 }),
      /30 seconds or less/,
    );
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('the running server schedules a 15 second heartbeat and no longer interval', async () => {
  const delays: number[] = [];
  const original = global.setInterval;
  global.setInterval = ((fn: TimerHandler, ms?: number, ...args: unknown[]) => {
    delays.push(Number(ms));
    return original(fn as never, ms as never, ...(args as []));
  }) as unknown as typeof setInterval;
  const fx = await boot({ displayPublic: true });
  try {
    const open = await call(fx.ports.tunnelPort, 'GET', '/events', { host: 'clock.example.com' }, undefined, true);
    assert.equal(open.status, 200, open.body);
    assert.equal(open.headers['content-type'], 'text/event-stream; charset=utf-8');
    assertDoc(open.headers, 'tunnel');
    assert.ok(delays.includes(15_000), `intervals ${delays.join(',')}`);
    assert.ok(delays.every((delay) => delay <= 30_000));
  } finally {
    global.setInterval = original;
    await fx.cleanup();
  }
});

test('access JWT verification fails closed', async () => {
  const fx = await boot();
  const nowSec = () => Math.floor(fx.nowMs / 1000);
  try {
    const emailOnly = await call(fx.ports.tunnelPort, 'GET', '/control', {
      host: 'clock.example.com',
      'cf-access-authenticated-user-email': 'staff@example.com',
    });
    assert.equal(emailOnly.status, 401);
    assert.equal(json(emailOnly.body).error, 'access_required');
    assert.equal(emailOnly.body.includes('staff@example.com'), false);
    assertDoc(emailOnly.headers, 'tunnel');
    assert.equal(fx.hits(), 0);

    const good = sign(fx.key, 'kid-1', claims(nowSec));
    const ok = await call(fx.ports.tunnelPort, 'GET', '/control', {
      host: 'clock.example.com',
      'cf-access-jwt-assertion': good,
    });
    assert.equal(ok.status, 200, ok.body);
    assert.equal(ok.body.includes(PIN), false);
    assert.equal(ok.body.includes('staff@example.com'), false);
    assertDoc(ok.headers, 'tunnel');
    assert.equal(fx.hits(), 1);

    const expired = sign(fx.key, 'kid-1', claims(nowSec, { exp: nowSec() - 61 }));
    const exp = await call(fx.ports.tunnelPort, 'GET', '/control', jwt(expired));
    assert.equal(exp.status, 401);
    assert.equal(json(exp.body).error, 'access_invalid');

    const skew = sign(fx.key, 'kid-1', claims(nowSec, { exp: nowSec() - 30 }));
    const skewOk = await call(fx.ports.tunnelPort, 'GET', '/control', jwt(skew));
    assert.equal(skewOk.status, 200, skewOk.body);

    const early = sign(fx.key, 'kid-1', claims(nowSec, { nbf: nowSec() + 61 }));
    const nbf = await call(fx.ports.tunnelPort, 'GET', '/control', jwt(early));
    assert.equal(nbf.status, 401);
    assert.equal(json(nbf.body).error, 'access_invalid');

    const aud = sign(fx.key, 'kid-1', claims(nowSec, { aud: `${AUD}-extra` }));
    const wrongAud = await call(fx.ports.tunnelPort, 'GET', '/control', jwt(aud));
    assert.equal(wrongAud.status, 401);
    assert.equal(json(wrongAud.body).error, 'access_invalid');

    const iss = sign(fx.key, 'kid-1', claims(nowSec, { iss: 'https://evil.cloudflareaccess.com' }));
    const wrongIss = await call(fx.ports.tunnelPort, 'GET', '/control', jwt(iss));
    assert.equal(wrongIss.status, 401);
    assert.equal(json(wrongIss.body).error, 'access_invalid');
    const prefixed = sign(fx.key, 'kid-1', claims(nowSec, { iss: 'https://theclockpoker.cloudflareaccess.com.evil.test' }));
    const prefixIss = await call(fx.ports.tunnelPort, 'GET', '/control', jwt(prefixed));
    assert.equal(prefixIss.status, 401);
    assert.equal(json(prefixIss.body).error, 'access_invalid');

    const other = pair('kid-1');
    const badSig = sign(other.privateKey, 'kid-1', claims(nowSec));
    const signedWrong = await call(fx.ports.tunnelPort, 'GET', '/control', jwt(badSig));
    assert.equal(signedWrong.status, 401);
    assert.equal(json(signedWrong.body).error, 'access_invalid');

    const hits = fx.hits();
    const none = unsigned({ alg: 'none', kid: 'kid-1', typ: 'JWT' }, claims(nowSec));
    const noneRes = await call(fx.ports.tunnelPort, 'GET', '/control', jwt(none));
    assert.equal(noneRes.status, 401);
    assert.equal(json(noneRes.body).error, 'access_invalid');
    const hs = unsigned({ alg: 'HS256', kid: 'kid-1', typ: 'JWT' }, claims(nowSec));
    const hsRes = await call(fx.ports.tunnelPort, 'GET', '/control', jwt(hs));
    assert.equal(hsRes.status, 401);
    assert.equal(json(hsRes.body).error, 'access_invalid');
    const crit = unsigned({ alg: 'RS256', kid: 'kid-1', typ: 'JWT', crit: ['bork'] }, claims(nowSec));
    const critRes = await call(fx.ports.tunnelPort, 'GET', '/control', jwt(crit));
    assert.equal(critRes.status, 401);
    assert.equal(json(critRes.body).error, 'access_invalid');
    assert.equal(fx.hits(), hits);
    assert.equal(fx.sleeps.length, 0);
    assert.equal(fx.handle.lockouts.tunnel.isHard(), false);
    assert.equal(fx.handle.lockouts.tunnel.delayMs('tunnel:sock:127.0.0.1'), 500);
    assert.equal(fx.logs.join('\n').includes('pin failed'), false);

    const dotted = await call(fx.ports.tunnelPort, 'GET', '/control', {
      ...jwt(good),
      host: 'clock.example.com.',
    });
    assert.equal(dotted.status, 421);
    assert.equal(json(dotted.body).error, 'bad_host');
    assertDoc(dotted.headers, 'tunnel');

    const localWithJwt = await call(fx.ports.localPort, 'GET', '/control', {
      host: `127.0.0.1:${fx.ports.localPort}`,
      'cf-access-jwt-assertion': good,
    });
    assert.equal(localWithJwt.status, 200, localWithJwt.body);
    assert.equal(localWithJwt.headers['strict-transport-security'], undefined);
    assert.equal(localWithJwt.headers['x-frame-options'], 'DENY');
    assert.equal(localWithJwt.headers['content-security-policy'], DOCUMENT_CSP);
    assert.equal(localWithJwt.headers['x-content-type-options'], 'nosniff');
    assert.match(String(localWithJwt.headers['cache-control']), /no-store/);
    assert.equal(fx.logs.join('\n').includes(good), false);
    assert.equal(fx.logs.join('\n').includes('pin failed'), false);
  } finally {
    await fx.cleanup();
  }
});

test('an unknown kid refreshes JWKS once and a second unknown kid does not', async () => {
  const fx = await boot();
  const nowSec = () => Math.floor(fx.nowMs / 1000);
  const rotated = pair('kid-new');
  const stranger = pair('kid-other');
  try {
    const first = await call(fx.ports.tunnelPort, 'GET', '/control', jwt(sign(fx.key, 'kid-1', claims(nowSec))));
    assert.equal(first.status, 200, first.body);
    assert.equal(fx.hits(), 1);

    fx.setKeys([fx.jwk, rotated.jwk]);
    const second = await call(fx.ports.tunnelPort, 'GET', '/control', jwt(sign(rotated.privateKey, 'kid-new', claims(nowSec))));
    assert.equal(second.status, 200, second.body);
    assert.equal(fx.hits(), 2);

    const third = await call(
      fx.ports.tunnelPort,
      'GET',
      '/control',
      jwt(sign(stranger.privateKey, 'kid-other', claims(nowSec))),
    );
    assert.equal(third.status, 401);
    assert.equal(json(third.body).error, 'access_invalid');
    assert.equal(fx.hits(), 2);
  } finally {
    await fx.cleanup();
  }
});

test('JWKS fetch failure and a stale cache fail closed', async () => {
  const fx = await boot();
  const nowSec = () => Math.floor(fx.nowMs / 1000);
  try {
    fx.setStatus(500);
    const down = await call(fx.ports.tunnelPort, 'GET', '/control', jwt(sign(fx.key, 'kid-1', claims(nowSec))));
    assert.equal(down.status, 401);
    assert.equal(json(down.body).error, 'access_invalid');

    fx.nowMs += 60_000;
    fx.setStatus(200);
    const up = await call(fx.ports.tunnelPort, 'GET', '/control', jwt(sign(fx.key, 'kid-1', claims(nowSec))));
    assert.equal(up.status, 200, up.body);
    const hits = fx.hits();

    fx.setStatus(500);
    const cached = await call(fx.ports.tunnelPort, 'GET', '/control', jwt(sign(fx.key, 'kid-1', claims(nowSec))));
    assert.equal(cached.status, 200, cached.body);
    assert.equal(fx.hits(), hits);

    fx.nowMs += 60 * 60 * 1000 + 1;
    const stale = await call(fx.ports.tunnelPort, 'GET', '/control', jwt(sign(fx.key, 'kid-1', claims(nowSec))));
    assert.equal(stale.status, 401);
    assert.equal(json(stale.body).error, 'access_invalid');
    assert.ok(fx.hits() > hits);
  } finally {
    await fx.cleanup();
  }
});

test('a failing JWKS is fetched once per 60 seconds, including concurrent misses', async () => {
  const fx = await boot();
  const nowSec = () => Math.floor(fx.nowMs / 1000);
  try {
    fx.setStatus(500);
    for (let i = 0; i < 10; i += 1) {
      const res = await call(fx.ports.tunnelPort, 'GET', '/control', jwt(rsToken(`cold-${i}`, claims(nowSec))));
      assert.equal(res.status, 401);
      assert.equal(json(res.body).error, 'access_invalid');
    }
    assert.equal(fx.hits(), 1);

    fx.nowMs += 60_000;
    fx.setStatus(200);
    const warm = await call(fx.ports.tunnelPort, 'GET', '/control', jwt(sign(fx.key, 'kid-1', claims(nowSec))));
    assert.equal(warm.status, 200, warm.body);
    const populated = fx.hits();
    fx.nowMs += 60 * 60 * 1000 + 1;
    fx.setStatus(500);
    for (let i = 0; i < 10; i += 1) {
      const res = await call(fx.ports.tunnelPort, 'GET', '/control', jwt(rsToken(`stale-${i}`, claims(nowSec))));
      assert.equal(res.status, 401);
    }
    assert.equal(fx.hits(), populated + 1);
  } finally {
    await fx.cleanup();
  }
});

test('parallel JWKS misses coalesce onto 1 outbound fetch', async () => {
  const fx = await boot();
  const nowSec = () => Math.floor(fx.nowMs / 1000);
  try {
    fx.setStatus(500);
    fx.hold();
    const requests = Array.from({ length: 10 }, (_, i) =>
      call(fx.ports.tunnelPort, 'GET', '/control', jwt(rsToken(`parallel-${i}`, claims(nowSec)))),
    );
    await waitFor(() => fx.hits() === 1);
    await new Promise((resolve) => setTimeout(resolve, 40));
    assert.equal(fx.hits(), 1);
    fx.release();
    const results = await Promise.all(requests);
    assert.equal(fx.hits(), 1);
    for (const res of results) {
      assert.equal(res.status, 401);
      assert.equal(json(res.body).error, 'access_invalid');
    }
  } finally {
    fx.release();
    await fx.cleanup();
  }
});

test('a public display does not fetch JWKS just because a JWT header is present', async () => {
  const fx = await boot({ displayPublic: true });
  const nowSec = () => Math.floor(fx.nowMs / 1000);
  try {
    const res = await call(fx.ports.tunnelPort, 'GET', '/display', jwt(rsToken('not-loaded', claims(nowSec))));
    assert.equal(res.status, 200, res.body.slice(0, 80));
    assert.equal(fx.hits(), 0);
  } finally {
    await fx.cleanup();
  }
});

test('a tunnel JWT without a subject cannot mint or share a session', async () => {
  const fx = await boot();
  const nowSec = () => Math.floor(fx.nowMs / 1000);
  try {
    const missing = sign(fx.key, 'kid-1', claims(nowSec, { sub: undefined }));
    const empty = sign(fx.key, 'kid-1', claims(nowSec, { sub: '' }));
    const blank = sign(fx.key, 'kid-1', claims(nowSec, { sub: '   ' }));
    for (const token of [missing, empty, blank]) {
      const page = await call(fx.ports.tunnelPort, 'GET', '/control', jwt(token));
      assert.equal(page.status, 401);
      assert.equal(json(page.body).error, 'access_invalid');
      const login = await call(fx.ports.tunnelPort, 'POST', '/api/login', {
        ...jwt(token),
        origin: 'https://clock.example.com',
        'content-type': 'application/json',
      }, JSON.stringify({ pin: PIN }));
      assert.equal(login.status, 401, login.body);
      assert.equal(json(login.body).error, 'access_invalid');
      assert.equal(login.headers['set-cookie'], undefined);
    }
    assert.equal(fx.handle.sessions.tunnel.size, 0);
    assert.equal(fx.sleeps.length, 0);
    assert.equal(fx.handle.lockouts.tunnel.delayMs('sub:'), 500);
    assert.equal(fx.logs.join('\n').includes('pin failed'), false);
    const real = sign(fx.key, 'kid-1', claims(nowSec, { sub: 'person-a' }));
    const minted = await call(fx.ports.tunnelPort, 'POST', '/api/login', {
      ...jwt(real),
      origin: 'https://clock.example.com',
      'content-type': 'application/json',
    }, JSON.stringify({ pin: PIN }));
    assert.equal(minted.status, 200, minted.body);
    const cookie = String(minted.headers['set-cookie']).split(';')[0] ?? '';
    const shared = await call(fx.ports.tunnelPort, 'POST', '/api/hand/clear', {
      ...jwt(empty),
      origin: 'https://clock.example.com',
      cookie,
      'content-type': 'application/json',
    }, '{}');
    assert.equal(shared.status, 401);
    assert.equal(json(shared.body).error, 'access_invalid');
    assert.equal(fx.handle.sessions.tunnel.size, 1);
  } finally {
    await fx.cleanup();
  }
});

test('changing the team or audience drops the JWKS cache and tunnel sessions', async () => {
  const fx = await boot();
  const nowSec = () => Math.floor(fx.nowMs / 1000);
  try {
    const local = await call(fx.ports.localPort, 'POST', '/api/login', {
      host: `127.0.0.1:${fx.ports.localPort}`,
      origin: `http://127.0.0.1:${fx.ports.localPort}`,
      'content-type': 'application/json',
    }, JSON.stringify({ pin: PIN }));
    assert.equal(local.status, 200, local.body);
    const token = sign(fx.key, 'kid-1', claims(nowSec, { sub: 'person-a' }));
    const remote = await call(fx.ports.tunnelPort, 'POST', '/api/login', {
      ...jwt(token),
      origin: 'https://clock.example.com',
      'content-type': 'application/json',
    }, JSON.stringify({ pin: PIN }));
    assert.equal(remote.status, 200, remote.body);
    assert.equal(fx.handle.sessions.tunnel.size, 1);
    assert.equal(fx.handle.sessions.local.size, 1);
    const hits = fx.hits();
    writeTunnelFields(configFile(fx.dir), { teamDomain: 'theclockpoker', audienceTag: 'otherAud', displayPublic: false });
    fx.handle.reloadTunnelConfig();
    assert.equal(fx.handle.sessions.tunnel.size, 0);
    assert.equal(fx.handle.sessions.local.size, 1);
    const staleAud = await call(fx.ports.tunnelPort, 'GET', '/control', jwt(token));
    assert.equal(staleAud.status, 401);
    assert.equal(json(staleAud.body).error, 'access_invalid');
    assert.equal(fx.hits(), hits + 1);
    const next = sign(fx.key, 'kid-1', claims(nowSec, { sub: 'person-a', aud: 'otherAud' }));
    const again = await call(fx.ports.tunnelPort, 'POST', '/api/login', {
      ...jwt(next),
      origin: 'https://clock.example.com',
      'content-type': 'application/json',
    }, JSON.stringify({ pin: PIN }));
    assert.equal(again.status, 200, again.body);
    assert.equal(fx.handle.sessions.tunnel.size, 1);
    const beforeFlag = fx.hits();
    writeTunnelFields(configFile(fx.dir), { teamDomain: 'theclockpoker', audienceTag: 'otherAud', displayPublic: true });
    fx.handle.reloadTunnelConfig();
    assert.equal(fx.handle.sessions.tunnel.size, 1);
    const still = await call(fx.ports.tunnelPort, 'GET', '/control', jwt(next));
    assert.equal(still.status, 200, still.body);
    assert.equal(fx.hits(), beforeFlag);
  } finally {
    await fx.cleanup();
  }
});

test('a properly signed JWT with an unknown crit header is rejected for crit, not signature', async () => {
  const fx = await boot();
  const nowSec = () => Math.floor(fx.nowMs / 1000);
  try {
    const header = { alg: 'RS256', kid: 'kid-1', typ: 'JWT', crit: ['bork'] };
    const signed = signHeader(fx.key, header, claims(nowSec));
    const rejected = await call(fx.ports.tunnelPort, 'GET', '/control', jwt(signed));
    assert.equal(rejected.status, 401);
    assert.equal(json(rejected.body).error, 'access_invalid');
    assert.equal(fx.hits(), 0);
    const bad = sign(pair('kid-1').privateKey, 'kid-1', claims(nowSec));
    const signature = await call(fx.ports.tunnelPort, 'GET', '/control', jwt(bad));
    assert.equal(signature.status, 401);
    assert.equal(json(signature.body).error, 'access_invalid');
    assert.equal(fx.hits(), 1);
    const good = await call(fx.ports.tunnelPort, 'GET', '/control', jwt(sign(fx.key, 'kid-1', claims(nowSec))));
    assert.equal(good.status, 200, good.body);
  } finally {
    await fx.cleanup();
  }
});

test('a 302 with a valid Location is rejected and a chunked JWKS over 256 KiB is aborted', async () => {
  const good = await listenJwks([]);
  const redirected = await listenRedirect(good.url);
  try {
    await assert.rejects(() => fetchJwksDocument(redirected.url));
    assert.equal(good.hits(), 0);
    assert.equal(redirected.hits(), 1);
  } finally {
    await redirected.close();
    await good.close();
  }

  let continued = false;
  const fat = await new Promise<{ url: string; close: () => Promise<void> }>((resolve, reject) => {
    const server = createServer((_req, res) => {
      res.writeHead(200, { 'content-type': 'application/json' });
      res.write(Buffer.alloc(JWKS_MAX_BYTES + 1, 0x61));
      _req.on('close', () => {
        continued = true;
        res.destroy();
      });
    });
    server.on('error', reject);
    server.listen(0, '127.0.0.1', () => {
      const address = server.address();
      const port = address && typeof address === 'object' ? address.port : 0;
      resolve({
        url: `http://127.0.0.1:${port}/certs`,
        close: () => shutServer(server),
      });
    });
  });
  try {
    const started = Date.now();
    await assert.rejects(() => fetchJwksDocument(fat.url), /jwks too large/);
    assert.ok(Date.now() - started < 1500);
    for (let i = 0; i < 50 && !continued; i += 1) {
      await new Promise((resolve) => setTimeout(resolve, 10));
    }
    assert.equal(continued, true);
  } finally {
    await fat.close();
  }
});

test('JWKS fetch rejects redirects and bodies over 256 KiB', async () => {
  const fx = await boot();
  const nowSec = () => Math.floor(fx.nowMs / 1000);
  try {
    fx.setStatus(302);
    const redirected = await call(fx.ports.tunnelPort, 'GET', '/control', jwt(sign(fx.key, 'kid-1', claims(nowSec))));
    assert.equal(redirected.status, 401);
    assert.equal(json(redirected.body).error, 'access_invalid');
    assert.equal(fx.hits(), 1);
    fx.nowMs += 60_000;
    const fat = Buffer.from(JSON.stringify({
      keys: [fx.jwk, { kty: 'oct', kid: 'pad', k: 'a'.repeat(300 * 1024) }],
    }));
    assert.ok(fat.byteLength > 256 * 1024);
    fx.setBody(fat);
    const oversized = await call(fx.ports.tunnelPort, 'GET', '/control', jwt(sign(fx.key, 'kid-1', claims(nowSec))));
    assert.equal(oversized.status, 401);
    assert.equal(json(oversized.body).error, 'access_invalid');
  } finally {
    await fx.cleanup();
  }
});

test('missing access config fails closed and does not fetch JWKS', async () => {
  const fx = await boot({ configure: false });
  const nowSec = () => Math.floor(fx.nowMs / 1000);
  try {
    const token = sign(fx.key, 'kid-1', claims(nowSec));
    const closed = await call(fx.ports.tunnelPort, 'GET', '/control', jwt(token));
    assert.equal(closed.status, 401);
    assert.equal(json(closed.body).error, 'access_required');
    assert.equal(fx.hits(), 0);
    const display = await call(fx.ports.tunnelPort, 'GET', '/display', { host: 'clock.example.com' });
    assert.equal(display.status, 401);
    assert.equal(json(display.body).error, 'access_required');
  } finally {
    await fx.cleanup();
  }
});

test('tunnel display exemption follows the flag and /display/check stays blocked', async () => {
  const fx = await boot({ displayPublic: false });
  const nowSec = () => Math.floor(fx.nowMs / 1000);
  try {
    for (const path of ['/display', '/api/state', '/api/events', '/events', '/display.js']) {
      const closed = await call(fx.ports.tunnelPort, 'GET', path, { host: 'clock.example.com' });
      assert.equal(closed.status, 401, path);
      assert.equal(json(closed.body).error, 'access_required');
    }
    const token = sign(fx.key, 'kid-1', claims(nowSec));
    for (const flag of [false, true]) {
      writeTunnelFields(configFile(fx.dir), { teamDomain: 'theclockpoker', audienceTag: AUD, displayPublic: flag });
      fx.handle.reloadTunnelConfig();
      for (const headers of [{ host: 'clock.example.com' }, jwt(token)]) {
        const blocked = await call(fx.ports.tunnelPort, 'POST', '/display/check', {
          ...headers,
          origin: 'https://clock.example.com',
          'content-type': 'application/json',
        }, JSON.stringify({ status: 'ok' }));
        assert.equal(blocked.status, 403, `flag ${flag}`);
        assert.equal(json(blocked.body).error, 'tunnel_blocked');
      }
    }
    for (const path of ['/display', '/api/state', '/api/events', '/events', '/display.js', '/live.js']) {
      const stream = path === '/events' || path === '/api/events';
      const open = await call(fx.ports.tunnelPort, 'GET', path, { host: 'clock.example.com' }, undefined, stream);
      assert.equal(open.status, 200, `${path} ${open.body.slice(0, 120)}`);
      assert.equal(open.body.includes(PIN), false);
      assertDoc(open.headers, 'tunnel');
    }
    const state = json(await call(fx.ports.tunnelPort, 'GET', '/api/state', { host: 'clock.example.com' }).then((res) => res.body));
    assert.equal(JSON.stringify(state).includes(PIN), false);
    for (const path of ['/control', '/control.js', '/setup.js', '/hand-entry.js']) {
      const still = await call(fx.ports.tunnelPort, 'GET', path, { host: 'clock.example.com' });
      assert.equal(still.status, 401, path);
      assert.equal(json(still.body).error, 'access_required');
    }
    const bypasses = ['/display/../control', '/display%2e%2e/control', '/display/check'];
    for (const path of bypasses) {
      const bypass = await call(fx.ports.tunnelPort, 'GET', path, { host: 'clock.example.com' });
      assert.notEqual(bypass.status, 200, path);
      assert.equal(bypass.body.includes('High Hand Control'), false, path);
    }
    const localCheck = await call(fx.ports.localPort, 'POST', '/display/check', {
      host: `127.0.0.1:${fx.ports.localPort}`,
      'content-type': 'application/json',
    }, JSON.stringify({ status: 'ok' }));
    assert.equal(localCheck.status, 200, localCheck.body);
    assert.equal(json(localCheck.body).accepted, true);

    for (const route of APP_ROUTES) {
      if (route.method === 'GET') continue;
      const denied = await call(fx.ports.tunnelPort, route.method, route.url, {
        host: 'clock.example.com',
        origin: 'https://clock.example.com',
        'content-type': 'application/json',
      }, '{}');
      if (route.url === '/display/check') {
        assert.equal(denied.status, 403, route.url);
        assert.equal(json(denied.body).error, 'tunnel_blocked');
        continue;
      }
      assert.equal(denied.status, 401, `${route.method} ${route.url} ${denied.body}`);
      assert.equal(json(denied.body).error, 'access_required');
    }
    const sessionAlias = await call(fx.ports.tunnelPort, 'POST', '/api/session', { host: 'clock.example.com' }, '{}');
    assert.equal(sessionAlias.status, 401);
    assert.equal(json(sessionAlias.body).error, 'access_required');
    const sessionWithJwt = await call(fx.ports.tunnelPort, 'POST', '/api/session', {
      ...jwt(token),
      origin: 'https://clock.example.com',
      'content-type': 'application/json',
    }, '{}');
    assert.equal(sessionWithJwt.status, 404);
  } finally {
    await fx.cleanup();
  }
});

test('sessions stay on the listener that minted them', async () => {
  const fx = await boot();
  const nowSec = () => Math.floor(fx.nowMs / 1000);
  try {
    const local = await call(fx.ports.localPort, 'POST', '/api/login', {
      host: `127.0.0.1:${fx.ports.localPort}`,
      origin: `http://127.0.0.1:${fx.ports.localPort}`,
      'content-type': 'application/json',
    }, JSON.stringify({ pin: PIN }));
    assert.equal(local.status, 200, local.body);
    const localCookie = String(local.headers['set-cookie']);
    assert.match(localCookie, /^sid=[A-Za-z0-9_-]{43}; HttpOnly; SameSite=Strict; Path=\/; Max-Age=43200$/);
    assert.doesNotMatch(localCookie, /Secure/);
    assert.doesNotMatch(localCookie, /Domain=/i);

    const bare = await call(fx.ports.localPort, 'POST', '/api/hand/clear', {
      host: `127.0.0.1:${fx.ports.localPort}`,
      origin: `http://127.0.0.1:${fx.ports.localPort}`,
      'content-type': 'application/json',
    }, '{}');
    assert.equal(bare.status, 401);
    assert.equal(json(bare.body).error, 'no_session');

    const cleared = await call(fx.ports.localPort, 'POST', '/api/hand/clear', {
      host: `127.0.0.1:${fx.ports.localPort}`,
      origin: `http://127.0.0.1:${fx.ports.localPort}`,
      cookie: localCookie.split(';')[0] ?? '',
      'content-type': 'application/json',
    }, '{}');
    assert.equal(cleared.status, 200, cleared.body);

    const subA = sign(fx.key, 'kid-1', claims(nowSec, { sub: 'person-a', email: 'a@example.com' }));
    const subB = sign(fx.key, 'kid-1', claims(nowSec, { sub: 'person-b' }));
    const remote = await call(fx.ports.tunnelPort, 'POST', '/api/login', {
      ...jwt(subA),
      origin: 'https://clock.example.com',
      'content-type': 'application/json',
    }, JSON.stringify({ pin: PIN }));
    assert.equal(remote.status, 200, remote.body);
    const tunnelCookie = String(remote.headers['set-cookie']);
    assert.match(tunnelCookie, /^sid=[A-Za-z0-9_-]{43}; Secure; HttpOnly; SameSite=Lax; Path=\/; Max-Age=43200$/);
    assert.doesNotMatch(tunnelCookie, /Domain=/i);
    assert.equal(remote.body.includes('a@example.com'), false);

    const foreignOrigin = await call(fx.ports.tunnelPort, 'POST', '/api/hand/clear', {
      ...jwt(subA),
      origin: 'https://clock.example.com.evil.example',
      cookie: tunnelCookie.split(';')[0] ?? '',
      'content-type': 'application/json',
    }, '{}');
    assert.equal(foreignOrigin.status, 403);
    assert.equal(json(foreignOrigin.body).error, 'bad_origin');
    const httpOrigin = await call(fx.ports.tunnelPort, 'POST', '/api/hand/clear', {
      ...jwt(subA),
      origin: 'http://clock.example.com',
      cookie: tunnelCookie.split(';')[0] ?? '',
      'content-type': 'application/json',
    }, '{}');
    assert.equal(httpOrigin.status, 403);
    assert.equal(json(httpOrigin.body).error, 'bad_origin');

    const remoteClear = await call(fx.ports.tunnelPort, 'POST', '/api/hand/clear', {
      ...jwt(subA),
      origin: 'https://clock.example.com',
      cookie: tunnelCookie.split(';')[0] ?? '',
      'content-type': 'application/json',
    }, '{}');
    assert.equal(remoteClear.status, 200, remoteClear.body);

    const mismatched = await call(fx.ports.tunnelPort, 'POST', '/api/hand/clear', {
      ...jwt(subB),
      origin: 'https://clock.example.com',
      cookie: tunnelCookie.split(';')[0] ?? '',
      'content-type': 'application/json',
    }, '{}');
    assert.equal(mismatched.status, 401);
    assert.equal(json(mismatched.body).error, 'no_session');

    const localOnTunnel = await call(fx.ports.tunnelPort, 'POST', '/api/hand/clear', {
      ...jwt(subA),
      origin: 'https://clock.example.com',
      cookie: localCookie.split(';')[0] ?? '',
      'content-type': 'application/json',
    }, '{}');
    assert.equal(localOnTunnel.status, 401);
    assert.equal(json(localOnTunnel.body).error, 'no_session');

    const tunnelOnLocal = await call(fx.ports.localPort, 'POST', '/api/hand/clear', {
      host: `127.0.0.1:${fx.ports.localPort}`,
      origin: `http://127.0.0.1:${fx.ports.localPort}`,
      cookie: tunnelCookie.split(';')[0] ?? '',
      'content-type': 'application/json',
    }, '{}');
    assert.equal(tunnelOnLocal.status, 401);
    assert.equal(json(tunnelOnLocal.body).error, 'no_session');

    const options = await call(fx.ports.tunnelPort, 'OPTIONS', '/api/hand', jwt(subA));
    assert.equal(options.status, 404);
    assert.equal(Object.keys(options.headers).some((name) => name.toLowerCase().startsWith('access-control-')), false);
  } finally {
    await fx.cleanup();
  }
});

test('desktop hard stop is 503 writes_locked and clearHardStop clears the per-IP delay', async () => {
  const fx = await boot();
  const nowSec = () => Math.floor(fx.nowMs / 1000);
  try {
    const login = await call(fx.ports.localPort, 'POST', '/api/login', {
      host: `127.0.0.1:${fx.ports.localPort}`,
      origin: `http://127.0.0.1:${fx.ports.localPort}`,
      'content-type': 'application/json',
    }, JSON.stringify({ pin: PIN }));
    assert.equal(login.status, 200, login.body);
    const cookie = String(login.headers['set-cookie']).split(';')[0] ?? '';
    const now = Date.now();
    for (let i = 0; i < 99; i += 1) fx.handle.lockouts.local.fail('desk', now);
    assert.equal(fx.handle.lockouts.local.delayMs('desk'), 30_000);
    assert.equal(fx.handle.lockouts.tunnel.isHard(), false);
    const locked = await call(fx.ports.localPort, 'POST', '/api/login', {
      host: `127.0.0.1:${fx.ports.localPort}`,
      origin: `http://127.0.0.1:${fx.ports.localPort}`,
      'content-type': 'application/json',
    }, JSON.stringify({ pin: '000000' }));
    assert.equal(locked.status, 503, locked.body);
    assert.equal(json(locked.body).error, 'writes_locked');
    assert.ok(fx.logs.some((line) => line.includes('ALERT writes locked after 100 PIN failures since start. Reset from this console.')));
    assert.equal(fx.logs.some((line) => line.includes('type reset in this terminal')), false);
    const write = await call(fx.ports.localPort, 'POST', '/api/hand/clear', {
      host: `127.0.0.1:${fx.ports.localPort}`,
      origin: `http://127.0.0.1:${fx.ports.localPort}`,
      cookie,
      'content-type': 'application/json',
    }, '{}');
    assert.equal(write.status, 503);
    assert.equal(json(write.body).error, 'writes_locked');

    const token = sign(fx.key, 'kid-1', claims(nowSec, { sub: 'tunnel-user' }));
    const tunnelLogin = await call(fx.ports.tunnelPort, 'POST', '/api/login', {
      ...jwt(token),
      origin: 'https://clock.example.com',
      'content-type': 'application/json',
    }, JSON.stringify({ pin: '000000' }));
    assert.equal(tunnelLogin.status, 401, tunnelLogin.body);
    assert.equal(json(tunnelLogin.body).error, 'Wrong PIN');
    assert.equal(fx.handle.lockouts.tunnel.isHard(), false);

    fx.handle.clearHardStops();
    assert.equal(fx.handle.lockouts.local.isHard(), false);
    assert.equal(fx.handle.lockouts.local.delayMs('desk'), 500);
    const before = fx.sleeps.length;
    const after = await call(fx.ports.localPort, 'POST', '/api/login', {
      host: `127.0.0.1:${fx.ports.localPort}`,
      origin: `http://127.0.0.1:${fx.ports.localPort}`,
      'content-type': 'application/json',
    }, JSON.stringify({ pin: '000000' }));
    assert.equal(after.status, 423, after.body);
    assert.equal(json(after.body).error, 'locked');
    assert.equal(fx.sleeps[before], 500);
  } finally {
    await fx.cleanup();
  }
});

test('tunnel client keys follow CF-Connecting-IP and ignore X-Forwarded-For', async () => {
  const fx = await boot();
  const nowSec = () => Math.floor(fx.nowMs / 1000);
  try {
    const sub = sign(fx.key, 'kid-1', claims(nowSec, { sub: 'same-person' }));
    const a = await wrongPin(fx, { 'cf-connecting-ip': '203.0.113.5' }, sub);
    const b = await wrongPin(fx, { 'cf-connecting-ip': '203.0.113.9' }, sub);
    const a2 = await wrongPin(fx, { 'cf-connecting-ip': '203.0.113.5' }, sub);
    assert.equal(a.status, 401);
    assert.equal(b.status, 401);
    assert.equal(a.sleep, 500);
    assert.equal(b.sleep, 500);
    assert.equal(a2.sleep, 1000);

    const xff1 = await wrongPin(fx, { 'x-forwarded-for': '198.51.100.1' }, sub);
    const xff2 = await wrongPin(fx, { 'x-forwarded-for': '198.51.100.2' }, sub);
    assert.ok(xff2.sleep > xff1.sleep);

    const localA = await call(fx.ports.localPort, 'POST', '/api/login', {
      host: `127.0.0.1:${fx.ports.localPort}`,
      origin: `http://127.0.0.1:${fx.ports.localPort}`,
      'cf-connecting-ip': '203.0.113.5',
      'content-type': 'application/json',
    }, JSON.stringify({ pin: '000000' }));
    const localB = await call(fx.ports.localPort, 'POST', '/api/login', {
      host: `127.0.0.1:${fx.ports.localPort}`,
      origin: `http://127.0.0.1:${fx.ports.localPort}`,
      'cf-connecting-ip': '203.0.113.9',
      'content-type': 'application/json',
    }, JSON.stringify({ pin: '000000' }));
    assert.equal(localA.status, 401);
    assert.equal(localB.status, 401);
    const localSleeps = fx.sleeps.slice(-2);
    assert.ok((localSleeps[1] ?? 0) > (localSleeps[0] ?? 0));
  } finally {
    await fx.cleanup();
  }
});

test('a second login for the same client key does not stack the PIN counter', async () => {
  let release: () => void = () => {};
  const gate = new Promise<void>((resolve) => {
    release = resolve;
  });
  let entered: () => void = () => {};
  const started = new Promise<void>((resolve) => {
    entered = resolve;
  });
  const fx = await boot({
    sleep: async (ms) => {
      fx.sleeps.push(ms);
      entered();
      await gate;
    },
  });
  const nowSec = () => Math.floor(fx.nowMs / 1000);
  try {
    const sub = sign(fx.key, 'kid-1', claims(nowSec, { sub: 'waiting' }));
    const headers = {
      ...jwt(sub),
      origin: 'https://clock.example.com',
      'cf-connecting-ip': '203.0.113.40',
      'content-type': 'application/json',
    };
    const first = call(fx.ports.tunnelPort, 'POST', '/api/login', headers, JSON.stringify({ pin: '000000' }));
    await Promise.race([
      started,
      new Promise((_, reject) => setTimeout(() => reject(new Error('login did not reach the PIN delay')), 3000)),
    ]);
    const second = await call(fx.ports.tunnelPort, 'POST', '/api/login', headers, JSON.stringify({ pin: '000000' }));
    assert.equal(second.status, 429);
    assert.equal(json(second.body).error, 'login_in_progress');
    release();
    const finished = await first;
    assert.equal(finished.status, 401, finished.body);
    assert.equal(json(finished.body).error, 'Wrong PIN');
    assert.equal(fx.sleeps.length, 1);
  } finally {
    release();
    await fx.cleanup();
  }
});

type Boot = {
  dir: string;
  handle: DesktopHandle;
  ports: { localPort: number; tunnelPort: number; lanPort: number };
  sleeps: number[];
  logs: string[];
  nowMs: number;
  key: KeyObject;
  jwk: RsaJwk;
  hits: () => number;
  setKeys: (keys: RsaJwk[]) => void;
  setStatus: (status: number) => void;
  setBody: (body: Buffer | null) => void;
  hold: () => void;
  release: () => void;
  cleanup: () => Promise<void>;
};

test('tunnel history and schedules require a PIN session bound to the JWT sub', async () => {
  const fx = await boot();
  const nowSec = () => Math.floor(fx.nowMs / 1000);
  const names = ['AlphaQuietSchedule', 'ZebraQuietSchedule'];
  const hand = 'K9K9K';
  try {
    const localLogin = await call(fx.ports.localPort, 'POST', '/api/login', {
      host: `127.0.0.1:${fx.ports.localPort}`,
      origin: `http://127.0.0.1:${fx.ports.localPort}`,
      'content-type': 'application/json',
    }, JSON.stringify({ pin: PIN }));
    assert.equal(localLogin.status, 200, localLogin.body);
    const localCookie = String(localLogin.headers['set-cookie']).split(';')[0] ?? '';
    const windows = [
      { name: names[0], start: '00:00', end: '00:30', intervalMin: 17, payout: 111 },
      { name: names[1], start: '23:00', end: '23:30', intervalMin: 19, payout: 222 },
    ];
    for (const window of windows) {
      const saved = await call(fx.ports.localPort, 'POST', '/api/sessions', {
        host: `127.0.0.1:${fx.ports.localPort}`,
        origin: `http://127.0.0.1:${fx.ports.localPort}`,
        cookie: localCookie,
        'content-type': 'application/json',
      }, JSON.stringify(window));
      assert.equal(saved.status, 200, saved.body);
    }
    fx.handle.db.prepare(
      `INSERT INTO history (id, session_id, session_name, period_end, ranks, flush, table_no, payout)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
    ).run('hist-1', 'hist-1', names[0], new Date().toISOString(), hand, 0, '4', 333);

    const localHistory = await call(fx.ports.localPort, 'GET', '/api/history', {
      host: `127.0.0.1:${fx.ports.localPort}`,
    });
    assert.equal(localHistory.status, 200, localHistory.body);
    assert.equal(localHistory.body.includes(hand), true);
    assert.equal(localHistory.body.includes(names[0] ?? ''), true);
    const localPage = await call(fx.ports.localPort, 'GET', '/control/history', {
      host: `127.0.0.1:${fx.ports.localPort}`,
    });
    assert.equal(localPage.status, 200);
    assert.equal(localPage.body.includes('id="history-body"'), true);
    const localSessions = await call(fx.ports.localPort, 'GET', '/api/sessions', {
      host: `127.0.0.1:${fx.ports.localPort}`,
    });
    assert.equal(localSessions.status, 200);
    assert.equal(localSessions.body.includes(names[0] ?? ''), true);
    assert.equal(localSessions.body.includes(names[1] ?? ''), true);

    const subA = sign(fx.key, 'kid-1', claims(nowSec, { sub: 'person-a' }));
    const subB = sign(fx.key, 'kid-1', claims(nowSec, { sub: 'person-b' }));
    for (const path of ['/api/history', '/api/sessions', '/api/schedules']) {
      const closed = await call(fx.ports.tunnelPort, 'GET', path, jwt(subA));
      assert.equal(closed.status, 401, path);
      assert.equal(json(closed.body).error, 'no_session');
      assert.equal(closed.body.includes(hand), false);
      assert.equal(closed.body.includes(names[0] ?? ''), false);
      assert.equal(closed.body.includes(names[1] ?? ''), false);
    }
    for (const path of ['/control', '/control/history', '/setup']) {
      const page = await call(fx.ports.tunnelPort, 'GET', path, jwt(subA));
      assert.equal(page.status, 200, `${path} ${page.body.slice(0, 80)}`);
      assert.equal(page.body.includes('id="pin-panel"'), true, path);
      assert.equal(page.body.includes('Enter the staff PIN'), true, path);
      assert.equal(page.body.includes('id="history-body"'), false, path);
      assert.equal(page.body.includes(hand), false, path);
      assert.equal(page.body.includes(names[0] ?? ''), false, path);
      assert.equal(page.body.includes(names[1] ?? ''), false, path);
    }

    const login = await call(fx.ports.tunnelPort, 'POST', '/api/login', {
      ...jwt(subA),
      origin: 'https://clock.example.com',
      'content-type': 'application/json',
    }, JSON.stringify({ pin: PIN }));
    assert.equal(login.status, 200, login.body);
    const cookie = String(login.headers['set-cookie']).split(';')[0] ?? '';
    for (const path of ['/api/history', '/api/sessions', '/api/schedules']) {
      const wrong = await call(fx.ports.tunnelPort, 'GET', path, { ...jwt(subB), cookie });
      assert.equal(wrong.status, 401, path);
      assert.equal(json(wrong.body).error, 'no_session');
      assert.equal(wrong.body.includes(names[0] ?? ''), false);
      const open = await call(fx.ports.tunnelPort, 'GET', path, { ...jwt(subA), cookie });
      assert.equal(open.status, 200, `${path} ${open.body}`);
      if (path === '/api/history') assert.equal(open.body.includes(hand), true);
      else {
        assert.equal(open.body.includes(names[0] ?? ''), true);
        assert.equal(open.body.includes(names[1] ?? ''), true);
      }
    }
    const historyPage = await call(fx.ports.tunnelPort, 'GET', '/control/history', { ...jwt(subA), cookie });
    assert.equal(historyPage.status, 200);
    assert.equal(historyPage.body.includes('id="history-body"'), true);
    assert.equal(historyPage.body.includes("Today's high hands"), true);
    const wrongPage = await call(fx.ports.tunnelPort, 'GET', '/control/history', { ...jwt(subB), cookie });
    assert.equal(wrongPage.status, 200);
    assert.equal(wrongPage.body.includes('id="pin-panel"'), true);
    assert.equal(wrongPage.body.includes(hand), false);
    assert.equal(wrongPage.body.includes(names[0] ?? ''), false);

    const state = json(await call(fx.ports.tunnelPort, 'GET', '/api/state', jwt(subA)).then((res) => res.body)) as {
      sessionName?: string | null;
    };
    const stateText = JSON.stringify(state);
    assert.equal(stateText.includes(hand), false);
    assert.equal(stateText.includes('intervalMin'), false);
    assert.equal('sessions' in state, false);
    assert.equal('rows' in state, false);
    assert.equal('history' in state, false);
    for (const name of names) {
      if (name !== state.sessionName) assert.equal(stateText.includes(name), false, name);
    }
    const events = await readSse(fx.ports.tunnelPort, '/api/events', jwt(subA));
    assert.equal(events.status, 200);
    assert.equal(events.body.includes(hand), false);
    assert.equal(events.body.includes('intervalMin'), false);
    const legacy = await readSse(fx.ports.tunnelPort, '/events', jwt(subA));
    assert.equal(legacy.body.includes(hand), false);
    assert.equal(legacy.body.includes('intervalMin'), false);

    writeTunnelFields(configFile(fx.dir), { teamDomain: 'theclockpoker', audienceTag: AUD, displayPublic: true });
    fx.handle.reloadTunnelConfig();
    const publicState = await call(fx.ports.tunnelPort, 'GET', '/api/state', { host: 'clock.example.com' });
    assert.equal(publicState.status, 200, publicState.body);
    assert.equal(publicState.body.includes(hand), false);
    assert.equal(publicState.body.includes('intervalMin'), false);
    const display = await call(fx.ports.tunnelPort, 'GET', '/display', { host: 'clock.example.com' });
    assert.equal(display.status, 200, display.body.slice(0, 80));
    assert.equal(display.body.includes(hand), false);
    assert.equal(display.body.includes('AlphaQuietSchedule') && display.body.includes('ZebraQuietSchedule'), false);
  } finally {
    await fx.cleanup();
  }
});

async function boot(options?: {
  displayPublic?: boolean;
  configure?: boolean;
  sleep?: (ms: number) => Promise<void>;
}): Promise<Boot> {
  const dir = mkdtempSync(join(tmpdir(), 'theclockpoker-access-'));
  let handle: DesktopHandle | null = null;
  let jwks: Awaited<ReturnType<typeof listenJwks>> | null = null;
  try {
    const generated = pair('kid-1');
    jwks = await listenJwks([generated.jwk]);
    const sleeps: number[] = [];
    const logs: string[] = [];
    const clock = { nowMs: Date.parse('2026-11-26T12:00:00Z') };
    const stub = jwks;
    handle = createDesktopServers({
      dataDir: dir,
      localPort: 0,
      tunnelPort: 0,
      publicHosts: ['clock.example.com'],
      sleep: options?.sleep ?? (async (ms) => {
        sleeps.push(ms);
      }),
      log: {
        info: (message) => logs.push(message),
        warn: (message) => logs.push(message),
        error: (message) => logs.push(message),
      },
      jwksUrlFor: () => stub.url,
      accessNow: () => clock.nowMs,
    });
    handle.setPin(PIN);
    if (options?.configure !== false) {
      writeTunnelFields(configFile(dir), {
        teamDomain: 'theclockpoker',
        audienceTag: AUD,
        displayPublic: options?.displayPublic === true,
      });
      handle.reloadTunnelConfig();
    }
    await handle.listen();
    const running = handle;
    const localAddr = running.local.server.address();
    const tunnelAddr = running.tunnel.server.address();
    if (!localAddr || typeof localAddr !== 'object' || !tunnelAddr || typeof tunnelAddr !== 'object') {
      throw new Error('listeners did not bind an ephemeral port');
    }
    const ports = { localPort: localAddr.port, tunnelPort: tunnelAddr.port, lanPort: 0 };
    const fx: Boot = {
      dir,
      handle: running,
      ports,
      sleeps,
      logs,
      get nowMs() {
        return clock.nowMs;
      },
      set nowMs(value: number) {
        clock.nowMs = value;
      },
      key: generated.privateKey,
      jwk: generated.jwk,
      hits: stub.hits,
      setKeys: stub.setKeys,
      setStatus: stub.setStatus,
      setBody: stub.setBody,
      hold: stub.hold,
      release: stub.release,
      async cleanup() {
        releaseSockets(running.local.server);
        releaseSockets(running.tunnel.server);
        await running.close();
        await stub.close();
        rmSync(dir, { recursive: true, force: true });
      },
    };
    return fx;
  } catch (error) {
    if (handle) {
      releaseSockets(handle.local.server);
      releaseSockets(handle.tunnel.server);
      await handle.close();
    }
    await jwks?.close();
    rmSync(dir, { recursive: true, force: true });
    throw error;
  }
}

function claims(nowSec: () => number, extra: Record<string, unknown> = {}): Record<string, unknown> {
  return { iss: ISS, aud: AUD, exp: nowSec() + 3600, sub: 'user-1', ...extra };
}

function jwt(token: string): Record<string, string> {
  return { host: 'clock.example.com', 'cf-access-jwt-assertion': token };
}

async function wrongPin(fx: Boot, extra: Record<string, string>, token: string) {
  const before = fx.sleeps.length;
  const res = await call(fx.ports.tunnelPort, 'POST', '/api/login', {
    ...jwt(token),
    origin: 'https://clock.example.com',
    'content-type': 'application/json',
    ...extra,
  }, JSON.stringify({ pin: '000000' }));
  return { ...res, sleep: fx.sleeps[before] ?? -1 };
}

function sign(privateKey: KeyObject, kid: string, payload: Record<string, unknown>): string {
  return signHeader(privateKey, { alg: 'RS256', kid, typ: 'JWT' }, payload);
}

function signHeader(privateKey: KeyObject, header: Record<string, unknown>, payload: Record<string, unknown>): string {
  const encoded = Buffer.from(JSON.stringify(header)).toString('base64url');
  const body = Buffer.from(JSON.stringify(payload)).toString('base64url');
  const data = `${encoded}.${body}`;
  const signature = createSign('RSA-SHA256').update(data).sign(privateKey).toString('base64url');
  return `${data}.${signature}`;
}

function unsigned(header: Record<string, unknown>, payload: Record<string, unknown>): string {
  const h = Buffer.from(JSON.stringify(header)).toString('base64url');
  const p = Buffer.from(JSON.stringify(payload)).toString('base64url');
  return `${h}.${p}.`;
}

function rsToken(kid: string, payload: Record<string, unknown>): string {
  return unsigned({ alg: 'RS256', kid, typ: 'JWT' }, payload);
}

async function waitFor(ready: () => boolean): Promise<void> {
  for (let i = 0; i < 50; i += 1) {
    if (ready()) return;
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
  throw new Error('timed out waiting');
}

function pair(kid: string): { privateKey: KeyObject; jwk: RsaJwk } {
  const { publicKey, privateKey } = generateKeyPairSync('rsa', { modulusLength: 2048 });
  const jwk = { ...publicKey.export({ format: 'jwk' }), kid, alg: 'RS256', use: 'sig' } as RsaJwk;
  return { privateKey, jwk };
}

function assertDoc(headers: Record<string, string | string[] | undefined>, listener: 'local' | 'tunnel') {
  assert.equal(headers['x-frame-options'], 'DENY');
  assert.equal(headers['content-security-policy'], DOCUMENT_CSP);
  assert.equal(headers['x-content-type-options'], 'nosniff');
  assert.equal(headers['referrer-policy'], 'no-referrer');
  if (listener === 'tunnel') assert.equal(headers['strict-transport-security'], HSTS);
  else assert.equal(headers['strict-transport-security'], undefined);
  assert.equal(Object.keys(headers).some((name) => name.toLowerCase().startsWith('access-control-')), false);
}

function json(body: string): { error?: string; accepted?: boolean } {
  return JSON.parse(body) as { error?: string; accepted?: boolean };
}

function readSse(
  port: number,
  path: string,
  headers: Record<string, string>,
): Promise<{ status: number; body: string }> {
  return new Promise((resolve, reject) => {
    const req = httpRequest(
      { hostname: '127.0.0.1', port, method: 'GET', path, agent: closedAgent, headers: { ...headers, connection: 'close' } },
      (res) => {
        const chunks: Buffer[] = [];
        let settled = false;
        const finish = () => {
          if (settled) return;
          settled = true;
          res.destroy();
          req.destroy();
          resolve({ status: res.statusCode ?? 0, body: Buffer.concat(chunks).toString('utf8') });
        };
        res.on('data', (chunk: Buffer) => {
          chunks.push(chunk);
          if (Buffer.concat(chunks).includes('\n\n')) {
            res.destroy();
            finish();
          }
        });
        res.on('end', finish);
        res.on('error', () => finish());
      },
    );
    req.on('error', reject);
    req.setTimeout(5000, () => {
      req.destroy();
      reject(new Error(`GET ${path} timed out`));
    });
    req.end();
  });
}

function call(
  port: number,
  method: string,
  path: string,
  headers: Record<string, string>,
  payload?: string,
  headOnly = false,
): Promise<{ status: number; body: string; headers: Record<string, string | string[] | undefined> }> {
  return new Promise((resolve, reject) => {
    const req = httpRequest(
      {
        hostname: '127.0.0.1',
        port,
        method,
        path,
        agent: closedAgent,
        headers: {
          ...headers,
          connection: 'close',
          ...(payload ? { 'content-length': Buffer.byteLength(payload) } : {}),
        },
      },
      (res) => {
        const result = {
          status: res.statusCode ?? 0,
          body: '',
          headers: res.headers as Record<string, string | string[] | undefined>,
        };
        const finish = (body: string) => {
          res.destroy();
          req.destroy();
          resolve({ ...result, body });
        };
        if (headOnly) {
          res.resume();
          finish('');
          return;
        }
        const chunks: Buffer[] = [];
        res.on('data', (chunk: Buffer) => chunks.push(chunk));
        res.on('end', () => finish(Buffer.concat(chunks).toString('utf8')));
        res.on('error', () => finish(Buffer.concat(chunks).toString('utf8')));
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

function listenRedirect(location: string): Promise<{ url: string; hits: () => number; close: () => Promise<void> }> {
  let hits = 0;
  const server = createServer((_req, res) => {
    hits += 1;
    res.writeHead(302, { location, connection: 'close' });
    res.end();
  });
  server.keepAliveTimeout = 1;
  const close = () => shutServer(server);
  return new Promise((resolve, reject) => {
    server.on('error', (error) => {
      void close().then(() => reject(error));
    });
    server.listen(0, '127.0.0.1', () => {
      const address = server.address();
      const port = address && typeof address === 'object' ? address.port : 0;
      resolve({
        url: `http://127.0.0.1:${port}/certs`,
        hits: () => hits,
        close,
      });
    });
  });
}

function listenJwks(initial: RsaJwk[]): Promise<{
  url: string;
  hits: () => number;
  setKeys: (keys: RsaJwk[]) => void;
  setStatus: (status: number) => void;
  setBody: (body: Buffer | null) => void;
  hold: () => void;
  release: () => void;
  close: () => Promise<void>;
}> {
  let keys = initial;
  let status = 200;
  let hits = 0;
  let body: Buffer | null = null;
  let gate: Promise<void> | null = null;
  let openGate: (() => void) | null = null;
  const server: Server = createServer((_req, res) => {
    hits += 1;
    const send = () => {
      if (body) {
        res.writeHead(200, { 'content-type': 'application/json', 'content-length': String(body.byteLength), connection: 'close' });
        res.end(body);
        return;
      }
      if (status === 302) {
        res.writeHead(302, { location: 'https://evil.example/jwks', connection: 'close' });
        res.end();
        return;
      }
      if (status !== 200) {
        res.writeHead(status, { connection: 'close' });
        res.end('no');
        return;
      }
      res.writeHead(200, { 'content-type': 'application/json', connection: 'close' });
      res.end(JSON.stringify({ keys }));
    };
    if (gate) void gate.then(send);
    else send();
  });
  server.keepAliveTimeout = 1;
  const close = () => shutServer(server);
  return new Promise((resolve, reject) => {
    server.on('error', (error) => {
      void close().then(() => reject(error));
    });
    server.listen(0, '127.0.0.1', () => {
      const address = server.address();
      const port = address && typeof address === 'object' ? address.port : 0;
      resolve({
        url: `http://127.0.0.1:${port}/cdn-cgi/access/certs`,
        hits: () => hits,
        setKeys(next) {
          keys = next;
        },
        setStatus(next) {
          status = next;
          if (next !== 200) body = null;
        },
        setBody(next) {
          body = next;
          if (next) status = 200;
        },
        hold() {
          if (gate) return;
          gate = new Promise((done) => {
            openGate = done;
          });
        },
        release() {
          openGate?.();
          openGate = null;
          gate = null;
        },
        close,
      });
    });
  });
}
