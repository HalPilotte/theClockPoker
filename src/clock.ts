import { randomUUID } from 'node:crypto';
import type Database from 'better-sqlite3';
import { HttpError } from './http-error.js';
import {
  currentPeriod,
  validateSessionFields,
  type Session,
  type SessionInput,
} from './schedule.js';
import { formatCountdown, formatHHMM, formatPayoutTime, HISTORY_COLUMNS, localDateKey } from './time.js';

export const RANKS = ['2', '3', '4', '5', '6', '7', '8', '9', 'T', 'J', 'Q', 'K', 'A'] as const;
export type Rank = (typeof RANKS)[number];

const HOLD_MS = 5000;

export type Player = { play: (kind: 'period' | 'test') => void };

type LiveRow = {
  period_end: string | null;
  session_id: string | null;
  session_name: string | null;
  payout: number | null;
  ranks: string | null;
  flush: number;
  table_no: string | null;
  phase: string;
  logged: number;
  chime_fired: number;
  undo_json: string | null;
};

type UndoSnap = {
  periodEnd: string | null;
  phase: string;
  period_end: string | null;
  session_id: string | null;
  session_name: string | null;
  payout: number | null;
  ranks: string | null;
  flush: number;
  table_no: string | null;
  logged: number;
  chime_fired: number;
};

export type PublicState = {
  serverNow: string;
  mode: 'outside' | 'blank' | 'live' | 'hold';
  sessionName: string | null;
  countdown: string | null;
  countdownSec: number | null;
  table: string | null;
  payoutLabel: string | null;
  cards: (string | null)[];
  flush: boolean;
  outsideMessage: string | null;
  soundEnabled: boolean;
  chimeSeq: number;
  testSeq: number;
  winner: boolean;
  periodEnd: string | null;
  periodEndLabel: string | null;
};

export type HistoryTable = {
  columns: readonly ['Time', 'Hand', 'Table', 'Session', 'Payout'];
  rows: {
    time: string;
    hand: string;
    flush: boolean;
    flushTag: 'FLUSH' | null;
    table: string;
    session: string;
    payout: string;
  }[];
};

/** Active display fields only. No session-schedule list and no history rows. */
export function displayFeed(state: PublicState): PublicState {
  return {
    serverNow: state.serverNow,
    mode: state.mode,
    sessionName: state.sessionName,
    countdown: state.countdown,
    countdownSec: state.countdownSec,
    table: state.table,
    payoutLabel: state.payoutLabel,
    cards: [...state.cards],
    flush: state.flush,
    outsideMessage: state.outsideMessage,
    soundEnabled: state.soundEnabled,
    chimeSeq: state.chimeSeq,
    testSeq: state.testSeq,
    winner: state.winner,
    periodEnd: state.periodEnd,
    periodEndLabel: state.periodEndLabel,
  };
}

const EMPTY_CARDS: (string | null)[] = [null, null, null, null, null];

export class Clock {
  chimeSeq = 0;
  testSeq = 0;
  private cached: PublicState;
  private readonly listeners = new Set<() => void>();

  constructor(
    private readonly db: Database.Database,
    private readonly now: () => Date,
    private readonly player?: Player,
  ) {
    this.cached = this.compute();
  }

  onChange(fn: () => void): () => void {
    this.listeners.add(fn);
    return () => this.listeners.delete(fn);
  }

  state(): PublicState {
    return this.cached;
  }

  tick(): void {
    this.reconcile(this.now());
    this.publish();
  }

  setHand(cards: string[], flush: boolean, table: string): void {
    this.reconcile(this.now());
    const hit = currentPeriod(this.now(), this.sessions());
    if (!('session' in hit)) throw new HttpError(409, 'No active high hand period');
    if (cards.length !== 5 || cards.some((card) => !isRank(card))) {
      throw new HttpError(400, 'Enter all five cards.');
    }
    if (!/^\d{1,4}$/.test(table)) throw new HttpError(400, 'Enter a table number.');
    const live = this.live();
    const undo = JSON.stringify(this.snap(live, hit.periodEnd.toISOString()));
    this.db
      .prepare(
        `UPDATE live SET period_end = ?, session_id = ?, session_name = ?, payout = ?, ranks = ?, flush = ?, table_no = ?, phase = 'live', logged = 0, chime_fired = 0, undo_json = ? WHERE id = 1`,
      )
      .run(
        hit.periodEnd.toISOString(),
        hit.session.id,
        hit.session.name,
        hit.session.payout,
        JSON.stringify(cards),
        flush ? 1 : 0,
        table,
        undo,
      );
    this.publish();
  }

  clearHand(): void {
    this.reconcile(this.now());
    const hit = currentPeriod(this.now(), this.sessions());
    const periodEnd = 'session' in hit ? hit.periodEnd.toISOString() : null;
    const undo = JSON.stringify(this.snap(this.live(), periodEnd));
    this.db
      .prepare(
        `UPDATE live SET phase = 'blank', ranks = NULL, flush = 0, table_no = NULL, logged = 0, chime_fired = 0, undo_json = ? WHERE id = 1`,
      )
      .run(undo);
    this.publish();
  }

  undo(): void {
    this.reconcile(this.now());
    const live = this.live();
    if (!live.undo_json) throw new HttpError(409, 'Nothing to undo');
    const undo = JSON.parse(live.undo_json) as UndoSnap;
    const hit = currentPeriod(this.now(), this.sessions());
    const currentEnd = 'session' in hit ? hit.periodEnd.toISOString() : null;
    if (!undo.periodEnd || undo.periodEnd !== currentEnd) throw new HttpError(409, 'Nothing to undo');
    this.db
      .prepare(
        `UPDATE live SET phase = ?, period_end = ?, session_id = ?, session_name = ?, payout = ?, ranks = ?, flush = ?, table_no = ?, logged = ?, chime_fired = ?, undo_json = NULL WHERE id = 1`,
      )
      .run(
        undo.phase,
        undo.period_end,
        undo.session_id,
        undo.session_name,
        undo.payout,
        undo.ranks,
        undo.flush,
        undo.table_no,
        undo.logged,
        undo.chime_fired,
      );
    this.publish();
  }

  setSound(enabled: boolean): void {
    const run = this.db.transaction(() => {
      this.db
        .prepare(
          `INSERT INTO settings (key, value) VALUES ('sound_enabled', ?)
           ON CONFLICT(key) DO UPDATE SET value = excluded.value`,
        )
        .run(enabled ? '1' : '0');
    });
    run();
    this.publish();
  }

  testSound(): { played: boolean } {
    if (!this.soundOn()) return { played: false };
    this.testSeq += 1;
    this.player?.play('test');
    this.publish();
    return { played: true };
  }

  listSessions(): Session[] {
    return this.sessions();
  }

  createSession(input: SessionInput): Session {
    const error = validateSessionFields(input, this.sessions());
    if (error) throw new HttpError(400, error);
    const session: Session = {
      id: randomUUID(),
      name: input.name.trim(),
      start: input.start,
      end: input.end,
      intervalMin: input.intervalMin,
      payout: input.payout,
    };
    const run = this.db.transaction(() => {
      this.db
        .prepare(
          `INSERT INTO sessions (id, name, start_hhmm, end_hhmm, interval_min, payout) VALUES (?, ?, ?, ?, ?, ?)`,
        )
        .run(session.id, session.name, session.start, session.end, session.intervalMin, session.payout);
    });
    run();
    this.publish();
    return session;
  }

  updateSession(id: string, input: SessionInput): Session {
    const existing = this.sessions().find((session) => session.id === id);
    if (!existing) throw new HttpError(404, 'Session not found');
    const error = validateSessionFields(input, this.sessions(), id);
    if (error) throw new HttpError(400, error);
    const session: Session = {
      id,
      name: input.name.trim(),
      start: input.start,
      end: input.end,
      intervalMin: input.intervalMin,
      payout: input.payout,
    };
    const run = this.db.transaction(() => {
      this.db
        .prepare(
          `UPDATE sessions SET name = ?, start_hhmm = ?, end_hhmm = ?, interval_min = ?, payout = ? WHERE id = ?`,
        )
        .run(session.name, session.start, session.end, session.intervalMin, session.payout, id);
    });
    run();
    this.publish();
    return session;
  }

  deleteSession(id: string): void {
    const run = this.db.transaction(() => {
      const result = this.db.prepare(`DELETE FROM sessions WHERE id = ?`).run(id);
      if (result.changes === 0) throw new HttpError(404, 'Session not found');
    });
    run();
    this.publish();
  }

  historyToday(now = this.now()): HistoryTable {
    const today = localDateKey(now);
    const rows = this.db
      .prepare(
        `SELECT session_name, period_end, ranks, flush, table_no, payout FROM history ORDER BY period_end ASC`,
      )
      .all() as {
      session_name: string;
      period_end: string;
      ranks: string;
      flush: number;
      table_no: string;
      payout: number;
    }[];
    return {
      columns: HISTORY_COLUMNS,
      rows: rows
        .filter((row) => localDateKey(new Date(row.period_end)) === today)
        .map((row) => ({
          time: formatPayoutTime(new Date(row.period_end)),
          hand: row.ranks,
          flush: row.flush === 1,
          flushTag: row.flush === 1 ? 'FLUSH' : null,
          table: row.table_no,
          session: row.session_name,
          payout: `$${row.payout}`,
        })),
    };
  }

  private publish(): void {
    this.cached = this.compute();
    for (const listener of this.listeners) listener();
  }

  private reconcile(now: Date): void {
    const live = this.live();
    if (!live.period_end || live.phase === 'blank' || !live.ranks) return;
    const periodEndMs = new Date(live.period_end).getTime();
    if (Number.isNaN(periodEndMs) || now.getTime() < periodEndMs) return;
    const ranks = parseRanks(live.ranks);
    if (!ranks) {
      this.blankLive();
      return;
    }
    const inHold = now.getTime() < periodEndMs + HOLD_MS;
    if (live.phase === 'hold' && live.logged === 1) {
      if (inHold) return;
      this.blankLive();
      return;
    }
    let shouldPlay = false;
    const run = this.db.transaction(() => {
      if (live.logged !== 1) {
        this.db
          .prepare(
            `INSERT OR IGNORE INTO history (id, session_id, session_name, period_end, ranks, flush, table_no, payout)
             VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
          )
          .run(
            randomUUID(),
            live.session_id ?? '',
            live.session_name ?? '',
            live.period_end,
            ranks.join(''),
            live.flush,
            live.table_no ?? '',
            live.payout ?? 0,
          );
      }
      if (inHold) {
        if (live.chime_fired !== 1 && this.soundOn()) shouldPlay = true;
        this.db
          .prepare(
            `UPDATE live SET phase = 'hold', logged = 1, chime_fired = 1, undo_json = NULL WHERE id = 1`,
          )
          .run();
      } else {
        this.blankLive();
      }
    });
    run();
    if (shouldPlay) {
      this.chimeSeq += 1;
      this.player?.play('period');
    }
  }

  private blankLive(): void {
    this.db
      .prepare(
        `UPDATE live SET phase = 'blank', period_end = NULL, session_id = NULL, session_name = NULL, payout = NULL, ranks = NULL, flush = 0, table_no = NULL, logged = 0, chime_fired = 0, undo_json = NULL WHERE id = 1`,
      )
      .run();
  }

  private compute(): PublicState {
    const now = this.now();
    const live = this.live();
    const soundEnabled = this.soundOn();
    const base = {
      serverNow: now.toISOString(),
      soundEnabled,
      chimeSeq: this.chimeSeq,
      testSeq: this.testSeq,
    };
    if (live.phase === 'hold' && live.ranks) {
      const cards = parseRanks(live.ranks) ?? [...EMPTY_CARDS];
      return {
        ...base,
        mode: 'hold',
        winner: true,
        sessionName: live.session_name,
        countdown: '00:00',
        countdownSec: 0,
        table: live.table_no,
        payoutLabel: live.payout == null ? null : `$${live.payout}`,
        cards,
        flush: live.flush === 1,
        outsideMessage: null,
        periodEnd: live.period_end,
        periodEndLabel: live.period_end ? formatHHMM(new Date(live.period_end)) : null,
      };
    }
    const sessions = this.sessions();
    if (sessions.length === 0) {
      return this.outside(base, 'No high hand scheduled');
    }
    const hit = currentPeriod(now, sessions);
    if (!('session' in hit)) {
      return this.outside(base, `Next high hand starts at ${formatHHMM(hit.next)}`);
    }
    const liveNow =
      live.phase === 'live' && live.period_end === hit.periodEnd.toISOString() && !!live.ranks;
    const cards = liveNow ? (parseRanks(live.ranks) ?? [...EMPTY_CARDS]) : [...EMPTY_CARDS];
    const remaining = Math.max(0, Math.ceil((hit.periodEnd.getTime() - now.getTime()) / 1000));
    return {
      ...base,
      mode: liveNow ? 'live' : 'blank',
      winner: false,
      sessionName: hit.session.name,
      countdown: formatCountdown(remaining),
      countdownSec: remaining,
      table: liveNow ? live.table_no : null,
      payoutLabel: `$${hit.session.payout}`,
      cards,
      flush: liveNow && live.flush === 1,
      outsideMessage: null,
      periodEnd: hit.periodEnd.toISOString(),
      periodEndLabel: formatHHMM(hit.periodEnd),
    };
  }

  private outside(
    base: { serverNow: string; soundEnabled: boolean; chimeSeq: number; testSeq: number },
    message: string,
  ): PublicState {
    return {
      ...base,
      mode: 'outside',
      winner: false,
      sessionName: null,
      countdown: null,
      countdownSec: null,
      table: null,
      payoutLabel: null,
      cards: [...EMPTY_CARDS],
      flush: false,
      outsideMessage: message,
      periodEnd: null,
      periodEndLabel: null,
    };
  }

  private sessions(): Session[] {
    const rows = this.db
      .prepare(
        `SELECT id, name, start_hhmm, end_hhmm, interval_min, payout FROM sessions ORDER BY start_hhmm, name`,
      )
      .all() as {
      id: string;
      name: string;
      start_hhmm: string;
      end_hhmm: string;
      interval_min: number;
      payout: number;
    }[];
    return rows.map((row) => ({
      id: row.id,
      name: row.name,
      start: row.start_hhmm,
      end: row.end_hhmm,
      intervalMin: row.interval_min,
      payout: row.payout,
    }));
  }

  private live(): LiveRow {
    const row = this.db
      .prepare(
        `SELECT period_end, session_id, session_name, payout, ranks, flush, table_no, phase, logged, chime_fired, undo_json FROM live WHERE id = 1`,
      )
      .get() as LiveRow | undefined;
    if (!row) throw new Error('live row missing');
    return row;
  }

  private soundOn(): boolean {
    const row = this.db.prepare(`SELECT value FROM settings WHERE key = 'sound_enabled'`).get() as
      | { value: string }
      | undefined;
    return row?.value !== '0';
  }

  private snap(live: LiveRow, periodEnd: string | null): UndoSnap {
    return {
      periodEnd,
      phase: live.phase,
      period_end: live.period_end,
      session_id: live.session_id,
      session_name: live.session_name,
      payout: live.payout,
      ranks: live.ranks,
      flush: live.flush,
      table_no: live.table_no,
      logged: live.logged,
      chime_fired: live.chime_fired,
    };
  }
}

function isRank(value: string): value is Rank {
  return (RANKS as readonly string[]).includes(value);
}

function parseRanks(raw: string | null): string[] | null {
  if (!raw) return null;
  try {
    const parsed: unknown = JSON.parse(raw);
    if (!Array.isArray(parsed) || parsed.length !== 5) return null;
    if (!parsed.every((card) => typeof card === 'string' && isRank(card))) return null;
    return parsed;
  } catch {
    return null;
  }
}
