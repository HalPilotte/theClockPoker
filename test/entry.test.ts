import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import test from 'node:test';
import { canConfirm, clearEntry, confirmPayload, emptyEntry, entryAfterConfirm, tapRank, tapSlot } from '../public/hand-entry.js';
import { inject, makeApp } from './helpers.js';

const root = join(import.meta.dirname, '..', '..');

test('rank fills the first empty slot', () => {
  let entry = emptyEntry();
  entry = tapRank(entry, 'A');
  entry = tapRank(entry, 'K');
  entry = tapRank(entry, 'Q');
  assert.deepEqual(entry.slots, ['A', 'K', 'Q', null, null]);
});

test('tapping a slot clears only that index and the next rank refills it', () => {
  let entry = emptyEntry();
  entry = tapRank(entry, 'A');
  entry = tapRank(entry, 'A');
  entry = tapRank(entry, 'K');
  entry = tapSlot(entry, 1);
  assert.deepEqual(entry.slots, ['A', null, 'K', null, null]);
  entry = tapRank(entry, 'Q');
  assert.deepEqual(entry.slots, ['A', 'Q', 'K', null, null]);
  entry = tapSlot(entry, 1);
  assert.equal(entry.slots[0], 'A');
  assert.equal(entry.slots[2], 'K');
});

test('Clear empties everything', () => {
  let entry = emptyEntry();
  for (const rank of ['A', 'K', 'Q', 'J', 'T']) entry = tapRank(entry, rank);
  entry = { ...entry, table: '4', flush: true };
  entry = clearEntry();
  assert.deepEqual(entry.slots, [null, null, null, null, null]);
  assert.equal(entry.table, '');
  assert.equal(entry.flush, false);
  assert.equal(canConfirm(entry), false);
});

test('Confirm stays disabled until 5 ranks and a table, then one tap commits', () => {
  let entry = emptyEntry();
  for (const rank of ['A', 'K', 'Q', 'J']) entry = tapRank(entry, rank);
  entry = { ...entry, table: '4' };
  assert.equal(canConfirm(entry), false);
  assert.equal(confirmPayload(entry), null);
  entry = tapRank(entry, 'T');
  assert.equal(canConfirm({ ...entry, table: '' }), false);
  assert.equal(confirmPayload({ ...entry, table: '' }), null);
  entry = { ...entry, table: '12', flush: true };
  assert.equal(canConfirm(entry), true);
  assert.deepEqual(confirmPayload(entry), {
    cards: ['A', 'K', 'Q', 'J', 'T'],
    flush: true,
    table: '12',
  });

  const html = readFileSync(join(root, 'public/control.html'), 'utf8');
  const js = readFileSync(join(root, 'public/control.js'), 'utf8');
  assert.equal(html.includes('<dialog'), false);
  assert.equal(js.includes('showModal'), false);
  assert.equal(js.includes('preview'), false);
  assert.match(html, /id="confirm"/);
  assert.match(js, /confirmPayload/);
  assert.match(html, /class="panel-label">Hand</);
  assert.match(html, /class="panel-label">Tap to add</);
  const css = readFileSync(join(root, 'public/app.css'), 'utf8');
  assert.match(css, /\.slot\s*\{[^}]*aspect-ratio:\s*5\s*\/\s*7/);
  assert.match(css, /\.slot\.filled\s*\{[^}]*background:\s*var\(--white\)/);
  assert.match(css, /\.slot\.filled\s*\{[^}]*box-shadow:\s*var\(--card-shadow\)/);
  assert.match(css, /\.rank-key\s*\{[^}]*min-height:\s*64px/);
  assert.match(css, /\.rank-key\s*\{[^}]*background:\s*var\(--steel\)/);
  assert.match(css, /\.rank-key\s*\{[^}]*color:\s*var\(--white\)/);
});

test('successful Confirm empties the entry and leaves the live hand', async () => {
  const fx = makeApp({ now: new Date(2026, 10, 25, 9, 10, 0) });
  try {
    fx.app.setPin('135790');
    const cards = ['A', 'K', 'Q', 'J', 'T'];
    const res = await inject(fx.app, {
      method: 'POST',
      url: '/api/hand/set',
      payload: { cards, flush: true, table: '4' },
    });
    assert.ok(res.statusCode >= 200 && res.statusCode < 300);
    const entry = entryAfterConfirm({ slots: cards.slice(), flush: true, table: '4' }, true);
    assert.deepEqual(entry.slots, [null, null, null, null, null]);
    assert.equal(entry.flush, false);
    assert.equal(entry.table, '');
    assert.equal(canConfirm(entry), false);
    const state = fx.app.clock.state();
    assert.deepEqual(state.cards, cards);
    assert.equal(state.flush, true);
    assert.equal(state.table, '4');
    assert.equal(state.mode, 'live');
    const js = readFileSync(join(root, 'public/control.js'), 'utf8');
    const confirmHandler = js.slice(js.indexOf('confirmButton.addEventListener'), js.indexOf("document.querySelector('#clear')"));
    assert.equal(confirmHandler.includes('/api/hand/clear'), false);
    assert.match(confirmHandler, /entryAfterConfirm/);
  } finally {
    await fx.cleanup();
  }
});

test('a failed Confirm leaves the entry intact', () => {
  const entry = { slots: ['A', 'K', 'Q', null, null], flush: true, table: '9' };
  assert.deepEqual(entryAfterConfirm(entry, false), entry);
  assert.equal(canConfirm(entry), false);
});
