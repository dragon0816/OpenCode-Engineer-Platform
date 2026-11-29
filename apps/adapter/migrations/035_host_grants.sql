CREATE TABLE IF NOT EXISTS host_grants (
  id TEXT PRIMARY KEY,
  kind TEXT NOT NULL,
  resource TEXT NOT NULL,
  mode TEXT NOT NULL,
  fingerprint TEXT,
  expires_at INTEGER,
  created_at INTEGER NOT NULL,
  revoked_at INTEGER
);

CREATE TABLE IF NOT EXISTS host_grant_uses (
  grant_id TEXT NOT NULL REFERENCES host_grants(id),
  at INTEGER NOT NULL,
  run_id TEXT,
  operation TEXT NOT NULL,
  result TEXT NOT NULL,
  duration_ms INTEGER NOT NULL
);
