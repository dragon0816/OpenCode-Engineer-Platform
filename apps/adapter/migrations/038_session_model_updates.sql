CREATE TABLE IF NOT EXISTS web_session_model_updates (
  session_id TEXT PRIMARY KEY REFERENCES web_sessions(id),
  revision INTEGER NOT NULL,
  alias TEXT
) STRICT;
