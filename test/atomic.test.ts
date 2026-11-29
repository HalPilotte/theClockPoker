import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync, statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { atomicWriteFile } from '../src/atomic.js';
import { savePin } from '../src/pin.js';

test('temp config file and final config.json are mode 0600', () => {
  const dir = mkdtempSync(join(tmpdir(), 'theclockpoker-atom-'));
  const target = join(dir, 'config.json');
  try {
    let seen = -1;
    atomicWriteFile(target, 'OLD', {
      onTemp(tmp, mode) {
        seen = mode;
        assert.equal(statSync(tmp).mode & 0o777, 0o600);
      },
    });
    assert.equal(seen, 0o600);
    assert.equal(statSync(target).mode & 0o777, 0o600);
    const source = readFileSync(new URL('../../src/atomic.ts', import.meta.url), 'utf8');
    assert.match(source, /openSync\(tmp,\s*'wx',\s*0o600\)/);
    assert.doesNotMatch(source, /fs\.chmod|chmodSync/);
    savePin(target, '135790');
    assert.equal(statSync(target).mode & 0o777, 0o600);
    assert.equal(readFileSync(target, 'utf8').includes('135790'), false);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('aborted config write leaves the previous file', () => {
  const dir = mkdtempSync(join(tmpdir(), 'theclockpoker-abort-'));
  const target = join(dir, 'config.json');
  try {
    atomicWriteFile(target, 'OLD');
    assert.throws(() =>
      atomicWriteFile(target, 'NEW', {
        afterTempSync() {
          throw new Error('killed');
        },
      }),
    );
    assert.equal(readFileSync(target, 'utf8'), 'OLD');
    assert.equal(statSync(target).mode & 0o777, 0o600);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
