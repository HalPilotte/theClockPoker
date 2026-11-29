import { createPublicKey, verify as verifySignature, webcrypto } from 'node:crypto';
import { audienceOk, teamDomainOk } from './tunnel-config.js';

type RsaJwk = webcrypto.JsonWebKey;

const HOUR_MS = 60 * 60 * 1000;
const REFRESH_MS = 60 * 1000;
const SKEW_SEC = 60;
export const JWKS_MAX_BYTES = 256 * 1024;

export type AccessClaims = { sub: string; email?: string };

export type AccessVerdict =
  | { ok: true; claims: AccessClaims }
  | { ok: false; error: 'access_invalid' };

export type AccessCheckConfig = {
  teamDomain: string;
  audience: string;
};

type Cache = {
  fetchedAt: number;
  byKid: Map<string, RsaJwk>;
};

export function accessJwksUrl(teamDomain: string): string {
  return `https://${teamDomain}.cloudflareaccess.com/cdn-cgi/access/certs`;
}

export function accessIssuer(teamDomain: string): string {
  return `https://${teamDomain}.cloudflareaccess.com`;
}

export async function fetchJwksDocument(url: string): Promise<unknown> {
  const response = await fetch(url, {
    redirect: 'error',
    signal: AbortSignal.timeout(5000),
  });
  if (!response.ok) {
    await response.body?.cancel().catch(() => undefined);
    throw new Error('jwks fetch failed');
  }
  const declared = Number(response.headers.get('content-length'));
  if (Number.isFinite(declared) && declared > JWKS_MAX_BYTES) {
    await response.body?.cancel().catch(() => undefined);
    throw new Error('jwks too large');
  }
  const body = response.body;
  if (!body) throw new Error('jwks fetch failed');
  const reader = body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      if (!value || value.byteLength === 0) continue;
      total += value.byteLength;
      if (total > JWKS_MAX_BYTES) {
        await reader.cancel().catch(() => undefined);
        throw new Error('jwks too large');
      }
      chunks.push(value);
    }
  } catch (error) {
    await reader.cancel().catch(() => undefined);
    throw error;
  }
  return JSON.parse(Buffer.concat(chunks).toString('utf8')) as unknown;
}

export class AccessVerifier {
  private cache: Cache | null = null;
  /** Set before a cache-miss fetch, including when no cache exists and when the fetch fails. */
  private refreshAt = Number.NEGATIVE_INFINITY;
  private inflight: Promise<Map<string, RsaJwk> | null> | null = null;
  private generation = 0;

  constructor(
    private readonly opts: {
      now: () => number;
      fetchJwks?: (url: string) => Promise<unknown>;
      urlFor?: (teamDomain: string) => string;
    },
  ) {}

  /** Drops keys from the previous team. An in-flight response cannot repopulate the cache. */
  clear(): void {
    this.generation += 1;
    this.cache = null;
    this.inflight = null;
    this.refreshAt = Number.NEGATIVE_INFINITY;
  }

  async verify(token: string, config: AccessCheckConfig): Promise<AccessVerdict> {
    const invalid = (): AccessVerdict => ({ ok: false, error: 'access_invalid' });
    if (!teamDomainOk(config.teamDomain) || !audienceOk(config.audience)) return invalid();
    const parts = token.split('.');
    if (parts.length !== 3) return invalid();
    const header = decodeJson(parts[0] ?? '');
    if (!header) return invalid();
    if (header.alg !== 'RS256') return invalid();
    if (header.crit !== undefined) return invalid();
    const kid = header.kid;
    if (typeof kid !== 'string' || kid.length === 0 || kid.length > 256) return invalid();
    let key: RsaJwk | null;
    try {
      const url = (this.opts.urlFor ?? accessJwksUrl)(config.teamDomain);
      key = await this.keyFor(kid, url);
    } catch {
      return invalid();
    }
    if (!key) return invalid();
    const signingInput = `${parts[0]}.${parts[1]}`;
    const signature = decodePart(parts[2] ?? '');
    if (!signature || !rs256(key, signingInput, signature)) return invalid();
    const payload = decodeJson(parts[1] ?? '');
    if (!payload) return invalid();
    if (payload.iss !== accessIssuer(config.teamDomain)) return invalid();
    if (!audienceMatches(payload.aud, config.audience)) return invalid();
    const nowSec = Math.floor(this.opts.now() / 1000);
    if (typeof payload.exp !== 'number' || !Number.isFinite(payload.exp)) return invalid();
    if (nowSec > payload.exp + SKEW_SEC) return invalid();
    if (payload.nbf !== undefined) {
      if (typeof payload.nbf !== 'number' || !Number.isFinite(payload.nbf)) return invalid();
      if (payload.nbf > nowSec + SKEW_SEC) return invalid();
    }
    if (typeof payload.sub !== 'string' || payload.sub.trim().length === 0 || payload.sub.length > 256 || /[\r\n]/.test(payload.sub)) {
      return invalid();
    }
    const sub = payload.sub.trim();
    const claims: AccessClaims = { sub };
    if (typeof payload.email === 'string' && payload.email.length > 0 && payload.email.length <= 320 && !/[\r\n]/.test(payload.email)) {
      claims.email = payload.email;
    }
    return { ok: true, claims };
  }

  private freshCache(now: number): Cache | null {
    if (!this.cache) return null;
    if (now - this.cache.fetchedAt > HOUR_MS) return null;
    return this.cache;
  }

  private async keyFor(kid: string, url: string): Promise<RsaJwk | null> {
    const now = this.opts.now();
    const fresh = this.freshCache(now);
    const hit = fresh?.byKid.get(kid);
    if (hit) return hit;
    if (this.inflight) {
      const fetched = await this.inflight;
      return fetched?.get(kid) ?? null;
    }
    if (now - this.refreshAt < REFRESH_MS) return null;
    const hadFresh = fresh !== null;
    this.refreshAt = now;
    const pending = this.load(url, now, hadFresh, kid);
    this.inflight = pending;
    try {
      const fetched = await pending;
      return fetched?.get(kid) ?? null;
    } finally {
      if (this.inflight === pending) this.inflight = null;
    }
  }

  private load(url: string, now: number, hadFresh: boolean, kid: string): Promise<Map<string, RsaJwk> | null> {
    const fetchJwks = this.opts.fetchJwks ?? fetchJwksDocument;
    const generation = this.generation;
    return fetchJwks(url).then(
      (doc) => {
        if (generation !== this.generation) return null;
        const fetched = parseJwks(doc);
        this.cache = { fetchedAt: now, byKid: fetched };
        if (!hadFresh && fetched.has(kid)) this.refreshAt = Number.NEGATIVE_INFINITY;
        return fetched;
      },
      () => null,
    );
  }
}

function audienceMatches(aud: unknown, tag: string): boolean {
  if (typeof aud === 'string') return aud === tag;
  if (!Array.isArray(aud)) return false;
  return aud.some((item) => item === tag);
}

function rs256(jwk: RsaJwk, signingInput: string, signature: Buffer): boolean {
  if (jwk.kty !== 'RSA' || typeof jwk.n !== 'string' || typeof jwk.e !== 'string') return false;
  try {
    const key = createPublicKey({ key: jwk, format: 'jwk' });
    return verifySignature('RSA-SHA256', Buffer.from(signingInput), key, signature);
  } catch {
    return false;
  }
}

function decodePart(part: string): Buffer | null {
  if (part.length === 0 || !/^[A-Za-z0-9_-]+$/.test(part)) return null;
  const buf = Buffer.from(part, 'base64url');
  if (buf.length === 0) return null;
  return buf;
}

function decodeJson(part: string): Record<string, unknown> | null {
  const buf = decodePart(part);
  if (!buf) return null;
  try {
    const parsed: unknown = JSON.parse(buf.toString('utf8'));
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return null;
    return parsed as Record<string, unknown>;
  } catch {
    return null;
  }
}

function parseJwks(doc: unknown): Map<string, RsaJwk> {
  if (!doc || typeof doc !== 'object' || Array.isArray(doc)) throw new Error('jwks');
  const keys = (doc as { keys?: unknown }).keys;
  if (!Array.isArray(keys)) throw new Error('jwks');
  const map = new Map<string, RsaJwk>();
  for (const key of keys) {
    if (!key || typeof key !== 'object' || Array.isArray(key)) continue;
    const jwk = key as RsaJwk & { kid?: unknown };
    if (typeof jwk.kid !== 'string' || jwk.kid.length === 0 || jwk.kty !== 'RSA') continue;
    map.set(jwk.kid, jwk);
  }
  return map;
}
