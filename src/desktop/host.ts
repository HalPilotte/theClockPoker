export const PUBLIC_HOSTS = [] as const;

export type DesktopListener = 'local' | 'tunnel';

export function collectRawHostValues(rawHeaders: readonly string[] | undefined): string[] {
  if (!rawHeaders || rawHeaders.length === 0) return [];
  const found: string[] = [];
  for (let i = 0; i < rawHeaders.length; i += 2) {
    if (String(rawHeaders[i] ?? '').toLowerCase() === 'host') found.push(String(rawHeaders[i + 1] ?? ''));
  }
  return found;
}

export function normalizeHost(value: string): string | null {
  if (value.length === 0) return null;
  if (value !== value.trim()) return null;
  if (/\s/.test(value)) return null;
  if (value.includes('@')) return null;
  if (value.includes(',')) return null;
  const lower = value.toLowerCase();
  const hostname = hostnameOf(lower);
  if (!hostname || hostname.endsWith('.')) return null;
  return lower;
}

export function readHostHeader(
  header: string | string[] | undefined,
  rawHeaders?: readonly string[],
): string | null {
  const fromRaw = collectRawHostValues(rawHeaders);
  if (fromRaw.length > 1) return null;
  if (fromRaw.length === 1) return normalizeHost(fromRaw[0] ?? '');
  if (Array.isArray(header)) return null;
  if (typeof header !== 'string') return null;
  return normalizeHost(header);
}

export function desktopHostAllowed(
  host: string | null,
  listener: DesktopListener,
  ports: { localPort: number; tunnelPort: number },
  publicHosts: readonly string[] = PUBLIC_HOSTS,
): boolean {
  if (host === null) return false;
  if (listener === 'local') {
    return host === `127.0.0.1:${ports.localPort}` || host === `localhost:${ports.localPort}`;
  }
  for (const name of publicHosts) {
    const normalized = name.toLowerCase();
    if (host === normalized || host === `${normalized}:443`) return true;
  }
  return false;
}

export function desktopOrigins(
  listener: DesktopListener,
  localPort: number,
  publicHosts: readonly string[] = PUBLIC_HOSTS,
): Set<string> {
  if (listener === 'local') {
    return new Set([`http://127.0.0.1:${localPort}`, `http://localhost:${localPort}`]);
  }
  const origins = new Set<string>();
  for (const name of publicHosts) {
    const normalized = name.trim().toLowerCase();
    if (normalized.length === 0) continue;
    origins.add(`https://${normalized}`);
  }
  return origins;
}

function hostnameOf(host: string): string {
  if (host.startsWith('[')) {
    const end = host.indexOf(']');
    return end === -1 ? '' : host.slice(1, end);
  }
  const colon = host.lastIndexOf(':');
  if (colon > 0 && /^[0-9]+$/.test(host.slice(colon + 1))) return host.slice(0, colon);
  return host;
}
