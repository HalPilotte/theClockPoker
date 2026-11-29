import assert from 'node:assert/strict';
import { rmSync } from 'node:fs';
import test from 'node:test';
import { createApp } from '../src/server.js';
import { formatPayoutTime, HISTORY_COLUMNS } from '../src/time.js';
import { inject, makeApp, type Fixture } from './helpers.js';

test('history format string is 12:30pm and 1:00pm', () => {
  assert.equal(formatPayoutTime(new Date(2026, 10, 25, 12, 30)), '12:30pm');
  assert.equal(formatPayoutTime(new Date(2026, 10, 25, 13, 0)), '1:00pm');
  assert.equal(formatPayoutTime(new Date(2026, 10, 25, 9, 5)), '9:05am');
});

test('history columns, time format, FLUSH tag, sort, and session name', async () => {
  const fx = makeApp({ now: new Date(2026, 10, 25, 12, 5, 0) });
  try {
    fx.app.setPin('135790');
    await inject(fx.app, {
      method: 'POST',
      url: '/api/hand/set',
      payload: { cards: ['J', 'J', 'J', 'Q', 'Q'], flush: false, table: '3' },
    });
    fx.setNow(new Date(2026, 10, 25, 12, 30, 0));
    fx.app.tick();
    insert(fx, {
      id: 'earlier',
      session: 'Early Bird High Hands',
      periodEnd: new Date(2026, 10, 25, 9, 20),
      ranks: 'AAAKK',
      flush: 1,
      table: '4',
      payout: 100,
    });
    insert(fx, {
      id: 'yesterday',
      session: 'Daily High Hand',
      periodEnd: new Date(2026, 10, 24, 15, 0),
      ranks: 'QQQQQ',
      flush: 0,
      table: '9',
      payout: 200,
    });
    const res = await inject(fx.app, { method: 'GET', url: '/api/history' });
    const body = res.json();
    assert.deepEqual(body.columns, [...HISTORY_COLUMNS]);
    assert.equal('groups' in body, false);
    assert.deepEqual(body.rows.map((row: { time: string }) => row.time), ['9:20am', '12:30pm']);
    assert.equal(body.rows[0].hand, 'AAAKK');
    assert.equal(body.rows[0].flushTag, 'FLUSH');
    assert.equal(body.rows[0].table, '4');
    assert.equal(body.rows[0].session, 'Early Bird High Hands');
    assert.equal(body.rows[0].payout, '$100');
    assert.equal(body.rows[1].hand, 'JJJQQ');
    assert.equal(body.rows[1].flushTag, null);
    assert.equal(body.rows[1].session, 'Daily High Hand');
    assert.equal(body.rows[1].payout, '$200');
    const stored = fx.app.db.prepare('SELECT COUNT(*) AS n FROM history').get() as { n: number };
    assert.equal(stored.n, 3);
  } finally {
    await fx.cleanup();
  }
});

test('history survives restart and older days stay in the database', async () => {
  const fx = makeApp({ now: new Date(2026, 10, 25, 16, 0, 0) });
  let next: ReturnType<typeof createApp> | null = null;
  try {
    insert(fx, {
      id: 'today',
      session: 'Daily High Hand',
      periodEnd: new Date(2026, 10, 25, 13, 0),
      ranks: 'KKKKK',
      flush: 0,
      table: '1',
      payout: 200,
    });
    insert(fx, {
      id: 'old',
      session: 'Early Bird High Hands',
      periodEnd: new Date(2026, 10, 24, 9, 20),
      ranks: '22222',
      flush: 0,
      table: '1',
      payout: 100,
    });
    const dir = fx.dir;
    await fx.app.close();
    next = createApp({ dataDir: dir, lan: false, port: 8080, now: () => new Date(2026, 10, 25, 18, 0, 0) });
    const res = await next.fastify.inject({
      method: 'GET',
      url: '/api/history',
      headers: { host: '127.0.0.1:8080' },
    });
    const body = res.json();
    assert.equal(body.rows.length, 1);
    assert.equal(body.rows[0].time, '1:00pm');
    assert.equal(body.rows[0].session, 'Daily High Hand');
    const stored = next.db.prepare('SELECT COUNT(*) AS n FROM history').get() as { n: number };
    assert.equal(stored.n, 2);
  } finally {
    if (next) {
      const dir = fx.dir;
      await next.close();
      rmSync(dir, { recursive: true, force: true });
    } else {
      await fx.cleanup();
    }
  }
});

function insert(
  fx: Fixture,
  row: { id: string; session: string; periodEnd: Date; ranks: string; flush: number; table: string; payout: number },
): void {
  const statement = fx.app.db.prepare(
    `INSERT INTO history (id, session_id, session_name, period_end, ranks, flush, table_no, payout)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
  ) as { run: (...args: unknown[]) => unknown };
  statement.run(row.id, row.id, row.session, row.periodEnd.toISOString(), row.ranks, row.flush, row.table, row.payout);
}
