'use strict';

const { app } = require('electron');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

app.disableHardwareAcceleration();

app.whenReady().then(() => {
  const Database = require('better-sqlite3');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'theclockpoker-electron-'));
  const file = path.join(dir, 'theclockpoker.sqlite');
  const db = new Database(file);
  db.pragma('journal_mode = WAL');
  db.pragma('foreign_keys = ON');
  db.pragma('busy_timeout = 5000');
  db.exec('CREATE TABLE smoke (id INTEGER PRIMARY KEY, name TEXT)');
  db.prepare('INSERT INTO smoke (name) VALUES (?)').run('ok');
  const row = db.prepare('SELECT name FROM smoke WHERE id = 1').get();
  const report = {
    electron: process.versions.electron,
    node: process.versions.node,
    modules: process.versions.modules,
    file,
    row,
    journal_mode: db.pragma('journal_mode', { simple: true }),
    foreign_keys: db.pragma('foreign_keys', { simple: true }),
    busy_timeout: db.pragma('busy_timeout', { simple: true }),
  };
  db.close();
  process.stdout.write(`${JSON.stringify(report)}\n`);
  app.exit(0);
}).catch((error) => {
  process.stderr.write(`${error && error.stack ? error.stack : error}\n`);
  app.exit(1);
});
