import { chmodSync, copyFileSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { randomUUID } from 'node:crypto';
import Database from 'better-sqlite3';

const MIGRATION_NAME = '001_init.sql';

const SEED = [
  { name: 'Early Bird High Hands', start: '09:00', end: '12:00', intervalMin: 20, payout: 100 },
  { name: 'Daily High Hand', start: '12:00', end: '23:00', intervalMin: 30, payout: 200 },
] as const;

export function migrationSqlPath(): string {
  return fileURLToPath(new URL('../migrations/001_init.sql', import.meta.url));
}

export function shippedMigrationNames(): readonly string[] {
  return readdirSync(dirname(migrationSqlPath()))
    .filter((name) => name.endsWith('.sql'))
    .sort();
}

const SCHEMA_READ_TMP_PREFIX = 'theclockpoker-schema-';

export function assertSchemaNotNewer(file: string, dataDir: string): void {
  if (!existsSync(file)) return;
  const names = readStoredMigrationNames(file);
  if (names === null) return;
  const known = new Set(shippedMigrationNames());
  if (names.some((name) => !known.has(name))) {
    throw new Error(`The database was written by a newer version. Data folder: ${dataDir}`);
  }
}

export function openSchemaCopy(file: string): { db: Database.Database; close(): void } {
  const dir = mkdtempSync(join(tmpdir(), SCHEMA_READ_TMP_PREFIX));
  try {
    chmodSync(dir, 0o700);
    const copy = join(dir, 'db');
    copyFileSync(file, copy);
    for (const suffix of ['-wal', '-shm']) {
      const sidecar = `${file}${suffix}`;
      if (existsSync(sidecar)) copyFileSync(sidecar, `${copy}${suffix}`);
    }
    const db = new Database(copy, { readonly: true, fileMustExist: true });
    let closed = false;
    return {
      db,
      close() {
        if (closed) return;
        closed = true;
        db.close();
        rmSync(dir, { recursive: true, force: true });
      },
    };
  } catch (error) {
    rmSync(dir, { recursive: true, force: true });
    throw error;
  }
}

function readStoredMigrationNames(file: string): string[] | null {
  const snap = openSchemaCopy(file);
  try {
    const table = snap.db
      .prepare(`SELECT name FROM sqlite_master WHERE type = 'table' AND name = 'schema_migrations'`)
      .get();
    if (!table) return null;
    const rows = snap.db.prepare('SELECT name FROM schema_migrations').all() as { name: string }[];
    return rows.map((row) => row.name);
  } finally {
    snap.close();
  }
}

export function openDatabase(file: string): Database.Database {
  mkdirSync(dirname(file), { recursive: true, mode: 0o700 });
  const db = new Database(file);
  db.pragma('journal_mode = WAL');
  db.pragma('synchronous = FULL');
  db.pragma('busy_timeout = 5000');
  return db;
}

export function migrate(db: Database.Database, sqlPath = migrationSqlPath()): void {
  db.exec(`CREATE TABLE IF NOT EXISTS schema_migrations (
    id INTEGER PRIMARY KEY,
    name TEXT NOT NULL UNIQUE,
    applied_at TEXT NOT NULL
  )`);
  const existing = db.prepare('SELECT name FROM schema_migrations WHERE name = ?').get(MIGRATION_NAME) as
    | { name: string }
    | undefined;
  if (existing) return;
  const sql = readFileSync(sqlPath, 'utf8');
  const run = db.transaction(() => {
    db.exec(sql);
    db.prepare('INSERT INTO schema_migrations (name, applied_at) VALUES (?, ?)').run(
      MIGRATION_NAME,
      new Date().toISOString(),
    );
  });
  run();
}

export function ensureLiveRow(db: Database.Database): void {
  const row = db.prepare('SELECT id FROM live WHERE id = 1').get();
  if (row) return;
  db.prepare(
    `INSERT INTO live (id, phase, flush, logged, chime_fired) VALUES (1, 'blank', 0, 0, 0)`,
  ).run();
}

export function seed(db: Database.Database): void {
  const ready = db.prepare(`SELECT value FROM settings WHERE key = 'initialized'`).get() as
    | { value: string }
    | undefined;
  if (ready) return;
  const run = db.transaction(() => {
    const insert = db.prepare(
      `INSERT INTO sessions (id, name, start_hhmm, end_hhmm, interval_min, payout) VALUES (?, ?, ?, ?, ?, ?)`,
    );
    for (const session of SEED) {
      insert.run(randomUUID(), session.name, session.start, session.end, session.intervalMin, session.payout);
    }
    db.prepare(`INSERT INTO settings (key, value) VALUES ('initialized', '1')`).run();
    db.prepare(`INSERT INTO settings (key, value) VALUES ('sound_enabled', '1')`).run();
    db.prepare(
      `INSERT INTO live (id, phase, flush, logged, chime_fired) VALUES (1, 'blank', 0, 0, 0)`,
    ).run();
  });
  run();
}
