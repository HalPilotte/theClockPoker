import { existsSync, readFileSync, unlinkSync } from 'node:fs';
import { join } from 'node:path';
import type { AtomicHooks } from '../atomic.js';
import { atomicWriteFile } from '../atomic.js';
import { readConfigObject, writeConfigObject } from '../config-file.js';

/** Single DNS label. The renderer never supplies the JWKS URL. */
export const TEAM_DOMAIN = /^[a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?$/;

export type TunnelPublicSettings = {
  teamDomain: string;
  audienceTag: string;
  displayPublic: boolean;
};

export type TunnelSafeStorage = {
  isEncryptionAvailable(): boolean;
  encryptString(plainText: string): Buffer;
};

export type TunnelDecrypt = {
  isEncryptionAvailable(): boolean;
  decryptString(buffer: Buffer): string;
};

export function teamDomainOk(value: string): boolean {
  return TEAM_DOMAIN.test(value);
}

export function audienceOk(value: string): boolean {
  return value.length > 0 && value.length <= 128 && !/\s/.test(value);
}

export function tunnelTokenPaths(dataDir: string): { blob: string; plain: string } {
  return {
    blob: join(dataDir, 'tunnel-token.bin'),
    plain: join(dataDir, 'tunnel-token'),
  };
}

export function readTunnelFields(configPath: string): TunnelPublicSettings {
  const prev = readConfigObject(configPath);
  return {
    teamDomain: typeof prev.teamDomain === 'string' ? prev.teamDomain : '',
    audienceTag: typeof prev.audienceTag === 'string' ? prev.audienceTag : '',
    displayPublic: prev.tunnel_display_public === true,
  };
}

export function writeTunnelFields(configPath: string, settings: TunnelPublicSettings, hooks?: AtomicHooks): void {
  const prev = readConfigObject(configPath);
  prev.teamDomain = settings.teamDomain;
  prev.audienceTag = settings.audienceTag;
  prev.tunnel_display_public = settings.displayPublic;
  writeConfigObject(configPath, prev, hooks);
}

export function storeTunnelToken(options: {
  dataDir: string;
  token: string;
  safeStorage: TunnelSafeStorage;
  hooks?: AtomicHooks;
}): { plaintextFallback: boolean } {
  const paths = tunnelTokenPaths(options.dataDir);
  if (options.safeStorage.isEncryptionAvailable()) {
    const cipher = Buffer.from(options.safeStorage.encryptString(options.token));
    if (cipher.includes(Buffer.from(options.token, 'utf8'))) throw new Error('ciphertext rejected');
    atomicWriteFile(paths.blob, cipher, options.hooks);
    removeFile(paths.plain);
    return { plaintextFallback: false };
  }
  atomicWriteFile(paths.plain, `${options.token}\n`, options.hooks);
  removeFile(paths.blob);
  return { plaintextFallback: true };
}

export function readTunnelToken(dataDir: string, storage: TunnelDecrypt): string | null {
  const paths = tunnelTokenPaths(dataDir);
  try {
    if (existsSync(paths.blob)) {
      if (!storage.isEncryptionAvailable()) return null;
      const plain = storage.decryptString(readFileSync(paths.blob)).replace(/\r?\n$/, '');
      if (plain.length === 0 || /[\r\n]/.test(plain)) return null;
      return plain;
    }
    if (existsSync(paths.plain)) {
      const plain = readFileSync(paths.plain, 'utf8').replace(/\r?\n$/, '');
      if (plain.length === 0 || /[\r\n]/.test(plain)) return null;
      return plain;
    }
  } catch {
    return null;
  }
  return null;
}

export function clearTunnelToken(dataDir: string): void {
  const paths = tunnelTokenPaths(dataDir);
  removeFile(paths.blob);
  removeFile(paths.plain);
}

function removeFile(file: string): void {
  try {
    unlinkSync(file);
  } catch (error) {
    const code = (error as NodeJS.ErrnoException).code;
    if (code === 'ENOENT') return;
    throw error;
  }
}
