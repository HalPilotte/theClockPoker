const MIN_PORT = 1024;
const MAX_PORT = 65535;
const REFUSED = new Set([5000, 7000, 20241, 20242, 20243, 20244, 20245]);

export type DesktopPorts = {
  localPort: number;
  tunnelPort: number;
  lanPort: number;
};

export function parseDesktopPort(raw: string, name: string): number {
  if (!/^[0-9]+$/.test(raw)) throw new Error(`${name} must be an integer`);
  const port = Number(raw);
  if (!Number.isInteger(port) || port < MIN_PORT || port > MAX_PORT) {
    throw new Error(`${name} must be an integer from 1024 through 65535`);
  }
  if (REFUSED.has(port)) throw new Error(`${name} refuses port ${port}`);
  return port;
}

export function resolveDesktopPorts(env: NodeJS.ProcessEnv): DesktopPorts {
  const localPort = parseDesktopPort(env.THECLOCKPOKER_LOCAL_PORT ?? '8080', 'THECLOCKPOKER_LOCAL_PORT');
  const tunnelPort = parseDesktopPort(env.THECLOCKPOKER_TUNNEL_PORT ?? '8081', 'THECLOCKPOKER_TUNNEL_PORT');
  const lanPort = parseDesktopPort(env.THECLOCKPOKER_LAN_PORT ?? '8082', 'THECLOCKPOKER_LAN_PORT');
  if (new Set([localPort, tunnelPort, lanPort]).size !== 3) {
    throw new Error('THECLOCKPOKER_LOCAL_PORT, THECLOCKPOKER_TUNNEL_PORT, and THECLOCKPOKER_LAN_PORT must differ');
  }
  return { localPort, tunnelPort, lanPort };
}
