import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { InjectOptions } from 'fastify';
import { createApp, type App } from '../src/server.js';

export const HOST = '127.0.0.1:8080';
export const ORIGIN = 'http://127.0.0.1:8080';

export type Fixture = {
  app: App;
  dir: string;
  logs: string[];
  sleeps: number[];
  setNow: (date: Date) => void;
  cleanup: () => Promise<void>;
};

export function makeApp(opts?: {
  lan?: boolean;
  now?: Date;
  player?: { play: (kind: 'period' | 'test') => void };
}): Fixture {
  const dir = mkdtempSync(join(tmpdir(), 'theclockpoker-'));
  const logs: string[] = [];
  const sleeps: number[] = [];
  let now = opts?.now ?? new Date(2026, 10, 25, 10, 0, 0);
  const app = createApp({
    dataDir: dir,
    lan: opts?.lan ?? false,
    port: 8080,
    now: () => now,
    sleep: async (ms) => {
      sleeps.push(ms);
    },
    log: {
      info: (message) => logs.push(`INFO ${message}`),
      warn: (message) => logs.push(`WARN ${message}`),
      error: (message) => logs.push(`ERROR ${message}`),
    },
    player: opts?.player,
  });
  return {
    app,
    dir,
    logs,
    sleeps,
    setNow(date) {
      now = date;
    },
    async cleanup() {
      await app.close();
      rmSync(dir, { recursive: true, force: true });
    },
  };
}

export function headers(extra: Record<string, string> = {}): Record<string, string> {
  return { host: HOST, origin: ORIGIN, ...extra };
}

export function inject(
  app: App,
  opts: InjectOptions & { headers?: Record<string, string> },
) {
  const hdrs = { ...headers(), ...(opts.headers ?? {}) };
  return app.fastify.inject({ ...opts, headers: hdrs });
}
