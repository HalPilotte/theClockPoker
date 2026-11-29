import assert from 'node:assert/strict';
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join, relative, sep } from 'node:path';
import test from 'node:test';
import { boundFixedPorts, fixedPorts, fixedPortValues } from './helpers/fixed-ports.js';

const REFUSED = new Set([5000, 7000, 20241, 20242, 20243, 20244, 20245]);
const IMPORT_NAMES = new Set(['fixedPorts', 'cliBindFailure', 'boundFixedPorts', 'fixedPortValues']);

test('fixed ports are unique and outside the refused and ephemeral ranges', () => {
  const values = fixedPortValues();
  assert.equal(new Set(values).size, values.length, 'fixed port table has a duplicate');
  for (const port of values) {
    assert.equal(port < 32768, true, `${port} is not below 32768`);
    assert.equal(port >= 32768 && port <= 65535, false, `${port} is in the ephemeral range`);
    assert.equal(REFUSED.has(port), false, `${port} is refused`);
  }
});

test('a bound fixed port is used by exactly one test file', () => {
  const root = join(import.meta.dirname, '..', '..', 'test');
  const outside = listTypeScript(root).filter((file) => !file.split(sep).includes('helpers'));
  const keyByPort = new Map(Object.entries(fixedPorts).map(([key, port]) => [port, key]));
  for (const file of outside) assertDirectImport(readFileSync(file, 'utf8'), relative(root, file));
  for (const port of boundFixedPorts) {
    const key = keyByPort.get(port);
    assert.equal(typeof key, 'string', `bound port ${port} is not a table key`);
    const literal = new RegExp(`\\b${port}\\b`);
    const literalHits = outside.filter((file) => literal.test(readFileSync(file, 'utf8'))).map((file) => relative(root, file));
    assert.deepEqual(literalHits, [], `bound port ${port} literal appears outside the helper: ${literalHits.join(', ')}`);
    const users = outside.filter((file) => {
      const source = readFileSync(file, 'utf8');
      return referencesKey(source, key!) || literal.test(source);
    }).map((file) => relative(root, file));
    assert.equal(users.length, 1, `bound key fixedPorts.${key} (${port}) is used by ${users.join(', ') || 'no file'}`);
  }
});

function referencesKey(source: string, key: string): boolean {
  return new RegExp(`\\bfixedPorts\\.${key}\\b`).test(source) || new RegExp(`\\bfixedPorts\\[['"]${key}['"]\\]`).test(source);
}

function assertDirectImport(source: string, file: string): void {
  if (/import\s+\*\s+as\s+\w+\s+from\s+['"][^'"]*fixed-ports\.js['"]/.test(source)) {
    assert.fail(`${file} imports fixed-ports through a namespace alias`);
  }
  for (const match of source.matchAll(/import\s*\{([^}]+)\}\s*from\s*['"][^'"]*fixed-ports\.js['"]/g)) {
    for (const raw of match[1].split(',')) {
      const name = raw.trim();
      if (name.length === 0) continue;
      if (/\sas\s/.test(name)) assert.fail(`${file} aliases a fixed-ports import (${name})`);
      if (!IMPORT_NAMES.has(name)) assert.fail(`${file} destructures ${name} from fixed-ports`);
    }
  }
  if (/\b(?:const|let|var)\s*\{[^}]*\}\s*=\s*fixedPorts\b/.test(source)) {
    assert.fail(`${file} destructures fixedPorts`);
  }
}

function listTypeScript(dir: string): string[] {
  const found: string[] = [];
  for (const name of readdirSync(dir)) {
    const full = join(dir, name);
    if (statSync(full).isDirectory()) {
      found.push(...listTypeScript(full));
      continue;
    }
    if (name.endsWith('.ts')) found.push(full);
  }
  return found;
}
