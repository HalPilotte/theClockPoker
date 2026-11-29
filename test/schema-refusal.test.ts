import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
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
  const before = schemaTempDirs();
  try {
    assert.throws(() => assertSchemaNotNewer(file, dir));
    const added = [...schemaTempDirs()].filter((name) => !before.has(name));
    assert.deepEqual(added, []);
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
