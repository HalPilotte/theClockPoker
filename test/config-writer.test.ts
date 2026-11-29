import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import Database from 'better-sqlite3';
import { existsSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { bootDesktopIpc, configFile, requireDesktopSqlite, writeConfigObject } from '../src/config-file.js';
import { openDesktopDatabase } from '../src/desktop/database.js';
import { DialogService } from '../src/desktop/dialogs.js';
import { readPin, saveDesktopPin, verifyPin } from '../src/pin.js';
import { createApp, ensurePin, type Log } from '../src/server.js';
import { cliBindFailure, fixedPorts } from './helpers/fixed-ports.js';

const root = join(import.meta.dirname, '..', '..');
const WRITER = 'src/config-file.ts';
const silent: Log = { info() {}, warn() {}, error() {} };

test('SEC-17 writeConfigObject refuses in the desktop process when sqlite is absent', () => {
  const dir = mkdtempSync(join(tmpdir(), 'theclockpoker-helper-'));
  const config = join(dir, 'config.json');
  requireDesktopSqlite();
  try {
    assert.throws(() => writeConfigObject(config, { canary: true }), /theclockpoker\.sqlite/);
    assert.equal(existsSync(config), false);
  } finally {
    requireDesktopSqlite(false);
    rmSync(dir, { recursive: true, force: true });
  }
});

test('SEC-17 pin:set writes config.json only through writeConfigObject', () => {
  assertOnlyWriter('pin', (service) => {
    assert.equal(service.setPin(1, '135790', '135790').ok, true);
  }, (text) => {
    assert.equal(JSON.parse(text).scrypt === undefined, false);
  });
});

test('SEC-17 tunnel:set writes config.json only through writeConfigObject', () => {
  assertOnlyWriter('tunnel', (service) => {
    assert.equal(service.setTunnel(1, { teamDomain: 'room', audience: 'aud1', displayPublic: false }).ok, true);
  }, (text) => {
    assert.equal(JSON.parse(text).teamDomain, 'room');
  });
});

test('SEC-17 display:setPublicBypass writes config.json only through writeConfigObject', () => {
  assertOnlyWriter('tunnel', (service) => {
    assert.equal(service.setPublicBypass(1, true).ok, true);
  }, (text) => {
    assert.equal(JSON.parse(text).tunnel_display_public, true);
  });
});

test('only writeConfigObject writes the config path', () => {
  const writeNames = [
    'writeFile', 'writeFileSync', 'appendFile', 'appendFileSync',
    'rename', 'renameSync', 'copyFile', 'copyFileSync', 'cpSync',
    'createWriteStream', 'openSync', 'writeSync', 'atomicWriteFile',
  ];
  const pathMark = /config\.json|configFile\s*\(|\bconfigPath\b|\bpinPath\b/;
  const hits: string[] = [];
  for (const file of walk(join(root, 'src'))) {
    const rel = file.slice(root.length + 1);
    if (rel === WRITER) continue;
    const source = readFileSync(file, 'utf8');
    for (const name of writeNames) {
      for (const call of callTexts(source, name)) {
        if (pathMark.test(call)) hits.push(`${rel}: ${call.slice(0, 120)}`);
      }
    }
  }
  assert.deepEqual(hits, []);
  const writer = readFileSync(join(root, WRITER), 'utf8');
  assert.match(writer, /export function writeConfigObject\(/);
  assert.match(writer, /atomicWriteFile\(configPath/);
});

test('desktop bootstrap enables the sqlite precondition before IPC handlers register', () => {
  const dir = mkdtempSync(join(tmpdir(), 'theclockpoker-boot-'));
  const config = join(dir, 'config.json');
  const main = readFileSync(join(root, 'src/desktop/main.ts'), 'utf8');
  const bootAt = main.indexOf('bootDesktopIpc(');
  const handleAt = main.indexOf('ipcMain.handle(');
  assert.ok(bootAt !== -1 && handleAt !== -1 && bootAt < handleAt);
  assert.equal(main.slice(0, bootAt).includes('ipcMain.handle('), false);
  try {
    writeConfigObject(config, { before: true });
    assert.equal(existsSync(config), true);
    rmSync(config);
    const order: string[] = [];
    bootDesktopIpc(() => {
      order.push('register');
      assert.throws(() => writeConfigObject(config, { during: true }), /theclockpoker\.sqlite/);
      assert.equal(existsSync(config), false);
      order.push('refused');
    });
    assert.deepEqual(order, ['register', 'refused']);
  } finally {
    requireDesktopSqlite(false);
    rmSync(dir, { recursive: true, force: true });
  }
});

test('CLI ensurePin writes config.json beside clock.db with no sqlite', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'theclockpoker-cli-start-'));
  const config = join(dir, 'config.json');
  requireDesktopSqlite(false);
  try {
    writeFileSync(join(dir, 'clock.db'), Buffer.alloc(0));
    await ensurePin(config, silent, async () => '135790', true);
    assert.equal(existsSync(join(dir, 'theclockpoker.sqlite')), false);
    assert.equal(existsSync(config), true);
    assert.equal(verifyPin('135790', readPin(config)!), true);
    const app = createApp({ dataDir: dir, lan: false, port: 0, log: silent });
    try {
      app.setPin('246801');
      assert.equal(verifyPin('246801', readPin(config)!), true);
      assert.equal(existsSync(join(dir, 'theclockpoker.sqlite')), false);
    } finally {
      await app.close();
    }
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('CLI main() writes config.json beside clock.db and does not refuse', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'theclockpoker-cli-main-'));
  const database = new Database(join(dir, 'clock.db'));
  database.close();
  const port = String(fixedPorts.cliConfigWriter);
  const server = join(import.meta.dirname, '..', 'src', 'server.js');
  const script = `
import os, pty, select, signal, sys, time
master, slave = pty.openpty()
env = os.environ.copy()
env['THECLOCKPOKER_DATA_DIR'] = sys.argv[1]
env['PORT'] = sys.argv[2]
argv = [sys.argv[3], sys.argv[4]]
pid = os.fork()
if pid == 0:
    os.setsid()
    os.dup2(slave, 0)
    os.dup2(slave, 1)
    os.dup2(slave, 2)
    os.close(master)
    os.close(slave)
    os.execvpe(argv[0], argv, env)
os.close(slave)
out = b''
deadline = time.time() + 20
sent = False
while time.time() < deadline:
    ready, _, _ = select.select([master], [], [], 0.2)
    if not ready:
        continue
    try:
        chunk = os.read(master, 8192)
    except OSError:
        break
    if not chunk:
        break
    out += chunk
    if not sent and b'It will not be shown:' in out:
        for ch in b'135790\\r':
            os.write(master, bytes([ch]))
            time.sleep(0.05)
        sent = True
    if b'Bound:' in out or b'Refusing to write config.json' in out:
        break
os.kill(pid, signal.SIGTERM)
time.sleep(0.4)
try:
    os.kill(pid, signal.SIGKILL)
except OSError:
    pass
try:
    os.waitpid(pid, 0)
except ChildProcessError:
    pass
os.close(master)
sys.stdout.buffer.write(out)
`;
  const child = spawn('python3', ['-c', script, dir, port, process.execPath, server], {
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  let output = '';
  child.stdout.on('data', (chunk: Buffer) => { output += chunk.toString('utf8'); });
  child.stderr.on('data', (chunk: Buffer) => { output += chunk.toString('utf8'); });
  try {
    const code = await new Promise<number | null>((resolve, reject) => {
      const timer = setTimeout(() => {
        child.kill('SIGKILL');
        reject(new Error(`CLI pty helper hung\n${output}`));
      }, 25000);
      child.on('exit', (status) => {
        clearTimeout(timer);
        resolve(status);
      });
    });
    assert.equal(code, 0);
    if (!output.includes(`Bound: http://127.0.0.1:${fixedPorts.cliConfigWriter}`)) {
      assert.fail(cliBindFailure(fixedPorts.cliConfigWriter, output));
    }
    assert.equal(output.includes('Refusing to write config.json'), false);
    assert.equal(existsSync(join(dir, 'config.json')), true);
    assert.equal(existsSync(join(dir, 'theclockpoker.sqlite')), false);
    assert.equal(verifyPin('135790', readPin(join(dir, 'config.json'))!), true);
  } finally {
    if (child.exitCode === null) child.kill('SIGKILL');
    rmSync(dir, { recursive: true, force: true });
  }
});

test('CLI ensurePin still writes config.json when theclockpoker.sqlite exists', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'theclockpoker-cli-sqlite-'));
  const config = join(dir, 'config.json');
  requireDesktopSqlite(false);
  try {
    writeFileSync(join(dir, 'clock.db'), Buffer.alloc(0));
    writeFileSync(join(dir, 'theclockpoker.sqlite'), Buffer.from('present'));
    await ensurePin(config, silent, async () => '135790', true);
    assert.equal(existsSync(config), true);
    assert.equal(verifyPin('135790', readPin(config)!), true);
    assert.equal(readFileSync(join(dir, 'theclockpoker.sqlite'), 'utf8'), 'present');
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

function assertOnlyWriter(
  kind: 'pin' | 'tunnel',
  invoke: (service: DialogService) => void,
  landed: (text: string) => void,
): void {
  const dir = mkdtempSync(join(tmpdir(), 'theclockpoker-ipc-'));
  const config = join(dir, 'config.json');
  const db = openDesktopDatabase(dir);
  requireDesktopSqlite();
  const original = configFile.writeConfigObject;
  let calls = 0;
  configFile.writeConfigObject = () => {
    calls += 1;
  };
  try {
    const service = desktopDialog(dir);
    service.open(kind, 1);
    invoke(service);
    assert.equal(calls, 1);
    assert.equal(existsSync(config), false);
    configFile.writeConfigObject = original;
    invoke(service);
    assert.equal(existsSync(config), true);
    landed(readFileSync(config, 'utf8'));
  } finally {
    configFile.writeConfigObject = original;
    requireDesktopSqlite(false);
    db.close();
    rmSync(dir, { recursive: true, force: true });
  }
}

function desktopDialog(dir: string): DialogService {
  return new DialogService({
    platform: 'linux',
    dataDir: dir,
    configPath: join(dir, 'config.json'),
    safeStorage: {
      isEncryptionAvailable: () => false,
      encryptString: () => Buffer.from('unused'),
    },
    applyAcl() {},
    stopChild() {},
    setPin(pin, hooks) {
      saveDesktopPin(join(dir, 'config.json'), pin, hooks);
    },
    clearHardStops() {},
    reloadTunnelConfig() {},
    getTunnelConfig: () => ({ teamDomain: '', audienceTag: '', displayPublic: false }),
  });
}

function walk(dir: string): string[] {
  const out: string[] = [];
  for (const name of readdirSync(dir)) {
    const full = join(dir, name);
    if (statSync(full).isDirectory()) out.push(...walk(full));
    else if (name.endsWith('.ts')) out.push(full);
  }
  return out;
}

function callTexts(source: string, name: string): string[] {
  const found: string[] = [];
  const pattern = new RegExp(`\\b${name}\\s*\\(`, 'g');
  for (const match of source.matchAll(pattern)) {
    const start = match.index ?? 0;
    const open = source.indexOf('(', start);
    let depth = 0;
    let end = open;
    for (let index = open; index < source.length; index += 1) {
      const char = source[index];
      if (char === '(') depth += 1;
      else if (char === ')') {
        depth -= 1;
        if (depth === 0) {
          end = index;
          break;
        }
      }
    }
    found.push(source.slice(start, end + 1));
  }
  return found;
}
