CREATE TABLE assistant_project_folders (
  agent_id TEXT PRIMARY KEY REFERENCES agents(id) ON DELETE RESTRICT ON UPDATE RESTRICT,
  path TEXT NOT NULL,
  path_key TEXT NOT NULL,
  identity TEXT NOT NULL,
  classification TEXT NOT NULL CHECK(classification IN ('unclassified', 'public', 'confidential')),
  mode TEXT NOT NULL CHECK(mode IN ('review', 'direct')),
  access TEXT NOT NULL CHECK(access IN ('write', 'read')),
  revision INTEGER NOT NULL CHECK(revision > 0)
) STRICT;
CREATE UNIQUE INDEX assistant_project_folder_writer ON assistant_project_folders(path_key) WHERE access='write';

CREATE TABLE assistant_project_grants (
  path_key TEXT PRIMARY KEY,
  profile TEXT NOT NULL,
  runtime_sid TEXT NOT NULL,
  helper_sid TEXT,
  helper_access TEXT CHECK(helper_access IN ('read', 'deny'))
) STRICT;

CREATE TABLE assistant_project_changes (
  id TEXT PRIMARY KEY,
  agent_id TEXT NOT NULL REFERENCES agents(id) ON DELETE RESTRICT ON UPDATE RESTRICT,
  binding_revision INTEGER NOT NULL,
  binding_identity TEXT NOT NULL,
  source TEXT NOT NULL CHECK(source IN ('workflow', 'helper')),
  origin TEXT NOT NULL CHECK(origin IN ('local', 'remote')),
  state TEXT NOT NULL CHECK(state IN ('pending', 'applying', 'applied', 'reverting', 'reverted', 'interrupted')),
  files TEXT NOT NULL,
  created_at INTEGER NOT NULL
) STRICT;
CREATE INDEX assistant_project_changes_by_agent ON assistant_project_changes(agent_id, created_at);
