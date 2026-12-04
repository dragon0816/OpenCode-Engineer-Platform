CREATE TABLE IF NOT EXISTS chat_workflow_previews (
  run_id TEXT PRIMARY KEY REFERENCES workflow_runs(id) ON DELETE CASCADE,
  session_id TEXT NOT NULL REFERENCES web_sessions(id) ON DELETE CASCADE
) STRICT;
CREATE INDEX IF NOT EXISTS chat_workflow_previews_session ON chat_workflow_previews(session_id);
