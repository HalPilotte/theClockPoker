import { chmodSync, copyFileSync, existsSync, mkdirSync } from 'node:fs';
import { basename, join } from 'node:path';
import type Database from 'better-sqlite3';
import { assertSchemaNotNewer, ensureLiveRow, migrate, openDatabase } from '../db.js';
import { assertNoTrialFiles } from './data-dir.js';

const MIGRATION_NAME = '001_init.sql';

export function desktopDatabasePath(dataDir: string): string {
  return join(dataDir, 'theclockpoker.sqlite');
}

export function openDesktopDatabase(dataDir: string, platform = process.platform): Database.Database {
  assertNoTrialFiles(dataDir, platform);
  const file = desktopDatabasePath(dataDir);
  if (basename(file) === 'clock.db') throw new Error('Refusing to open clock.db');
  assertSchemaNotNewer(file, dataDir);
  const existed = existsSync(file);
  const db = openDatabase(file);
  db.pragma('foreign_keys = ON');
  if (existed && !migrationApplied(db)) backupBeforeMigration(db, dataDir, file);
  migrate(db);
  ensureLiveRow(db);
  return db;
}

function migrationApplied(db: Database.Database): boolean {
  const table = db
    .prepare(`SELECT name FROM sqlite_master WHERE type = 'table' AND name = 'schema_migrations'`)
    .get();
  if (!table) return false;
  const row = db.prepare('SELECT name FROM schema_migrations WHERE name = ?').get(MIGRATION_NAME);
  return Boolean(row);
}

function backupBeforeMigration(db: Database.Database, dataDir: string, file: string): void {
  db.pragma('wal_checkpoint(TRUNCATE)');
  const dir = join(dataDir, 'backups');
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  const stamp = new Date().toISOString().replace(/\.\d{3}Z$/, 'Z').replace(/[-:]/g, '');
  const dest = join(dir, `theclockpoker-001_init-${stamp}.sqlite`);
  copyFileSync(file, dest);
  chmodSync(dest, 0o600);
}
