import { randomBytes, scryptSync, timingSafeEqual } from 'node:crypto';
import { existsSync, readFileSync } from 'node:fs';
import type { AtomicHooks } from './atomic.js';
import { readConfigObject, writeConfigObject } from './config-file.js';

const SCRYPT_N = 16384;
const SCRYPT_R = 8;
const SCRYPT_P = 1;
const KEY_LEN = 32;

export type PinRecord = {
  salt: string;
  hash: string;
  keyLen: number;
};

/** ADR 0001 CLI shape. The desktop `pin:set` dialog uses 4 to 12 plus its own denylist. */
export const CLI_PIN_SHAPE = /^\d{6,12}$/;

/** Login shape. A desktop dialog may store a 4 or 5 digit PIN; the CLI may not. */
export const LOGIN_PIN_SHAPE = /^\d{4,12}$/;

export function cliPinShapeOk(pin: string): boolean {
  return CLI_PIN_SHAPE.test(pin);
}

export function pinShapeOk(pin: string): boolean {
  return LOGIN_PIN_SHAPE.test(pin);
}

export function savePin(configPath: string, pin: string, hooks?: AtomicHooks): void {
  if (!cliPinShapeOk(pin)) throw new Error('PIN must be 6 to 12 digits');
  writePinHash(configPath, pin, hooks);
}

/** Desktop `pin:set` already rejected trivial PINs. This write allows 4 to 12 digits. */
export function saveDesktopPin(configPath: string, pin: string, hooks?: AtomicHooks): void {
  if (!pinShapeOk(pin)) throw new Error('PIN must be 4 to 12 digits');
  writePinHash(configPath, pin, hooks);
}

function writePinHash(configPath: string, pin: string, hooks?: AtomicHooks): void {
  const salt = randomBytes(16);
  const hash = scryptSync(pin, salt, KEY_LEN, { N: SCRYPT_N, r: SCRYPT_R, p: SCRYPT_P });
  const prev = readConfigObject(configPath);
  prev.scrypt = {
    salt: salt.toString('hex'),
    hash: hash.toString('hex'),
    keyLen: KEY_LEN,
  };
  writeConfigObject(configPath, prev, hooks);
}

export function readPin(configPath: string): PinRecord | null {
  if (!existsSync(configPath)) return null;
  try {
    const parsed: unknown = JSON.parse(readFileSync(configPath, 'utf8'));
    if (!parsed || typeof parsed !== 'object') return null;
    const scrypt = (parsed as { scrypt?: unknown }).scrypt;
    if (!scrypt || typeof scrypt !== 'object') return null;
    const rec = scrypt as { salt?: unknown; hash?: unknown; keyLen?: unknown };
    if (typeof rec.salt !== 'string' || typeof rec.hash !== 'string' || typeof rec.keyLen !== 'number') {
      return null;
    }
    return { salt: rec.salt, hash: rec.hash, keyLen: rec.keyLen };
  } catch {
    return null;
  }
}

export function verifyPin(pin: string, stored: PinRecord): boolean {
  if (!pinShapeOk(pin)) return false;
  const salt = Buffer.from(stored.salt, 'hex');
  const expected = Buffer.from(stored.hash, 'hex');
  if (expected.length === 0 || salt.length === 0) return false;
  const actual = scryptSync(pin, salt, expected.length, { N: SCRYPT_N, r: SCRYPT_R, p: SCRYPT_P });
  if (actual.length !== expected.length) return false;
  return timingSafeEqual(actual, expected);
}
