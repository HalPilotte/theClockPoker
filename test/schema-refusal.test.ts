import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, dirname, join } from 'node:path';
import test from 'node:test';
import { MessageChannel, Worker, receiveMessageOnPort } from 'node:worker_threads';
import Database from 'better-sqlite3';
import { assertSchemaNotNewer, openSchemaCopy } from '../src/db.js';
import { openDesktopDatabase } from '../src/desktop/database.js';

test('an older build refuses a newer schema and writes nothing', () => {
  const dir = mkdtempSync(join(tmpdir(), 'theclockpoker-newer-schema-'));
  const file = join(dir, 'theclockpoker.sqlite');
  const db = new Database(file);
  db.exec(`CREATE TABLE schema_migrations (
    id INTEGER PRIMARY KEY,
    name TEXT NOT NULL UNIQUE,
    applied_at TEXT NOT NULL
  )`);
  const insert = db.prepare('INSERT INTO schema_migrations (name, applied_at) VALUES (?, ?)');
  insert.run('001_init.sql', '2026-11-28T00:00:00.000Z');
  insert.run('002_later.sql', '2026-11-29T00:00:00.000Z');
  db.close();
  const before = snapshot(dir);
  const tempsBefore = schemaTempDirs();
  try {
    assert.throws(() => openDesktopDatabase(dir), (error: unknown) => {
      assert.ok(error instanceof Error);
      assert.match(error.message, /newer version/);
      assert.ok(error.message.includes(dir), error.message);
      return true;
    });
    assert.deepEqual(snapshot(dir), before);
    for (const name of schemaTempDirs()) assert.ok(tempsBefore.has(name), name);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('a WAL database with a newer migration name is refused and its bytes stay put', () => {
  const dir = mkdtempSync(join(tmpdir(), 'theclockpoker-wal-schema-'));
  const file = join(dir, 'theclockpoker.sqlite');
  const db = new Database(file);
  db.pragma('journal_mode = WAL');
  db.exec(`CREATE TABLE schema_migrations (
    id INTEGER PRIMARY KEY,
    name TEXT NOT NULL UNIQUE,
    applied_at TEXT NOT NULL
  )`);
  db.prepare('INSERT INTO schema_migrations (name, applied_at) VALUES (?, ?)').run('002_later.sql', '2026-11-29T00:00:00.000Z');
  db.close();
  const before = snapshot(dir);
  try {
    assert.throws(() => openDesktopDatabase(dir), /newer version/);
    assert.deepEqual(snapshot(dir), before);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('a newer migration that exists only in an uncheckpointed wal is refused', () => {
  const dir = mkdtempSync(join(tmpdir(), 'theclockpoker-wal-live-'));
  const file = join(dir, 'theclockpoker.sqlite');
  const db = new Database(file);
  db.pragma('journal_mode = WAL');
  db.pragma('wal_autocheckpoint = 0');
  db.exec(`CREATE TABLE schema_migrations (
    id INTEGER PRIMARY KEY,
    name TEXT NOT NULL UNIQUE,
    applied_at TEXT NOT NULL
  )`);
  db.prepare('INSERT INTO schema_migrations (name, applied_at) VALUES (?, ?)').run('002_later.sql', '2026-11-29T00:00:00.000Z');
  const before = snapshot(dir);
  try {
    assert.ok(readdirSync(dir).some((name) => name.endsWith('-wal')));
    assert.throws(() => openDesktopDatabase(dir), /newer version/);
    assert.deepEqual(snapshot(dir), before);
  } finally {
    db.close();
    rmSync(dir, { recursive: true, force: true });
  }
});

test('a sidecar that cannot be copied does not leave a schema temp dir', () => {
  const dir = mkdtempSync(join(tmpdir(), 'theclockpoker-schema-eisdir-'));
  const file = join(dir, 'clock.db');
  const db = new Database(file);
  db.exec('CREATE TABLE schema_migrations (id INTEGER PRIMARY KEY, name TEXT NOT NULL UNIQUE, applied_at TEXT NOT NULL)');
  db.prepare('INSERT INTO schema_migrations (name, applied_at) VALUES (?, ?)').run('001_init.sql', '2026-11-28T00:00:00.000Z');
  db.close();
  mkdirSync(join(dir, 'clock.db-wal'));
  try {
    withPrivateTempDir((privateTmp) => {
      assert.throws(() => assertSchemaNotNewer(file, dir));
      assert.deepEqual(
        readdirSync(privateTmp).filter((name) => name.startsWith('theclockpoker-schema-')),
        [],
      );
    });
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('a schema temp dir created concurrently in the shared temp dir is not a leftover from the failed copy', async () => {
  const sharedTmp = tmpdir();
  const dir = mkdtempSync(join(sharedTmp, 'theclockpoker-schema-eisdir-'));
  const file = join(dir, 'clock.db');
  const db = new Database(file);
  db.exec('CREATE TABLE schema_migrations (id INTEGER PRIMARY KEY, name TEXT NOT NULL UNIQUE, applied_at TEXT NOT NULL)');
  db.prepare('INSERT INTO schema_migrations (name, applied_at) VALUES (?, ?)').run('001_init.sql', '2026-11-28T00:00:00.000Z');
  db.close();
  mkdirSync(join(dir, 'clock.db-wal'));
  try {
    await withSchemaDirCreator(sharedTmp, (create) => {
      withPrivateTempDir((privateTmp) => {
        const created = create();
        assert.equal(dirname(created), sharedTmp);
        assert.ok(basename(created).startsWith('theclockpoker-schema-'));
        assert.throws(() => assertSchemaNotNewer(file, dir));
        assert.deepEqual(
          readdirSync(privateTmp).filter((name) => name.startsWith('theclockpoker-schema-')),
          [],
        );
      });
    });
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('a write through the schema copy throws', () => {
  const dir = mkdtempSync(join(tmpdir(), 'theclockpoker-schema-ro-'));
  const file = join(dir, 'theclockpoker.sqlite');
  const db = new Database(file);
  db.exec('CREATE TABLE schema_migrations (id INTEGER PRIMARY KEY, name TEXT NOT NULL UNIQUE, applied_at TEXT NOT NULL)');
  db.close();
  const snap = openSchemaCopy(file);
  try {
    assert.throws(() => snap.db.exec('CREATE TABLE nope (id INTEGER)'));
  } finally {
    snap.close();
    rmSync(dir, { recursive: true, force: true });
  }
});

test('a database whose only recorded migration is 001_init.sql still opens', () => {
  const dir = mkdtempSync(join(tmpdir(), 'theclockpoker-known-schema-'));
  try {
    const first = openDesktopDatabase(dir);
    const names = first.prepare('SELECT name FROM schema_migrations').all() as { name: string }[];
    assert.deepEqual(names.map((row) => row.name), ['001_init.sql']);
    first.close();
    const again = openDesktopDatabase(dir);
    again.close();
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('an existing database without the migration still takes the pre-migration backup', () => {
  const dir = mkdtempSync(join(tmpdir(), 'theclockpoker-backup-'));
  const file = join(dir, 'theclockpoker.sqlite');
  const db = new Database(file);
  db.exec('CREATE TABLE legacy (id INTEGER PRIMARY KEY)');
  db.close();
  try {
    const opened = openDesktopDatabase(dir);
    opened.close();
    const backups = readdirSync(join(dir, 'backups'));
    assert.ok(backups.some((name) => name.startsWith('theclockpoker-001_init-')));
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

const SCHEMA_DIR_CREATOR = `
const { workerData } = require('node:worker_threads');
const { mkdtempSync } = require('node:fs');
const { join } = require('node:path');
const flag = new Int32Array(workerData.sab);
Atomics.store(flag, 0, 1);
Atomics.notify(flag, 0);
Atomics.wait(flag, 1, 0);
const created = mkdtempSync(join(workerData.sharedTmp, 'theclockpoker-schema-'));
workerData.port.postMessage(created);
Atomics.store(flag, 2, 1);
Atomics.notify(flag, 2);
`;

async function withSchemaDirCreator(sharedTmp: string, run: (create: () => string) => void): Promise<void> {
  const flag = new Int32Array(new SharedArrayBuffer(12));
  const { port1, port2 } = new MessageChannel();
  const worker = new Worker(SCHEMA_DIR_CREATOR, {
    eval: true,
    workerData: { sab: flag.buffer, sharedTmp, port: port2 },
    transferList: [port2],
  });
  let created: string | undefined;
  try {
    if (Atomics.wait(flag, 0, 0, 5000) === 'timed-out') {
      throw new Error('schema temp creator did not start');
    }
    run(() => {
      Atomics.store(flag, 1, 1);
      Atomics.notify(flag, 1);
      if (Atomics.wait(flag, 2, 0, 5000) === 'timed-out') {
        throw new Error('schema temp creator did not finish');
      }
      const received = receiveMessageOnPort(port1);
      if (received === undefined || typeof received.message !== 'string') {
        throw new Error('schema temp creator sent no path');
      }
      created = received.message;
      return created;
    });
  } finally {
    await worker.terminate();
    port1.close();
    if (created !== undefined) rmSync(created, { recursive: true, force: true });
  }
}

function withPrivateTempDir(run: (privateTmp: string) => void): void {
  const privateTmp = mkdtempSync(join(tmpdir(), 'theclockpoker-tmpdir-'));
  const previous = process.env.TMPDIR;
  process.env.TMPDIR = privateTmp;
  try {
    assert.equal(tmpdir(), privateTmp);
    run(privateTmp);
  } finally {
    if (previous === undefined) delete process.env.TMPDIR;
    else process.env.TMPDIR = previous;
    rmSync(privateTmp, { recursive: true, force: true });
  }
}

function schemaTempDirs(): Set<string> {
  return new Set(readdirSync(tmpdir()).filter((name) => name.startsWith('theclockpoker-schema-')));
}

function snapshot(dir: string): Record<string, string> {
  const out: Record<string, string> = {};
  for (const name of readdirSync(dir).sort()) {
    out[name] = readFileSync(join(dir, name)).toString('base64');
  }
  return out;
}
