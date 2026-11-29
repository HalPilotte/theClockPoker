import assert from 'node:assert/strict';
import test from 'node:test';
import { KEEP_AWAKE_WARNING, openTvWithKeepAwake, TvKeepAwake, type PowerBlocker } from '../src/desktop/keep-awake.js';

function fakeBlocker(fail = false): PowerBlocker & { calls: string[] } {
  let started = false;
  let next = 1;
  const calls: string[] = [];
  return {
    calls,
    start(type) {
      calls.push(`start:${type}`);
      if (fail) throw new Error('blocker unavailable');
      started = true;
      return next++;
    },
    stop(id) {
      calls.push(`stop:${id}`);
      started = false;
    },
    isStarted() {
      return started;
    },
  };
}

test('keep-awake starts with the TV window and stops on close and quit', () => {
  const blocker = fakeBlocker();
  const warnings: string[] = [];
  const keep = new TvKeepAwake(blocker, (message) => warnings.push(message));
  let opened = false;
  openTvWithKeepAwake(() => {
    opened = true;
  }, keep);
  assert.equal(opened, true);
  assert.deepEqual(blocker.calls, ['start:prevent-display-sleep']);
  keep.onTvClosed();
  assert.deepEqual(blocker.calls, ['start:prevent-display-sleep', 'stop:1']);
  keep.onBeforeQuit();
  assert.equal(blocker.calls.filter((call) => call.startsWith('stop')).length, 1);
  assert.deepEqual(warnings, []);

  const stillOpen = fakeBlocker();
  const second = new TvKeepAwake(stillOpen, () => {});
  second.onTvOpened();
  second.onBeforeQuit();
  assert.deepEqual(stillOpen.calls, ['start:prevent-display-sleep', 'stop:1']);
});

test('a failed keep-awake start still leaves the TV window open and warns the Controller', () => {
  const blocker = fakeBlocker(true);
  const warnings: string[] = [];
  const keep = new TvKeepAwake(blocker, (message) => warnings.push(message));
  let opened = false;
  openTvWithKeepAwake(() => {
    opened = true;
  }, keep);
  assert.equal(opened, true);
  assert.deepEqual(warnings, [KEEP_AWAKE_WARNING]);
  keep.onTvClosed();
  keep.onBeforeQuit();
  assert.deepEqual(blocker.calls, ['start:prevent-display-sleep']);
});
