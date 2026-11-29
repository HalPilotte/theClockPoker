import type { Log } from '../server.js';
import { createDesktopServers, type DesktopHandle } from '../server.js';
import { warnRetiredEnv } from '../packaging/retired.js';
import { resolveDesktopDataDir, type DesktopFs } from './data-dir.js';
import { resolveDesktopPorts } from './ports.js';
import { printerConfig } from './print.js';

export { printerConfig as desktopPrinter };

export type StartDesktopOptions = {
  env: NodeJS.ProcessEnv;
  platform?: NodeJS.Platform;
  home?: string;
  now?: () => Date;
  sleep?: (ms: number) => Promise<void>;
  log?: Log;
  fs?: DesktopFs;
  publicHosts?: readonly string[];
};

export async function startDesktop(options: StartDesktopOptions): Promise<DesktopHandle> {
  const warn = options.log?.warn ?? ((message: string) => console.warn(message));
  warnRetiredEnv(options.env, warn);
  const ports = resolveDesktopPorts(options.env);
  const dataDir = resolveDesktopDataDir(options.env, options.platform, options.home, options.fs);
  const handle = createDesktopServers({
    dataDir,
    localPort: ports.localPort,
    tunnelPort: ports.tunnelPort,
    now: options.now,
    sleep: options.sleep,
    log: options.log,
    platform: options.platform,
    publicHosts: options.publicHosts,
  });
  try {
    await handle.listen();
    return handle;
  } catch (error) {
    await handle.close();
    throw error;
  }
}

export function resolveDesktopLaunch(options: StartDesktopOptions): { dataDir: string } {
  return { dataDir: resolveDesktopDataDir(options.env, options.platform, options.home, options.fs) };
}
