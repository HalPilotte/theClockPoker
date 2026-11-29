import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import test from 'node:test';
import { playBell, type BellContext } from '../public/live.js';

const root = join(import.meta.dirname, '..', '..');

type Started = { time: number; freq: number; stop: number };

function mockContext(currentTime: number): { ctx: BellContext; started: Started[]; compressor: { threshold: number; ratio: number; destination: boolean } } {
  const started: Started[] = [];
  const compressor = { threshold: 0, ratio: 0, destination: false };
  const ctx: BellContext = {
    currentTime,
    destination: { kind: 'destination' },
    createOscillator() {
      const osc = {
        type: 'sine',
        frequency: { value: 0 },
        startedAt: 0,
        connect() {
          return osc;
        },
        start(when: number) {
          osc.startedAt = when;
          started.push({ time: when, freq: osc.frequency.value, stop: Number.NaN });
        },
        stop(when: number) {
          const row = started.find((item) => item.time === osc.startedAt && Number.isNaN(item.stop) && item.freq === osc.frequency.value);
          if (row) row.stop = when;
        },
      };
      return osc;
    },
    createGain() {
      const node = {
        gain: {
          value: 1,
          setValueAtTime() {},
          exponentialRampToValueAtTime() {},
        },
        connect() {
          return node;
        },
      };
      return node;
    },
    createDynamicsCompressor() {
      const node = {
        threshold: { value: 0 },
        knee: { value: 0 },
        ratio: { value: 1 },
        attack: { value: 0 },
        release: { value: 0 },
        connect(target: unknown) {
          compressor.threshold = node.threshold.value;
          compressor.ratio = node.ratio.value;
          compressor.destination = target === ctx.destination;
          return target;
        },
      };
      return node;
    },
  };
  return { ctx, started, compressor };
}

test('the shared bell rings three times within 2-3 s and both cues call it', () => {
  const { ctx, started, compressor } = mockContext(5);
  playBell(ctx);

  const times = [...new Set(started.map((item) => item.time))].sort((a, b) => a - b);
  assert.equal(times.length, 3);
  assert.equal(started.length, 12);
  const span = Math.max(...started.map((item) => item.stop)) - times[0];
  assert.ok(span >= 2 && span <= 3, `span ${span}`);
  assert.equal(times[0], 5);

  for (let index = 0; index < times.length; index += 1) {
    const ring = started.filter((item) => item.time === times[index]);
    assert.equal(ring.length, 4);
    const ratios = ring.map((item) => item.freq / Math.min(...ring.map((row) => row.freq))).sort((a, b) => a - b);
    assert.ok(Math.abs(ratios[0] - 1) < 0.001);
    assert.ok(Math.abs(ratios[1] - 2) < 0.001);
    assert.ok(Math.abs(ratios[2] - 2.76) < 0.001);
    assert.ok(Math.abs(ratios[3] - 5.4) < 0.001);
    if (index < times.length - 1) {
      const ringEnd = Math.max(...ring.map((item) => item.stop));
      assert.ok(times[index + 1] - ringEnd >= 0.15, `gap ${times[index + 1] - ringEnd}`);
    }
  }

  assert.ok(compressor.destination);
  assert.ok(compressor.ratio >= 12);
  assert.ok(compressor.threshold < 0);

  const display = readFileSync(join(root, 'public/display.js'), 'utf8');
  const setup = readFileSync(join(root, 'public/setup.js'), 'utf8');
  assert.equal(display.match(/playBell\(/g)?.length, 2);
  assert.match(display, /playBell\(ctx\)/);
  assert.match(display, /if \(audio && state\.soundEnabled && \(chime \|\| test\)\) playBell\(audio\);/);
  assert.match(setup, /postJson\('\/api\/sound\/test'/);
  assert.doesNotMatch(setup, /createOscillator|AudioContext|playChime/);
  for (const name of readdirSync(join(root, 'public'))) {
    if (!name.endsWith('.js') && !name.endsWith('.html')) continue;
    const text = readFileSync(join(root, 'public', name), 'utf8');
    assert.doesNotMatch(text, /playChime/);
    if (name !== 'live.js') assert.doesNotMatch(text, /createOscillator/);
  }
});
