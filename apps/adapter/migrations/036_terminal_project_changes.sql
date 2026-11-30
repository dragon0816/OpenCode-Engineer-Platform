CREATE TABLE terminal_project_changes (
  id TEXT PRIMARY KEY,
  agent_id TEXT NOT NULL REFERENCES agents(id) ON DELETE RESTRICT ON UPDATE RESTRICT,
  binding_revision INTEGER NOT NULL,
  binding_identity TEXT NOT NULL,
  source TEXT NOT NULL CHECK(source IN ('workflow', 'helper', 'terminal')),
  origin TEXT NOT NULL CHECK(origin IN ('local', 'remote')),
  state TEXT NOT NULL CHECK(state IN ('pending', 'applying', 'applied', 'reverting', 'reverted', 'interrupted')),
  files TEXT NOT NULL,
  created_at INTEGER NOT NULL,
  regeneration TEXT
) STRICT;
INSERT INTO terminal_project_changes SELECT * FROM assistant_project_changes;
DROP TABLE assistant_project_changes;
ALTER TABLE terminal_project_changes RENAME TO assistant_project_changes;
CREATE INDEX assistant_project_changes_by_agent ON assistant_project_changes(agent_id, created_at);
