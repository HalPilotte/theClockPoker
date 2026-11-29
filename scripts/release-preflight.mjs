#!/usr/bin/env node
import { assertIconGate } from '../dist/src/packaging/icon-gate.js';
import { assertReleaseSecrets, assertShippedHalValues } from '../dist/src/packaging/release-preflight.js';

assertShippedHalValues(process.cwd());
const requireIdentity = process.argv.includes('--require-identity');
assertReleaseSecrets(process.env, { requireIdentity });
assertIconGate(process.cwd(), process.env, 'release');
