import * as fs from 'node:fs';
import { randomBytes } from 'node:crypto';
import { dirname, join } from 'node:path';

export const FILE_MODE = 0o600;

export type AtomicHooks = {
  onTemp?: (tmp: string, mode: number) => void;
  afterTempSync?: () => void;
  /** Runs after the desktop database file is confirmed and before `config.json` is written. */
  afterDatabase?: () => void;
};

/**
 * Write `target` by creating a sibling temp file with fs.open(tmp, 'wx', 0o600)
 * (O_CREAT|O_EXCL, mode 0600 at creation), then write, fsync, and rename.
 * The mode is set at creation. It is not changed afterward.
 */
export function atomicWriteFile(
  target: string,
  data: string | Buffer,
  hooks?: AtomicHooks,
  platform: NodeJS.Platform = process.platform,
): void {
  const dir = dirname(target);
  fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
  const tmp = join(dir, `.${process.pid}.${Date.now()}.${randomBytes(4).toString('hex')}.tmp`);
  let fd = fs.openSync(tmp, 'wx', 0o600);
  let opened = true;
  let renamed = false;
  try {
    const mode = fs.fstatSync(fd).mode & 0o777;
    if (process.platform === 'win32') {
      fs.closeSync(fd);
      opened = false;
      hooks?.onTemp?.(tmp, mode);
      fd = fs.openSync(tmp, 'r+');
      opened = true;
    } else {
      hooks?.onTemp?.(tmp, mode);
    }
    // Windows does not honor the POSIX mode. The ACL applied in onTemp is the control there.
    if (process.platform !== 'win32' && mode !== FILE_MODE) {
      throw new Error(`temp file mode is 0${mode.toString(8)}`);
    }
    const buf = Buffer.isBuffer(data) ? data : Buffer.from(data);
    let offset = 0;
    while (offset < buf.length) {
      offset += fs.writeSync(fd, buf, offset, buf.length - offset);
    }
    fs.fsyncSync(fd);
    fs.closeSync(fd);
    opened = false;
    hooks?.afterTempSync?.();
    fs.renameSync(tmp, target);
    renamed = true;
    syncParentDirectory(dir, platform);
  } catch (error) {
    if (opened) {
      try {
        fs.closeSync(fd);
      } catch {
        /* already closed */
      }
    }
    if (!renamed) {
      try {
        fs.unlinkSync(tmp);
      } catch {
        /* temp already gone */
      }
    }
    throw error;
  }
}

/**
 * Durability for the rename. The file fd was already fsynced.
 * Windows can't open a directory for fsync, so that step is skipped there.
 * Any error from the directory fsync, including EPERM, still fails the write
 * on every other OS.
 */
export function syncParentDirectory(
  dir: string,
  platform: NodeJS.Platform = process.platform,
  io: Pick<typeof fs, 'openSync' | 'fsyncSync' | 'closeSync'> = fs,
): void {
  // Windows can't open a directory for fsync.
  if (platform === 'win32') return;
  const dirfd = io.openSync(dir, 'r');
  try {
    io.fsyncSync(dirfd);
  } finally {
    io.closeSync(dirfd);
  }
}
