import assert from 'node:assert/strict';
import { createSign, generateKeyPairSync, webcrypto, type KeyObject } from 'node:crypto';
import { existsSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { request as httpRequest, createServer, type Server } from 'node:http';
import { connect, createServer as createNetServer } from 'node:net';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import test, { describe } from 'node:test';
import { fileURLToPath } from 'node:url';
import { FuseV1Options } from '@electron/fuses';
import { DialogService } from '../src/desktop/dialogs.js';
import { parseDesktopPort } from '../src/desktop/ports.js';
import { sseHeartbeatMs } from '../src/desktop/sse.js';
import { startDesktop } from '../src/desktop/runtime.js';
import { DOCUMENT_CSP, HSTS } from '../src/desktop/tunnel-policy.js';
import { OFFLINE_BADGE, offlineBadge, tunnelStatusForWindow } from '../src/desktop/tunnel-status.js';
import { tunnelTokenPaths } from '../src/desktop/tunnel-config.js';
import {
  CLOUDFLARED_PINS,
  CLOUDFLARED_TEAM_ID,
  releaseDigestsMatch,
  sha256Bytes,
  type CloudflaredArch,
} from '../src/desktop/cloudflared-pin.js';
import {
  cloudflaredArgv,
  createCloudflaredSupervisor,
  type CloudflaredChild,
  type SpawnCloudflared,
} from '../src/desktop/cloudflared-supervisor.js';
import {
  attachWindowGuards,
  contentWebPreferences,
  devtoolsAllowed,
  type GuardContents,
  type GuardSession,
  type Preventable,
} from '../src/desktop/window-policy.js';
import { APP_ID, PRODUCT_NAME, createBuilderConfig } from '../src/packaging/builder-config.js';
import { packedDigestFailure } from '../src/packaging/cloudflared-pack.js';
import { fuseFlipConfig } from '../src/packaging/fuses.js';
import { configFile } from '../src/paths.js';
import { verifyPin, readPin } from '../src/pin.js';
import { writeTunnelFields } from '../src/desktop/tunnel-config.js';
import { createDesktopServers, type DesktopHandle } from '../src/server.js';

type RsaJwk = webcrypto.JsonWebKey;

const PIN = '918273';
const AUD = 'audTag1';
const ISS = 'https://theclockpoker.cloudflareaccess.com';
const TOKEN = 'T206-TOKEN-8f3c1d9e7b6a';
const root = join(import.meta.dirname, '..', '..');
const generated = pair('kid-1');

describe('T-206 SEC-1 through SEC-14', { concurrency: 1 }, () => {
  test('SEC-1 listeners, refused ports, host class, and the packaged shortcut', async () => {
    for (const [raw, pattern] of [
      ['80', /1024/],
      ['5000', /5000/],
      ['7000', /7000/],
      ['20241', /20241/],
    ] as const) {
      assert.throws(() => parseDesktopPort(raw, 'THECLOCKPOKER_LOCAL_PORT'), pattern);
    }
    const refusedDir = mkdtempSync(join(tmpdir(), 'theclockpoker-sec1-refuse-'));
    try {
      await assert.rejects(
        () => startDesktop({
          log: silent,
          env: {
            THECLOCKPOKER_DATA_DIR: refusedDir,
            THECLOCKPOKER_LOCAL_PORT: '5000',
            THECLOCKPOKER_TUNNEL_PORT: '8081',
            THECLOCKPOKER_LAN_PORT: '8082',
          },
        }),
        /5000/,
      );
    } finally {
      rmSync(refusedDir, { recursive: true, force: true });
    }

    const dir = mkdtempSync(join(tmpdir(), 'theclockpoker-sec1-'));
    const ports = await threePorts();
    let running: DesktopHandle | null = null;
    try {
      running = await startDesktop({
        log: silent,
        sleep: async () => {},
        publicHosts: ['clock.example.com'],
        env: {
          THECLOCKPOKER_DATA_DIR: dir,
          THECLOCKPOKER_LOCAL_PORT: String(ports.local),
          THECLOCKPOKER_TUNNEL_PORT: String(ports.tunnel),
          THECLOCKPOKER_LAN_PORT: String(ports.lan),
          LAN: '1',
        },
      });
      assertLoopback(running, ports.local, ports.tunnel);
      await refused(ports.lan);
      assertNoWildcard([ports.local, ports.tunnel, ports.lan]);
      const crossed = await call(ports.tunnel, 'GET', '/control', { host: `127.0.0.1:${ports.local}` });
      assert.equal(crossed.status, 421);
      assert.equal(json(crossed.body).error, 'bad_host');
      assert.equal(crossed.body.includes('High Hand Control'), false);
      assert.equal(crossed.body.includes('<html'), false);
      const localPublic = await call(ports.local, 'GET', '/control', { host: 'clock.example.com' });
      assert.equal(localPublic.status, 421);
      assert.equal(json(localPublic.body).error, 'bad_host');

      writeFileSync(join(dir, 'config.json'), '{"lan":true,"LAN":"1"}\n');
      running.db.prepare(`INSERT INTO settings (key, value) VALUES ('lan', '1')`).run();
      await running.close();
      running = await startDesktop({
        log: silent,
        sleep: async () => {},
        publicHosts: ['clock.example.com'],
        env: {
          THECLOCKPOKER_DATA_DIR: dir,
          THECLOCKPOKER_LOCAL_PORT: String(ports.local),
          THECLOCKPOKER_TUNNEL_PORT: String(ports.tunnel),
          THECLOCKPOKER_LAN_PORT: String(ports.lan),
        },
      });
      assertLoopback(running, ports.local, ports.tunnel);
      await refused(ports.lan);
      assertNoWildcard([ports.local, ports.tunnel, ports.lan]);
    } finally {
      await running?.close();
      rmSync(dir, { recursive: true, force: true });
    }

    const pkg = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8')) as { scripts: Record<string, string> };
    assert.doesNotMatch(pkg.scripts.electron ?? '', /--lan|\bLAN=1\b/);
    assert.doesNotMatch(pkg.scripts['electron:dev'] ?? '', /--lan|\bLAN=1\b/);
    const main = readFileSync(join(root, 'src/desktop/main.ts'), 'utf8');
    const runtime = readFileSync(join(root, 'src/desktop/runtime.ts'), 'utf8');
    const release = readFileSync(join(root, '.github/workflows/release.yml'), 'utf8');
    assert.doesNotMatch(main, /--lan|\bLAN=1\b/);
    assert.doesNotMatch(runtime, /--lan|\bLAN\b/);
    assert.doesNotMatch(release, /--lan|\bLAN=1\b/);
    assert.equal(JSON.stringify(createBuilderConfig({})).includes('--lan'), false);
    assert.equal(APP_ID, 'com.theclockpoker.highhandclock');
    assert.equal(PRODUCT_NAME, 'theClockPoker');
  });

  test('SEC-2 tunnel control requires an Access JWT and ignores the email header', async () => {
    const fx = await boot();
    try {
      assert.equal(fx.jwksUrl.includes('cloudflareaccess.com'), false);
      assert.match(fx.jwksUrl, /^http:\/\/127\.0\.0\.1:\d+\//);
      const missing = await call(fx.ports.tunnelPort, 'GET', '/control', { host: 'clock.example.com' });
      assert.equal(missing.status, 401);
      assert.equal(json(missing.body).error, 'access_required');
      const emailOnly = await call(fx.ports.tunnelPort, 'GET', '/control', {
        host: 'clock.example.com',
        'cf-access-authenticated-user-email': 'staff@example.com',
      });
      assert.equal(emailOnly.status, 401);
      assert.equal(json(emailOnly.body).error, 'access_required');
      assert.equal(emailOnly.body.includes('staff@example.com'), false);
      const local = await call(fx.ports.localPort, 'GET', '/control', { host: localHost(fx) });
      assert.equal(local.status, 200, local.body.slice(0, 80));
      assert.notEqual(local.status, 401);
      assert.equal(fx.hits(), 0);
    } finally {
      await fx.cleanup();
    }
  });

  test('SEC-3 local JWKS stub rejects bad tokens, limits refresh, and does not call scrypt', async () => {
    const fx = await boot();
    const nowSec = () => Math.floor(fx.nowMs / 1000);
    try {
      fx.setStatus(500);
      fx.hold();
      const parallel = Array.from({ length: 4 }, (_, i) =>
        call(fx.ports.tunnelPort, 'GET', '/control', jwt(unsigned({ alg: 'RS256', kid: `miss-${i}`, typ: 'JWT' }, claims(nowSec)))),
      );
      await waitFor(() => fx.hits() === 1);
      await new Promise((resolve) => setTimeout(resolve, 30));
      assert.equal(fx.hits(), 1);
      fx.release();
      for (const res of await Promise.all(parallel)) {
        assert.equal(res.status, 401);
        assert.equal(json(res.body).error, 'access_invalid');
      }
      assert.equal(fx.hits(), 1);

      fx.nowMs += 60_000;
      fx.setStatus(200);
      const good = sign(generated.privateKey, 'kid-1', claims(nowSec));
      const ok = await call(fx.ports.tunnelPort, 'GET', '/control', jwt(good));
      assert.equal(ok.status, 200, ok.body);
      const warm = fx.hits();

      const crit = signHeader(generated.privateKey, { alg: 'RS256', kid: 'kid-crit', typ: 'JWT', crit: ['bork'] }, claims(nowSec));
      const critRes = await call(fx.ports.tunnelPort, 'GET', '/control', jwt(crit));
      assert.equal(critRes.status, 401);
      assert.equal(json(critRes.body).error, 'access_invalid');
      assert.equal(fx.hits(), warm);
      for (const header of [
        { alg: 'none', kid: 'kid-1', typ: 'JWT' },
        { alg: 'HS256', kid: 'kid-1', typ: 'JWT' },
      ]) {
        const res = await call(fx.ports.tunnelPort, 'GET', '/control', jwt(unsigned(header, claims(nowSec))));
        assert.equal(res.status, 401);
        assert.equal(json(res.body).error, 'access_invalid');
      }
      assert.equal(fx.hits(), warm);

      const other = pair('kid-1');
      const badSig = await call(fx.ports.tunnelPort, 'GET', '/control', jwt(sign(other.privateKey, 'kid-1', claims(nowSec))));
      assert.equal(badSig.status, 401);
      assert.equal(json(badSig.body).error, 'access_invalid');
      assert.equal(fx.hits(), warm);

      for (const extra of [
        { aud: `${AUD}-extra` },
        { aud: AUD.slice(0, 3) },
        { iss: 'https://evil.cloudflareaccess.com' },
        { iss: 'https://theclockpoker.cloudflareaccess.com.evil.test' },
        { exp: nowSec() - 61 },
        { nbf: nowSec() + 61 },
      ]) {
        const res = await call(fx.ports.tunnelPort, 'GET', '/control', jwt(sign(generated.privateKey, 'kid-1', claims(nowSec, extra))));
        assert.equal(res.status, 401, JSON.stringify(extra));
        assert.equal(json(res.body).error, 'access_invalid');
      }
      const skew = await call(
        fx.ports.tunnelPort,
        'GET',
        '/control',
        jwt(sign(generated.privateKey, 'kid-1', claims(nowSec, { exp: nowSec() - 30 }))),
      );
      assert.equal(skew.status, 200, skew.body);

      fx.nowMs += 61_000;
      const rotated = pair('kid-new');
      fx.setKeys([generated.jwk, rotated.jwk]);
      const refresh = await call(fx.ports.tunnelPort, 'GET', '/control', jwt(sign(rotated.privateKey, 'kid-new', claims(nowSec))));
      assert.equal(refresh.status, 200, refresh.body);
      const afterRefresh = fx.hits();
      const second = pair('kid-other');
      const blocked = await call(fx.ports.tunnelPort, 'GET', '/control', jwt(sign(second.privateKey, 'kid-other', claims(nowSec))));
      assert.equal(blocked.status, 401);
      assert.equal(json(blocked.body).error, 'access_invalid');
      assert.equal(fx.hits(), afterRefresh);

      fx.nowMs += 60 * 60 * 1000 + 1;
      fx.setStatus(500);
      const stale = await call(fx.ports.tunnelPort, 'GET', '/control', jwt(good));
      assert.equal(stale.status, 401);
      assert.equal(json(stale.body).error, 'access_invalid');
      assert.ok(fx.hits() > afterRefresh);

      assert.equal(fx.sleeps.length, 0);
      assert.equal(fx.logs.join('\n').includes('pin failed'), false);
      assert.equal(fx.handle.lockouts.tunnel.delayMs('sub:user-1'), 500);
      const login = await call(fx.ports.localPort, 'POST', '/api/login', localJson(fx), JSON.stringify({ pin: '000000' }));
      assert.equal(login.status, 401);
      assert.equal(fx.sleeps.at(-1), 500);
    } finally {
      fx.release();
      await fx.cleanup();
    }
  });

  test('SEC-4 a stub-signed token passes the tunnel Access gate and the email header does not', async () => {
    const fx = await boot();
    const nowSec = () => Math.floor(fx.nowMs / 1000);
    try {
      const token = sign(generated.privateKey, 'kid-1', claims(nowSec));
      const passed = await call(fx.ports.tunnelPort, 'GET', '/control', jwt(token));
      assert.equal(passed.status, 200, passed.body);
      assert.equal(passed.headers['cf-access-authenticated-user-email'], undefined);
      const withEmail = await call(fx.ports.tunnelPort, 'GET', '/control', {
        ...jwt(token),
        'cf-access-authenticated-user-email': 'someone-else@example.com',
      });
      assert.equal(withEmail.status, 200, withEmail.body);
      const emailOnly = await call(fx.ports.tunnelPort, 'GET', '/control', {
        host: 'clock.example.com',
        'cf-access-authenticated-user-email': 'staff@example.com',
      });
      assert.equal(emailOnly.status, 401);
      assert.equal(json(emailOnly.body).error, 'access_required');
      assert.equal(emailOnly.body.includes('staff@example.com'), false);
    } finally {
      await fx.cleanup();
    }
  });

  test('SEC-5 route matrix, display exemption, path bypass, and schedule reads', async () => {
    const fx = await boot({ displayPublic: false });
    const nowSec = () => Math.floor(fx.nowMs / 1000);
    const fixed = new Date(2026, 10, 27, 12, 0, 0);
    try {
      assert.equal(sseHeartbeatMs(), 15_000);
      assert.throws(() => sseHeartbeatMs(30_001), /30 seconds or less/);
      assert.throws(() => createDesktopServers({ dataDir: fx.dir, localPort: 18080, tunnelPort: 18081, heartbeatMs: 31_000 }), /30 seconds/);

      for (const path of ['/display', '/api/state', '/api/events']) {
        const closed = await call(fx.ports.tunnelPort, 'GET', path, { host: 'clock.example.com' });
        assert.equal(closed.status, 401, path);
        assert.equal(json(closed.body).error, 'access_required');
      }
      const token = sign(generated.privateKey, 'kid-1', claims(nowSec));
      for (const flag of [false, true]) {
        writeTunnelFields(configFile(fx.dir), { teamDomain: 'theclockpoker', audienceTag: AUD, displayPublic: flag });
        fx.handle.reloadTunnelConfig();
        for (const headers of [{ host: 'clock.example.com' }, jwt(token)]) {
          const blocked = await call(fx.ports.tunnelPort, 'POST', '/display/check', {
            ...headers,
            origin: 'https://clock.example.com',
            'content-type': 'application/json',
          }, JSON.stringify({ status: 'ok' }));
          assert.equal(blocked.status, 403);
          assert.equal(json(blocked.body).error, 'tunnel_blocked');
        }
      }
      for (const path of ['/display', '/api/state', '/api/events']) {
        const open = await call(fx.ports.tunnelPort, 'GET', path, { host: 'clock.example.com' }, undefined, path === '/api/events');
        assert.equal(open.status, 200, path);
        assert.equal(open.body.includes(PIN), false);
      }
      const control = await call(fx.ports.tunnelPort, 'GET', '/control', { host: 'clock.example.com' });
      assert.equal(control.status, 401);
      assert.equal(json(control.body).error, 'access_required');
      const login = await call(fx.ports.tunnelPort, 'POST', '/api/login', {
        host: 'clock.example.com',
        origin: 'https://clock.example.com',
        'content-type': 'application/json',
      }, JSON.stringify({ pin: PIN }));
      assert.equal(login.status, 401);
      assert.equal(json(login.body).error, 'access_required');
      const session = await call(fx.ports.tunnelPort, 'POST', '/api/session', {
        host: 'clock.example.com',
        origin: 'https://clock.example.com',
        'content-type': 'application/json',
      }, JSON.stringify({ pin: PIN }));
      assert.notEqual(session.status, 200);
      assert.equal(session.headers['set-cookie'], undefined);
      for (const path of ['/display/../control', '/display%2e%2e/control']) {
        const bypass = await call(fx.ports.tunnelPort, 'GET', path, { host: 'clock.example.com' });
        assert.equal(bypass.status, 401, path);
        assert.equal(json(bypass.body).error, 'access_required');
        assert.equal(bypass.body.includes(PIN), false);
      }
      const localCheck = await call(fx.ports.localPort, 'POST', '/display/check', {
        host: localHost(fx),
        'content-type': 'application/json',
      }, JSON.stringify({ status: 'ok' }));
      assert.equal(localCheck.status, 200, localCheck.body);
      assert.equal(json(localCheck.body).accepted, true);

      const delays: number[] = [];
      const original = global.setInterval;
      global.setInterval = ((fn: TimerHandler, ms?: number, ...args: unknown[]) => {
        delays.push(Number(ms));
        return original(fn as never, ms as never, ...(args as []));
      }) as unknown as typeof setInterval;
      try {
        const events = await call(fx.ports.tunnelPort, 'GET', '/api/events', { host: 'clock.example.com' }, undefined, true);
        assert.equal(events.status, 200);
        assert.ok(delays.includes(15_000), delays.join(','));
        assert.ok(delays.every((delay) => delay <= 30_000));
      } finally {
        global.setInterval = original;
      }

      const localLogin = await call(fx.ports.localPort, 'POST', '/api/login', localJson(fx), JSON.stringify({ pin: PIN }));
      assert.equal(localLogin.status, 200, localLogin.body);
      const localCookie = cookieOf(localLogin.headers);
      const saved = await call(fx.ports.localPort, 'POST', '/api/sessions', {
        ...localJson(fx),
        cookie: localCookie,
      }, JSON.stringify({ name: 'Daily High Hands', start: '11:00', end: '13:00', intervalMin: 30, payout: 100 }));
      assert.equal(saved.status, 200, saved.body);
      const hand = 'K9K9K';
      fx.handle.db.prepare(
        `INSERT INTO history (id, session_id, session_name, period_end, ranks, flush, table_no, payout)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
      ).run('hist-sec5', 'hist-sec5', 'Daily High Hands', fixed.toISOString(), hand, 0, '4', 100);
      const subA = sign(generated.privateKey, 'kid-1', claims(nowSec, { sub: 'person-a' }));
      const subB = sign(generated.privateKey, 'kid-1', claims(nowSec, { sub: 'person-b' }));
      for (const path of ['/api/history', '/api/sessions', '/api/schedules']) {
        const closed = await call(fx.ports.tunnelPort, 'GET', path, jwt(subA));
        assert.equal(closed.status, 401, path);
        assert.equal(json(closed.body).error, 'no_session');
        assert.equal(closed.body.includes(hand), false);
      }
      const historyPage = await call(fx.ports.tunnelPort, 'GET', '/control/history', jwt(subA));
      assert.equal(historyPage.status, 200);
      assert.equal(historyPage.body.includes('id="pin-panel"'), true);
      assert.equal(historyPage.body.includes(hand), false);
      assert.equal(historyPage.body.includes('id="history-body"'), false);
      const remote = await call(fx.ports.tunnelPort, 'POST', '/api/login', {
        ...jwt(subA),
        origin: 'https://clock.example.com',
        'content-type': 'application/json',
      }, JSON.stringify({ pin: PIN }));
      assert.equal(remote.status, 200, remote.body);
      const tunnelCookie = cookieOf(remote.headers);
      for (const path of ['/api/history', '/api/sessions', '/api/schedules']) {
        const wrong = await call(fx.ports.tunnelPort, 'GET', path, { ...jwt(subB), cookie: tunnelCookie });
        assert.equal(wrong.status, 401, path);
        assert.equal(json(wrong.body).error, 'no_session');
        const open = await call(fx.ports.tunnelPort, 'GET', path, { ...jwt(subA), cookie: tunnelCookie });
        assert.equal(open.status, 200, `${path} ${open.body.slice(0, 160)}`);
      }
      const state = JSON.parse(await call(fx.ports.tunnelPort, 'GET', '/api/state', jwt(subA)).then((res) => res.body)) as Record<string, unknown>;
      assert.equal(JSON.stringify(state).includes(hand), false);
      assert.equal('sessions' in state, false);
      assert.equal('rows' in state, false);
      assert.equal('history' in state, false);
      assert.equal(JSON.stringify(state).includes('intervalMin'), false);
      const events = await readSse(fx.ports.tunnelPort, '/api/events', jwt(subA));
      assert.equal(events.body.includes(hand), false);
      assert.equal(events.body.includes('intervalMin'), false);
    } finally {
      await fx.cleanup();
    }
  });

  test('a stolen probe port does not stop SEC-5 from binding an ephemeral port', async () => {
    const net = await import('node:net');
    const held: Array<ReturnType<typeof createNetServer>> = [];
    const original = net.Server.prototype.close;
    net.Server.prototype.close = function (this: import('node:net').Server, callback?: (error?: Error) => void) {
      const address = this.address();
      const port = address && typeof address === 'object' ? address.port : 0;
      return original.call(this, () => {
        if (port === 0) {
          callback?.();
          return;
        }
        const holder = net.createServer();
        held.push(holder);
        let settled = false;
        const finish = () => {
          if (settled) return;
          settled = true;
          callback?.();
        };
        holder.once('error', finish);
        holder.listen(port, '127.0.0.1', finish);
      });
    } as typeof original;
    const release = async () => {
      net.Server.prototype.close = original;
      await Promise.all(held.splice(0).map((server) => new Promise<void>((done) => {
        server.close(() => done());
      })));
    };
    try {
      const fx = await boot();
      try {
        const local = fx.handle.local.server.address();
        const tunnel = fx.handle.tunnel.server.address();
        assert.equal(local && typeof local === 'object' ? local.port : 0, fx.ports.localPort);
        assert.equal(tunnel && typeof tunnel === 'object' ? tunnel.port : 0, fx.ports.tunnelPort);
        assert.notEqual(fx.ports.localPort, 0);
        assert.notEqual(fx.ports.tunnelPort, 0);
        const page = await call(fx.ports.localPort, 'GET', '/display', { host: localHost(fx) });
        assert.equal(page.status, 200);
      } finally {
        await release();
        await fx.cleanup();
      }
    } finally {
      await release();
    }
  });

  test('SEC-6 session cookies are listener-specific and bound to the JWT sub', async () => {
    const fx = await boot();
    const nowSec = () => Math.floor(fx.nowMs / 1000);
    try {
      const local = await call(fx.ports.localPort, 'POST', '/api/login', localJson(fx), JSON.stringify({ pin: PIN }));
      assert.equal(local.status, 200, local.body);
      const localSet = String(local.headers['set-cookie']);
      assertCookie(localSet, 'local');
      const subA = sign(generated.privateKey, 'kid-1', claims(nowSec, { sub: 'person-a' }));
      const subB = sign(generated.privateKey, 'kid-1', claims(nowSec, { sub: 'person-b' }));
      const remote = await call(fx.ports.tunnelPort, 'POST', '/api/login', {
        ...jwt(subA),
        origin: 'https://clock.example.com',
        'content-type': 'application/json',
      }, JSON.stringify({ pin: PIN }));
      assert.equal(remote.status, 200, remote.body);
      const tunnelSet = String(remote.headers['set-cookie']);
      assertCookie(tunnelSet, 'tunnel');
      const localCookie = cookieOf(local.headers);
      const tunnelCookie = cookieOf(remote.headers);
      const localOnTunnel = await call(fx.ports.tunnelPort, 'GET', '/api/history', { ...jwt(subA), cookie: localCookie });
      assert.equal(localOnTunnel.status, 401);
      assert.equal(json(localOnTunnel.body).error, 'no_session');
      const tunnelOnLocal = await call(fx.ports.localPort, 'POST', '/api/hand/clear', {
        ...localJson(fx),
        cookie: tunnelCookie,
      }, '{}');
      assert.equal(tunnelOnLocal.status, 401);
      assert.equal(json(tunnelOnLocal.body).error, 'no_session');
      const mismatched = await call(fx.ports.tunnelPort, 'GET', '/api/history', { ...jwt(subB), cookie: tunnelCookie });
      assert.equal(mismatched.status, 401);
      assert.equal(json(mismatched.body).error, 'no_session');
      const matched = await call(fx.ports.tunnelPort, 'GET', '/api/history', { ...jwt(subA), cookie: tunnelCookie });
      assert.equal(matched.status, 200, matched.body);
    } finally {
      await fx.cleanup();
    }
  });

  test('SEC-7 host, origin, and CORS', async () => {
    const fx = await boot();
    const nowSec = () => Math.floor(fx.nowMs / 1000);
    try {
      for (const port of [fx.ports.localPort, fx.ports.tunnelPort]) {
        const evil = await call(port, 'GET', '/control', { host: 'evil.example' });
        assert.equal(evil.status, 421);
        assert.equal(json(evil.body).error, 'bad_host');
        const dotted = await call(port, 'GET', '/control', { host: 'clock.example.com.' });
        assert.equal(dotted.status, 421);
        assert.equal(json(dotted.body).error, 'bad_host');
      }
      const loopback = await call(fx.ports.tunnelPort, 'GET', '/control', { host: `localhost:${fx.ports.tunnelPort}` });
      assert.equal(loopback.status, 421);
      assert.equal(json(loopback.body).error, 'bad_host');
      const token = sign(generated.privateKey, 'kid-1', claims(nowSec));
      for (const origin of [undefined, 'http://clock.example.com', 'https://clock.example.com.evil.example']) {
        const headers: Record<string, string> = {
          ...jwt(token),
          'content-type': 'application/json',
        };
        if (origin) headers.origin = origin;
        const write = await call(fx.ports.tunnelPort, 'POST', '/api/hand/clear', headers, '{}');
        assert.equal(write.status, 403, origin ?? 'missing');
        assert.equal(json(write.body).error, 'bad_origin');
      }
      const passed = await call(fx.ports.tunnelPort, 'POST', '/api/hand/clear', {
        ...jwt(token),
        origin: 'https://clock.example.com',
        'content-type': 'application/json',
      }, '{}');
      assert.notEqual(passed.status, 403);
      assert.equal(json(passed.body).error, 'no_session');
      const options = await call(fx.ports.tunnelPort, 'OPTIONS', '/api/hand', jwt(token));
      assert.equal(options.status, 404);
      for (const res of [passed, options, loopback]) {
        assert.equal(Object.keys(res.headers).some((name) => name.toLowerCase().startsWith('access-control-')), false);
      }
    } finally {
      await fx.cleanup();
    }
  });

  test('SEC-8 tunnel client keys stay split from local lockout', async () => {
    const fx = await boot();
    const nowSec = () => Math.floor(fx.nowMs / 1000);
    try {
      const sub = sign(generated.privateKey, 'kid-1', claims(nowSec, { sub: 'same-person' }));
      const a = await wrongPin(fx, { 'cf-connecting-ip': '203.0.113.5' }, sub);
      const b = await wrongPin(fx, { 'cf-connecting-ip': '203.0.113.9' }, sub);
      const again = await wrongPin(fx, { 'cf-connecting-ip': '203.0.113.5' }, sub);
      assert.equal(a.sleep, 500);
      assert.equal(b.sleep, 500);
      assert.equal(again.sleep, 1000);

      const xff1 = await wrongPin(fx, { 'x-forwarded-for': '198.51.100.1' }, sub);
      const xff2 = await wrongPin(fx, { 'x-forwarded-for': '198.51.100.2' }, sub);
      assert.ok(xff2.sleep > xff1.sleep);
      assert.equal(fx.logs.some((line) => line.includes('198.51.100.2')), false);
      assert.equal(fx.logs.some((line) => line.includes('pin failed ip=sub:same-person')), true);

      const bare = await call(fx.ports.tunnelPort, 'POST', '/api/login', {
        host: 'clock.example.com',
        origin: 'https://clock.example.com',
        'cf-connecting-ip': '203.0.113.50',
        'content-type': 'application/json',
      }, JSON.stringify({ pin: '000000' }));
      assert.equal(bare.status, 401);
      assert.equal(json(bare.body).error, 'access_required');
      const firstVerified = await wrongPin(fx, { 'cf-connecting-ip': '203.0.113.50' }, sub);
      assert.equal(firstVerified.sleep, 500);

      const localA = await call(fx.ports.localPort, 'POST', '/api/login', {
        ...localJson(fx),
        'cf-connecting-ip': '203.0.113.70',
      }, JSON.stringify({ pin: '000000' }));
      const localB = await call(fx.ports.localPort, 'POST', '/api/login', {
        ...localJson(fx),
        'cf-connecting-ip': '203.0.113.71',
      }, JSON.stringify({ pin: '000000' }));
      assert.equal(localA.status, 401);
      assert.equal(localB.status, 401);
      const localSleeps = fx.sleeps.slice(-2);
      assert.ok((localSleeps[1] ?? 0) > (localSleeps[0] ?? 0));
      assert.equal(fx.handle.lockouts.tunnel.delayMs('203.0.113.70'), 500);
      assert.equal(fx.handle.lockouts.tunnel.delayMs('203.0.113.71'), 500);

      for (let i = 0; i < 100; i += 1) fx.handle.lockouts.tunnel.fail('tunnel-pad', Date.now());
      assert.equal(fx.handle.lockouts.tunnel.isHard(), true);
      assert.equal(fx.handle.lockouts.local.isHard(), false);
      const localStill = await call(fx.ports.localPort, 'POST', '/api/login', localJson(fx), JSON.stringify({ pin: '000000' }));
      assert.equal(localStill.status, 401, localStill.body);
      assert.notEqual(json(localStill.body).error, 'writes_locked');
    } finally {
      await fx.cleanup();
    }
  });

  test('SEC-9 lockout schedule, hard stop, and dialog reset', async () => {
    const fx = await boot();
    const realNow = Date.now;
    let now = realNow();
    Date.now = () => now;
    const expected = [500, 1000, 2000, 4000, 8000, 16_000, 30_000];
    try {
      const sleeps: number[] = [];
      for (let i = 0; i < 7; i += 1) {
        const res = await call(fx.ports.localPort, 'POST', '/api/login', localJson(fx), JSON.stringify({ pin: '000000' }));
        assert.equal(res.status, 401, `${i} ${res.body}`);
        sleeps.push(fx.sleeps.at(-1) ?? -1);
      }
      assert.deepEqual(sleeps, expected);
      const success = await call(fx.ports.localPort, 'POST', '/api/login', localJson(fx), JSON.stringify({ pin: PIN }));
      assert.equal(success.status, 200, success.body);
      const afterSuccess = await call(fx.ports.localPort, 'POST', '/api/login', localJson(fx), JSON.stringify({ pin: '000000' }));
      assert.equal(afterSuccess.status, 401);
      assert.equal(fx.sleeps.at(-1), 500);
      for (let i = 0; i < 18; i += 1) {
        const res = await call(fx.ports.localPort, 'POST', '/api/login', localJson(fx), JSON.stringify({ pin: '000000' }));
        assert.equal(res.status, 401, res.body);
      }
      const twentieth = await call(fx.ports.localPort, 'POST', '/api/login', localJson(fx), JSON.stringify({ pin: '000000' }));
      assert.equal(twentieth.status, 423);
      assert.equal(json(twentieth.body).error, 'locked');
      now += 5 * 60 * 1000;
      const ended = await call(fx.ports.localPort, 'POST', '/api/login', localJson(fx), JSON.stringify({ pin: '000000' }));
      assert.equal(ended.status, 401, ended.body);
      assert.notEqual(json(ended.body).error, 'locked');

      const failuresBeforePad = fx.logs.filter((line) => line.includes('pin failed')).length;
      assert.ok(failuresBeforePad > 0);
      const pad = 99 - failuresBeforePad;
      assert.ok(pad > 0, `unexpected failure count ${failuresBeforePad}`);
      for (let i = 0; i < pad; i += 1) fx.handle.lockouts.local.fail('pad', now);
      const hard = await call(fx.ports.localPort, 'POST', '/api/login', localJson(fx), JSON.stringify({ pin: '000000' }));
      assert.equal(hard.status, 503, hard.body);
      assert.equal(json(hard.body).error, 'writes_locked');
      assert.ok(fx.logs.some((line) => line.includes('ALERT writes locked after 100 PIN failures since start. Reset from this console.')));
      assert.equal(fx.logs.some((line) => line.includes('000000') || line.includes(PIN)), false);
      assert.equal(fx.logs.some((line) => /pin failed ip=local:sock:/.test(line)), true);
      for (let i = 0; i < 100; i += 1) fx.handle.lockouts.tunnel.fail('tunnel-pad', now);
      assert.equal(fx.handle.lockouts.tunnel.isHard(), true);
      for (const path of ['/api/pin', '/api/tunnel', '/api/reset-writes']) {
        const route = await call(fx.ports.localPort, 'POST', path, localJson(fx), '{}');
        assert.equal(route.status, 404, path);
      }
      assert.equal(fx.handle.lockouts.local.isHard(), true);
      const service = dialogs(fx);
      service.open('reset', 12);
      assert.deepEqual(service.resetLock(12), { ok: true });
      assert.equal(fx.handle.lockouts.local.isHard(), false);
      assert.equal(fx.handle.lockouts.tunnel.isHard(), false);
      assert.equal(process.exitCode ?? 0, 0);
    } finally {
      Date.now = realNow;
      await fx.cleanup();
    }
  });

  test('SEC-10 document headers and no-store', async () => {
    const fx = await boot();
    const nowSec = () => Math.floor(fx.nowMs / 1000);
    try {
      const token = sign(generated.privateKey, 'kid-1', claims(nowSec));
      for (const path of ['/control', '/setup']) {
        const tunnel = await call(fx.ports.tunnelPort, 'GET', path, jwt(token));
        assert.equal(tunnel.status, 200, `${path} ${tunnel.body.slice(0, 80)}`);
        assertDoc(tunnel.headers, 'tunnel');
        assert.match(String(tunnel.headers['cache-control']), /no-store/);
        const local = await call(fx.ports.localPort, 'GET', path, { host: localHost(fx) });
        assert.equal(local.status, 200, local.body.slice(0, 80));
        assertDoc(local.headers, 'local');
        assert.match(String(local.headers['cache-control']), /no-store/);
      }
      const login = await call(fx.ports.localPort, 'POST', '/api/login', localJson(fx), JSON.stringify({ pin: PIN }));
      assert.match(String(login.headers['cache-control']), /no-store/);
      const session = await call(fx.ports.localPort, 'GET', '/display', {
        host: localHost(fx),
        cookie: cookieOf(login.headers),
      });
      assert.equal(session.status, 200);
      assertDoc(session.headers, 'local');
      assert.match(String(session.headers['cache-control']), /no-store/);
      const remote = await call(fx.ports.tunnelPort, 'POST', '/api/login', {
        ...jwt(token),
        origin: 'https://clock.example.com',
        'content-type': 'application/json',
      }, JSON.stringify({ pin: PIN }));
      const tunnelSession = await call(fx.ports.tunnelPort, 'GET', '/display', {
        ...jwt(token),
        cookie: cookieOf(remote.headers),
      });
      assertDoc(tunnelSession.headers, 'tunnel');
      assert.match(String(tunnelSession.headers['cache-control']), /no-store/);
      assert.match(DOCUMENT_CSP, /manifest-src 'self'/);
      assert.doesNotMatch(DOCUMENT_CSP, /unsafe-inline|unsafe-eval/);
    } finally {
      await fx.cleanup();
    }
  });

  test('SEC-11 window factory and the packaged fuse workflow', () => {
    const packaged = contentWebPreferences('/opt/preload-control.cjs', true);
    const unpackaged = contentWebPreferences('/opt/preload-display.cjs', false);
    for (const prefs of [packaged, unpackaged]) {
      assert.equal(prefs.contextIsolation, true);
      assert.equal(prefs.nodeIntegration, false);
      assert.equal(prefs.sandbox, true);
      assert.equal(prefs.webSecurity, true);
    }
    assert.equal(devtoolsAllowed(true), false);
    assert.equal(packaged.devTools, false);
    const origin = 'http://127.0.0.1:8080';
    const session = guardSession();
    const contents = guardContents();
    attachWindowGuards(session.session, contents.contents, origin);
    assert.equal(session.requestAllow, false);
    assert.equal(session.checkResult, false);
    assert.deepEqual(contents.popup, { action: 'deny' });
    const webview = preventable();
    contents.handlers['will-attach-webview']?.(webview);
    assert.equal(webview.prevented, true);
    for (const event of ['will-navigate', 'will-redirect', 'will-frame-navigate']) {
      for (const url of ['https://example.com', 'http://127.0.0.1:8080.evil.example', 'http://127.0.0.1:8080@evil.example']) {
        const attempt = preventable();
        contents.handlers[event]?.(attempt, url);
        assert.equal(attempt.prevented, true, `${event} ${url}`);
      }
    }
    const dialog = guardContents();
    attachWindowGuards(guardSession().session, dialog.contents, '');
    for (const event of ['will-navigate', 'will-redirect']) {
      const attempt = preventable();
      dialog.handlers[event]?.(attempt, 'http://127.0.0.1:8080/control');
      assert.equal(attempt.prevented, true, event);
    }
    const forbidden = ['pin:set', 'pin:reset', 'tunnel:set', 'tunnel:clear', 'display:setPublicBypass'];
    const controller = readFileSync(join(root, 'electron/preload-control.cjs'), 'utf8');
    const tv = readFileSync(join(root, 'electron/preload-display.cjs'), 'utf8');
    for (const name of forbidden) {
      assert.equal(controller.includes(name), false, name);
      assert.equal(tv.includes(name), false, name);
    }
    assert.doesNotMatch(tv, /contextBridge|ipcRenderer|exposeInMainWorld/);
    const main = readFileSync(join(root, 'src/desktop/main.ts'), 'utf8');
    assert.match(main, /loadFile\(resolveDialogHtml/);
    assert.doesNotMatch(main, /openDevTools/);
    for (const kind of ['pin', 'reset', 'tunnel']) {
      const html = readFileSync(join(root, 'electron/dialogs', `${kind}.html`), 'utf8');
      assert.equal(/https?:/i.test(html), false);
    }
    const fuses = fuseFlipConfig();
    assert.equal(fuses.resetAdHocDarwinSignature, false);
    assert.equal(fuses[FuseV1Options.RunAsNode], false);
    assert.equal(fuses[FuseV1Options.EnableNodeCliInspectArguments], false);
    assert.equal(fuses[FuseV1Options.EnableNodeOptionsEnvironmentVariable], false);
    assert.equal(fuses[FuseV1Options.OnlyLoadAppFromAsar], true);
    assert.equal(fuses[FuseV1Options.EnableEmbeddedAsarIntegrityValidation], true);
    assert.equal(fuses[FuseV1Options.EnableCookieEncryption], true);
    assert.equal(fuses[FuseV1Options.GrantFileProtocolExtraPrivileges], false);
    const afterPack = readFileSync(join(root, 'packaging/after-pack.cjs'), 'utf8');
    assert.match(afterPack, /flipPackagedApp/);
    const smoke = readFileSync(join(root, 'scripts/packaged-smoke.mjs'), 'utf8');
    assert.match(smoke, /fusesMatchAdr/);
    assert.match(smoke, /getCurrentFuseWire/);
    const release = readFileSync(join(root, '.github/workflows/release.yml'), 'utf8');
    assert.match(release, /packaged-smoke\.mjs/);
    assert.doesNotMatch(release, /openDevTools/);
  });

  test('SEC-12 pin and tunnel dialog writes stay off the Controller and off HTTP', async () => {
    const fx = await boot();
    try {
      const service = dialogs(fx);
      service.open('pin', 11);
      assert.deepEqual(service.setPin(1, '1357', '1357'), { ok: false, error: 'forbidden' });
      assert.equal(existsSync(join(fx.dir, 'config.json')) && readFileSync(join(fx.dir, 'config.json'), 'utf8').includes('1357'), false);
      fx.handle.setPin('0000');
      const stored = await call(fx.ports.localPort, 'POST', '/api/login', localJson(fx), JSON.stringify({ pin: '0000' }));
      assert.equal(stored.status, 200, stored.body);
      for (const trivial of ['0000', '1111', '1234', '9876', '123']) {
        const reply = service.setPin(11, trivial, trivial);
        assert.deepEqual(reply, { ok: false, error: 'invalid_pin' });
        assert.equal(JSON.stringify(reply).includes(trivial), false);
      }
      assert.equal(verifyPin('0000', readPin(join(fx.dir, 'config.json'))!), true);
      const oldCookie = cookieOf(stored.headers);
      const changed = service.setPin(11, '1357', '1357');
      assert.deepEqual(changed, { ok: true });
      if (process.platform !== 'win32') assert.equal(statSync(join(fx.dir, 'config.json')).mode & 0o777, 0o600);
      assert.equal(readFileSync(join(fx.dir, 'config.json'), 'utf8').includes('1357'), false);
      assert.equal(readFileSync(join(fx.dir, 'config.json'), 'utf8').includes(PIN), false);
      const stale = await call(fx.ports.localPort, 'POST', '/api/hand/clear', { ...localJson(fx), cookie: oldCookie }, '{}');
      assert.equal(stale.status, 401);
      assert.equal(json(stale.body).error, 'no_session');
      const oldPin = await call(fx.ports.localPort, 'POST', '/api/login', localJson(fx), JSON.stringify({ pin: '0000' }));
      assert.equal(oldPin.status, 401);
      const next = await call(fx.ports.localPort, 'POST', '/api/login', localJson(fx), JSON.stringify({ pin: '1357' }));
      assert.equal(next.status, 200, next.body);
      for (const path of ['/api/pin', '/api/tunnel', '/api/reset-writes']) {
        const route = await call(fx.ports.localPort, 'POST', path, localJson(fx), '{}');
        assert.equal(route.status, 404, path);
      }

      const seen: string[] = [];
      const win = dialogs(fx, {
        platform: 'win32',
        acl(file) {
          seen.push(file);
          assert.equal(statSync(file).size, 0);
        },
      });
      win.open('pin', 11);
      assert.equal(win.setPin(11, '2468', '2468').ok, true);
      assert.ok(seen.length > 0);

      service.open('tunnel', 13);
      const reply = service.setTunnel(13, { token: TOKEN, teamDomain: 'theclockpoker', audience: AUD, displayPublic: false });
      assert.equal(reply.ok, true);
      assert.equal(JSON.stringify(reply).includes(TOKEN), false);
      const paths = tunnelTokenPaths(fx.dir);
      assert.equal(existsSync(paths.blob), true);
      assert.equal(existsSync(paths.plain), false);
      assert.equal(readFileSync(paths.blob).includes(Buffer.from(TOKEN)), false);
      assert.equal(readFileSync(join(fx.dir, 'config.json'), 'utf8').includes(TOKEN), false);
      assert.equal(readFileSync(join(fx.dir, 'theclockpoker.sqlite')).includes(Buffer.from(TOKEN)), false);
      const status = tunnelStatusForWindow(1, 1, { remote: 'down' });
      assert.deepEqual(status, { remote: 'down' });
      assert.equal(JSON.stringify(status).includes(TOKEN), false);
      assert.equal(fx.logs.join('\n').includes(TOKEN), false);
      assert.equal(fx.logs.join('\n').includes('1357'), false);
      assert.equal(fx.logs.join('\n').includes('2468'), false);
    } finally {
      await fx.cleanup();
    }
  });

  test('SEC-13 cloudflared spawn stays local, redacted, and does not stop the clock', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'theclockpoker-sec13-'));
    const binary = join(dir, 'cloudflared');
    const bytes = Buffer.from('sec13-fixture');
    writeFileSync(binary, bytes);
    const fake = fakeSpawn();
    const logs: string[] = [];
    const timers: Array<{ ms: number; run: () => void }> = [];
    let desktop: DesktopHandle | null = null;
    try {
      desktop = createDesktopServers({
        dataDir: dir,
        localPort: 0,
        tunnelPort: 0,
        publicHosts: ['clock.example.com'],
        sleep: async () => {},
        log: { info() {}, warn() {}, error() {} },
      });
      await desktop.listen();
      const localPort = boundPorts(desktop).localPort;
      const idle = createCloudflaredSupervisor({
        binaryPath: binary,
        dataDir: dir,
        platform: 'linux',
        arch: 'x64',
        log: { info(message) { logs.push(message); }, warn(message) { logs.push(message); }, error(message) { logs.push(message); } },
        readToken: () => null,
        expectedDigest: sha256Bytes(bytes),
        spawnImpl: fake.spawn,
      });
      idle.sync();
      assert.equal(fake.calls.length, 0);
      const display = await call(localPort, 'GET', '/display', { host: `127.0.0.1:${localPort}` });
      assert.equal(display.status, 200, display.body.slice(0, 80));

      const running = createCloudflaredSupervisor({
        binaryPath: binary,
        dataDir: dir,
        platform: 'linux',
        arch: 'x64',
        log: { info(message) { logs.push(message); }, warn(message) { logs.push(message); }, error(message) { logs.push(message); } },
        readToken: () => TOKEN,
        parentEnv: { PATH: '/usr/bin', HOME: '/home/room', TMPDIR: '/tmp/theclockpoker', SECRET: 'nope' },
        expectedDigest: sha256Bytes(bytes),
        spawnImpl: fake.spawn,
        schedule(fn, ms) {
          const timer = { ms, run: fn };
          timers.push(timer);
          return { cancel() {} };
        },
      });
      running.sync();
      assert.equal(fake.calls.length, 1);
      const call0 = fake.calls[0];
      assert.ok(call0);
      assert.equal(call0.options.shell, false);
      assert.equal(call0.command, resolve(binary));
      assert.equal(call0.command.startsWith('/'), true);
      assert.equal(call0.command.includes('cloudflare.com'), false);
      assert.deepEqual(call0.args, cloudflaredArgv());
      assert.equal(call0.args.includes('tunnel'), true);
      assert.equal(call0.args.includes('--no-autoupdate'), true);
      assert.equal(call0.args.includes('run'), true);
      assert.equal(call0.args.includes('--token'), false);
      assert.equal(call0.args.includes(TOKEN), false);
      assert.equal(call0.args.join(' ').includes('tunnel-token'), false);
      assert.deepEqual(call0.options.env, { TUNNEL_TOKEN: TOKEN, TMPDIR: '/tmp/theclockpoker' });
      assert.equal(running.remote(), 'down');
      assert.equal(offlineBadge(running.remote()), OFFLINE_BADGE);
      fake.children[0]?.push(`stdout ${TOKEN} connected?\n`);
      assert.equal(logs.join('\n').includes(TOKEN), false);
      assert.equal(logs.join('\n').includes('[redacted]'), true);
      assertNoMetrics();
      fake.children[0]?.exit();
      assert.equal(desktop.local.server.listening, true);
      const after = await call(localPort, 'GET', '/display', { host: `127.0.0.1:${localPort}` });
      assert.equal(after.status, 200);
      const signals: Array<NodeJS.Signals | undefined> = [];
      const child = fake.children[1] ?? fake.children[0];
      assert.ok(child);
      const originalKill = child.kill.bind(child);
      child.kill = (signal) => {
        signals.push(signal);
        return originalKill(signal);
      };
      timers.at(-1)?.run();
      const quitChild = fake.children.at(-1);
      assert.ok(quitChild);
      quitChild.kill = (signal) => {
        signals.push(signal);
        return true;
      };
      const done = running.quit();
      assert.equal(signals[0], 'SIGTERM');
      timers.at(-1)?.run();
      await done;
      assert.equal(signals.at(-1), 'SIGKILL');
      assert.equal(desktop.local.server.listening, true);
      assert.equal(desktop.tunnel.server.listening, true);
    } finally {
      await desktop?.close();
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test('SEC-14 digests are checked here and signing is the release workflow', async () => {
    const arches: CloudflaredArch[] = ['darwin-x64', 'darwin-arm64', 'win32-x64'];
    for (const arch of arches) {
      const pin = CLOUDFLARED_PINS[arch];
      assert.equal(releaseDigestsMatch(arch, pin.assetSha256, pin.binarySha256), true);
      assert.equal(packedDigestFailure(pin.binarySha256, arch), null);
    }
    const dir = mkdtempSync(join(tmpdir(), 'theclockpoker-sec14-'));
    const binary = join(dir, 'cloudflared');
    const bytes = Buffer.from('digest-fixture');
    writeFileSync(binary, bytes);
    const digest = sha256Bytes(bytes);
    bytes[0] = bytes[0] === 1 ? 2 : 1;
    writeFileSync(binary, bytes);
    const spawned: string[] = [];
    try {
      const supervisor = createCloudflaredSupervisor({
        binaryPath: binary,
        dataDir: dir,
        platform: 'linux',
        arch: 'x64',
        log: { info() {}, warn() {}, error() {} },
        readToken: () => TOKEN,
        expectedDigest: digest,
        spawnImpl: (command) => {
          spawned.push(command);
          throw new Error('spawn');
        },
      });
      supervisor.sync();
      assert.equal(spawned.length, 0);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }

    const release = readFileSync(join(root, '.github/workflows/release.yml'), 'utf8');
    assert.match(release, /codesign --verify --deep --strict --verbose=2 "\$APP"/);
    assert.match(release, /spctl --assess --type execute --verbose "\$APP"/);
    assert.match(release, /xcrun stapler validate "\$APP"/);
    assert.match(release, /APP="\$mount_dir\/theClockPoker\.app"/);
    const details = readFileSync(join(root, 'scripts/verify-macos-details.mjs'), 'utf8');
    assert.match(details, /--entitlements/);
    assert.match(details, /entitlementArgs = \['-d', '--entitlements', '-', '--xml', app\]/);
    assert.match(release, /verify-macos-details\.mjs "\$APP"/);
    assert.match(release, /Get-AuthenticodeSignature/);
    assert.match(release, /NotSigned/);
    assert.match(release, /APPLE_API_KEY_P8_B64/);
    assert.doesNotMatch(release, /secrets\.APPLE_API_KEY(?!_)/);
    assert.equal(release.includes('CSC_LINK'), true);
    const windows = release.slice(release.indexOf('\n  windows:'));
    assert.doesNotMatch(windows, /CSC_LINK/);
    const plist = readFileSync(join(root, 'packaging/macos/entitlements.mac.plist'), 'utf8');
    assert.match(plist, /com\.apple\.security\.cs\.allow-jit/);
    assert.doesNotMatch(plist, /disable-library-validation|allow-unsigned-executable-memory|allow-dyld-environment-variables/);
    assert.match(details, new RegExp(CLOUDFLARED_TEAM_ID));
    assert.match(details, /theClockPoker\.app/);
    const checksums = readFileSync(join(root, 'scripts/write-checksums.mjs'), 'utf8');
    assert.match(checksums, /dmgs\.length !== 2/);
    assert.match(checksums, /exes\.length !== 1/);
    const { spawnSync } = await import('node:child_process');
    const ran = spawnSync(process.execPath, ['scripts/release-preflight.mjs'], {
      cwd: root,
      env: { PATH: process.env.PATH },
      encoding: 'utf8',
    });
    assert.notEqual(ran.status, 0);
    assert.match(`${ran.stdout}${ran.stderr}`, /APPLE_API_KEY_P8_B64/);
    assert.match(`${ran.stdout}${ran.stderr}`, /Refusing to start electron-builder/);
  });
});

test('SEC-1 through SEC-14 are named and SEC-15 is not in this suite', () => {
  const source = readFileSync(fileURLToPath(import.meta.url), 'utf8');
  for (let n = 1; n <= 14; n += 1) assert.match(source, new RegExp(`test\\('SEC-${n} `));
  assert.equal((source.match(/test\('SEC-15 /g) ?? []).length, 0);
});

const silent = { info() {}, warn() {}, error() {} };

type Boot = {
  dir: string;
  handle: DesktopHandle;
  ports: { localPort: number; tunnelPort: number; lanPort: number };
  sleeps: number[];
  logs: string[];
  nowMs: number;
  hits: () => number;
  jwksUrl: string;
  setKeys: (keys: RsaJwk[]) => void;
  setStatus: (status: number) => void;
  hold: () => void;
  release: () => void;
  cleanup: () => Promise<void>;
};

function boundPorts(handle: DesktopHandle): { localPort: number; tunnelPort: number; lanPort: number } {
  const local = handle.local.server.address();
  const tunnel = handle.tunnel.server.address();
  if (!local || typeof local !== 'object' || !tunnel || typeof tunnel !== 'object' || local.port === 0 || tunnel.port === 0) {
    throw new Error('listeners did not bind an ephemeral port');
  }
  return { localPort: local.port, tunnelPort: tunnel.port, lanPort: 0 };
}

async function boot(options?: { displayPublic?: boolean }): Promise<Boot> {
  const dir = mkdtempSync(join(tmpdir(), 'theclockpoker-sec-'));
  const jwks = await listenJwks([generated.jwk]);
  const sleeps: number[] = [];
  const logs: string[] = [];
  const clock = { nowMs: Date.parse('2026-11-26T12:00:00Z') };
  let handle: DesktopHandle | null = null;
  try {
    handle = createDesktopServers({
      dataDir: dir,
      localPort: 0,
      tunnelPort: 0,
      publicHosts: ['clock.example.com'],
      sleep: async (ms) => {
        sleeps.push(ms);
      },
      log: {
        info: (message) => logs.push(message),
        warn: (message) => logs.push(message),
        error: (message) => logs.push(message),
      },
      jwksUrlFor: () => jwks.url,
      accessNow: () => clock.nowMs,
    });
    handle.setPin(PIN);
    writeTunnelFields(configFile(dir), {
      teamDomain: 'theclockpoker',
      audienceTag: AUD,
      displayPublic: options?.displayPublic === true,
    });
    handle.reloadTunnelConfig();
    await handle.listen();
    const ports = boundPorts(handle);
    const running = handle;
    return {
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
      hits: jwks.hits,
      jwksUrl: jwks.url,
      setKeys: jwks.setKeys,
      setStatus: jwks.setStatus,
      hold: jwks.hold,
      release: jwks.release,
      async cleanup() {
        await running.close();
        await jwks.close();
        rmSync(dir, { recursive: true, force: true });
      },
    };
  } catch (error) {
    await handle?.close();
    await jwks.close();
    rmSync(dir, { recursive: true, force: true });
    throw error;
  }
}

function dialogs(
  fx: Boot,
  options?: { platform?: NodeJS.Platform; acl?: (file: string) => void },
): DialogService {
  return new DialogService({
    platform: options?.platform ?? 'linux',
    dataDir: fx.dir,
    configPath: join(fx.dir, 'config.json'),
    safeStorage: {
      isEncryptionAvailable: () => true,
      encryptString: (plain) => Buffer.from(Buffer.from(plain, 'utf8').map((byte) => byte ^ 0x5a)),
    },
    applyAcl: options?.acl ?? (() => {}),
    stopChild: () => {},
    setPin: (pin, hooks) => fx.handle.setPin(pin, hooks),
    clearHardStops: () => fx.handle.clearHardStops(),
    reloadTunnelConfig: () => fx.handle.reloadTunnelConfig(),
    getTunnelConfig: () => fx.handle.getTunnelConfig(),
  });
}

function claims(nowSec: () => number, extra: Record<string, unknown> = {}): Record<string, unknown> {
  return { iss: ISS, aud: AUD, exp: nowSec() + 3600, sub: 'user-1', ...extra };
}

function jwt(token: string): Record<string, string> {
  return { host: 'clock.example.com', 'cf-access-jwt-assertion': token };
}

function localHost(fx: Boot): string {
  return `127.0.0.1:${fx.ports.localPort}`;
}

function localJson(fx: Boot): Record<string, string> {
  return {
    host: localHost(fx),
    origin: `http://${localHost(fx)}`,
    'content-type': 'application/json',
  };
}

function cookieOf(headers: Record<string, string | string[] | undefined>): string {
  return String(headers['set-cookie']).split(';')[0] ?? '';
}

function assertCookie(setCookie: string, listener: 'local' | 'tunnel'): void {
  const parts = setCookie.split(';').map((part) => part.trim());
  const value = parts[0]?.split('=')[1] ?? '';
  assert.match(value, /^[A-Za-z0-9_-]{43}$/);
  assert.equal(parts.some((part) => part.toLowerCase().startsWith('domain=')), false);
  assert.equal(parts.includes('HttpOnly'), true);
  assert.equal(parts.includes('Path=/'), true);
  assert.equal(parts.includes('Max-Age=43200'), true);
  if (listener === 'tunnel') {
    assert.equal(parts.includes('Secure'), true);
    assert.equal(parts.includes('SameSite=Lax'), true);
    assert.equal(parts.includes('SameSite=Strict'), false);
  } else {
    assert.equal(parts.includes('Secure'), false);
    assert.equal(parts.includes('SameSite=Strict'), true);
  }
}

function assertDoc(headers: Record<string, string | string[] | undefined>, listener: 'local' | 'tunnel'): void {
  assert.equal(headers['x-frame-options'], 'DENY');
  assert.equal(headers['content-security-policy'], DOCUMENT_CSP);
  assert.match(String(headers['content-security-policy']), /manifest-src 'self'/);
  assert.equal(headers['x-content-type-options'], 'nosniff');
  assert.equal(headers['referrer-policy'], 'no-referrer');
  if (listener === 'tunnel') assert.equal(headers['strict-transport-security'], HSTS);
  else assert.equal(headers['strict-transport-security'], undefined);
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

function pair(kid: string): { privateKey: KeyObject; jwk: RsaJwk } {
  const { publicKey, privateKey } = generateKeyPairSync('rsa', { modulusLength: 2048 });
  const jwk = { ...publicKey.export({ format: 'jwk' }), kid, alg: 'RS256', use: 'sig' } as RsaJwk;
  return { privateKey, jwk };
}

function json(body: string): { error?: string; accepted?: boolean } {
  return JSON.parse(body) as { error?: string; accepted?: boolean };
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

function call(
  port: number,
  method: string,
  path: string,
  headers: Record<string, string>,
  payload?: string,
  headOnly = false,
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
        const result = {
          status: res.statusCode ?? 0,
          body: '',
          headers: res.headers as Record<string, string | string[] | undefined>,
        };
        if (headOnly) {
          res.resume();
          req.destroy();
          resolvePromise(result);
          return;
        }
        const chunks: Buffer[] = [];
        res.on('data', (chunk: Buffer) => chunks.push(chunk));
        res.on('end', () => resolvePromise({ ...result, body: Buffer.concat(chunks).toString('utf8') }));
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

function readSse(port: number, path: string, headers: Record<string, string>): Promise<{ status: number; body: string }> {
  return new Promise((resolvePromise, reject) => {
    const req = httpRequest(
      { hostname: '127.0.0.1', port, method: 'GET', path, headers: { connection: 'close', ...headers } },
      (res) => {
        const chunks: Buffer[] = [];
        let settled = false;
        const finish = () => {
          if (settled) return;
          settled = true;
          resolvePromise({ status: res.statusCode ?? 0, body: Buffer.concat(chunks).toString('utf8') });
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

function listenJwks(initial: RsaJwk[]): Promise<{
  url: string;
  hits: () => number;
  setKeys: (keys: RsaJwk[]) => void;
  setStatus: (status: number) => void;
  hold: () => void;
  release: () => void;
  close: () => Promise<void>;
}> {
  let keys = initial;
  let status = 200;
  let hits = 0;
  let gate: Promise<void> | null = null;
  let openGate: (() => void) | null = null;
  const server: Server = createServer((_req, res) => {
    hits += 1;
    const send = () => {
      if (status !== 200) {
        res.writeHead(status);
        res.end('no');
        return;
      }
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ keys }));
    };
    if (gate) void gate.then(send);
    else send();
  });
  return new Promise((resolvePromise, reject) => {
    server.on('error', reject);
    server.listen(0, '127.0.0.1', () => {
      const address = server.address();
      const port = address && typeof address === 'object' ? address.port : 0;
      resolvePromise({
        url: `http://127.0.0.1:${port}/cdn-cgi/access/certs`,
        hits: () => hits,
        setKeys(next) {
          keys = next;
        },
        setStatus(next) {
          status = next;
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
        close: () => new Promise((done) => server.close(() => done())),
      });
    });
  });
}

async function waitFor(ready: () => boolean): Promise<void> {
  for (let i = 0; i < 50; i += 1) {
    if (ready()) return;
    await new Promise((resolvePromise) => setTimeout(resolvePromise, 10));
  }
  throw new Error('timed out waiting');
}

function assertLoopback(running: DesktopHandle, local: number, tunnel: number): void {
  const localAddr = running.local.server.address();
  const tunnelAddr = running.tunnel.server.address();
  assert.equal(localAddr && typeof localAddr === 'object' ? localAddr.address : '', '127.0.0.1');
  assert.equal(tunnelAddr && typeof tunnelAddr === 'object' ? tunnelAddr.address : '', '127.0.0.1');
  assert.equal(localAddr && typeof localAddr === 'object' ? localAddr.port : 0, local);
  assert.equal(tunnelAddr && typeof tunnelAddr === 'object' ? tunnelAddr.port : 0, tunnel);
}

function refused(port: number): Promise<void> {
  return new Promise((resolvePromise, reject) => {
    const socket = connect(port, '127.0.0.1');
    socket.on('connect', () => {
      socket.end();
      reject(new Error(`port ${port} accepted a connection`));
    });
    socket.on('error', () => resolvePromise());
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

function assertNoMetrics(): void {
  for (const name of ['/proc/net/tcp', '/proc/net/tcp6']) {
    let text = '';
    try {
      text = readFileSync(name, 'utf8');
    } catch {
      continue;
    }
    for (const line of text.split('\n').slice(1)) {
      const parts = line.trim().split(/\s+/);
      const local = parts[1] ?? '';
      if (parts[3] !== '0A') continue;
      const [ip, portHex] = local.split(':');
      const port = Number.parseInt(portHex ?? '', 16);
      if (ip === '00000000' && port >= 20241 && port <= 20245) {
        assert.fail(`metrics port ${port} is listening`);
      }
    }
  }
}

async function threePorts(): Promise<{ local: number; tunnel: number; lan: number; localPort: number; tunnelPort: number; lanPort: number }> {
  const servers: Array<ReturnType<typeof createNetServer>> = [];
  const open = () =>
    new Promise<void>((resolvePromise, reject) => {
      const server = createNetServer();
      servers.push(server);
      server.on('error', reject);
      server.listen(0, '127.0.0.1', () => resolvePromise());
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
    const local = ports[0] ?? 0;
    const tunnel = ports[1] ?? 0;
    const lan = ports[2] ?? 0;
    return { local, tunnel, lan, localPort: local, tunnelPort: tunnel, lanPort: lan };
  } finally {
    await Promise.all(servers.map((server) => new Promise<void>((done) => server.close(() => done()))));
  }
}

function guardSession(): { session: GuardSession; requestAllow: boolean | null; checkResult: boolean | null } {
  const box = {
    requestAllow: null as boolean | null,
    checkResult: null as boolean | null,
    session: {} as GuardSession,
  };
  box.session = {
    setPermissionRequestHandler(handler) {
      handler(null, 'media', (allow) => {
        box.requestAllow = allow;
      });
    },
    setPermissionCheckHandler(handler) {
      box.checkResult = handler(null, 'geolocation');
    },
  };
  return box;
}

function guardContents(): { contents: GuardContents; handlers: Record<string, (event: Preventable, target?: unknown) => void>; popup: { action: string } | null } {
  const handlers: Record<string, (event: Preventable, target?: unknown) => void> = {};
  const box = { handlers, popup: null as { action: string } | null, contents: {} as GuardContents };
  box.contents = {
    setWindowOpenHandler(handler) {
      box.popup = handler({});
    },
    on(event, handler) {
      handlers[event] = handler;
    },
  };
  return box;
}

function preventable(): Preventable & { prevented: boolean } {
  return {
    prevented: false,
    preventDefault() {
      this.prevented = true;
    },
  };
}

function fakeSpawn(): {
  spawn: SpawnCloudflared;
  calls: Array<{ command: string; args: readonly string[]; options: { shell: false; env: NodeJS.ProcessEnv } }>;
  children: Array<CloudflaredChild & { push(text: string): void; exit(): void }>;
} {
  const calls: Array<{ command: string; args: readonly string[]; options: { shell: false; env: NodeJS.ProcessEnv } }> = [];
  const children: Array<CloudflaredChild & { push(text: string): void; exit(): void }> = [];
  const spawn: SpawnCloudflared = (command, args, options) => {
    calls.push({ command, args, options });
    const out: Array<(chunk: Buffer) => void> = [];
    const closeListeners: Array<(code: number | null, signal: NodeJS.Signals | null) => void> = [];
    const child = {
      pid: 6100 + children.length,
      exitCode: null as number | null,
      signalCode: null as NodeJS.Signals | null,
      stdout: { on(_event: string, listener: (chunk: Buffer) => void) { out.push(listener); } },
      stderr: { on() {} },
      kill(signal?: NodeJS.Signals) {
        void signal;
        return true;
      },
      once(event: 'exit' | 'close' | 'error', listener: ((code: number | null, signal: NodeJS.Signals | null) => void) | ((error: Error) => void)) {
        if (event === 'close') closeListeners.push(listener as (code: number | null, signal: NodeJS.Signals | null) => void);
      },
      push(text: string) {
        for (const listener of out) listener(Buffer.from(text));
      },
      exit() {
        child.exitCode = 0;
        for (const listener of closeListeners) listener(0, null);
      },
    };
    children.push(child);
    return child;
  };
  return { spawn, calls, children };
}
