import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdtempSync, readFileSync, readdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import Database from 'better-sqlite3';

const root = join(import.meta.dirname, '..', '..');

test('the CLI refuses a newer schema, exits non-zero, and leaves the database bytes unchanged', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'theclockpoker-cli-schema-'));
  const file = join(dir, 'clock.db');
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
  const port = String(20000 + Math.floor(Math.random() * 20000));
  const env: NodeJS.ProcessEnv = { ...process.env, THECLOCKPOKER_DATA_DIR: dir, PORT: port };
  delete env.LAN;
  const child = spawn(process.execPath, [join(root, 'dist', 'src', 'server.js')], {
    env,
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  let output = '';
  child.stdout?.on('data', (chunk: Buffer) => {
    output += chunk.toString('utf8');
  });
  child.stderr?.on('data', (chunk: Buffer) => {
    output += chunk.toString('utf8');
  });
  try {
    const code = await new Promise<number | null>((resolve, reject) => {
      const timer = setTimeout(() => {
        child.kill('SIGKILL');
        resolve(null);
      }, 8000);
      child.on('error', (error) => {
        clearTimeout(timer);
        reject(error);
      });
      child.on('exit', (status) => {
        clearTimeout(timer);
        resolve(status);
      });
    });
    assert.notEqual(code, 0);
    assert.notEqual(code, null);
    assert.ok(output.includes(`The database was written by a newer version. Data folder: ${dir}`), output);
    assert.deepEqual(snapshot(dir), before);
  } finally {
    if (child.exitCode === null && child.signalCode === null) child.kill('SIGKILL');
    rmSync(dir, { recursive: true, force: true });
  }
});

function snapshot(dir: string): Record<string, string> {
  const out: Record<string, string> = {};
  for (const name of readdirSync(dir).sort()) {
    out[name] = readFileSync(join(dir, name)).toString('base64');
  }
  return out;
}
