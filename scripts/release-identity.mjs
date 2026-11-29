#!/usr/bin/env node
/**
 * Print the Developer ID Application identity from CSC_LINK.
 * The .p12 is written mode 0600 and deleted before this process exits.
 * The password is read from CSC_KEY_PASSWORD and is not passed as an argument.
 */
import { execFileSync } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { parseDeveloperIdSubject, writeOwnerOnly } from '../dist/src/packaging/release-preflight.js';

const link = process.env.CSC_LINK ?? '';
const password = process.env.CSC_KEY_PASSWORD ?? '';
if (link.trim() === '' || password.trim() === '') {
  console.error('Refusing to read a signing identity without CSC_LINK and CSC_KEY_PASSWORD');
  process.exit(1);
}

readIdentity();

function readIdentity() {
  const dir = mkdtempSync(join(tmpdir(), 'theclockpoker-p12-'));
  const file = join(dir, 'developer-id.p12');
  try {
    writeOwnerOnly(file, Buffer.from(link, 'base64'));
    const pem = pkcs12Pem(file);
    const subject = execFileSync('openssl', ['x509', '-noout', '-subject'], {
      input: pem,
      encoding: 'utf8',
    });
    const identity = parseDeveloperIdSubject(subject);
    if (!identity) {
      console.error('The certificate subject is not a Developer ID Application identity');
      process.exitCode = 1;
      return;
    }
    process.stdout.write(`${identity}\n`);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

function pkcs12Pem(p12) {
  const args = ['pkcs12', '-in', p12, '-nokeys', '-clcerts', '-passin', 'env:CSC_KEY_PASSWORD'];
  try {
    return execFileSync('openssl', args, { encoding: 'utf8' });
  } catch {
    return execFileSync('openssl', [...args, '-legacy'], { encoding: 'utf8' });
  }
}
