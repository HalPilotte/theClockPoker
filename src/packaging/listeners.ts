export type ListenSocket = { address: string; port: number };

const REFUSED_WILDCARDS = new Set(['0.0.0.0', '::', '*']);

export function wildcardListeners(sockets: readonly ListenSocket[], ports: readonly number[]): number[] {
  const wanted = new Set(ports);
  const found: number[] = [];
  for (const socket of sockets) {
    if (!wanted.has(socket.port)) continue;
    if (REFUSED_WILDCARDS.has(socket.address)) found.push(socket.port);
  }
  return found;
}

export function loopbackListeners(sockets: readonly ListenSocket[], ports: readonly number[]): number[] {
  const wanted = new Set(ports);
  const found = new Set<number>();
  for (const socket of sockets) {
    if (!wanted.has(socket.port)) continue;
    if (socket.address === '127.0.0.1' || socket.address === '::1') found.add(socket.port);
  }
  return [...found];
}

/** Linux /proc/net/tcp and /proc/net/tcp6. State 0A is LISTEN. */
export function parseProcNet(text: string, ipv6: boolean): ListenSocket[] {
  const sockets: ListenSocket[] = [];
  for (const line of text.split('\n').slice(1)) {
    const parts = line.trim().split(/\s+/);
    const local = parts[1];
    const state = parts[3];
    if (!local || state !== '0A') continue;
    const split = local.split(':');
    const ipHex = split[0] ?? '';
    const port = Number.parseInt(split[1] ?? '', 16);
    if (!Number.isInteger(port)) continue;
    sockets.push({ address: decodeProcAddress(ipHex, ipv6), port });
  }
  return sockets;
}

function decodeProcAddress(hex: string, ipv6: boolean): string {
  if (!ipv6) {
    if (hex === '00000000') return '0.0.0.0';
    if (hex === '0100007F') return '127.0.0.1';
    return hex;
  }
  if (/^0{32}$/.test(hex)) return '::';
  if (hex.toLowerCase() === '00000000000000000000000001000000') return '::1';
  return hex;
}
