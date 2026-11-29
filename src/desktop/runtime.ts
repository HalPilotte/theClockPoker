import { existsSync } from 'node:fs';
import type { Log } from '../server.js';
import { createDesktopServers, type DesktopHandle } from '../server.js';
import { warnRetiredEnv } from '../packaging/retired.js';
import { resolveDesktopDataDir, type DesktopFs } from './data-dir.js';
import { resolveDesktopPorts } from './ports.js';
import { printerConfig } from './print.js';
import { tunnelTokenPaths } from './tunnel-config.js';

export { printerConfig as desktopPrinter };

export type StartDesktopOptions = {
  env: NodeJS.ProcessEnv;
  port?: number;
  platform?: NodeJS.Platform;
  home?: string;
  now?: () => Date;
  sleep?: (ms: number) => Promise<void>;
  log?: Log;
  fs?: DesktopFs;
  publicHosts?: readonly string[];
};

export async function startDesktop(options: StartDesktopOptions): Promise<DesktopHandle> {
  if (options.port !== undefined && options.port !== 0) {
    throw new Error('startDesktop accepts only port 0');
  }
  const warn = options.log?.warn ?? ((message: string) => console.warn(message));
  warnRetiredEnv(options.env, warn);
  const ports = resolveDesktopPorts(options.env);
  const dataDir = resolveDesktopDataDir(options.env, options.platform, options.home, options.fs);
  const localPort = options.port === 0 ? 0 : ports.localPort;
  if (localPort === 0 && tunnelTokenConfigured(dataDir)) {
    throw new Error('ephemeral local port is refused while a tunnel token is configured');
  }
  const handle = createDesktopServers({
    dataDir,
    localPort,
    tunnelPort: ports.tunnelPort,
    now: options.now,
    sleep: options.sleep,
    log: options.log,
    platform: options.platform,
    publicHosts: options.publicHosts,
  });
  try {
    await handle.listen();
    if (localPort === 0) assertAssignedLocalPort(handle, ports.tunnelPort, ports.lanPort);
    return handle;
  } catch (error) {
    await handle.close();
    throw error;
  }
}

function tunnelTokenConfigured(dataDir: string): boolean {
  const paths = tunnelTokenPaths(dataDir);
  return existsSync(paths.plain) || existsSync(paths.blob);
}

function assertAssignedLocalPort(handle: DesktopHandle, tunnelPort: number, lanPort: number): void {
  const address = handle.local.server.address();
  const assigned = address && typeof address === 'object' ? address.port : 0;
  if (!Number.isInteger(assigned) || assigned <= 0 || assigned === tunnelPort || assigned === lanPort) {
    throw new Error('ephemeral local port was not assigned');
  }
}

export function resolveDesktopLaunch(options: StartDesktopOptions): { dataDir: string } {
  return { dataDir: resolveDesktopDataDir(options.env, options.platform, options.home, options.fs) };
}
