import { createHash } from 'node:crypto';

export function sha256Hex(bytes: Buffer | string): string {
  return createHash('sha256').update(bytes).digest('hex');
}

export function checksumLine(name: string, digest: string): string {
  if (!/^[a-f0-9]{64}$/.test(digest)) throw new Error('checksum digest must be 64 lowercase hex characters');
  if (name.length === 0 || name.includes('\n') || name.includes('\r')) throw new Error('checksum name must be a single line');
  return `${digest}  ${name}`;
}

export function checksumFile(lines: readonly string[]): string {
  return `${lines.join('\n')}\n`;
}
