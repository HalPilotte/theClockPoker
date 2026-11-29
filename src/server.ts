import { randomBytes } from 'node:crypto';
import { existsSync, readFileSync } from 'node:fs';
import type { IncomingMessage, ServerResponse } from 'node:http';
import { createInterface } from 'node:readline';
import { networkInterfaces } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import Fastify, { type FastifyError, type FastifyInstance, type FastifyReply, type FastifyRequest } from 'fastify';
import type Database from 'better-sqlite3';
import { allowlistForPort, mergeAllowlist, type Allowlist } from './allowlist.js';
import { bindHost, lanEnabled, resolvePort } from './bind.js';
import { CheckRing, type DisplayCheck } from './checks.js';
import { Clock, displayFeed } from './clock.js';
import { assertSchemaNotNewer, migrate, openDatabase, seed } from './db.js';
import { openDesktopDatabase } from './desktop/database.js';
import { AccessVerifier, fetchJwksDocument, type AccessClaims } from './desktop/access-jwt.js';
import { desktopHostAllowed, desktopOrigins, PUBLIC_HOSTS, readHostHeader } from './desktop/host.js';
import { sseHeartbeatMs } from './desktop/sse.js';
import { audienceOk, readTunnelFields, teamDomainOk, type TunnelPublicSettings } from './desktop/tunnel-config.js';
import {
  desktopNoStore,
  documentHeaders,
  presentedJwt,
  rateLimitKey,
  rawPathMatchesRoute,
  sessionCookie,
  tunnelDisplayExempt,
} from './desktop/tunnel-policy.js';
import {
  BRANDING_LIMIT,
  brandingHashes,
  clearSlot,
  parseSlot,
  readSlot,
  writeSlot,
} from './branding.js';
import { applyRestrictiveAcl } from './desktop/acl.js';
import { HttpError } from './http-error.js';
import { PinLockout } from './lockout.js';
import { configFile, databaseFile, resolveDataDir } from './paths.js';
import { warnRetiredEnv } from './packaging/retired.js';
import type { AtomicHooks } from './atomic.js';
import { cliPinShapeOk, readPin, saveDesktopPin, savePin, verifyPin, type PinRecord } from './pin.js';

export type Log = {
  info: (message: string) => void;
  warn: (message: string) => void;
  error: (message: string) => void;
};

export type CreateOptions = {
  dataDir: string;
  lan: boolean;
  port: number;
  now?: () => Date;
  sleep?: (ms: number) => Promise<void>;
  log?: Log;
  player?: { play: (kind: 'period' | 'test') => void };
};

const FILES: Record<string, { file: string; type: string; frame?: boolean }> = {
  '/': { file: 'index.html', type: 'text/html; charset=utf-8' },
  '/control': { file: 'control.html', type: 'text/html; charset=utf-8', frame: true },
  '/control/history': { file: 'control-history.html', type: 'text/html; charset=utf-8', frame: true },
  '/manifest.webmanifest': { file: 'manifest.webmanifest', type: 'application/manifest+json' },
  '/icon-192.png': { file: 'icon-192.png', type: 'image/png' },
  '/icon-512.png': { file: 'icon-512.png', type: 'image/png' },
  '/apple-touch-icon.png': { file: 'apple-touch-icon.png', type: 'image/png' },
  '/setup': { file: 'setup.html', type: 'text/html; charset=utf-8', frame: true },
  '/display': { file: 'display.html', type: 'text/html; charset=utf-8' },
  '/theme.css': { file: 'theme.css', type: 'text/css; charset=utf-8' },
  '/app.css': { file: 'app.css', type: 'text/css; charset=utf-8' },
  '/live.js': { file: 'live.js', type: 'text/javascript; charset=utf-8' },
  '/control.js': { file: 'control.js', type: 'text/javascript; charset=utf-8' },
  '/hand-entry.js': { file: 'hand-entry.js', type: 'text/javascript; charset=utf-8' },
  '/control-history.js': { file: 'control-history.js', type: 'text/javascript; charset=utf-8' },
  '/pin-prompt.js': { file: 'pin-prompt.js', type: 'text/javascript; charset=utf-8' },
  '/setup.js': { file: 'setup.js', type: 'text/javascript; charset=utf-8' },
  '/display.js': { file: 'display.js', type: 'text/javascript; charset=utf-8' },
  '/display-view.js': { file: 'display-view.js', type: 'text/javascript; charset=utf-8' },
  '/fonts/poppins-latin-300-normal.woff2': { file: 'fonts/poppins-latin-300-normal.woff2', type: 'font/woff2' },
  '/fonts/poppins-latin-300-normal.woff': { file: 'fonts/poppins-latin-300-normal.woff', type: 'font/woff' },
  '/fonts/poppins-latin-500-normal.woff2': { file: 'fonts/poppins-latin-500-normal.woff2', type: 'font/woff2' },
  '/fonts/poppins-latin-500-normal.woff': { file: 'fonts/poppins-latin-500-normal.woff', type: 'font/woff' },
  '/fonts/poppins-latin-700-normal.woff2': { file: 'fonts/poppins-latin-700-normal.woff2', type: 'font/woff2' },
  '/fonts/poppins-latin-700-normal.woff': { file: 'fonts/poppins-latin-700-normal.woff', type: 'font/woff' },
  '/fonts/OFL.txt': { file: 'fonts/OFL.txt', type: 'text/plain; charset=utf-8' },
};

const API_ROUTES = [
  { method: 'GET', url: '/api/state' },
  { method: 'GET', url: '/api/events' },
  { method: 'GET', url: '/api/auth/status' },
  { method: 'GET', url: '/api/sessions' },
  { method: 'GET', url: '/api/schedules' },
  { method: 'GET', url: '/api/history' },
  { method: 'GET', url: '/events' },
  { method: 'POST', url: '/api/login' },
  { method: 'POST', url: '/api/sessions' },
  { method: 'POST', url: '/api/sessions/update' },
  { method: 'POST', url: '/api/sessions/delete' },
  { method: 'POST', url: '/api/hand/set' },
  { method: 'POST', url: '/api/hand/clear' },
  { method: 'POST', url: '/api/hand/undo' },
  { method: 'POST', url: '/api/settings/sound' },
  { method: 'POST', url: '/api/sound/test' },
  { method: 'POST', url: '/display/check' },
] as const;

const BRANDING_ROUTES = (['top-left', 'top-right'] as const).flatMap((slot) =>
  (['GET', 'PUT', 'DELETE'] as const).map((method) => ({ method, url: `/api/branding/${slot}` })),
);

export const APP_ROUTES: ReadonlyArray<{ method: 'GET' | 'POST' | 'PUT' | 'DELETE'; url: string }> = [
  ...Object.keys(FILES).map((url) => ({ method: 'GET' as const, url })),
  ...API_ROUTES,
  ...BRANDING_ROUTES,
];

const CHECK_SCHEMA = {
  type: 'object',
  additionalProperties: false,
  required: ['status'],
  properties: {
    status: { type: 'string', enum: ['ok', 'error'] },
    detail: { type: 'string', maxLength: 200 },
  },
} as const;

export type App = {
  fastify: FastifyInstance;
  db: Database.Database;
  lan: boolean;
  clock: Clock;
  tick: () => void;
  setPin: (pin: string) => void;
  resetLockout: () => void;
  diagnostics: () => DisplayCheck[];
  listen: (port?: number) => Promise<void>;
  close: () => Promise<void>;
};


declare module 'fastify' {
  interface FastifyInstance {
    endSseStreams(): Promise<void>;
  }
  interface FastifyRequest {
    listenerClass: 'cli' | 'local' | 'tunnel';
    accessClaims: AccessClaims | null;
    sessionOk: boolean;
  }
}

type SessionMeta = { sub: string; email?: string };

type ListenerAuth = {
  tokens: Set<string>;
  meta: Map<string, SessionMeta>;
  inFlight: Set<string>;
  lockout: PinLockout;
};

const CLOSE_BUDGET_MS = 750;

type PinBox = { record: PinRecord | null };

type Surface = {
  dataDir: string;
  db: Database.Database;
  lan: boolean;
  clock: Clock;
  log: Log;
  pinPath: string;
  pinBox: PinBox;
  tokens: Set<string>;
  lockout: PinLockout;
  checks: CheckRing;
  publishers: Set<() => void>;
};

type ServerMode =
  | { kind: 'cli'; heartbeatMs: number }
  | {
      kind: 'desktop';
      listener: 'local' | 'tunnel';
      ports: { localPort: number; tunnelPort: number };
      publicHosts: readonly string[];
      heartbeatMs: number;
      access: AccessVerifier | null;
      getTunnel: () => TunnelPublicSettings;
    };

function attachSurface(db: Database.Database, opts: CreateOptions): Surface {
  const log = opts.log ?? consoleLog;
  const pinPath = configFile(opts.dataDir);
  const pinBox: PinBox = { record: readPin(pinPath) };
  if (pinBox.record === null && existsSync(pinPath)) log.warn('PIN config is unreadable');
  const tokens = new Set<string>();
  const lockout = new PinLockout(opts.sleep ?? delay, (message) => log.error(message));
  const clock = new Clock(db, opts.now ?? (() => new Date()), opts.player);
  const checks = new CheckRing();
  return {
    dataDir: opts.dataDir,
    db,
    lan: opts.lan,
    clock,
    log,
    pinPath,
    pinBox,
    tokens,
    lockout,
    checks,
    publishers: new Set(),
  };
}

function createHttpServer(
  surface: Surface,
  allow: Allowlist,
  mode: ServerMode,
  auth?: ListenerAuth,
): FastifyInstance {
  const { lan, clock, log, pinBox, checks } = surface;
  const clientState = () => ({ ...displayFeed(clock.state()), branding: brandingHashes(surface.dataDir) });
  const publish = () => {
    for (const notify of surface.publishers) notify();
  };
  const brandingHooks: AtomicHooks = {
    onTemp(tmp) {
      applyRestrictiveAcl(tmp);
    },
  };
  const tokens = auth?.tokens ?? surface.tokens;
  const lockout = auth?.lockout ?? surface.lockout;
  const sseClients = new Set<{ req: IncomingMessage; res: ServerResponse }>();
  const fastify = Fastify({
    logger: false,
    trustProxy: false,
    forceCloseConnections: true,
    requestTimeout: 0,
    bodyLimit: 16 * 1024,
    ajv: { customOptions: { removeAdditional: false, coerceTypes: false, allErrors: false } },
  });
  fastify.decorate('endSseStreams', async () => {
    const open = [...sseClients];
    sseClients.clear();
    await Promise.all(open.map((client) => finishSse(client)));
    await new Promise<void>((resolve) => setImmediate(resolve));
  });
  fastify.decorateRequest('listenerClass', 'cli');
  fastify.decorateRequest('accessClaims', null);
  fastify.decorateRequest('sessionOk', false);

  fastify.setErrorHandler((error: FastifyError, _req, reply) => {
    if (error instanceof HttpError) {
      return reply.code(error.status).send({ error: error.message });
    }
    const status = error.statusCode ?? 500;
    if (status === 413) return reply.code(413).send({ error: 'Body too large' });
    if (error.validation) return reply.code(400).send({ error: 'Invalid request' });
    const code = status >= 400 && status < 600 ? status : 500;
    return reply.code(code).send({ error: code === 500 ? 'Server error' : 'Request failed' });
  });

  if (mode.kind === 'desktop') {
    const listener = mode.listener;
    fastify.addHook('onSend', async (req, reply, payload) => {
      const brandingImage = req.method === 'GET' && req.routeOptions.url === '/api/branding/:slot' && reply.statusCode === 200;
      if (brandingImage) return payload;
      for (const [name, value] of Object.entries(documentHeaders(listener))) {
        reply.header(name, value);
      }
      const path = req.url.split('?')[0] ?? '';
      if (desktopNoStore(path, req.sessionOk)) reply.header('Cache-Control', 'no-store');
      return payload;
    });
  }

  const acceptSession = (req: FastifyRequest): boolean => {
    const name = mode.kind === 'desktop' ? 'sid' : 'clock_session';
    const token = readCookie(req.headers.cookie, name);
    if (!token || !tokens.has(token)) return false;
    if (mode.kind === 'desktop' && mode.listener === 'tunnel') {
      const access = req.accessClaims;
      const meta = auth?.meta.get(token);
      if (!access || access.sub.trim().length === 0) return false;
      if (!meta || meta.sub.trim().length === 0 || meta.sub !== access.sub) return false;
    }
    return true;
  };

  fastify.addHook('onRequest', async (req, reply) => {
    req.listenerClass = mode.kind === 'cli' ? 'cli' : mode.listener;
    req.accessClaims = null;
    req.sessionOk = false;
    if (mode.kind === 'desktop') {
      const host = readHostHeader(req.headers.host, req.raw.rawHeaders);
      const allowed = desktopHostAllowed(
        host,
        mode.listener,
        mode.ports,
        mode.publicHosts,
      );
      if (!allowed) return reply.code(421).send({ error: 'bad_host' });
      if (req.method === 'OPTIONS') return reply.code(404).send({ error: 'Not found' });
      if (mode.listener === 'tunnel') {
        const route = req.routeOptions.url;
        const blocked =
          req.method === 'POST' &&
          (route === '/display/check' || (req.url.split('?')[0] ?? '') === '/display/check');
        if (blocked) return reply.code(403).send({ error: 'tunnel_blocked' });
        const settings = mode.getTunnel();
        const slot = slotParam(req);
        const exempt =
          tunnelDisplayExempt(req.method, route, settings.displayPublic, slot) &&
          route !== undefined &&
          rawPathMatchesRoute(req.url, route, slot);
        const gate = await tunnelAccess(req, mode.access, settings, exempt);
        if (!gate.ok) return reply.code(401).send({ error: gate.error });
        if (gate.claims) req.accessClaims = gate.claims;
      }
    } else {
      const host = String(req.headers.host ?? '').toLowerCase();
      if (!allow.hosts.has(host)) return reply.code(421).send({ error: 'Misdirected host' });
    }
    req.sessionOk = acceptSession(req);
    if (req.method === 'GET' || req.method === 'HEAD') return;
    const origin = req.headers.origin;
    const path = req.url.split('?')[0];
    if (req.method === 'POST' && path === '/display/check' && origin === undefined) return;
    if (mode.kind === 'desktop') {
      if (typeof origin !== 'string' || !allow.origins.has(origin)) {
        return reply.code(403).send({ error: 'bad_origin' });
      }
      return;
    }
    if (typeof origin !== 'string' || !allow.origins.has(origin.toLowerCase())) {
      return reply.code(403).send({ error: 'Origin rejected' });
    }
  });

  const pinSet = () => pinBox.record !== null;
  const desktop = mode.kind === 'desktop';

  const sendHard = (reply: FastifyReply) => {
    if (desktop) return reply.code(503).send({ error: 'writes_locked' });
    return reply.code(423).send({ error: 'Locked until console reset' });
  };
  const sendWindow = (reply: FastifyReply) => {
    if (desktop) return reply.code(423).send({ error: 'locked' });
    return reply.code(429).send({ error: 'Too many attempts. Try again later.' });
  };

  const requireStaff = (req: FastifyRequest, reply: FastifyReply): boolean => {
    if (lockout.isHard()) {
      sendHard(reply);
      return false;
    }
    if (!pinSet()) {
      reply.code(503).send({ error: 'PIN not set' });
      return false;
    }
    if (desktop && !req.sessionOk) {
      reply.code(401).send({ error: 'no_session' });
      return false;
    }
    if (!desktop && lan && !req.sessionOk) {
      reply.code(401).send({ error: 'PIN required' });
      return false;
    }
    if (req.sessionOk) reply.header('Cache-Control', 'no-store');
    return true;
  };

  const requireRead = (req: FastifyRequest, reply: FastifyReply): boolean => {
    if (!lan) return true;
    if (!pinSet()) {
      reply.code(503).send({ error: 'PIN not set' });
      return false;
    }
    if (!req.sessionOk) {
      reply.code(401).send({ error: 'PIN required' });
      return false;
    }
    reply.header('Cache-Control', 'no-store');
    return true;
  };

  const publicDir = fileURLToPath(new URL('../public/', import.meta.url));
  const tunnelPinPages = new Set(['/control', '/control/history', '/setup']);
  for (const [url, spec] of Object.entries(FILES)) {
    fastify.get(url, async (req, reply) => {
      if (mode.kind === 'desktop' && mode.listener === 'tunnel' && tunnelPinPages.has(url) && !req.sessionOk) {
        reply.header('Cache-Control', 'no-store');
        return reply.type('text/html; charset=utf-8').send(readFileSync(join(publicDir, 'pin-prompt.html')));
      }
      if (mode.kind === 'cli' && spec.frame) {
        reply.header('X-Frame-Options', 'DENY');
        const csp = url === '/control' || url === '/control/history'
          ? "frame-ancestors 'none'; manifest-src 'self'; img-src 'self'"
          : "frame-ancestors 'none'";
        reply.header('Content-Security-Policy', csp);
        reply.header('Cache-Control', req.sessionOk ? 'no-store' : 'no-cache');
      } else if (mode.kind === 'cli' && !spec.type.startsWith('image/') && !spec.type.startsWith('font/')) {
        reply.header('Cache-Control', 'no-cache');
      }
      return reply.type(spec.type).send(readFileSync(join(publicDir, spec.file)));
    });
  }

  fastify.get('/api/state', async (_req, reply) => {
    reply.header('Cache-Control', 'no-store');
    return clientState();
  });

  fastify.get('/api/auth/status', async (req, reply) => {
    reply.header('Cache-Control', 'no-store');
    return {
      lan: lan,
      pinSet: pinSet(),
      authed: req.sessionOk,
      sessionRequired: desktop ? pinSet() : lan,
    };
  });

  const requireTunnelPin = (req: FastifyRequest, reply: FastifyReply): boolean => {
    if (mode.kind === 'desktop' && mode.listener === 'tunnel' && !req.sessionOk) {
      reply.code(401).send({ error: 'no_session' });
      return false;
    }
    return true;
  };

  const sendSchedule = (req: FastifyRequest, reply: FastifyReply) => {
    if (!requireTunnelPin(req, reply)) return;
    if (!requireRead(req, reply)) return;
    return { sessions: clock.listSessions() };
  };

  fastify.get('/api/sessions', sendSchedule);
  fastify.get('/api/schedules', sendSchedule);

  fastify.get('/api/history', async (req, reply) => {
    if (!requireTunnelPin(req, reply)) return;
    if (!requireRead(req, reply)) return;
    return clock.historyToday();
  });

  const serveEvents = (req: FastifyRequest, reply: FastifyReply) => {
    reply.hijack();
    const raw = reply.raw;
    const sse = { req: req.raw, res: raw };
    sseClients.add(sse);
    const headers: Record<string, string> = {
      'Content-Type': 'text/event-stream; charset=utf-8',
      'Cache-Control': req.sessionOk ? 'no-store' : 'no-cache, no-transform',
      Connection: 'keep-alive',
      'X-Accel-Buffering': 'no',
    };
    if (mode.kind === 'desktop') Object.assign(headers, documentHeaders(mode.listener));
    raw.writeHead(200, headers);
    const send = () => {
      if (raw.destroyed || raw.writableEnded) return;
      raw.write(`data: ${JSON.stringify(clientState())}\n\n`);
    };
    send();
    surface.publishers.add(send);
    const stop = clock.onChange(send);
    const beat = setInterval(() => {
      if (!raw.destroyed && !raw.writableEnded) raw.write(': ping\n\n');
    }, mode.heartbeatMs);
    let ended = false;
    const done = () => {
      if (ended) return;
      ended = true;
      clearInterval(beat);
      stop();
      surface.publishers.delete(send);
      sseClients.delete(sse);
    };
    raw.on('error', done);
    raw.on('close', done);
    req.raw.on('close', done);
  };
  fastify.get('/events', serveEvents);
  fastify.get('/api/events', serveEvents);

  fastify.post('/api/login', async (req, reply) => {
    reply.header('Cache-Control', 'no-store');
    const body = record(req.body);
    const pin = body && typeof body.pin === 'string' && Object.keys(body).every((key) => key === 'pin') ? body.pin : null;
    if (pin === null) return reply.code(400).send({ error: 'Invalid request' });
    if (lockout.isHard()) return sendHard(reply);
    if (!pinSet()) return reply.code(503).send({ error: 'PIN not set' });
    if (desktop && mode.kind === 'desktop' && mode.listener === 'tunnel') {
      if (!req.accessClaims || req.accessClaims.sub.trim().length === 0) {
        return reply.code(401).send({ error: 'access_invalid' });
      }
    }
    const ip = desktop && mode.kind === 'desktop' ? rateLimitKey(mode.listener, req, req.accessClaims) : clientIp(req);
    const now = Date.now();
    if (desktop && auth?.inFlight.has(ip)) return reply.code(429).send({ error: 'login_in_progress' });
    if (desktop) auth?.inFlight.add(ip);
    try {
      await lockout.wait(ip);
      if (lockout.isHard()) return sendHard(reply);
      if (lockout.isWindowLocked(now)) {
        lockout.fail(ip, now);
        log.warn(`pin failed ip=${ip}`);
        if (lockout.isHard()) return sendHard(reply);
        return sendWindow(reply);
      }
      const ok = pinBox.record ? verifyPin(pin, pinBox.record) : false;
      if (!ok) {
        lockout.fail(ip, now);
        log.warn(`pin failed ip=${ip}`);
        if (lockout.isHard()) return sendHard(reply);
        if (lockout.isWindowLocked(now)) return sendWindow(reply);
        return reply.code(401).send({ error: 'Wrong PIN' });
      }
      lockout.success(ip);
      const token = desktop ? randomBytes(32).toString('base64url') : randomBytes(32).toString('hex');
      if (desktop && mode.kind === 'desktop' && mode.listener === 'tunnel' && req.accessClaims) {
        const access = req.accessClaims;
        auth?.meta.set(token, access.email ? { sub: access.sub, email: access.email } : { sub: access.sub });
      }
      tokens.add(token);
      if (desktop && mode.kind === 'desktop') reply.header('Set-Cookie', sessionCookie(mode.listener, token));
      else reply.header('Set-Cookie', `clock_session=${token}; HttpOnly; SameSite=Strict; Path=/; Max-Age=43200`);
      return reply.send({ ok: true });
    } finally {
      if (desktop) auth?.inFlight.delete(ip);
    }
  });

  fastify.post('/api/sessions', async (req, reply) => {
    if (!requireStaff(req, reply)) return;
    const input = sessionInput(req.body);
    if (!input) return reply.code(400).send({ error: 'Invalid request' });
    return sendClock(reply, () => ({ session: clock.createSession(input) }));
  });

  fastify.post('/api/sessions/update', async (req, reply) => {
    if (!requireStaff(req, reply)) return;
    const body = record(req.body);
    const input = body ? sessionInput(body, ['id']) : null;
    const id = body && typeof body.id === 'string' ? body.id : '';
    if (!input || !id) return reply.code(400).send({ error: 'Invalid request' });
    return sendClock(reply, () => ({ session: clock.updateSession(id, input) }));
  });

  fastify.post('/api/sessions/delete', async (req, reply) => {
    if (!requireStaff(req, reply)) return;
    const body = record(req.body);
    if (!body || typeof body.id !== 'string' || Object.keys(body).some((key) => key !== 'id')) {
      return reply.code(400).send({ error: 'Invalid request' });
    }
    return sendClock(reply, () => {
      clock.deleteSession(body.id as string);
      return { ok: true };
    });
  });

  fastify.post('/api/hand/set', async (req, reply) => {
    if (!requireStaff(req, reply)) return;
    const body = record(req.body);
    if (!body || !onlyKeys(body, ['cards', 'flush', 'table'])) {
      return reply.code(400).send({ error: 'Invalid request' });
    }
    if (!Array.isArray(body.cards) || body.cards.some((card) => typeof card !== 'string') || typeof body.flush !== 'boolean' || typeof body.table !== 'string') {
      return reply.code(400).send({ error: 'Invalid request' });
    }
    return sendClock(reply, () => {
      clock.setHand(body.cards as string[], body.flush as boolean, body.table as string);
      return { ok: true };
    });
  });

  fastify.post('/api/hand/clear', async (req, reply) => {
    if (!requireStaff(req, reply)) return;
    if (!emptyObject(req.body)) return reply.code(400).send({ error: 'Invalid request' });
    return sendClock(reply, () => {
      clock.clearHand();
      return { ok: true };
    });
  });

  fastify.post('/api/hand/undo', async (req, reply) => {
    if (!requireStaff(req, reply)) return;
    if (!emptyObject(req.body)) return reply.code(400).send({ error: 'Invalid request' });
    return sendClock(reply, () => {
      clock.undo();
      return { ok: true };
    });
  });

  fastify.post('/api/settings/sound', async (req, reply) => {
    if (!requireStaff(req, reply)) return;
    const body = record(req.body);
    if (!body || typeof body.enabled !== 'boolean' || !onlyKeys(body, ['enabled'])) {
      return reply.code(400).send({ error: 'Invalid request' });
    }
    return sendClock(reply, () => {
      clock.setSound(body.enabled as boolean);
      return { ok: true, enabled: body.enabled };
    });
  });

  fastify.post('/api/sound/test', async (req, reply) => {
    if (!requireStaff(req, reply)) return;
    if (!emptyObject(req.body)) return reply.code(400).send({ error: 'Invalid request' });
    return { ...clock.testSound() };
  });

  const brandingPath = (url: string) => url.split('?')[0] ?? '';

  fastify.get('/api/branding/:slot', async (req, reply) => {
    const slot = parseSlot(slotParam(req));
    const path = brandingPath(req.url);
    if (!slot || path !== `/api/branding/${slot}`) return reply.code(400).send({ error: 'Invalid request' });
    const stored = readSlot(surface.dataDir, slot);
    if (!stored) return reply.code(404).send({ error: 'Not found' });
    const query = req.query as { v?: unknown };
    const version = typeof query.v === 'string' ? query.v : '';
    const cache = version === stored.hash
      ? 'public, max-age=31536000, immutable'
      : req.sessionOk
        ? 'no-store'
        : 'no-cache';
    return reply
      .header('X-Content-Type-Options', 'nosniff')
      .header('Content-Security-Policy', "default-src 'none'; sandbox")
      .header('Content-Disposition', 'inline')
      .header('Cache-Control', cache)
      .type(stored.contentType)
      .send(stored.bytes);
  });

  fastify.register((scope, _opts, done) => {
    scope.removeAllContentTypeParsers();
    scope.addContentTypeParser('*', { parseAs: 'buffer', bodyLimit: BRANDING_LIMIT }, (_request, body, doneParse) => {
      doneParse(null, body);
    });
    scope.put('/api/branding/:slot', { bodyLimit: BRANDING_LIMIT }, async (req, reply) => {
      if (!requireStaff(req, reply)) return;
      const slot = parseSlot(slotParam(req));
      const path = brandingPath(req.url);
      if (!slot || path !== `/api/branding/${slot}`) return reply.code(400).send({ error: 'Invalid request' });
      if (!Buffer.isBuffer(req.body)) return reply.code(415).send({ error: 'Unsupported media type' });
      try {
        const saved = writeSlot(surface.dataDir, slot, req.body, brandingHooks);
        publish();
        return { ok: true, slot, hash: saved.hash };
      } catch (error) {
        if (error instanceof HttpError) return reply.code(error.status).send({ error: error.message });
        throw error;
      }
    });
    done();
  });

  fastify.delete('/api/branding/:slot', async (req, reply) => {
    if (!requireStaff(req, reply)) return;
    const slot = parseSlot(slotParam(req));
    const path = brandingPath(req.url);
    if (!slot || path !== `/api/branding/${slot}`) return reply.code(400).send({ error: 'Invalid request' });
    clearSlot(surface.dataDir, slot);
    publish();
    return { ok: true, slot, hash: null };
  });

  fastify.post('/display/check', { bodyLimit: 4096, schema: { body: CHECK_SCHEMA } }, async (req) => {
    const body = req.body as { status: 'ok' | 'error'; detail?: string };
    checks.push({ at: new Date().toISOString(), status: body.status, detail: body.detail });
    return { accepted: true };
  });

  return fastify;
}

export function createApp(opts: CreateOptions): App {
  const file = databaseFile(opts.dataDir);
  assertSchemaNotNewer(file, opts.dataDir);
  const db = openDatabase(file);
  migrate(db);
  seed(db);
  const surface = attachSurface(db, opts);
  const allow: Allowlist = { hosts: new Set(), origins: new Set() };
  const addPort = (port: number) => mergeAllowlist(allow, allowlistForPort(port));
  addPort(opts.port);
  const fastify = createHttpServer(surface, allow, { kind: 'cli', heartbeatMs: sseHeartbeatMs() });
  surface.clock.tick();
  return {
    fastify,
    db: surface.db,
    lan: surface.lan,
    clock: surface.clock,
    tick: () => surface.clock.tick(),
    setPin(pin: string) {
      savePin(surface.pinPath, pin);
      surface.pinBox.record = readPin(surface.pinPath);
      surface.tokens.clear();
    },
    resetLockout: () => surface.lockout.reset(),
    diagnostics: () => surface.checks.list(),
    async listen(port = opts.port) {
      await fastify.listen({ host: bindHost(opts.lan), port });
      const address = fastify.server.address();
      if (address && typeof address === 'object') addPort(address.port);
    },
    async close() {
      fastify.endSseStreams();
      await closeListener(fastify);
      if (surface.db.open) surface.db.close();
    },
  };
}

export type DesktopHandle = {
  dataDir: string;
  localPort: number;
  tunnelPort: number;
  db: Database.Database;
  local: FastifyInstance;
  tunnel: FastifyInstance;
  sessions: { local: Set<string>; tunnel: Set<string> };
  lockouts: { local: PinLockout; tunnel: PinLockout };
  setPin(pin: string, hooks?: AtomicHooks): void;
  clearHardStops(): void;
  getTunnelConfig(): TunnelPublicSettings;
  reloadTunnelConfig(): void;
  listen(): Promise<void>;
  close(): Promise<void>;
};

export function createDesktopServers(opts: {
  dataDir: string;
  localPort: number;
  tunnelPort: number;
  publicHosts?: readonly string[];
  now?: () => Date;
  sleep?: (ms: number) => Promise<void>;
  log?: Log;
  player?: { play: (kind: 'period' | 'test') => void };
  /** Test seam. Production builds `https://<team>.cloudflareaccess.com/cdn-cgi/access/certs`. */
  jwksUrlFor?: (teamDomain: string) => string;
  accessNow?: () => number;
  heartbeatMs?: number;
  /** Test seam. Production ticks every 250ms. */
  tickMs?: number;
  /** Test seam. Production uses the host platform for the directory listing. */
  platform?: NodeJS.Platform;
}): DesktopHandle {
  const heartbeatMs = sseHeartbeatMs(opts.heartbeatMs);
  const publicHosts = opts.publicHosts ?? PUBLIC_HOSTS;
  const log = opts.log ?? consoleLog;
  const db = openDesktopDatabase(opts.dataDir, opts.platform);
  const surface = attachSurface(db, {
    dataDir: opts.dataDir,
    lan: false,
    port: opts.localPort,
    now: opts.now,
    sleep: opts.sleep,
    log,
    player: opts.player,
  });
  const tunnelBox = { current: readTunnelFields(surface.pinPath) };
  const access = new AccessVerifier({
    now: opts.accessNow ?? (() => Date.now()),
    fetchJwks: fetchJwksDocument,
    urlFor: opts.jwksUrlFor,
  });
  const boundPorts = { localPort: opts.localPort, tunnelPort: opts.tunnelPort };
  const shared = {
    kind: 'desktop' as const,
    ports: boundPorts,
    publicHosts,
    heartbeatMs,
    getTunnel: () => tunnelBox.current,
  };
  const localAuth = listenerAuth(opts.sleep, log);
  const tunnelAuth = listenerAuth(opts.sleep, log);
  const localAllow: Allowlist = { hosts: new Set(), origins: desktopOrigins('local', opts.localPort) };
  const tunnelAllow: Allowlist = { hosts: new Set(), origins: desktopOrigins('tunnel', opts.localPort, publicHosts) };
  const local = createHttpServer(surface, localAllow, { ...shared, listener: 'local', access: null }, localAuth);
  const tunnel = createHttpServer(surface, tunnelAllow, { ...shared, listener: 'tunnel', access }, tunnelAuth);
  surface.clock.tick();
  let closed = false;
  let timer: ReturnType<typeof setInterval> | null = null;
  const assertLoopback = (server: FastifyInstance, port: number, name: string) => {
    const address = server.server.address();
    const bound = address && typeof address === 'object' ? address.port : 0;
    if (!address || typeof address !== 'object' || address.address !== '127.0.0.1' || bound === 0) {
      throw new Error(`${name} listener failed to bind 127.0.0.1`);
    }
    if (port !== 0 && bound !== port) {
      throw new Error(`${name} listener failed to bind 127.0.0.1:${port}`);
    }
  };
  return {
    dataDir: opts.dataDir,
    localPort: opts.localPort,
    tunnelPort: opts.tunnelPort,
    db,
    local,
    tunnel,
    sessions: { local: localAuth.tokens, tunnel: tunnelAuth.tokens },
    lockouts: { local: localAuth.lockout, tunnel: tunnelAuth.lockout },
    setPin(pin: string, hooks?: AtomicHooks) {
      saveDesktopPin(surface.pinPath, pin, hooks);
      surface.pinBox.record = readPin(surface.pinPath);
      localAuth.tokens.clear();
      tunnelAuth.tokens.clear();
      localAuth.meta.clear();
      tunnelAuth.meta.clear();
    },
    clearHardStops() {
      localAuth.lockout.clearHardStop();
      tunnelAuth.lockout.clearHardStop();
    },
    getTunnelConfig() {
      return { ...tunnelBox.current };
    },
    reloadTunnelConfig() {
      const next = readTunnelFields(surface.pinPath);
      const prev = tunnelBox.current;
      tunnelBox.current = next;
      if (prev.teamDomain !== next.teamDomain || prev.audienceTag !== next.audienceTag) {
        access.clear();
        tunnelAuth.tokens.clear();
        tunnelAuth.meta.clear();
      }
    },
    async listen() {
      let localOpen = false;
      try {
        await local.listen({ host: '127.0.0.1', port: opts.localPort });
        localOpen = true;
        await tunnel.listen({ host: '127.0.0.1', port: opts.tunnelPort });
        const localAddr = local.server.address();
        const tunnelAddr = tunnel.server.address();
        if (!localAddr || typeof localAddr !== 'object' || !tunnelAddr || typeof tunnelAddr !== 'object') {
          throw new Error('listener failed to bind');
        }
        boundPorts.localPort = localAddr.port;
        boundPorts.tunnelPort = tunnelAddr.port;
        this.localPort = localAddr.port;
        this.tunnelPort = tunnelAddr.port;
        localAllow.origins = desktopOrigins('local', localAddr.port);
        assertLoopback(local, opts.localPort, 'local');
        assertLoopback(tunnel, opts.tunnelPort, 'tunnel');
        if (!timer) timer = setInterval(() => surface.clock.tick(), opts.tickMs ?? 250);
      } catch (error) {
        if (localOpen || local.server.listening) await closeListener(local);
        if (tunnel.server.listening) await closeListener(tunnel);
        throw error;
      }
    },
    async close() {
      if (closed) return;
      closed = true;
      if (timer) clearInterval(timer);
      timer = null;
      await Promise.allSettled([closeListener(local), closeListener(tunnel)]);
      if (surface.db.open) surface.db.close();
    },
  };
}

function listenerAuth(sleep: ((ms: number) => Promise<void>) | undefined, log: Log): ListenerAuth {
  return {
    tokens: new Set<string>(),
    meta: new Map(),
    inFlight: new Set(),
    lockout: new PinLockout(sleep ?? delay, (message) => log.error(message), 'desktop'),
  };
}

function slotParam(req: FastifyRequest): string | undefined {
  const params = req.params as { slot?: unknown } | undefined;
  return params && typeof params.slot === 'string' ? params.slot : undefined;
}

async function tunnelAccess(
  req: FastifyRequest,
  access: AccessVerifier | null,
  settings: TunnelPublicSettings,
  exempt: boolean,
): Promise<{ ok: true; claims: AccessClaims | null } | { ok: false; error: 'access_required' | 'access_invalid' }> {
  if (exempt) return { ok: true, claims: null };
  const configured = teamDomainOk(settings.teamDomain) && audienceOk(settings.audienceTag);
  if (!configured) return { ok: false, error: 'access_required' };
  const presented = presentedJwt(req);
  if (presented.kind === 'missing') return { ok: false, error: 'access_required' };
  if (presented.kind === 'invalid' || !access) return { ok: false, error: 'access_invalid' };
  try {
    const verdict = await access.verify(presented.token, {
      teamDomain: settings.teamDomain,
      audience: settings.audienceTag,
    });
    if (!verdict.ok) return verdict;
    return { ok: true, claims: verdict.claims };
  } catch {
    return { ok: false, error: 'access_invalid' };
  }
}

async function closeListener(server: FastifyInstance): Promise<void> {
  await server.endSseStreams();
  let timer: ReturnType<typeof setTimeout> | undefined;
  await Promise.race([
    server.close().then(() => undefined, () => undefined),
    new Promise<void>((resolve) => {
      timer = setTimeout(resolve, CLOSE_BUDGET_MS);
    }),
  ]);
  if (timer) clearTimeout(timer);
  if (server.server.listening) {
    await new Promise<void>((resolve) => {
      server.server.close(() => resolve());
    });
  }
}

function finishSse(client: { req: IncomingMessage; res: ServerResponse }): Promise<void> {
  return new Promise((resolve) => {
    let settled = false;
    const finish = () => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      setImmediate(resolve);
    };
    const timer = setTimeout(finish, 500);
    const socket = client.res.socket ?? client.req.socket;
    if (client.res.destroyed || client.req.destroyed || socket?.destroyed) {
      finish();
      return;
    }
    client.res.once('close', finish);
    client.req.once('close', finish);
    socket?.once('close', finish);
    if (!client.res.writableEnded) {
      try {
        client.res.end();
      } catch {
        /* already ending */
      }
    }
    socket?.destroy();
    client.res.destroy();
    client.req.destroy();
  });
}

function sendClock(reply: FastifyReply, fn: () => unknown) {
  try {
    return reply.send(fn());
  } catch (error) {
    if (error instanceof HttpError) return reply.code(error.status).send({ error: error.message });
    throw error;
  }
}

function record(body: unknown): Record<string, unknown> | null {
  if (!body || typeof body !== 'object' || Array.isArray(body)) return null;
  return body as Record<string, unknown>;
}

function onlyKeys(body: Record<string, unknown>, keys: string[]): boolean {
  return Object.keys(body).every((key) => keys.includes(key));
}

function emptyObject(body: unknown): boolean {
  const rec = record(body);
  return rec !== null && Object.keys(rec).length === 0;
}

function sessionInput(body: unknown, extra: string[] = []): { name: string; start: string; end: string; intervalMin: number; payout: number } | null {
  const rec = record(body);
  if (!rec || !onlyKeys(rec, ['name', 'start', 'end', 'intervalMin', 'payout', ...extra])) return null;
  if (typeof rec.name !== 'string' || typeof rec.start !== 'string' || typeof rec.end !== 'string') return null;
  if (typeof rec.intervalMin !== 'number' || typeof rec.payout !== 'number') return null;
  return { name: rec.name, start: rec.start, end: rec.end, intervalMin: rec.intervalMin, payout: rec.payout };
}

function readCookie(header: string | undefined, name: string): string | undefined {
  if (!header) return undefined;
  for (const part of header.split(';')) {
    const idx = part.indexOf('=');
    if (idx === -1) continue;
    if (part.slice(0, idx).trim() === name) return part.slice(idx + 1).trim();
  }
  return undefined;
}

function clientIp(req: FastifyRequest): string {
  const ip = req.ip || req.socket.remoteAddress || 'unknown';
  return ip.replace(/[\r\n]/g, '').slice(0, 64);
}

function delay(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

const consoleLog: Log = {
  info: (message) => console.log(message),
  warn: (message) => console.warn(message),
  error: (message) => console.error(message),
};

type PinStdin = NodeJS.ReadableStream & {
  setRawMode(mode: boolean): void;
};

export async function promptPin(
  stdin: PinStdin = process.stdin,
  stdout: NodeJS.WritableStream = process.stdout,
): Promise<string> {
  stdout.write('Set the staff PIN (6 to 12 digits). It will not be shown: ');
  stdin.setRawMode(true);
  stdin.resume();
  let pin = '';
  return new Promise((resolve) => {
    const onData = (buf: Buffer | string) => {
      const text = typeof buf === 'string' ? buf : buf.toString('utf8');
      for (const ch of text) {
        if (ch === '\u0003') {
          stdout.write('\n');
          process.exit(1);
        }
        if (ch === '\r' || ch === '\n') {
          stdout.write('\n');
          stdin.setRawMode(false);
          stdin.pause();
          stdin.off('data', onData);
          resolve(pin);
          return;
        }
        if (ch === '\u007f' || ch === '\b') {
          pin = pin.slice(0, -1);
          continue;
        }
        if (/^\d$/.test(ch) && pin.length < 12) pin += ch;
      }
    };
    stdin.on('data', onData);
  });
}

export async function ensurePin(
  pinPath: string,
  log: Log,
  prompt: () => Promise<string> = promptPin,
  interactive = Boolean(process.stdin.isTTY && process.stdout.isTTY),
): Promise<void> {
  if (readPin(pinPath)) return;
  if (!interactive) {
    log.info('PIN not set. Writes return 503 until a PIN is set from this Terminal or config.json in the data folder.');
    return;
  }
  for (;;) {
    const pin = await prompt();
    if (cliPinShapeOk(pin)) {
      savePin(pinPath, pin);
      log.info('PIN saved.');
      return;
    }
    log.info('Use 6 to 12 digits.');
  }
}

function watchReset(onReset: () => void): void {
  if (!process.stdin.isTTY) return;
  const rl = createInterface({ input: process.stdin, output: process.stdout, terminal: true });
  rl.on('line', (line) => {
    if (line.trim() !== 'reset') return;
    onReset();
    console.log('Lockout cleared.');
  });
  // readline swallows the terminal SIGINT. One Ctrl+C must still stop the process.
  rl.on('SIGINT', () => {
    rl.close();
    process.kill(process.pid, 'SIGINT');
  });
}

export function lanUrls(port: number): string[] {
  const ips: string[] = [];
  for (const list of Object.values(networkInterfaces())) {
    for (const net of list ?? []) {
      if (net.internal) continue;
      if (net.family !== 'IPv4') continue;
      ips.push(net.address);
    }
  }
  return ips.map((ip) => `http://${ip}:${port}`);
}

export async function printBanner(port: number, lan: boolean): Promise<void> {
  console.log(`Bound: http://127.0.0.1:${port}`);
  if (!lan) {
    console.log('Localhost only. The phone controller stays off until you start with --lan.');
    return;
  }
  const urls = lanUrls(port);
  for (const url of urls) console.log(`Bound: ${url}`);
  const ip = urls[0]?.replace(/^https?:\/\//, '').replace(/:\d+$/, '') ?? '127.0.0.1';
  const control = `http://${ip}:${port}/control`;
  console.log(`LAN ON: phone controller at ${control}`);
  console.log('LAN mode: use only on a private network or hotspot');
  try {
    const qr = await import('qrcode');
    console.log(await qr.toString(control, { type: 'terminal', small: true }));
  } catch {
    console.log(`QR unavailable. Open ${control}`);
  }
}

function isDirectRun(): boolean {
  const arg = process.argv[1];
  if (!arg) return false;
  return import.meta.url === pathToFileURL(arg).href;
}

async function main(): Promise<void> {
  warnRetiredEnv(process.env, (message) => console.warn(message));
  const lan = lanEnabled(process.argv, process.env);
  const port = resolvePort(process.env);
  const dataDir = resolveDataDir(process.env);
  const pinPath = configFile(dataDir);
  await ensurePin(pinPath, consoleLog);
  const app = createApp({ dataDir, lan, port, log: consoleLog });
  const timer = setInterval(() => app.tick(), 250);
  let closing = false;
  const shutdown = async () => {
    if (closing) return;
    closing = true;
    clearInterval(timer);
    await app.close();
    process.exit(0);
  };
  process.on('SIGINT', () => void shutdown());
  process.on('SIGTERM', () => void shutdown());
  watchReset(() => app.resetLockout());
  await app.listen(port);
  const address = app.fastify.server.address();
  const bound = address && typeof address === 'object' ? address.port : port;
  await printBanner(bound, lan);
}

if (isDirectRun()) {
  main().catch((error: unknown) => {
    const message = error instanceof Error ? error.message : 'Failed to start';
    console.error(message);
    process.exit(1);
  });
}
