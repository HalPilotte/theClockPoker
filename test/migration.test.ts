import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { migrate, openDatabase, seed } from '../src/db.js';

test('migration applies on a fresh database', () => {
  const dir = mkdtempSync(join(tmpdir(), 'theclockpoker-mig-'));
  try {
    const db = openDatabase(join(dir, 'clock.db'));
    assert.equal(db.pragma('journal_mode', { simple: true }), 'wal');
    assert.equal(db.pragma('synchronous', { simple: true }), 2);
    migrate(db);
    migrate(db);
    const names = (db.prepare(`SELECT name FROM sqlite_master WHERE type = 'table'`).all() as { name: string }[]).map(
      (row) => row.name,
    );
    for (const name of ['sessions', 'settings', 'history', 'live', 'schema_migrations']) {
      assert.ok(names.includes(name), name);
    }
    const columns = db.prepare(`PRAGMA table_info(sessions)`).all() as { name: string }[];
    assert.equal(columns.some((column) => column.name === 'lan'), false);
    seed(db);
    seed(db);
    const sessions = db.prepare(`SELECT name, start_hhmm, end_hhmm, interval_min, payout FROM sessions ORDER BY start_hhmm`).all() as {
      name: string;
      start_hhmm: string;
      end_hhmm: string;
      interval_min: number;
      payout: number;
    }[];
    assert.deepEqual(
      sessions.map((session) => [session.name, session.start_hhmm, session.end_hhmm, session.interval_min, session.payout]),
      [
        ['Early Bird High Hands', '09:00', '12:00', 20, 100],
        ['Daily High Hand', '12:00', '23:00', 30, 200],
      ],
    );
    db.close();
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('sqlite settings transaction keeps the previous value when the write aborts', () => {
  const dir = mkdtempSync(join(tmpdir(), 'theclockpoker-tx-'));
  try {
    const db = openDatabase(join(dir, 'clock.db'));
    migrate(db);
    seed(db);
    db.prepare(`UPDATE settings SET value = '0' WHERE key = 'sound_enabled'`).run();
    assert.throws(() => {
      const run = db.transaction(() => {
        db.prepare(`UPDATE settings SET value = '1' WHERE key = 'sound_enabled'`).run();
        throw new Error('killed');
      });
      run();
    });
    const previous = db.prepare(`SELECT value FROM settings WHERE key = 'sound_enabled'`).get() as { value: string };
    assert.equal(previous.value, '0');
    const run = db.transaction(() => {
      db.prepare(`UPDATE settings SET value = '1' WHERE key = 'sound_enabled'`).run();
    });
    run();
    const next = db.prepare(`SELECT value FROM settings WHERE key = 'sound_enabled'`).get() as { value: string };
    assert.equal(next.value, '1');
    db.close();
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
