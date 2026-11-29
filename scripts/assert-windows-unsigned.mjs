#!/usr/bin/env node
import { execFileSync } from 'node:child_process';
import { windowsSigningSecrets } from '../dist/src/packaging/release-preflight.js';

const present = windowsSigningSecrets(process.env);
if (present.length > 0) {
  console.error(`Windows release must stay unsigned. Unexpected secret values: ${present.join(', ')}`);
  process.exit(1);
}

const exe = process.argv[2];
if (!exe) process.exit(0);
if (process.platform !== 'win32') {
  console.error('Authenticode status is checked on Windows');
  process.exit(1);
}

const command = [
  `$sig = Get-AuthenticodeSignature -LiteralPath ${psQuote(exe)}`,
  'if ($sig.Status -ne \'NotSigned\') { Write-Error "expected an unsigned exe, got $($sig.Status)"; exit 1 }',
  'Write-Output $sig.Status',
].join('\n');
execFileSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', command], { stdio: 'inherit' });

function psQuote(value) {
  return `'${value.replaceAll('\'', '\'\'')}'`;
}
