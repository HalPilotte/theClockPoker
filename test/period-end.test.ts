import assert from 'node:assert/strict';
import { rmSync } from 'node:fs';
import test from 'node:test';
import { createApp, type App } from '../src/server.js';
import { inject, makeApp } from './helpers.js';

const hand = { cards: ['A', 'A', 'A', 'K', 'K'], flush: true, table: '4' };

test('period end holds the hand for 5 seconds, logs once, then resets', async () => {
  const fx = makeApp({ now: new Date(2026, 10, 25, 9, 10, 0) });
  try {
    const blocked = await inject(fx.app, { method: 'POST', url: '/api/hand/set', payload: hand });
    assert.equal(blocked.statusCode, 503);
    fx.app.setPin('135790');
    const live = await inject(fx.app, { method: 'POST', url: '/api/hand/set', payload: hand });
    assert.equal(live.statusCode, 200);

    fx.setNow(new Date(2026, 10, 25, 9, 20, 0));
    fx.app.tick();
    assert.equal(fx.app.clock.state().mode, 'hold');
    assert.equal(fx.app.clock.state().winner, true);
    assert.deepEqual(fx.app.clock.state().cards, hand.cards);
    assert.equal(countHistory(fx.app), 1);

    fx.app.tick();
    assert.equal(countHistory(fx.app), 1);
    assert.equal(fx.app.clock.state().mode, 'hold');

    fx.setNow(new Date(2026, 10, 25, 9, 20, 5));
    fx.app.tick();
    assert.equal(fx.app.clock.state().mode, 'blank');
    assert.equal(countHistory(fx.app), 1);
  } finally {
    await fx.cleanup();
  }
});

test('restart does not double-log a period end', async () => {
  const fx = makeApp({ now: new Date(2026, 10, 25, 9, 10, 0) });
  const calls: string[] = [];
  let next: ReturnType<typeof reopen> | null = null;
  try {
    fx.app.setPin('135790');
    await inject(fx.app, { method: 'POST', url: '/api/hand/set', payload: hand });
    fx.setNow(new Date(2026, 10, 25, 9, 20, 0));
    fx.app.tick();
    assert.equal(countHistory(fx.app), 1);
    const dir = fx.dir;
    await fx.app.close();
    next = reopen(dir, new Date(2026, 10, 25, 9, 20, 2), (kind) => calls.push(kind));
    assert.equal(countHistory(next.app), 1);
    next.app.tick();
    assert.equal(countHistory(next.app), 1);
    assert.equal(next.app.clock.state().mode, 'hold');
    assert.deepEqual(calls, []);
  } finally {
    if (next) await next.cleanup();
    else await fx.cleanup();
  }
});

test('a missed period end does not crash or double-log', async () => {
  const fx = makeApp({ now: new Date(2026, 10, 25, 9, 10, 0) });
  let next: ReturnType<typeof reopen> | null = null;
  try {
    fx.app.setPin('135790');
    await inject(fx.app, { method: 'POST', url: '/api/hand/set', payload: hand });
    const dir = fx.dir;
    await fx.app.close();
    next = reopen(dir, new Date(2026, 10, 25, 9, 21, 0));
    assert.equal(countHistory(next.app), 1);
    assert.equal(next.app.clock.state().mode, 'blank');
    next.app.tick();
    assert.equal(countHistory(next.app), 1);
  } finally {
    if (next) await next.cleanup();
    else await fx.cleanup();
  }
});

test('chime fires once at the start of the hold', async () => {
  const calls: string[] = [];
  const fx = makeApp({
    now: new Date(2026, 10, 25, 9, 10, 0),
    player: { play: (kind) => calls.push(kind) },
  });
  try {
    fx.app.setPin('135790');
    await inject(fx.app, { method: 'POST', url: '/api/hand/set', payload: hand });
    fx.setNow(new Date(2026, 10, 25, 9, 20, 0));
    fx.app.tick();
    assert.deepEqual(calls, ['period']);
    assert.equal(fx.app.clock.state().chimeSeq, 1);
    fx.setNow(new Date(2026, 10, 25, 9, 20, 2));
    fx.app.tick();
    assert.deepEqual(calls, ['period']);
  } finally {
    await fx.cleanup();
  }
});

test('sound toggle persists and gates playback', async () => {
  const calls: string[] = [];
  const fx = makeApp({ now: new Date(2026, 10, 25, 9, 10, 0) });
  let next: ReturnType<typeof reopen> | null = null;
  try {
    fx.app.setPin('135790');
    const off = await inject(fx.app, { method: 'POST', url: '/api/settings/sound', payload: { enabled: false } });
    assert.equal(off.statusCode, 200);
    const dir = fx.dir;
    await fx.app.close();
    next = reopen(dir, new Date(2026, 10, 25, 9, 10, 0), (kind) => calls.push(kind));
    assert.equal(next.app.clock.state().soundEnabled, false);
    await inject(next.app, { method: 'POST', url: '/api/hand/set', payload: hand });
    next.setNow(new Date(2026, 10, 25, 9, 20, 0));
    next.app.tick();
    assert.deepEqual(calls, []);
    await inject(next.app, { method: 'POST', url: '/api/settings/sound', payload: { enabled: true } });
    next.app.tick();
    assert.deepEqual(calls, []);
    next.setNow(new Date(2026, 10, 25, 9, 25, 1));
    next.app.tick();
    await inject(next.app, {
      method: 'POST',
      url: '/api/hand/set',
      payload: { cards: ['K', 'K', 'K', 'K', 'K'], flush: false, table: '2' },
    });
    next.setNow(new Date(2026, 10, 25, 9, 40, 0));
    next.app.tick();
    assert.deepEqual(calls, ['period']);
    const played = await inject(next.app, { method: 'POST', url: '/api/sound/test', payload: {} });
    assert.equal(played.json().played, true);
    await inject(next.app, { method: 'POST', url: '/api/settings/sound', payload: { enabled: false } });
    const quiet = await inject(next.app, { method: 'POST', url: '/api/sound/test', payload: {} });
    assert.equal(quiet.json().played, false);
    assert.deepEqual(calls, ['period', 'test']);
  } finally {
    if (next) await next.cleanup();
    else await fx.cleanup();
  }
});

test('undo restores the last set or clear and does not change history', async () => {
  const fx = makeApp({ now: new Date(2026, 10, 25, 9, 10, 0) });
  try {
    fx.app.setPin('135790');
    await inject(fx.app, {
      method: 'POST',
      url: '/api/hand/set',
      payload: { cards: ['A', 'A', 'A', 'A', 'A'], flush: false, table: '1' },
    });
    await inject(fx.app, {
      method: 'POST',
      url: '/api/hand/set',
      payload: { cards: ['K', 'K', 'K', 'K', 'K'], flush: false, table: '2' },
    });
    assert.equal((await inject(fx.app, { method: 'POST', url: '/api/hand/undo', payload: {} })).statusCode, 200);
    assert.deepEqual(fx.app.clock.state().cards, ['A', 'A', 'A', 'A', 'A']);
    await inject(fx.app, { method: 'POST', url: '/api/hand/clear', payload: {} });
    assert.equal(fx.app.clock.state().mode, 'blank');
    await inject(fx.app, { method: 'POST', url: '/api/hand/undo', payload: {} });
    assert.deepEqual(fx.app.clock.state().cards, ['A', 'A', 'A', 'A', 'A']);
    fx.setNow(new Date(2026, 10, 25, 9, 20, 0));
    fx.app.tick();
    assert.equal(countHistory(fx.app), 1);
    const row = fx.app.db.prepare('SELECT ranks FROM history').get() as { ranks: string };
    assert.equal(row.ranks, 'AAAAA');
    assert.equal((await inject(fx.app, { method: 'POST', url: '/api/hand/undo', payload: {} })).statusCode, 409);
    assert.equal(countHistory(fx.app), 1);
  } finally {
    await fx.cleanup();
  }
});

test('a cleared hand is not logged at period end', async () => {
  const fx = makeApp({ now: new Date(2026, 10, 25, 9, 10, 0) });
  try {
    fx.app.setPin('135790');
    await inject(fx.app, { method: 'POST', url: '/api/hand/set', payload: hand });
    await inject(fx.app, { method: 'POST', url: '/api/hand/clear', payload: {} });
    fx.setNow(new Date(2026, 10, 25, 9, 20, 0));
    fx.app.tick();
    assert.equal(countHistory(fx.app), 0);
  } finally {
    await fx.cleanup();
  }
});

test('outside a session announces the next start', async () => {
  const fx = makeApp({ now: new Date(2026, 10, 25, 8, 0, 0) });
  try {
    fx.app.tick();
    assert.equal(fx.app.clock.state().outsideMessage, 'Next high hand starts at 09:00');
    const res = await inject(fx.app, { method: 'GET', url: '/api/state' });
    assert.equal(res.statusCode, 200);
    assert.equal(res.json().outsideMessage, 'Next high hand starts at 09:00');
  } finally {
    await fx.cleanup();
  }
});

function countHistory(app: App): number {
  const row = app.db.prepare('SELECT COUNT(*) AS n FROM history').get() as { n: number };
  return row.n;
}

function reopen(dir: string, now: Date, play?: (kind: 'period' | 'test') => void) {
  let current = now;
  const app = createApp({
    dataDir: dir,
    lan: false,
    port: 8080,
    now: () => current,
    sleep: async () => {},
    player: play ? { play } : undefined,
  });
  return {
    app,
    setNow(date: Date) {
      current = date;
    },
    async cleanup() {
      await app.close();
      rmSync(dir, { recursive: true, force: true });
    },
  };
}
