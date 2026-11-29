import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import test from 'node:test';
import {
  CONTROLLER_WINDOW_TITLE,
  packagedStopFailure,
  windowsStopCommand,
} from '../src/packaging/packaged-stop.js';

const root = join(import.meta.dirname, '..', '..');

test('a graceful windows stop closes the controller and does not taskkill the helper tree', () => {
  const graceful = windowsStopCommand(51757, false);
  assert.equal(graceful.file, 'powershell.exe');
  assert.deepEqual(graceful.args.slice(0, 3), ['-NoProfile', '-NonInteractive', '-Command']);
  const script = graceful.args[3] ?? '';
  assert.match(script, /\$targetPid = 51757\b/);
  assert.match(script, new RegExp(`'${CONTROLLER_WINDOW_TITLE}'`));
  assert.match(script, /PostMessage\(hWnd, 0x0010,/);
  assert.equal(script.includes('/t'), false);
  assert.match(script, /if \(\$posted -lt 1\) \{ exit 1 \}/);
  assert.deepEqual(windowsStopCommand(51757, true), {
    file: 'taskkill',
    args: ['/pid', '51757', '/t', '/f'],
  });
  assert.throws(() => windowsStopCommand(0, false), /positive integer/);
  assert.throws(() => windowsStopCommand(1.5, true), /positive integer/);
});

test('a clean stop still rejects exit code 1', () => {
  assert.equal(packagedStopFailure(0), null);
  assert.equal(packagedStopFailure(null), null);
  assert.equal(packagedStopFailure(1), 'packaged app exited 1');
});

test('the controller close title is the control page title', () => {
  const html = readFileSync(join(root, 'public/control.html'), 'utf8');
  assert.match(html, new RegExp(`<title>${CONTROLLER_WINDOW_TITLE}</title>`));
});

test('packaged smoke uses the controller close and does not taskkill /t on a graceful stop', () => {
  const smoke = readFileSync(join(root, 'scripts/packaged-smoke.mjs'), 'utf8');
  const killStart = smoke.indexOf('function kill(');
  assert.ok(killStart >= 0);
  const kill = smoke.slice(killStart);
  assert.match(kill, /windowsStopCommand\(proc\.pid \?\? 0, force\)/);
  assert.equal(kill.includes("'/t', ...(force"), false);
  assert.match(smoke, /packagedStopFailure\(status\)/);
});
