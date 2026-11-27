CREATE TABLE IF NOT EXISTS scheduled_agent_tasks (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  definition TEXT NOT NULL,
  state TEXT NOT NULL CHECK (state IN ('active','paused','removed')),
  anchor INTEGER NOT NULL,
  next_check INTEGER NOT NULL,
  revision INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS scheduled_agent_occurrences (
  id TEXT PRIMARY KEY,
  task_id TEXT NOT NULL REFERENCES scheduled_agent_tasks(id),
  occurrence_key TEXT NOT NULL,
  due_at INTEGER NOT NULL,
  state TEXT NOT NULL,
  started_at INTEGER,
  finished_at INTEGER,
  session_id TEXT REFERENCES web_sessions(id),
  workflow_run_id TEXT,
  reason TEXT,
  UNIQUE (task_id, occurrence_key)
);
CREATE INDEX IF NOT EXISTS scheduled_agent_history ON scheduled_agent_occurrences(task_id, due_at DESC);
CREATE UNIQUE INDEX IF NOT EXISTS scheduled_agent_occupied ON scheduled_agent_occurrences(task_id)
  WHERE state IN ('queued','running','awaiting_approval','awaiting_input','indeterminate');
CREATE TABLE IF NOT EXISTS agent_task_conversations (
  session_id TEXT PRIMARY KEY REFERENCES web_sessions(id),
  task_origin TEXT NOT NULL,
  workflow_id TEXT NOT NULL,
  input TEXT NOT NULL,
  run_id TEXT
);
CREATE TABLE IF NOT EXISTS scheduled_bi_legacy (
  id TEXT PRIMARY KEY,
  zone TEXT NOT NULL,
  time TEXT NOT NULL,
  state TEXT NOT NULL,
  since INTEGER NOT NULL,
  payload TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS scheduled_bi_legacy_occurrences (
  schedule TEXT NOT NULL,
  wall TEXT NOT NULL,
  zone TEXT NOT NULL,
  utc INTEGER NOT NULL,
  job TEXT PRIMARY KEY,
  state TEXT NOT NULL
);
