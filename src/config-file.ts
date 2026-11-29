import { existsSync, readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { atomicWriteFile, type AtomicHooks } from './atomic.js';

const DESKTOP_SQLITE = 'theclockpoker.sqlite';

let desktopSqliteRequired = false;

/** Desktop bootstrap. The CLI process never calls this. */
export function requireDesktopSqlite(enabled = true): void {
  desktopSqliteRequired = enabled;
}

/** Enables the desktop sqlite precondition, then registers IPC handlers. */
export function bootDesktopIpc(register: () => void): void {
  requireDesktopSqlite();
  register();
}

const SECRET_CONFIG_KEYS = new Set([
  'token',
  'tunnelToken',
  'tunnel_token',
  'TUNNEL_TOKEN',
  'pin',
  'plaintext',
]);

export function readConfigObject(configPath: string): Record<string, unknown> {
  if (!existsSync(configPath)) return {};
  try {
    const parsed: unknown = JSON.parse(readFileSync(configPath, 'utf8'));
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return {};
    const out: Record<string, unknown> = {};
    for (const [key, value] of Object.entries(parsed as Record<string, unknown>)) {
      if (SECRET_CONFIG_KEYS.has(key)) continue;
      out[key] = value;
    }
    return out;
  } catch {
    return {};
  }
}

export const configFile = {
  writeConfigObject(configPath: string, value: Record<string, unknown>, hooks?: AtomicHooks): void {
    if (desktopSqliteRequired && !existsSync(join(dirname(configPath), DESKTOP_SQLITE))) {
      throw new Error('Refusing to write config.json before theclockpoker.sqlite exists');
    }
    const clean: Record<string, unknown> = {};
    for (const [key, item] of Object.entries(value)) {
      if (SECRET_CONFIG_KEYS.has(key)) continue;
      clean[key] = item;
    }
    atomicWriteFile(configPath, `${JSON.stringify(clean)}\n`, hooks);
  },
};

export function writeConfigObject(configPath: string, value: Record<string, unknown>, hooks?: AtomicHooks): void {
  configFile.writeConfigObject(configPath, value, hooks);
}
