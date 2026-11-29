import { homedir } from 'node:os';
import { join } from 'node:path';

export function resolveDataDir(
  env: NodeJS.ProcessEnv = process.env,
  platform = process.platform,
  home = homedir(),
): string {
  const override = env.THECLOCKPOKER_DATA_DIR?.trim();
  if (override) return override;
  if (platform === 'darwin') {
    return join(home, 'Library', 'Application Support', 'theclockpoker-high-hand-clock');
  }
  if (platform === 'win32') {
    return join(env.APPDATA || join(home, 'AppData', 'Roaming'), 'theclockpoker-high-hand-clock');
  }
  return join(env.XDG_DATA_HOME || join(home, '.local', 'share'), 'theclockpoker-high-hand-clock');
}

export function databaseFile(dataDir: string): string {
  return join(dataDir, 'clock.db');
}

export function configFile(dataDir: string): string {
  return join(dataDir, 'config.json');
}
