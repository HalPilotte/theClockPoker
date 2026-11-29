import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { assertPack, defaultDataSnapshot, snapshotPath } from './harness.js';

export default async function globalSetup(): Promise<void> {
  mkdirSync(join(process.cwd(), 'e2e/packaged/artifacts'), { recursive: true });
  await assertPack();
  writeFileSync(snapshotPath(tmpdir()), JSON.stringify(defaultDataSnapshot()));
}
