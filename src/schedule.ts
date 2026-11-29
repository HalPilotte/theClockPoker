export type Session = {
  id: string;
  name: string;
  start: string;
  end: string;
  intervalMin: number;
  payout: number;
};

export type PeriodHit = {
  session: Session;
  periodStart: Date;
  periodEnd: Date;
};

export type PeriodMiss = { next: Date };

export function parseHHMM(value: string): number | null {
  const match = /^([01]\d|2[0-3]):([0-5]\d)$/.exec(value);
  if (!match) return null;
  return Number(match[1]) * 60 + Number(match[2]);
}

function dayStart(date: Date): Date {
  const start = new Date(date.getTime());
  start.setHours(0, 0, 0, 0);
  return start;
}

function msOfDay(date: Date): number {
  return date.getTime() - dayStart(date).getTime();
}

function atMs(day: Date, ms: number): Date {
  return new Date(dayStart(day).getTime() + ms);
}

function nextStart(now: Date, sorted: Session[]): Date {
  const nowMs = msOfDay(now);
  for (const session of sorted) {
    const startMin = parseHHMM(session.start);
    if (startMin === null) continue;
    const startMs = startMin * 60_000;
    if (startMs > nowMs) return atMs(now, startMs);
  }
  const tomorrow = new Date(now.getTime());
  tomorrow.setDate(tomorrow.getDate() + 1);
  const first = sorted[0];
  const startMin = first ? (parseHHMM(first.start) ?? 0) : 0;
  return atMs(tomorrow, startMin * 60_000);
}

/** Half-open periods [start, end). An exact boundary belongs to the next period. */
export function currentPeriod(now: Date, sessions: Session[]): PeriodHit | PeriodMiss {
  const sorted = [...sessions].sort(
    (a, b) => (parseHHMM(a.start) ?? 0) - (parseHHMM(b.start) ?? 0),
  );
  const nowMs = msOfDay(now);
  for (const session of sorted) {
    const startMin = parseHHMM(session.start);
    const endMin = parseHHMM(session.end);
    if (startMin === null || endMin === null) continue;
    const startMs = startMin * 60_000;
    const endMs = endMin * 60_000;
    if (nowMs < startMs || nowMs >= endMs) continue;
    const stepMs = session.intervalMin * 60_000;
    if (stepMs <= 0) continue;
    const k = Math.floor((nowMs - startMs) / stepMs);
    const periodStartMs = startMs + k * stepMs;
    const periodEndMs = Math.min(periodStartMs + stepMs, endMs);
    return {
      session,
      periodStart: atMs(now, periodStartMs),
      periodEnd: atMs(now, periodEndMs),
    };
  }
  return { next: nextStart(now, sorted) };
}

export function sessionsOverlap(
  a: { start: string; end: string },
  b: { start: string; end: string },
): boolean {
  const aStart = parseHHMM(a.start);
  const aEnd = parseHHMM(a.end);
  const bStart = parseHHMM(b.start);
  const bEnd = parseHHMM(b.end);
  if (aStart === null || aEnd === null || bStart === null || bEnd === null) return false;
  return aStart < bEnd && bStart < aEnd;
}

export type SessionInput = {
  name: string;
  start: string;
  end: string;
  intervalMin: number;
  payout: number;
};

export function validateSessionFields(
  input: SessionInput,
  others: Session[],
  selfId?: string,
): string | null {
  const name = input.name.trim();
  if (!name) return 'Enter a session name.';
  if (name.length > 60) return 'Session name is too long.';
  const start = parseHHMM(input.start);
  const end = parseHHMM(input.end);
  if (start === null || end === null) return 'Use times like 09:00 and 17:00.';
  if (end <= start) {
    return 'End time must be later than the start time on the same day. Overnight sessions are not supported.';
  }
  if (!Number.isInteger(input.intervalMin) || input.intervalMin < 1 || input.intervalMin > 240) {
    return 'Interval must be a whole number of minutes from 1 to 240.';
  }
  if (!Number.isInteger(input.payout) || input.payout < 0) {
    return 'Payout must be a whole dollar amount, 0 or more.';
  }
  for (const other of others) {
    if (selfId && other.id === selfId) continue;
    if (sessionsOverlap(input, other)) {
      return `That overlaps "${other.name}" (${other.start}–${other.end}). Sessions can't overlap.`;
    }
  }
  return null;
}
