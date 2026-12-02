CREATE TABLE IF NOT EXISTS web_routed_messages (
  id TEXT PRIMARY KEY,
  session_id TEXT NOT NULL REFERENCES web_sessions(id),
  target_run TEXT NOT NULL,
  decision TEXT NOT NULL CHECK(decision IN ('merge', 'queue', 'fork')),
  reason TEXT NOT NULL,
  note TEXT,
  decided_by TEXT NOT NULL CHECK(decided_by IN ('auto', 'owner')),
  state TEXT NOT NULL CHECK(state IN ('pending', 'consumed', 'follow-up', 'forked', 'failed', 'removed')),
  request_hash TEXT NOT NULL,
  input TEXT NOT NULL,
  reply TEXT,
  fork_session TEXT,
  run_id TEXT,
  consumed_at INTEGER,
  error TEXT,
  delivery TEXT,
  latency_ms INTEGER NOT NULL,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
) STRICT;
CREATE INDEX IF NOT EXISTS web_routed_messages_by_session ON web_routed_messages(session_id, created_at);
CREATE INDEX IF NOT EXISTS web_routed_messages_by_target ON web_routed_messages(target_run, created_at);
