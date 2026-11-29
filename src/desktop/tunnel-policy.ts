import type { FastifyRequest } from 'fastify';
import { isIP } from 'node:net';
import type { AccessClaims } from './access-jwt.js';

/** Exact document policy from the desktop security contract. */
export const DOCUMENT_CSP =
  "default-src 'none'; script-src 'self'; style-src 'self'; img-src 'self' data:; font-src 'self'; connect-src 'self'; media-src 'self'; manifest-src 'self'; worker-src 'none'; object-src 'none'; base-uri 'none'; frame-ancestors 'none'; form-action 'self'";

/**
 * Meta tags cannot deliver `frame-ancestors`. Chromium ignores that directive
 * and logs an error. Dialog documents send `DOCUMENT_CSP` as a response header
 * and use this meta policy for every directive a meta tag can enforce.
 */
export const DOCUMENT_META_CSP = DOCUMENT_CSP.replace(" frame-ancestors 'none';", '');

export const HSTS = 'max-age=31536000; includeSubDomains';

/**
 * GETs that skip the Access JWT only when `tunnel_display_public` is true.
 * `/control.js` and `/setup.js` are intentionally absent. A new asset is not
 * added here until the display page references it. Branding reads are the
 * matched `/api/branding/:slot` route for the two logo slots only.
 */
const DISPLAY_GETS = new Set([
  '/display',
  '/display.js',
  '/display-view.js',
  '/live.js',
  '/theme.css',
  '/app.css',
  '/fonts/poppins-latin-300-normal.woff2',
  '/fonts/poppins-latin-300-normal.woff',
  '/fonts/poppins-latin-500-normal.woff2',
  '/fonts/poppins-latin-500-normal.woff',
  '/fonts/poppins-latin-700-normal.woff2',
  '/fonts/poppins-latin-700-normal.woff',
  '/api/state',
  '/api/events',
  '/events',
]);

const BRANDING_SLOTS = new Set(['top-left', 'top-right']);

export function tunnelDisplayExempt(
  method: string,
  route: string | undefined,
  displayPublic: boolean,
  slot?: string,
): boolean {
  if (!displayPublic || method !== 'GET' || !route) return false;
  if (route === '/api/branding/:slot') return BRANDING_SLOTS.has(slot ?? '');
  return DISPLAY_GETS.has(route);
}

/** Raw path must equal the matched route so a dot-segment cannot take an exemption. */
export function rawPathMatchesRoute(url: string, route: string, slot?: string): boolean {
  const path = url.split('?')[0] ?? '';
  if (route === '/api/branding/:slot') return slot !== undefined && path === `/api/branding/${slot}`;
  return path === route;
}

export function desktopNoStore(path: string, sessionOk: boolean): boolean {
  if (sessionOk) return true;
  return path === '/control' || path.startsWith('/control/') || path === '/setup' || path.startsWith('/setup/');
}

export function documentHeaders(listener: 'local' | 'tunnel'): Record<string, string> {
  const headers: Record<string, string> = {
    'X-Frame-Options': 'DENY',
    'Content-Security-Policy': DOCUMENT_CSP,
    'X-Content-Type-Options': 'nosniff',
    'Referrer-Policy': 'no-referrer',
  };
  if (listener === 'tunnel') headers['Strict-Transport-Security'] = HSTS;
  return headers;
}

export function sessionCookie(listener: 'local' | 'tunnel', token: string): string {
  if (listener === 'tunnel') {
    return `sid=${token}; Secure; HttpOnly; SameSite=Lax; Path=/; Max-Age=43200`;
  }
  return `sid=${token}; HttpOnly; SameSite=Strict; Path=/; Max-Age=43200`;
}

export type PresentedJwt =
  | { kind: 'missing' }
  | { kind: 'invalid' }
  | { kind: 'token'; token: string };

export function presentedJwt(req: FastifyRequest): PresentedJwt {
  const values = headerValues(req, 'cf-access-jwt-assertion');
  if (values.length === 0) return { kind: 'missing' };
  if (values.length > 1) return { kind: 'invalid' };
  const token = values[0] ?? '';
  if (token.length === 0) return { kind: 'missing' };
  if (token !== token.trim()) return { kind: 'invalid' };
  return { kind: 'token', token };
}

export function socketAddress(req: FastifyRequest): string {
  const fromSocket = req.socket?.remoteAddress;
  const value = typeof fromSocket === 'string' && fromSocket.length > 0 ? fromSocket : req.ip || '';
  return value.replace(/[\r\n]/g, '').slice(0, 128);
}

export function headerValues(req: FastifyRequest, name: string): string[] {
  const raw = req.raw?.rawHeaders;
  if (Array.isArray(raw) && raw.length > 0) {
    const found: string[] = [];
    for (let i = 0; i < raw.length; i += 2) {
      if (String(raw[i] ?? '').toLowerCase() === name) found.push(String(raw[i + 1] ?? ''));
    }
    if (found.length > 0) return found;
  }
  const header = req.headers[name];
  if (Array.isArray(header)) return header.map((item) => String(item));
  if (typeof header === 'string') return [header];
  return [];
}

/** One IP literal, or null. Never reads `X-Forwarded-For`. */
export function singleConnectingIp(req: FastifyRequest): string | null {
  const values = headerValues(req, 'cf-connecting-ip');
  if (values.length !== 1) return null;
  const value = values[0] ?? '';
  if (value.length === 0 || value !== value.trim()) return null;
  if (value.includes(',')) return null;
  if (isIP(value) === 0) return null;
  return value;
}

export function rateLimitKey(
  listener: 'local' | 'tunnel',
  req: FastifyRequest,
  access: AccessClaims | null,
): string {
  const socket = socketAddress(req);
  if (listener === 'local') return `local:sock:${socket}`;
  const loopback = socket === '127.0.0.1' || socket === '::ffff:127.0.0.1';
  if (loopback && access) {
    const ip = singleConnectingIp(req);
    if (ip) return ip;
    if (access.sub.length > 0) return `sub:${access.sub}`;
  }
  return `tunnel:sock:${socket}`;
}
