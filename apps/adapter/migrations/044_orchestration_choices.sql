-- Folder-bound assistants orchestrate by default (owner decision 2026-12-07). Only a choice the owner saves from now on
-- is kept here; agent_orchestration_settings (039) mixed explicit choices with the old default-off rows of the wizard
-- and is no longer read. It stays unchanged so a rollback finds it as it was.
CREATE TABLE IF NOT EXISTS agent_orchestration_choices (
  agent_id TEXT PRIMARY KEY REFERENCES agents(id) ON DELETE RESTRICT ON UPDATE RESTRICT,
  enabled INTEGER NOT NULL CHECK(enabled IN (0, 1))
) STRICT;
