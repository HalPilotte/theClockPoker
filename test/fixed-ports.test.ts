import assert from 'node:assert/strict';
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';
import test from 'node:test';
import { boundFixedPorts, fixedPortValues } from './helpers/fixed-ports.js';

const REFUSED = new Set([5000, 7000, 20241, 20242, 20243, 20244, 20245]);

test('fixed ports are unique and outside the refused and ephemeral ranges', () => {
  const values = fixedPortValues();
  assert.equal(new Set(values).size, values.length, 'fixed port table has a duplicate');
  for (const port of values) {
    assert.equal(port < 32768, true, `${port} is not below 32768`);
    assert.equal(port >= 32768 && port <= 65535, false, `${port} is in the ephemeral range`);
    assert.equal(REFUSED.has(port), false, `${port} is refused`);
  }
});

test('a bound fixed port appears in only one test file', () => {
  const root = join(import.meta.dirname, '..', '..', 'test');
  const files = listTypeScript(root);
  for (const port of boundFixedPorts) {
    const hits = files.filter((file) => new RegExp(`\\b${port}\\b`).test(readFileSync(file, 'utf8')));
    assert.equal(hits.length, 1, `bound port ${port} appears in ${hits.join(', ')}`);
  }
});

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
