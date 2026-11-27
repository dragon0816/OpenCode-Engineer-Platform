ALTER TABLE assistant_project_folders ADD COLUMN test_command TEXT;
ALTER TABLE assistant_project_folders ADD COLUMN default_branch TEXT;
ALTER TABLE assistant_project_changes ADD COLUMN regeneration TEXT;

CREATE TABLE assistant_project_handovers (
  id INTEGER PRIMARY KEY,
  source_agent_id TEXT NOT NULL REFERENCES agents(id),
  target_agent_id TEXT NOT NULL REFERENCES agents(id),
  binding_identity TEXT NOT NULL,
  source_revision INTEGER NOT NULL,
  target_revision INTEGER NOT NULL,
  handed_over_at INTEGER NOT NULL
) STRICT;
