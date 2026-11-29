#!/usr/bin/env node
/**
 * Start the packaged app against a temp THECLOCKPOKER_DATA_DIR.
 * It must listen on the two loopback ports only, serve /control and /display,
 * and read and write theclockpoker.sqlite in WAL mode, then exit.
 */
import { execFileSync, spawn } from 'node:child_process';
import { mkdtempSync, readdirSync, rmSync, statSync } from 'node:fs';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { getCurrentFuseWire } from '@electron/fuses';
import { createWindowsJob } from '../dist/src/desktop/windows-job.js';
import { PRODUCT_NAME } from '../dist/src/packaging/builder-config.js';
import { firstRunSmokeProblems } from '../dist/src/packaging/first-run-smoke.js';
import { fusesMatchAdr } from '../dist/src/packaging/fuses.js';
import { loopbackListeners, parseProcNet, wildcardListeners } from '../dist/src/packaging/listeners.js';
import { packagedStopFailure, windowsStopCommand } from '../dist/src/packaging/packaged-stop.js';

const root = join(import.meta.dirname, '..');
const outDir = join(root, 'out');
const located = locatePackaged(outDir);
if (!located) {
  console.error(`No packaged ${PRODUCT_NAME} binary under ${outDir}`);
  process.exit(1);
}

assertUnpackedNative(located.resources);
const wire = await getCurrentFuseWire(located.fusePath);
if (!fusesMatchAdr(wire)) {
  console.error('Packaged Electron fuses do not match the ADR 0002 table');
  console.error(JSON.stringify(wire));
  process.exit(1);
}

const localPort = await freePort();
const tunnelPort = await freePort();
const lanPort = await freePort();
const dataDir = mkdtempSync(join(tmpdir(), 'theclockpoker-pack-smoke-'));
const env = { ...process.env };
delete env.LAN;
env.THECLOCKPOKER_DATA_DIR = dataDir;
env.THECLOCKPOKER_LOCAL_PORT = String(localPort);
env.THECLOCKPOKER_TUNNEL_PORT = String(tunnelPort);
env.THECLOCKPOKER_LAN_PORT = String(lanPort);
env.ELECTRON_DISABLE_SANDBOX = '1';

const child = spawn(located.executable, ['--no-sandbox', '--disable-gpu', '--disable-dev-shm-usage'], {
  env,
  detached: process.platform !== 'win32',
  stdio: ['ignore', 'pipe', 'pipe'],
});
let output = '';
child.stdout?.on('data', (chunk) => {
  output += chunk.toString('utf8');
});
child.stderr?.on('data', (chunk) => {
  output += chunk.toString('utf8');
});

try {
  await waitForHttp(localPort, tunnelPort);
  const sockets = await listenSockets();
  const wild = wildcardListeners(sockets, [localPort, tunnelPort, lanPort]);
  if (wild.length > 0) {
    throw new Error(`packaged app listened on a wildcard address for ${wild.join(', ')}`);
  }
  const loop = loopbackListeners(sockets, [localPort, tunnelPort]);
  if (!loop.includes(localPort) || !loop.includes(tunnelPort)) {
    throw new Error(`expected loopback listeners on ${localPort} and ${tunnelPort}`);
  }
  await expectPage(localPort, '/control', 'High Hand Control');
  await expectPage(localPort, '/display', 'High Hand Display');
  await expectSqlite(dataDir);
  assertWindowsJob();
  const smokeProblems = firstRunSmokeProblems({
    output,
    commands: descendantCommands(child.pid),
  });
  if (smokeProblems.length > 0) throw new Error(smokeProblems.join('; '));
  const status = await stop(child);
  const failure = packagedStopFailure(status);
  if (failure) throw new Error(failure);
  console.log(`packaged smoke ok ${localPort} ${tunnelPort}`);
} catch (error) {
  console.error(output.slice(-4000));
  console.error(error instanceof Error ? error.message : error);
  await stop(child);
  process.exit(1);
} finally {
  rmSync(dataDir, { recursive: true, force: true });
}

function locatePackaged(dir) {
  const apps = [];
  const bins = [];
  walk(dir, (file, info) => {
    if (info.isDirectory() && file.endsWith(`${join('Contents')}`) === false && file.endsWith('.app')) {
      apps.push(file);
    }
    const base = file.split(/[/\\]/).pop();
    if (base === PRODUCT_NAME || base === `${PRODUCT_NAME}.exe`) bins.push(file);
  });
  const app = apps.find((file) => file.endsWith(`${PRODUCT_NAME}.app`));
  if (app) {
    return {
      executable: join(app, 'Contents', 'MacOS', PRODUCT_NAME),
      resources: join(app, 'Contents', 'Resources'),
      fusePath: app,
    };
  }
  const executable = bins.find((file) => !file.includes(`${join('MacOS')}`));
  if (!executable) return null;
  const resources = join(executable, '..', 'resources');
  return { executable, resources, fusePath: executable };
}

function walk(dir, visit) {
  let entries = [];
  try {
    entries = readdirSync(dir);
  } catch {
    return;
  }
  for (const name of entries) {
    const file = join(dir, name);
    let info;
    try {
      info = statSync(file);
    } catch {
      continue;
    }
    visit(file, info);
    if (info.isDirectory() && !name.endsWith('.app')) walk(file, visit);
  }
}

function assertUnpackedNative(resources) {
  const unpacked = join(resources, 'app.asar.unpacked', 'node_modules');
  const sqlite = findFile(join(unpacked, 'better-sqlite3'), (name) => name.endsWith('.node'));
  const koffi = findFile(join(unpacked, 'koffi'), () => true);
  if (!sqlite) throw new Error('better-sqlite3 was not unpacked from the asar');
  if (!koffi) throw new Error('koffi was not unpacked from the asar');
}

function findFile(dir, match) {
  const stack = [dir];
  while (stack.length > 0) {
    const current = stack.pop();
    if (!current) continue;
    let entries = [];
    try {
      entries = readdirSync(current);
    } catch {
      continue;
    }
    for (const name of entries) {
      const file = join(current, name);
      let info;
      try {
        info = statSync(file);
      } catch {
        continue;
      }
      if (info.isDirectory()) stack.push(file);
      else if (match(name)) return file;
    }
  }
  return null;
}

function freePort() {
  return new Promise((resolve, reject) => {
    const server = createServer();
    server.once('error', reject);
    server.listen(0, '127.0.0.1', () => {
      const address = server.address();
      const port = address && typeof address === 'object' ? address.port : 0;
      server.close(() => resolve(port));
    });
  });
}

async function waitForHttp(localPort, tunnelPort) {
  const deadline = Date.now() + 45_000;
  let last = '';
  while (Date.now() < deadline) {
    if (childGone()) throw new Error('packaged app exited before it listened');
    try {
      const control = await fetch(`http://127.0.0.1:${localPort}/control`);
      const display = await fetch(`http://127.0.0.1:${tunnelPort}/`, { headers: { host: 'clock.example.com' } });
      if (control.status === 200) return;
      last = `control ${control.status} tunnel ${display.status}`;
    } catch (error) {
      last = error instanceof Error ? error.message : 'not listening';
    }
    await new Promise((resolve) => setTimeout(resolve, 250));
  }
  throw new Error(`timed out waiting for the packaged app (${last})`);
}

function assertWindowsJob() {
  const job = createWindowsJob();
  if (process.platform === 'win32') {
    if (!job) throw new Error('createWindowsJob() returned null on win32');
    job.close();
    return;
  }
  if (job !== null) {
    job.close();
    throw new Error('createWindowsJob() returned non-null off win32');
  }
}

function descendantCommands(pid) {
  if (!pid) return [];
  const children = new Map();
  for (const row of processRows()) {
    const list = children.get(row.ppid) ?? [];
    list.push(row);
    children.set(row.ppid, list);
  }
  const commands = [];
  const stack = [pid];
  const seen = new Set();
  while (stack.length > 0) {
    const current = stack.pop();
    for (const row of children.get(current) ?? []) {
      if (seen.has(row.pid)) continue;
      seen.add(row.pid);
      commands.push(row.command);
      stack.push(row.pid);
    }
  }
  return commands;
}

function processRows() {
  if (process.platform === 'win32') {
    const text = execFileSync(
      'powershell.exe',
      [
        '-NoProfile',
        '-Command',
        'Get-CimInstance Win32_Process | ForEach-Object { $_.ProcessId.ToString() + "`t" + $_.ParentProcessId.ToString() + "`t" + [string]$_.CommandLine }',
      ],
      { encoding: 'utf8' },
    );
    const rows = [];
    for (const line of text.split(/\r?\n/)) {
      const parts = line.split('\t');
      if (parts.length < 3) continue;
      const pid = Number(parts[0]);
      const ppid = Number(parts[1]);
      if (!pid || !ppid) continue;
      rows.push({ pid, ppid, command: parts.slice(2).join('\t') });
    }
    return rows;
  }
  const text = execFileSync('ps', ['-ax', '-o', 'pid=,ppid=,command='], { encoding: 'utf8' });
  const rows = [];
  for (const line of text.split('\n')) {
    const match = /^\s*(\d+)\s+(\d+)\s+(.*)$/.exec(line);
    if (!match) continue;
    rows.push({ pid: Number(match[1]), ppid: Number(match[2]), command: match[3] });
  }
  return rows;
}

function childGone() {
  return child.exitCode !== null || child.signalCode !== null;
}

async function expectPage(port, path, snippet) {
  const response = await fetch(`http://127.0.0.1:${port}${path}`, {
    headers: { host: `127.0.0.1:${port}` },
  });
  const body = await response.text();
  if (response.status !== 200 || !body.includes(snippet)) {
    throw new Error(`${path} returned ${response.status}`);
  }
}

async function expectSqlite(dataDir) {
  const Database = (await import('better-sqlite3')).default;
  const file = join(dataDir, 'theclockpoker.sqlite');
  const db = new Database(file);
  try {
    db.pragma('busy_timeout = 5000');
    const mode = db.pragma('journal_mode', { simple: true });
    if (mode !== 'wal') throw new Error(`journal_mode is ${mode}`);
    const migration = db.prepare('SELECT name FROM schema_migrations WHERE name = ?').get('001_init.sql');
    if (!migration) throw new Error('theclockpoker.sqlite has no schema migration');
    db.exec('CREATE TABLE IF NOT EXISTS packaged_smoke (id INTEGER PRIMARY KEY, note TEXT)');
    db.prepare('INSERT INTO packaged_smoke (note) VALUES (?)').run('ok');
    const row = db.prepare('SELECT note FROM packaged_smoke WHERE note = ?').get('ok');
    if (!row || row.note !== 'ok') throw new Error('theclockpoker.sqlite write was not read back');
  } finally {
    db.close();
  }
}

async function listenSockets() {
  if (process.platform === 'linux') {
    const { readFileSync } = await import('node:fs');
    const sockets = [];
    for (const [name, ipv6] of [['/proc/net/tcp', false], ['/proc/net/tcp6', true]]) {
      try {
        sockets.push(...parseProcNet(readFileSync(name, 'utf8'), ipv6));
      } catch {
        /* one table can be absent */
      }
    }
    return sockets;
  }
  if (process.platform === 'darwin') {
    const { execFileSync } = await import('node:child_process');
    const text = execFileSync('lsof', ['-nP', '-iTCP', '-sTCP:LISTEN'], { encoding: 'utf8' });
    const sockets = [];
    for (const line of text.split('\n').slice(1)) {
      const match = line.match(/TCP\s+(\S+):(\d+)\s+\(LISTEN\)/);
      if (!match) continue;
      sockets.push({ address: match[1] === '*' ? '0.0.0.0' : match[1], port: Number(match[2]) });
    }
    return sockets;
  }
  const { execFileSync } = await import('node:child_process');
  const text = execFileSync('netstat', ['-ano', '-p', 'tcp'], { encoding: 'utf8' });
  const sockets = [];
  for (const line of text.split('\n')) {
    const match = line.match(/^\s*TCP\s+(\S+):(\d+)\s+\S+\s+LISTENING/i);
    if (!match) continue;
    const address = match[1] === '0.0.0.0' || match[1] === '[::]' ? (match[1] === '[::]' ? '::' : '0.0.0.0') : match[1];
    sockets.push({ address, port: Number(match[2]) });
  }
  return sockets;
}

function stop(proc) {
  return new Promise((resolve) => {
    if (proc.exitCode !== null || proc.signalCode !== null) {
      resolve(proc.exitCode);
      return;
    }
    const timer = setTimeout(() => {
      kill(proc, true);
      resolve(proc.exitCode ?? 1);
    }, 15_000);
    proc.once('exit', (code) => {
      clearTimeout(timer);
      resolve(code);
    });
    kill(proc, false);
  });
}

function kill(proc, force) {
  try {
    if (process.platform === 'win32') {
      const command = windowsStopCommand(proc.pid ?? 0, force);
      const stopper = spawn(command.file, command.args, { stdio: 'ignore', windowsHide: true });
      stopper.on('error', () => {});
      return;
    }
    process.kill(-(proc.pid ?? 0), force ? 'SIGKILL' : 'SIGTERM');
  } catch {
    try {
      proc.kill(force ? 'SIGKILL' : 'SIGTERM');
    } catch {
      /* already gone */
    }
  }
}
