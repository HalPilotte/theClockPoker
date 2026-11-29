import assert from 'node:assert/strict';
import { createSign, generateKeyPairSync, webcrypto, type KeyObject } from 'node:crypto';
import dns from 'node:dns';
import { existsSync, mkdtempSync, readFileSync, readdirSync, rmSync, statSync } from 'node:fs';
import { request as httpRequest, createServer, type Server } from 'node:http';
import { isIP as netIsIP } from 'node:net';
import { tmpdir } from 'node:os';
import { join, relative, resolve } from 'node:path';
import test from 'node:test';
import { applyDisplayFrame, countdownText, headerName, logoSrc, type DisplayFrame, type LogoImage } from '../public/display-view.js';
import {
  brandingHashes,
  clearSlot,
  contentHash,
  inspectRaster,
  readSlot,
  slotFile,
  writeSlot,
  type BrandingSlot,
} from '../src/branding.js';
import { configFile } from '../src/paths.js';
import { writeTunnelFields } from '../src/desktop/tunnel-config.js';
import { createDesktopServers, type DesktopHandle } from '../src/server.js';
import { inject, makeApp } from './helpers.js';

const PIN = '135790';
const AUD = 'audTag1';
const ISS = 'https://theclockpoker.cloudflareaccess.com';
const WHEN = new Date(2026, 10, 27, 12, 0, 0);

test('raster inspection accepts PNG, JPEG, and WebP and rejects everything else', () => {
  const png = pngImage(8, 8);
  const jpeg = jpegImage(8, 8);
  const webp = webpLossless(8, 8);
  assert.equal(inspectRaster(png).ok, true);
  assert.equal(inspectRaster(jpeg).ok, true);
  assert.equal(inspectRaster(webp).ok, true);
  assert.equal(inspectRaster(webpExtended(32, 16)).ok, true);
  assert.equal(inspectRaster(webpLossy(32, 16)).ok, true);
  assert.equal(inspectRaster(png).ok, true);
  assert.equal(inspectRaster(pngImage(2048, 1)).ok, true);
  assert.equal(inspectRaster(jpegImage(1, 2048)).ok, true);
  assert.equal(inspectRaster(webpLossless(2048, 2048)).ok, true);

  assert.equal(inspectRaster(Buffer.from('<svg xmlns="http://www.w3.org/2000/svg"></svg>')).ok, false);
  assert.equal(inspectRaster(Buffer.from('<!DOCTYPE html><html></html>')).ok, false);
  assert.equal(inspectRaster(Buffer.from('GIF89a')).ok, false);
  assert.equal(inspectRaster(Buffer.from([0xff, 0xd8, 0x00, 0xff])).ok, false);
  assert.equal(inspectRaster(Buffer.concat([Buffer.from('RIFF'), Buffer.alloc(4), Buffer.from('WAVE')])).ok, false);
  assert.equal(inspectRaster(Buffer.concat([png, Buffer.from('<svg')])).ok, false);
  const wide = inspectRaster(pngImage(2049, 8));
  assert.equal(wide.ok, false);
  if (!wide.ok) assert.equal(wide.error, 'dimensions');
  const broken = Buffer.from(png);
  broken[broken.length - 1] ^= 0xff;
  const malformed = inspectRaster(broken);
  assert.equal(malformed.ok, false);
  if (!malformed.ok) assert.equal(malformed.error, 'malformed');
  const empty = inspectRaster(jpegImage(0, 8));
  assert.equal(empty.ok, false);
});

test('logos are stored under branding with a canonical name and mode 0600', () => {
  const dir = mkdtempSync(join(tmpdir(), 'theclockpoker-brand-'));
  try {
    let sawEmpty = false;
    const saved = writeSlot(dir, 'top-left', pngImage(4, 4), {
      onTemp(tmp) {
        const info = statSync(tmp);
        sawEmpty = info.size === 0 && (info.mode & 0o777) === 0o600;
      },
    });
    assert.equal(sawEmpty, true);
    assert.equal(saved.ext, 'png');
    const file = slotFile(dir, 'top-left', 'png');
    assert.equal(existsSync(file), true);
    assert.equal(statSync(file).mode & 0o777, 0o600);
    assert.equal(relative(resolve(dir, 'branding'), file), 'top-left.png');
    assert.equal(readSlot(dir, 'top-left')?.hash, saved.hash);
    assert.equal(saved.hash, contentHash(pngImage(4, 4)));
    writeSlot(dir, 'top-left', jpegImage(4, 4));
    assert.equal(existsSync(file), false);
    assert.equal(existsSync(slotFile(dir, 'top-left', 'jpg')), true);
    assert.equal(readSlot(dir, 'top-right'), null);
    clearSlot(dir, 'top-left');
    assert.equal(readSlot(dir, 'top-left'), null);
    assert.deepEqual(brandingHashes(dir), { 'top-left': null, 'top-right': null });
    assert.throws(() => slotFile(dir, '../x' as BrandingSlot, 'png'), /rejected|escaped/);
    rmSync(join(dir, 'branding'), { recursive: true, force: true });
    assert.deepEqual(brandingHashes(dir), { 'top-left': null, 'top-right': null });
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('the display frame renders zero, one, or two logos and no Current Session label', () => {
  const html = statelessHtml();
  assert.equal(html.includes('Current Session'), false);
  assert.equal(html.includes('current session'), false);
  assert.equal(/<img/i.test(html), false);
  const blank = frame();
  applyDisplayFrame(blank.frame, {
    mode: 'live',
    sessionName: 'Daily High Hands',
    serverNow: '2026-11-27T20:00:00.000Z',
    periodEnd: '2026-11-27T20:01:30.000Z',
    branding: { 'top-left': null, 'top-right': null },
  });
  assert.equal(blank.frame.sessionName.textContent, 'Daily High Hands');
  assert.equal(headerName({ mode: 'outside', sessionName: 'Daily High Hands' }), '');
  assert.equal(blank.frame.countdown.textContent, '01:30');
  assert.equal(countdownText({ serverNow: '2026-11-27T20:00:00.000Z', periodEnd: '2026-11-27T20:01:30.000Z' }), '01:30');
  assert.equal(blank.images('top-left').length, 0);
  assert.equal(blank.images('top-right').length, 0);
  assert.equal(logoSrc('top-left', null), null);
  assert.equal(logoSrc('top-left', 'abcd1234'), '/api/branding/top-left?v=abcd1234');

  const one = frame();
  applyDisplayFrame(one.frame, {
    mode: 'live',
    sessionName: 'Daily High Hands',
    serverNow: '2026-11-27T20:00:00.000Z',
    periodEnd: '2026-11-27T20:00:45.000Z',
    branding: { 'top-left': 'abcd1234', 'top-right': null },
  });
  assert.equal(one.images('top-left').map((img) => img.src).join(','), '/api/branding/top-left?v=abcd1234');
  assert.equal(one.images('top-right').length, 0);
  assert.equal(one.frame.countdown.textContent, '00:45');

  const two = frame();
  applyDisplayFrame(two.frame, {
    mode: 'blank',
    sessionName: 'Daily High Hands',
    serverNow: '2026-11-27T20:00:00.000Z',
    periodEnd: '2026-11-27T20:02:00.000Z',
    branding: { 'top-left': '11111111', 'top-right': '22222222' },
  });
  assert.equal(two.images('top-left')[0]?.src, '/api/branding/top-left?v=11111111');
  assert.equal(two.images('top-right')[0]?.src, '/api/branding/top-right?v=22222222');
  applyDisplayFrame(two.frame, {
    mode: 'live',
    sessionName: 'Daily High Hands',
    serverNow: '2026-11-27T20:00:00.000Z',
    periodEnd: '2026-11-27T20:02:00.000Z',
    branding: { 'top-left': '11111111', 'top-right': null },
  });
  assert.equal(two.images('top-right').length, 0);
  assert.equal(two.images('top-left').length, 1);
});

test('legacy packaged logos are not shipped or served', async () => {
  const root = join(import.meta.dirname, '..', '..');
  for (const name of ['logo-left.png', 'logo-right.png']) {
    assert.equal(existsSync(join(root, 'public', name)), false, name);
    assert.equal(existsSync(join(root, 'dist', 'public', name)), false, `dist ${name}`);
  }
  const fx = makeApp();
  try {
    const left = await inject(fx.app, { method: 'GET', url: '/logo-left.png' });
    const right = await inject(fx.app, { method: 'GET', url: '/logo-right.png' });
    assert.equal(left.statusCode, 404);
    assert.equal(right.statusCode, 404);
  } finally {
    await fx.cleanup();
  }
});

test('CLI branding follows the setup write gate and serves the verified type', async () => {
  const fx = makeApp();
  try {
    const locked = await inject(fx.app, {
      method: 'PUT',
      url: '/api/branding/top-left',
      headers: { 'content-type': 'image/png' },
      payload: pngImage(2, 2),
    });
    assert.equal(locked.statusCode, 503);
    fx.app.setPin(PIN);
    const saved = await inject(fx.app, {
      method: 'PUT',
      url: '/api/branding/top-right',
      headers: { 'content-type': 'image/png' },
      payload: pngImage(2, 2),
    });
    assert.equal(saved.statusCode, 200, saved.body);
    const got = await inject(fx.app, { method: 'GET', url: '/api/branding/top-right' });
    assert.equal(got.statusCode, 200);
    assert.equal(got.headers['content-type'], 'image/png');
    assert.equal(got.headers['x-content-type-options'], 'nosniff');
    assert.equal(got.headers['content-security-policy'], "default-src 'none'; sandbox");
  } finally {
    await fx.cleanup();
  }
});

test('SEC-15 local upload and clear require a PIN session and serve offline', async () => {
  const fx = await boot();
  try {
    const png = pngImage(12, 9);
    const jpeg = jpegImage(6, 4);
    const webp = webpLossless(5, 5);
    const host = `127.0.0.1:${fx.ports.localPort}`;
    const origin = `http://${host}`;
    const base = { host, origin };
    const bare = await call(fx.ports.localPort, 'PUT', '/api/branding/top-left', { ...base, 'content-type': 'image/png' }, png);
    assert.equal(bare.status, 401);
    assert.equal(json(bare.body).error, 'no_session');
    const session = await login(fx.ports.localPort, host, origin);
    const noOrigin = await call(fx.ports.localPort, 'PUT', '/api/branding/top-left', {
      host,
      cookie: session,
      'content-type': 'image/png',
    }, png);
    assert.equal(noOrigin.status, 403);
    assert.equal(json(noOrigin.body).error, 'bad_origin');
    const foreign = await call(fx.ports.localPort, 'PUT', '/api/branding/top-left', {
      host,
      origin: 'https://clock.example.com',
      cookie: session,
      'content-type': 'image/png',
    }, png);
    assert.equal(foreign.status, 403);

    const svg = await call(fx.ports.localPort, 'PUT', '/api/branding/top-left', {
      ...base,
      cookie: session,
      'content-type': 'image/png',
    }, Buffer.from('<svg xmlns="http://www.w3.org/2000/svg"></svg>'));
    assert.equal(svg.status, 415);
    const html = await call(fx.ports.localPort, 'PUT', '/api/branding/top-left', {
      ...base,
      cookie: session,
      'content-type': 'image/png',
    }, Buffer.from('<!DOCTYPE html><html><script>alert(1)</script></html>'));
    assert.equal(html.status, 415);
    const magic = await call(fx.ports.localPort, 'PUT', '/api/branding/top-left', {
      ...base,
      cookie: session,
      'content-type': 'image/png',
    }, Buffer.from([0x00, 0x01, 0x02, 0x03]));
    assert.equal(magic.status, 415);
    const mismatch = await call(fx.ports.localPort, 'PUT', '/api/branding/top-left', {
      ...base,
      cookie: session,
      'content-type': 'image/jpeg',
      'content-disposition': 'inline; filename="logo.svg"',
    }, png);
    assert.equal(mismatch.status, 200, mismatch.body.toString('utf8'));
    const served = await call(fx.ports.localPort, 'GET', '/api/branding/top-left', { host });
    assert.equal(served.status, 200);
    assert.equal(served.headers['content-type'], 'image/png');
    assert.equal(served.body.equals(png), true);
    const octet = await call(fx.ports.localPort, 'PUT', '/api/branding/top-left', {
      ...base,
      cookie: session,
      'content-type': 'application/octet-stream',
    }, png);
    assert.equal(octet.status, 200, octet.body.toString('utf8'));
    const servedOctet = await call(fx.ports.localPort, 'GET', '/api/branding/top-left', { host });
    assert.equal(servedOctet.headers['content-type'], 'image/png');
    assert.equal(servedOctet.body.equals(png), true);
    rmSync(join(fx.dir, 'branding'), { recursive: true, force: true });
    const acceptedTypes: Array<Record<string, string> | undefined> = [
      { 'content-type': 'text/plain' },
      { 'content-type': 'image/x-png' },
      { 'content-type': 'application/json' },
      undefined,
    ];
    for (const extra of acceptedTypes) {
      const accepted = await call(fx.ports.localPort, 'PUT', '/api/branding/top-left', {
        ...base,
        cookie: session,
        ...extra,
      }, png);
      assert.equal(accepted.status, 200, `${JSON.stringify(extra)} ${accepted.body.toString('utf8')}`);
      const fetched = await call(fx.ports.localPort, 'GET', '/api/branding/top-left', { host });
      assert.equal(fetched.status, 200, JSON.stringify(extra));
      assert.equal(fetched.headers['content-type'], 'image/png');
      assert.equal(fetched.body.equals(png), true);
    }
    const svgBytes = Buffer.from('<svg xmlns="http://www.w3.org/2000/svg"></svg>');
    for (const extra of [
      { 'content-type': 'text/plain' },
      { 'content-type': 'application/json' },
      undefined,
    ]) {
      const rejected = await call(fx.ports.localPort, 'PUT', '/api/branding/top-left', {
        ...base,
        cookie: session,
        ...extra,
      }, svgBytes);
      assert.equal(rejected.status, 415, JSON.stringify(extra));
    }
    const hand = await call(fx.ports.localPort, 'POST', '/api/hand/clear', {
      ...base,
      cookie: session,
      'content-type': 'image/png',
    }, png);
    assert.equal(hand.status, 415);
    const loginBytes = await call(fx.ports.localPort, 'POST', '/api/login', {
      ...base,
      'content-type': 'application/octet-stream',
    }, Buffer.from('{"pin":"135790"}'));
    assert.equal(loginBytes.status, 415);
    rmSync(join(fx.dir, 'branding'), { recursive: true, force: true });
    const polyglot = await call(fx.ports.localPort, 'PUT', '/api/branding/top-left', {
      ...base,
      cookie: session,
      'content-type': 'image/png',
    }, Buffer.concat([png, Buffer.from('<svg')]));
    assert.equal(polyglot.status, 415);
    const hugeDim = await call(fx.ports.localPort, 'PUT', '/api/branding/top-left', {
      ...base,
      cookie: session,
      'content-type': 'image/png',
    }, pngImage(2049, 2));
    assert.equal(hugeDim.status, 400);
    const sized = await call(fx.ports.localPort, 'PUT', '/api/branding/top-left', {
      ...base,
      cookie: session,
      'content-type': 'image/png',
      'content-length': '524289',
    }, Buffer.alloc(16));
    assert.equal(sized.status, 413);
    const chunked = await call(fx.ports.localPort, 'PUT', '/api/branding/top-left', {
      ...base,
      cookie: session,
      'content-type': 'image/png',
    }, Buffer.alloc(524289), true);
    assert.equal(chunked.status, 413);
    assert.equal(existsSync(join(fx.dir, 'branding')), false);

    for (const slot of ['../x', 'top-left.png', 'top-middle', '..', '%2e%2e']) {
      const denied = await call(fx.ports.localPort, 'PUT', `/api/branding/${slot}`, {
        ...base,
        cookie: session,
        'content-type': 'image/png',
      }, png);
      assert.ok(denied.status === 400 || denied.status === 404, `${slot} ${denied.status}`);
    }
    const escaped = readdirSync(fx.dir);
    assert.equal(escaped.some((name) => name.includes('..')), false);
    assert.equal(existsSync(join(fx.dir, 'branding')), false);

    const events = watchSse(fx.ports.localPort, '/api/events', { host });
    try {
    const opened = JSON.parse(await events.nextData()) as { branding: { 'top-left': string | null } };
    assert.equal(opened.branding['top-left'], null);
    const saved = await call(fx.ports.localPort, 'PUT', '/api/branding/top-left', {
      ...base,
      cookie: session,
      'content-type': 'image/png',
    }, png);
    assert.equal(saved.status, 200, saved.body.toString('utf8'));
    const hash = json(saved.body).hash;
    assert.equal(hash, contentHash(png));
    assert.equal(statSync(join(fx.dir, 'branding', 'top-left.png')).mode & 0o777, 0o600);
    const posted = JSON.parse(await events.nextData()) as { branding: { 'top-left': string | null } };
    assert.equal(posted.branding['top-left'], hash);

    const full = pngImage(3, 3, Buffer.alloc(524288 - pngImage(3, 3).length));
    assert.equal(full.length, 524288);
    const capped = await call(fx.ports.localPort, 'PUT', '/api/branding/top-right', {
      ...base,
      cookie: session,
      'content-type': 'image/png',
    }, full);
    assert.equal(capped.status, 200, capped.body.toString('utf8'));
    await events.nextData();
    clearSlot(fx.dir, 'top-right');

    const jpegSaved = await call(fx.ports.localPort, 'PUT', '/api/branding/top-right', {
      ...base,
      cookie: session,
      'content-type': 'image/jpeg',
    }, jpeg);
    assert.equal(jpegSaved.status, 200, jpegSaved.body.toString('utf8'));
    await events.nextData();
    const webpSaved = await call(fx.ports.localPort, 'PUT', '/api/branding/top-left', {
      ...base,
      cookie: session,
      'content-type': 'image/webp',
    }, webp);
    assert.equal(webpSaved.status, 200, webpSaved.body.toString('utf8'));
    await events.nextData();
    assert.equal(existsSync(join(fx.dir, 'branding', 'top-left.png')), false);
    assert.equal(existsSync(join(fx.dir, 'branding', 'top-left.webp')), true);

    const restore = blockDns();
    try {
      const offline = await call(fx.ports.localPort, 'GET', `/api/branding/top-left?v=${json(webpSaved.body).hash}`, { host });
      assert.equal(offline.status, 200);
      assert.equal(offline.headers['content-type'], 'image/webp');
      assert.equal(offline.headers['x-content-type-options'], 'nosniff');
      assert.equal(offline.headers['content-security-policy'], "default-src 'none'; sandbox");
      assert.equal(offline.headers['content-disposition'], 'inline');
      assert.equal(offline.headers['cache-control'], 'public, max-age=31536000, immutable');
      assert.equal(offline.body.equals(webp), true);
      const page = await call(fx.ports.localPort, 'GET', '/display', { host });
      assert.equal(page.status, 200);
      assert.equal(page.body.toString('utf8').includes('Current Session'), false);
    } finally {
      restore();
    }

    const stale = await call(fx.ports.localPort, 'GET', '/api/branding/top-right', { host });
    assert.equal(stale.headers['cache-control'], 'no-cache');
    const noOriginDelete = await call(fx.ports.localPort, 'DELETE', '/api/branding/top-right', {
      host,
      cookie: session,
    });
    assert.equal(noOriginDelete.status, 403);
    assert.equal(json(noOriginDelete.body).error, 'bad_origin');
    assert.equal(existsSync(join(fx.dir, 'branding', 'top-right.jpg')), true);
    const cleared = await call(fx.ports.localPort, 'DELETE', '/api/branding/top-right', { ...base, cookie: session });
    assert.equal(cleared.status, 200, cleared.body.toString('utf8'));
    const afterDelete = JSON.parse(await events.nextData()) as { branding: { 'top-right': string | null } };
    assert.equal(afterDelete.branding['top-right'], null);
    const missing = await call(fx.ports.localPort, 'GET', '/api/branding/top-right', { host });
    assert.equal(missing.status, 404);
    assert.equal(existsSync(join(fx.dir, 'branding', 'top-right.jpg')), false);
    const noSessionDelete = await call(fx.ports.localPort, 'DELETE', '/api/branding/top-left', base);
    assert.equal(noSessionDelete.status, 401);
    assert.equal(existsSync(join(fx.dir, 'branding', 'top-left.webp')), true);
    } finally {
      events.close();
    }
  } finally {
    await fx.cleanup();
  }
});

test('SEC-15 /display names the session, keeps the countdown, and paints zero to two logos', async () => {
  const fx = await boot();
  try {
    const host = `127.0.0.1:${fx.ports.localPort}`;
    const origin = `http://${host}`;
    const page = await call(fx.ports.localPort, 'GET', '/display', { host });
    const html = page.body.toString('utf8');
    assert.equal(page.status, 200);
    assert.equal(html.includes('Current Session'), false);
    assert.match(html, /id="session-name"/);
    assert.match(html, /id="countdown"/);
    assert.equal(/<img/i.test(html), false);

    const cookie = await login(fx.ports.localPort, host, origin);
    const created = await call(fx.ports.localPort, 'POST', '/api/sessions', {
      host,
      origin,
      cookie,
      'content-type': 'application/json',
    }, JSON.stringify({ name: 'Daily High Hands', start: '11:00', end: '13:00', intervalMin: 30, payout: 100 }));
    assert.equal(created.status, 200, created.body.toString('utf8'));
    const state = json(await call(fx.ports.localPort, 'GET', '/api/state', { host }).then((res) => res.body)) as {
      sessionName?: string;
      serverNow?: string;
      periodEnd?: string;
      branding?: { 'top-left': string | null; 'top-right': string | null };
    };
    assert.equal(state.sessionName, 'Daily High Hands');
    assert.equal(typeof state.serverNow, 'string');
    assert.equal(typeof state.periodEnd, 'string');
    assert.deepEqual(state.branding, { 'top-left': null, 'top-right': null });
    const view = frame();
    applyDisplayFrame(view.frame, state);
    assert.equal(view.frame.sessionName.textContent, 'Daily High Hands');
    assert.match(view.frame.countdown.textContent, /^\d{2}:\d{2}$/);
    assert.notEqual(view.frame.countdown.textContent, '—');
    assert.equal(view.images('top-left').length + view.images('top-right').length, 0);

    const left = pngImage(10, 10);
    const right = jpegImage(10, 10);
    const upLeft = await call(fx.ports.localPort, 'PUT', '/api/branding/top-left', {
      host, origin, cookie, 'content-type': 'image/png',
    }, left);
    assert.equal(upLeft.status, 200, upLeft.body.toString('utf8'));
    const mid = json(await call(fx.ports.localPort, 'GET', '/api/state', { host }).then((res) => res.body)) as {
      branding?: { 'top-left': string | null; 'top-right': string | null };
    };
    applyDisplayFrame(view.frame, { ...state, branding: mid.branding });
    assert.equal(view.images('top-left').length, 1);
    assert.equal(view.images('top-right').length, 0);
    assert.match(view.images('top-left')[0]?.src ?? '', /\/api\/branding\/top-left\?v=[0-9a-f]{8}$/);

    const upRight = await call(fx.ports.localPort, 'PUT', '/api/branding/top-right', {
      host, origin, cookie, 'content-type': 'image/jpeg',
    }, right);
    assert.equal(upRight.status, 200, upRight.body.toString('utf8'));
    const both = json(await call(fx.ports.localPort, 'GET', '/api/state', { host }).then((res) => res.body)) as {
      branding?: { 'top-left': string | null; 'top-right': string | null };
    };
    applyDisplayFrame(view.frame, { ...state, branding: both.branding });
    assert.equal(view.images('top-left').length, 1);
    assert.equal(view.images('top-right').length, 1);

    rmSync(join(fx.dir, 'branding'), { recursive: true, force: true });
    const gone = json(await call(fx.ports.localPort, 'GET', '/api/state', { host }).then((res) => res.body)) as {
      branding?: { 'top-left': string | null; 'top-right': string | null };
      countdown?: string | null;
    };
    assert.deepEqual(gone.branding, { 'top-left': null, 'top-right': null });
    assert.equal(typeof gone.countdown, 'string');
    applyDisplayFrame(view.frame, { ...state, branding: gone.branding });
    assert.equal(view.images('top-left').length, 0);
    assert.equal(view.images('top-right').length, 0);
    assert.equal(view.frame.sessionName.textContent, 'Daily High Hands');
    const still = await call(fx.ports.localPort, 'GET', '/display', { host });
    assert.equal(still.status, 200);
    assert.match(still.body.toString('utf8'), /id="countdown"/);
  } finally {
    await fx.cleanup();
  }
});

test('SEC-15 tunnel branding writes need a sub-bound session and GETs follow the public flag', async () => {
  const fx = await bootTunnel(false);
  const nowSec = () => Math.floor(fx.nowMs / 1000);
  try {
    const png = pngImage(7, 7);
    const host = 'clock.example.com';
    const origin = 'https://clock.example.com';
    const closed = await call(fx.ports.tunnelPort, 'PUT', '/api/branding/top-left', {
      host,
      origin,
      'content-type': 'image/png',
    }, png);
    assert.equal(closed.status, 401);
    assert.equal(json(closed.body).error, 'access_required');
    const hidden = await call(fx.ports.tunnelPort, 'GET', '/api/branding/top-left', { host });
    assert.equal(hidden.status, 401);
    assert.equal(json(hidden.body).error, 'access_required');

    const token = sign(fx.key, 'kid-1', { iss: ISS, aud: AUD, exp: nowSec() + 3600, sub: 'user-1' });
    const other = sign(fx.key, 'kid-1', { iss: ISS, aud: AUD, exp: nowSec() + 3600, sub: 'user-2' });
    const authed = { host, 'cf-access-jwt-assertion': token };
    const noSession = await call(fx.ports.tunnelPort, 'PUT', '/api/branding/top-left', {
      ...authed,
      origin,
      'content-type': 'image/png',
    }, png);
    assert.equal(noSession.status, 401);
    assert.equal(json(noSession.body).error, 'no_session');
    const login = await call(fx.ports.tunnelPort, 'POST', '/api/login', {
      ...authed,
      origin,
      'content-type': 'application/json',
    }, JSON.stringify({ pin: PIN }));
    assert.equal(login.status, 200, login.body.toString('utf8'));
    const cookie = cookieOf(login.headers);
    const wrongSub = await call(fx.ports.tunnelPort, 'PUT', '/api/branding/top-left', {
      host,
      origin,
      cookie,
      'cf-access-jwt-assertion': other,
      'content-type': 'image/png',
    }, png);
    assert.equal(wrongSub.status, 401);
    assert.equal(json(wrongSub.body).error, 'no_session');
    const saved = await call(fx.ports.tunnelPort, 'PUT', '/api/branding/top-left', {
      ...authed,
      origin,
      cookie,
      'content-type': 'image/png',
    }, png);
    assert.equal(saved.status, 200, saved.body.toString('utf8'));
    const hash = json(saved.body).hash;
    const stillPrivate = await call(fx.ports.tunnelPort, 'GET', '/api/branding/top-left', { host });
    assert.equal(stillPrivate.status, 401);
    const withJwt = await call(fx.ports.tunnelPort, 'GET', `/api/branding/top-left?v=${hash}`, authed);
    assert.equal(withJwt.status, 200);
    assert.equal(withJwt.body.equals(png), true);
    assert.equal(withJwt.headers['x-content-type-options'], 'nosniff');

    writeTunnelFields(configFile(fx.dir), { teamDomain: 'theclockpoker', audienceTag: AUD, displayPublic: true });
    fx.handle.reloadTunnelConfig();
    const opened = await call(fx.ports.tunnelPort, 'GET', `/api/branding/top-left?v=${hash}`, { host });
    assert.equal(opened.status, 200);
    assert.equal(opened.body.equals(png), true);
    assert.equal(opened.headers['content-type'], 'image/png');
    assert.equal(opened.headers['cache-control'], 'public, max-age=31536000, immutable');
    const bypass = await call(fx.ports.tunnelPort, 'GET', '/api/branding/top-left/../top-right', { host });
    assert.notEqual(bypass.status, 200);
    assert.equal(bypass.body.equals(png), false);
    const dotted = await call(fx.ports.tunnelPort, 'GET', '/api/branding/top-left/../top-right', authed);
    assert.notEqual(dotted.status, 200);
    const publicWrite = await call(fx.ports.tunnelPort, 'DELETE', '/api/branding/top-left', { host, origin });
    assert.equal(publicWrite.status, 401);
    assert.equal(json(publicWrite.body).error, 'access_required');
    const removed = await call(fx.ports.tunnelPort, 'DELETE', '/api/branding/top-left', { ...authed, origin, cookie });
    assert.equal(removed.status, 200, removed.body.toString('utf8'));
    const after = await call(fx.ports.tunnelPort, 'GET', '/api/branding/top-left', { host });
    assert.equal(after.status, 404);
    const state = json(await call(fx.ports.tunnelPort, 'GET', '/api/state', { host }).then((res) => res.body)) as {
      branding?: { 'top-left': string | null };
    };
    assert.equal(state.branding?.['top-left'], null);
  } finally {
    await fx.cleanup();
  }
});

function statelessHtml(): string {
  return readFileSync(join(import.meta.dirname, '..', '..', 'public', 'display.html'), 'utf8');
}

function frame(): { frame: DisplayFrame; images(slot: 'top-left' | 'top-right'): LogoImage[] } {
  const hosts = {
    'top-left': logoHost(),
    'top-right': logoHost(),
  };
  return {
    frame: {
      sessionName: { textContent: '' },
      countdown: { textContent: '' },
      logos: { 'top-left': hosts['top-left'].host, 'top-right': hosts['top-right'].host },
    },
    images(slot) {
      return hosts[slot].images;
    },
  };
}

function logoHost(): { host: DisplayFrame['logos']['top-left']; images: LogoImage[] } {
  const images: LogoImage[] = [];
  const host: DisplayFrame['logos']['top-left'] = {
    ownerDocument: {
      createElement() {
        const img: LogoImage = {
          alt: '',
          src: '',
          getAttribute(name) {
            return name === 'src' ? img.src : null;
          },
        };
        return img;
      },
    },
    replaceChildren() {
      images.length = 0;
    },
    append(node) {
      images.push(node);
    },
    querySelector() {
      return images[0] ?? null;
    },
  };
  return { host, images };
}

function pngImage(width: number, height: number, extra = Buffer.alloc(0)): Buffer {
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(width, 0);
  ihdr.writeUInt32BE(height, 4);
  ihdr[8] = 8;
  ihdr[9] = 2;
  const chunk = Buffer.concat([Buffer.from('IHDR'), ihdr]);
  const crc = Buffer.alloc(4);
  crc.writeUInt32BE(crc32(chunk), 0);
  const length = Buffer.alloc(4);
  length.writeUInt32BE(13, 0);
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    length,
    chunk,
    crc,
    extra,
  ]);
}

function jpegImage(width: number, height: number): Buffer {
  const sof = Buffer.alloc(11);
  sof.writeUInt16BE(11, 0);
  sof[2] = 8;
  sof.writeUInt16BE(height, 3);
  sof.writeUInt16BE(width, 5);
  sof[7] = 1;
  sof[8] = 1;
  sof[9] = 0x11;
  return Buffer.concat([Buffer.from([0xff, 0xd8, 0xff, 0xc0]), sof, Buffer.from([0xff, 0xd9])]);
}

function webpLossless(width: number, height: number): Buffer {
  const payload = Buffer.alloc(5);
  payload[0] = 0x2f;
  payload.writeUInt32LE(((width - 1) | ((height - 1) << 14)) >>> 0, 1);
  return wrapWebp('VP8L', payload);
}

function webpExtended(width: number, height: number): Buffer {
  const data = Buffer.alloc(10);
  const w = width - 1;
  const h = height - 1;
  data[4] = w & 0xff;
  data[5] = (w >> 8) & 0xff;
  data[6] = (w >> 16) & 0xff;
  data[7] = h & 0xff;
  data[8] = (h >> 8) & 0xff;
  data[9] = (h >> 16) & 0xff;
  return wrapWebp('VP8X', data);
}

function webpLossy(width: number, height: number): Buffer {
  const frame = Buffer.alloc(10);
  frame[3] = 0x9d;
  frame[4] = 0x01;
  frame[5] = 0x2a;
  frame.writeUInt16LE(width & 0x3fff, 6);
  frame.writeUInt16LE(height & 0x3fff, 8);
  return wrapWebp('VP8 ', frame);
}

function wrapWebp(fourcc: string, payload: Buffer): Buffer {
  const chunk = Buffer.concat([Buffer.from(fourcc), u32(payload.length), payload]);
  return Buffer.concat([Buffer.from('RIFF'), u32(4 + chunk.length), Buffer.from('WEBP'), chunk]);
}

function u32(value: number): Buffer {
  const buf = Buffer.alloc(4);
  buf.writeUInt32LE(value, 0);
  return buf;
}

function crc32(buf: Buffer): number {
  let crc = 0xffffffff;
  for (const byte of buf) {
    crc ^= byte;
    for (let bit = 0; bit < 8; bit += 1) {
      const mask = -(crc & 1);
      crc = (crc >>> 1) ^ (0xedb88320 & mask);
    }
  }
  return (crc ^ 0xffffffff) >>> 0;
}

async function boot(): Promise<{ dir: string; ports: Ports; handle: DesktopHandle; cleanup: () => Promise<void> }> {
  const dir = mkdtempSync(join(tmpdir(), 'theclockpoker-logo-'));
  let handle: DesktopHandle | null = null;
  try {
    handle = createDesktopServers({
      dataDir: dir,
      localPort: 0,
      tunnelPort: 0,
      publicHosts: ['clock.example.com'],
      now: () => WHEN,
      sleep: async () => {},
      log: { info() {}, warn() {}, error() {} },
      tickMs: 60_000,
    });
    handle.setPin(PIN);
    await handle.listen();
    const ports = boundPorts(handle);
    const running = handle;
    return {
      dir,
      ports,
      handle: running,
      async cleanup() {
        await running.close();
        rmSync(dir, { recursive: true, force: true });
      },
    };
  } catch (error) {
    await handle?.close();
    rmSync(dir, { recursive: true, force: true });
    throw error;
  }
}

async function bootTunnel(displayPublic: boolean): Promise<{
  dir: string;
  ports: Ports;
  handle: DesktopHandle;
  key: KeyObject;
  nowMs: number;
  cleanup: () => Promise<void>;
}> {
  const dir = mkdtempSync(join(tmpdir(), 'theclockpoker-logo-tunnel-'));
  let handle: DesktopHandle | null = null;
  let jwks: { url: string; close: () => Promise<void> } | null = null;
  try {
    const { publicKey, privateKey } = generateKeyPairSync('rsa', { modulusLength: 2048 });
    const jwk = { ...publicKey.export({ format: 'jwk' }), kid: 'kid-1', alg: 'RS256', use: 'sig' } as webcrypto.JsonWebKey;
    jwks = await listenJwks(jwk);
    const nowMs = Date.parse('2026-11-27T20:00:00Z');
    const stub = jwks;
    handle = createDesktopServers({
      dataDir: dir,
      localPort: 0,
      tunnelPort: 0,
      publicHosts: ['clock.example.com'],
      now: () => WHEN,
      sleep: async () => {},
      log: { info() {}, warn() {}, error() {} },
      tickMs: 60_000,
      jwksUrlFor: () => stub.url,
      accessNow: () => nowMs,
    });
    handle.setPin(PIN);
    writeTunnelFields(configFile(dir), { teamDomain: 'theclockpoker', audienceTag: AUD, displayPublic });
    handle.reloadTunnelConfig();
    await handle.listen();
    const ports = boundPorts(handle);
    const running = handle;
    return {
      dir,
      ports,
      handle: running,
      key: privateKey,
      nowMs,
      async cleanup() {
        await running.close();
        await stub.close();
        rmSync(dir, { recursive: true, force: true });
      },
    };
  } catch (error) {
    await handle?.close();
    await jwks?.close();
    rmSync(dir, { recursive: true, force: true });
    throw error;
  }
}

function listenJwks(jwk: webcrypto.JsonWebKey): Promise<{ url: string; close: () => Promise<void> }> {
  const server: Server = createServer((_req, res) => {
    res.writeHead(200, { 'content-type': 'application/json' });
    res.end(JSON.stringify({ keys: [jwk] }));
  });
  const close = () => new Promise<void>((done) => server.close(() => done()));
  return new Promise((resolvePromise, reject) => {
    server.on('error', (error) => {
      void close().then(() => reject(error));
    });
    server.listen(0, '127.0.0.1', () => {
      const address = server.address();
      const port = address && typeof address === 'object' ? address.port : 0;
      resolvePromise({
        url: `http://127.0.0.1:${port}/cdn-cgi/access/certs`,
        close,
      });
    });
  });
}

function boundPorts(handle: DesktopHandle): Ports {
  const local = handle.local.server.address();
  const tunnel = handle.tunnel.server.address();
  if (!local || typeof local !== 'object' || !tunnel || typeof tunnel !== 'object' || local.port === 0 || tunnel.port === 0) {
    throw new Error('listeners did not bind an ephemeral port');
  }
  return { localPort: local.port, tunnelPort: tunnel.port, lanPort: 0 };
}

function sign(privateKey: KeyObject, kid: string, payload: Record<string, unknown>): string {
  const header = Buffer.from(JSON.stringify({ alg: 'RS256', kid, typ: 'JWT' })).toString('base64url');
  const body = Buffer.from(JSON.stringify(payload)).toString('base64url');
  const data = `${header}.${body}`;
  const signature = createSign('RSA-SHA256').update(data).sign(privateKey).toString('base64url');
  return `${data}.${signature}`;
}

async function login(port: number, host: string, origin: string): Promise<string> {
  const res = await call(port, 'POST', '/api/login', {
    host,
    origin,
    'content-type': 'application/json',
  }, JSON.stringify({ pin: PIN }));
  assert.equal(res.status, 200, res.body.toString('utf8'));
  return cookieOf(res.headers);
}

function cookieOf(headers: Record<string, string | string[] | undefined>): string {
  const raw = headers['set-cookie'];
  const value = Array.isArray(raw) ? raw[0] : raw;
  return String(value ?? '').split(';')[0] ?? '';
}

type Reply = { status: number; body: Buffer; headers: Record<string, string | string[] | undefined> };
type Ports = { localPort: number; tunnelPort: number; lanPort: number };

function call(
  port: number,
  method: string,
  path: string,
  headers: Record<string, string>,
  payload?: Buffer | string,
  chunked = false,
): Promise<Reply> {
  const body = payload === undefined ? undefined : Buffer.isBuffer(payload) ? payload : Buffer.from(payload);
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
          ...(body && !chunked && headers['content-length'] === undefined ? { 'content-length': String(body.length) } : {}),
        },
      },
      (res) => {
        const chunks: Buffer[] = [];
        res.on('data', (chunk: Buffer) => chunks.push(chunk));
        res.on('end', () => resolvePromise({
          status: res.statusCode ?? 0,
          body: Buffer.concat(chunks),
          headers: res.headers as Reply['headers'],
        }));
      },
    );
    req.on('error', reject);
    req.setTimeout(4000, () => {
      req.destroy();
      reject(new Error(`${method} ${path} timed out`));
    });
    if (body) req.end(body);
    else req.end();
  });
}

function watchSse(port: number, path: string, headers: Record<string, string>): { nextData: () => Promise<string>; close: () => void } {
  let buf = '';
  let closed = false;
  let req: ReturnType<typeof httpRequest> | null = null;
  const queue: string[] = [];
  let pending: ((value: string) => void) | null = null;
  let failed: ((error: Error) => void) | null = null;
  const deliver = (payload: string) => {
    if (pending) {
      const resolve = pending;
      pending = null;
      failed = null;
      resolve(payload);
      return;
    }
    queue.push(payload);
  };
  const fail = (error: Error) => {
    if (closed) return;
    failed?.(error);
    failed = null;
    pending = null;
  };
  req = httpRequest(
    { hostname: '127.0.0.1', port, method: 'GET', path, headers: { connection: 'keep-alive', ...headers } },
    (res) => {
      if ((res.statusCode ?? 0) !== 200) {
        fail(new Error(`sse ${res.statusCode}`));
        return;
      }
      res.on('data', (chunk: Buffer) => {
        buf += chunk.toString('utf8');
        while (buf.includes('\n\n')) {
          const split = buf.indexOf('\n\n');
          const raw = buf.slice(0, split);
          buf = buf.slice(split + 2);
          if (raw.startsWith('data: ')) deliver(raw.slice('data: '.length));
        }
      });
      res.on('error', () => undefined);
    },
  );
  req.on('error', (error) => fail(error));
  req.end();
  return {
    nextData() {
      const queued = queue.shift();
      if (queued !== undefined) return Promise.resolve(queued);
      return new Promise((resolve, reject) => {
        const timer = setTimeout(() => {
          pending = null;
          failed = null;
          reject(new Error('timed out waiting for the next SSE event'));
        }, 1000);
        pending = (value) => {
          clearTimeout(timer);
          resolve(value);
        };
        failed = (error) => {
          clearTimeout(timer);
          reject(error);
        };
      });
    },
    close() {
      closed = true;
      req?.destroy();
    },
  };
}

function json(body: Buffer): { error?: string; hash?: string; ok?: boolean } {
  return JSON.parse(body.toString('utf8')) as { error?: string; hash?: string; ok?: boolean };
}

function blockDns(): () => void {
  const lookup = dns.lookup;
  const promisesLookup = dns.promises.lookup;
  const blocked = Object.assign(new Error('dns blocked'), { code: 'EAI_AGAIN' });
  const allow = (hostname: string) => hostname === 'localhost' || netIsIP(hostname) !== 0;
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
    if (!allow(String(hostname))) throw blocked;
    return promisesLookup(hostname, options as never);
  }) as typeof dns.promises.lookup;
  return () => {
    dns.lookup = lookup;
    dns.promises.lookup = promisesLookup;
  };
}

