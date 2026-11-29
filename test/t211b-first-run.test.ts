import assert from 'node:assert/strict';
import test from 'node:test';
import { createWindowsJob } from '../src/desktop/windows-job.js';

const KEEP_AWAKE = 'The TV window is open, but the display may still sleep. Keep-awake could not start.';
const OFFLINE = 'Remote access offline — local clock active';

test('a first run with no tunnel reports both windows and no tunnel error dialog', async () => {
  const mod = (await import('../src/packaging/release-preflight.js')) as {
    firstRunSmokeProblems?: (input: { output: string; commands: readonly string[] }) => string[];
  };
  const firstRunSmokeProblems = mod.firstRunSmokeProblems;
  assert.equal(typeof firstRunSmokeProblems, 'function');
  const problems = firstRunSmokeProblems!;
  const ready = ['controller window open', 'tv window open', `message box: ${KEEP_AWAKE}`, OFFLINE].join('\n');
  assert.deepEqual(problems({ output: ready, commands: [] }), []);
  assert.ok(problems({ output: 'controller window open\n', commands: [] }).length > 0);
  assert.ok(problems({ output: `${ready}\nmessage box: Tunnel failed to start`, commands: [] }).length > 0);
  assert.ok(problems({ output: ready, commands: ['/usr/lib/theClockPoker/cloudflared'] }).length > 0);
  assert.ok(problems({ output: ready, commands: ['C:\\Program Files\\cloudflared.exe'] }).length > 0);
});

test('createWindowsJob returns null off win32 and a job on win32', () => {
  const job = createWindowsJob();
  if (process.platform === 'win32') {
    assert.ok(job);
    job?.close();
    return;
  }
  assert.equal(job, null);
});
