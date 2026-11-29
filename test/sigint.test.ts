import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { savePin } from '../src/pin.js';
import { cliBindFailure, fixedPorts } from './helpers/fixed-ports.js';

const py = `
import os, pty, select, signal, sys, time
port, data, root, node, server = sys.argv[1:6]
pid, fd = pty.fork()
if pid == 0:
    os.environ['PORT'] = port
    os.environ['THECLOCKPOKER_DATA_DIR'] = data
    os.chdir(root)
    os.execv(node, [node, server])
buf = b''
deadline = time.time() + 20
while time.time() < deadline and b'Bound:' not in buf:
    ready, _, _ = select.select([fd], [], [], 0.2)
    if not ready:
        continue
    try:
        chunk = os.read(fd, 4096)
    except OSError:
        break
    if not chunk:
        break
    buf += chunk
if f'Bound: http://127.0.0.1:{port}'.encode() not in buf:
    try:
        os.kill(pid, signal.SIGKILL)
    except OSError:
        pass
    sys.stderr.buffer.write(buf)
    sys.exit(2)
os.kill(pid, signal.SIGINT)
started = time.time()
while time.time() - started < 3:
    wpid, status = os.waitpid(pid, os.WNOHANG)
    if wpid:
        sys.exit(0)
    time.sleep(0.05)
try:
    os.kill(pid, signal.SIGKILL)
except OSError:
    pass
sys.exit(3)
`;

test('one SIGINT exits while the reset line reader is active', async () => {
  const root = join(import.meta.dirname, '..', '..');
  const dataDir = mkdtempSync(join(tmpdir(), 'theclockpoker-sigint-'));
  savePin(join(dataDir, 'config.json'), '135790');
  const port = String(fixedPorts.cliSigint);
  let output = '';
  try {
    const child = spawn(
      'python3',
      ['-c', py, port, dataDir, root, process.execPath, join(root, 'dist', 'src', 'server.js')],
      { stdio: ['ignore', 'pipe', 'pipe'] },
    );
    child.stdout?.on('data', (chunk: Buffer) => { output += chunk.toString('utf8'); });
    child.stderr?.on('data', (chunk: Buffer) => { output += chunk.toString('utf8'); });
    const code = await new Promise<number>((resolve, reject) => {
      const timer = setTimeout(() => {
        child.kill('SIGKILL');
        reject(new Error(cliBindFailure(fixedPorts.cliSigint, output || 'exited before Bound:')));
      }, 25000);
      child.on('error', (error) => {
        clearTimeout(timer);
        reject(error);
      });
      child.on('exit', (status) => {
        clearTimeout(timer);
        resolve(status ?? 1);
      });
    });
    if (code !== 0) assert.fail(cliBindFailure(fixedPorts.cliSigint, output || `exit ${code} before Bound:`));
  } finally {
    rmSync(dataDir, { recursive: true, force: true });
  }
});
