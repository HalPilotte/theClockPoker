import { readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { assertReleaseReviewShots, defaultDataSnapshot, snapshotPath, type DataSnapshot } from './harness.js';

export default function globalTeardown(): void {
  const file = snapshotPath(tmpdir());
  const before = JSON.parse(readFileSync(file, 'utf8')) as DataSnapshot;
  const after = defaultDataSnapshot();
  rmSync(file, { force: true });
  if (before.absent !== after.absent || before.mtimeMs !== after.mtimeMs || before.listing !== after.listing) {
    throw new Error('default data directory changed during the packaged run');
  }
  assertReleaseReviewShots();
}
