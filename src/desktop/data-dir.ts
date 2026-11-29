import * as nodeFs from 'node:fs';
import { homedir } from 'node:os';
import path from 'node:path';

export type ListedEntry = string | { name: string };

export type DesktopFs = {
  readdirSync: (dir: string, options?: { withFileTypes?: boolean; recursive?: boolean }) => readonly ListedEntry[];
  readdir: (dir: string, options?: { withFileTypes?: boolean; recursive?: boolean }) => Promise<readonly ListedEntry[]>;
  readFileSync: typeof nodeFs.readFileSync;
  readFile: typeof nodeFs.readFile;
  readSync: typeof nodeFs.readSync;
  openSync: typeof nodeFs.openSync;
  open: typeof nodeFs.open;
  statSync: typeof nodeFs.statSync;
  stat: typeof nodeFs.stat;
  lstatSync: typeof nodeFs.lstatSync;
  lstat: typeof nodeFs.lstat;
  createReadStream: typeof nodeFs.createReadStream;
  readlinkSync: typeof nodeFs.readlinkSync;
  accessSync: typeof nodeFs.accessSync;
  existsSync: typeof nodeFs.existsSync;
};

export const desktopFs: DesktopFs = {
  readdirSync(dir, options) {
    if (options?.withFileTypes) return nodeFs.readdirSync(dir, { withFileTypes: true });
    return nodeFs.readdirSync(dir);
  },
  readdir(dir, options) {
    if (options?.withFileTypes) return nodeFs.promises.readdir(dir, { withFileTypes: true });
    return nodeFs.promises.readdir(dir);
  },
  readFileSync: nodeFs.readFileSync,
  readFile: nodeFs.readFile,
  readSync: nodeFs.readSync,
  openSync: nodeFs.openSync,
  open: nodeFs.open,
  statSync: nodeFs.statSync,
  stat: nodeFs.stat,
  lstatSync: nodeFs.lstatSync,
  lstat: nodeFs.lstat,
  createReadStream: nodeFs.createReadStream,
  readlinkSync: nodeFs.readlinkSync,
  accessSync: nodeFs.accessSync,
  existsSync: nodeFs.existsSync,
};

export const DESKTOP_DIR_NAME = 'theClockPoker';
const TRIAL_FILES = ['clock.db', 'clock.db-wal', 'clock.db-shm'];
const CONFIG_NAME = 'config.json';
const SQLITE_NAME = 'theclockpoker.sqlite';
export const UPGRADE_SECTION = 'Upgrading a CLI or trial install';

export function resolveDesktopDataDir(
  env: NodeJS.ProcessEnv,
  platform = process.platform,
  home = homedir(),
  fs: DesktopFs = desktopFs,
): string {
  const override = env.THECLOCKPOKER_DATA_DIR?.trim();
  if (override) return assertNoTrialFiles(override, platform, fs);
  if (platform === 'darwin') {
    return assertNoTrialFiles(path.posix.join(home, 'Library', 'Application Support', DESKTOP_DIR_NAME), platform, fs);
  }
  if (platform === 'win32') {
    const local = env.LOCALAPPDATA?.trim();
    if (!local) throw new Error('LOCALAPPDATA is empty; refusing to start');
    return assertNoTrialFiles(path.win32.join(local, DESKTOP_DIR_NAME), platform, fs);
  }
  const base = env.XDG_DATA_HOME?.trim() || path.posix.join(home, '.local', 'share');
  return assertNoTrialFiles(path.posix.join(base, DESKTOP_DIR_NAME), platform, fs);
}

function listErrorCode(error: unknown): string | undefined {
  if (!error || typeof error !== 'object' || !('code' in error)) return undefined;
  const code = (error as { code?: unknown }).code;
  return typeof code === 'string' ? code : undefined;
}

function sameName(actual: string, expected: string, platform: string): boolean {
  if (platform === 'darwin' || platform === 'win32') return actual.toLowerCase() === expected;
  return actual === expected;
}

/**
 * One directory listing. Does not open, stat, or read any entry.
 * macOS and Windows compare `clock.db`, `clock.db-wal`, `clock.db-shm`, `config.json`,
 * and `theclockpoker.sqlite` without case. Linux compares those names exactly.
 */
export function assertNoTrialFiles(dataDir: string, platform = process.platform, fs: DesktopFs = desktopFs): string {
  let names: string[];
  try {
    names = fs.readdirSync(dataDir).map((entry) => (typeof entry === 'string' ? entry : entry.name));
  } catch (error) {
    if (listErrorCode(error) === 'ENOENT') return dataDir;
    const code = listErrorCode(error) ?? 'unknown';
    throw new Error(`Refusing to start: cannot list data directory (${code})`);
  }
  const clock = names.find((name) => TRIAL_FILES.some((expected) => sameName(name, expected, platform)));
  if (clock) throw new Error(`Refusing to start: data directory contains ${clock}`);
  const config = names.find((name) => sameName(name, CONFIG_NAME, platform));
  const sqlite = names.some((name) => sameName(name, SQLITE_NAME, platform));
  if (config && !sqlite) {
    throw new Error(
      `Refusing to start: ${path.join(dataDir, config)} has no database beside it. See the runbook section "${UPGRADE_SECTION}".`,
    );
  }
  return dataDir;
}

export function bindDesktopUserData(
  electronApp: { setName(name: string): void; setPath(name: string, value: string): void },
  env: NodeJS.ProcessEnv,
  platform = process.platform,
  home = homedir(),
  fs: DesktopFs = desktopFs,
): string {
  const dataDir = resolveDesktopDataDir(env, platform, home, fs);
  electronApp.setName(DESKTOP_DIR_NAME);
  electronApp.setPath('userData', dataDir);
  return dataDir;
}

export function finalPathSegment(dir: string, platform: string): string {
  const trimmed = trimTrailing(dir, platform);
  return platform === 'win32' ? path.win32.basename(trimmed) : path.posix.basename(trimmed);
}

function trimTrailing(dir: string, platform: string): string {
  return platform === 'win32' ? dir.replace(/[\\/]+$/, '') : dir.replace(/\/+$/, '');
}
