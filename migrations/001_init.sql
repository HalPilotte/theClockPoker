CREATE TABLE sessions (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  start_hhmm TEXT NOT NULL,
  end_hhmm TEXT NOT NULL,
  interval_min INTEGER NOT NULL,
  payout INTEGER NOT NULL
);

CREATE TABLE settings (
  key TEXT PRIMARY KEY,
  value TEXT NOT NULL
);

CREATE TABLE history (
  id TEXT PRIMARY KEY,
  session_id TEXT NOT NULL,
  session_name TEXT NOT NULL,
  period_end TEXT NOT NULL,
  ranks TEXT NOT NULL,
  flush INTEGER NOT NULL,
  table_no TEXT NOT NULL,
  payout INTEGER NOT NULL,
  UNIQUE (session_id, period_end)
);

CREATE TABLE live (
  id INTEGER PRIMARY KEY CHECK (id = 1),
  period_end TEXT,
  session_id TEXT,
  session_name TEXT,
  payout INTEGER,
  ranks TEXT,
  flush INTEGER NOT NULL DEFAULT 0,
  table_no TEXT,
  phase TEXT NOT NULL DEFAULT 'blank',
  logged INTEGER NOT NULL DEFAULT 0,
  chime_fired INTEGER NOT NULL DEFAULT 0,
  undo_json TEXT
);
