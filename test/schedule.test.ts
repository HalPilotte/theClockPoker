import assert from 'node:assert/strict';
import test from 'node:test';
import {
  currentPeriod,
  sessionsOverlap,
  validateSessionFields,
  type Session,
} from '../src/schedule.js';

const early: Session = {
  id: 'early',
  name: 'Early Bird High Hands',
  start: '09:00',
  end: '12:00',
  intervalMin: 20,
  payout: 100,
};

const daily: Session = {
  id: 'daily',
  name: 'Daily High Hand',
  start: '12:00',
  end: '23:00',
  intervalMin: 30,
  payout: 200,
};

const at = (h: number, m: number, s = 0, ms = 0) => new Date(2026, 10, 25, h, m, s, ms);

test('exact period boundary belongs to the next period', () => {
  const onBoundary = currentPeriod(at(9, 20, 0, 0), [early, daily]);
  assert.ok('session' in onBoundary);
  assert.equal(onBoundary.periodStart.getHours(), 9);
  assert.equal(onBoundary.periodStart.getMinutes(), 20);
  assert.equal(onBoundary.periodEnd.getMinutes(), 40);

  const before = currentPeriod(at(9, 19, 59, 999), [early, daily]);
  assert.ok('session' in before);
  assert.equal(before.periodStart.getMinutes(), 0);
  assert.equal(before.periodEnd.getMinutes(), 20);
});

test('the last period can be shorter than the interval', () => {
  const session: Session = {
    id: 'short',
    name: 'Short',
    start: '09:00',
    end: '10:00',
    intervalMin: 25,
    payout: 50,
  };
  const hit = currentPeriod(at(9, 50, 0, 0), [session]);
  assert.ok('session' in hit);
  assert.equal(hit.periodStart.getHours(), 9);
  assert.equal(hit.periodStart.getMinutes(), 50);
  assert.equal(hit.periodEnd.getHours(), 10);
  assert.equal(hit.periodEnd.getMinutes(), 0);
  assert.equal(hit.periodEnd.getTime() - hit.periodStart.getTime(), 10 * 60 * 1000);
});

test('noon switches from Early Bird to Daily', () => {
  const before = currentPeriod(at(11, 59, 59, 999), [early, daily]);
  assert.ok('session' in before);
  assert.equal(before.session.name, 'Early Bird High Hands');
  assert.equal(before.periodEnd.getHours(), 12);
  assert.equal(before.periodEnd.getMinutes(), 0);

  const noon = currentPeriod(at(12, 0, 0, 0), [early, daily]);
  assert.ok('session' in noon);
  assert.equal(noon.session.name, 'Daily High Hand');
  assert.equal(noon.periodStart.getHours(), 12);
  assert.equal(noon.periodStart.getMinutes(), 0);
  assert.equal(noon.periodEnd.getMinutes(), 30);
});

test('before the first session, between sessions, and after the last session', () => {
  const before = currentPeriod(at(8, 15), [early, daily]);
  assert.ok('next' in before);
  assert.equal(before.next.getDate(), 25);
  assert.equal(before.next.getHours(), 9);
  assert.equal(before.next.getMinutes(), 0);

  const gapSessions: Session[] = [
    { ...early, end: '10:00' },
    { ...daily, start: '14:00', end: '16:00' },
  ];
  const between = currentPeriod(at(11, 0), gapSessions);
  assert.ok('next' in between);
  assert.equal(between.next.getDate(), 25);
  assert.equal(between.next.getHours(), 14);

  const after = currentPeriod(at(23, 0), [early, daily]);
  assert.ok('next' in after);
  assert.equal(after.next.getDate(), 26);
  assert.equal(after.next.getHours(), 9);
  assert.equal(after.next.getMinutes(), 0);
});

test('overlap validation rejects overlaps and allows a shared endpoint', () => {
  assert.equal(sessionsOverlap(early, daily), false);
  assert.equal(validateSessionFields(daily, [early]), null);
  const overlap = validateSessionFields({ ...daily, start: '11:30' }, [early]);
  assert.match(overlap ?? '', /overlaps "Early Bird High Hands"/);
  assert.match(
    validateSessionFields({ ...early, end: '09:00' }, []) ?? '',
    /Overnight sessions are not supported/,
  );
  assert.match(validateSessionFields({ ...early, intervalMin: 0 }, []) ?? '', /1 to 240/);
  assert.match(validateSessionFields({ ...early, intervalMin: 241 }, []) ?? '', /1 to 240/);
  assert.match(validateSessionFields({ ...early, payout: -1 }, []) ?? '', /0 or more/);
});
