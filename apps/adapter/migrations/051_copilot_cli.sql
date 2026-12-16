ALTER TABLE external_helper_limits RENAME TO old_external_helper_limits;

ALTER TABLE external_helper_settings RENAME TO old_external_helper_settings;

ALTER TABLE external_confirmations RENAME TO old_external_confirmations;

ALTER TABLE external_snapshots RENAME TO old_external_snapshots;

ALTER TABLE agent_model_sources RENAME TO old_agent_model_sources;

DROP INDEX external_snapshots_parent;

CREATE TABLE external_helper_settings (
  provider TEXT PRIMARY KEY CHECK(provider IN ('claude_code','codex_cli','cursor_agent','gemini_cli','antigravity_cli','copilot_cli')),
  enabled INTEGER NOT NULL CHECK(enabled IN (0,1)),
  confirm_each_run INTEGER NOT NULL CHECK(confirm_each_run IN (0,1)),
  terms_confirmed INTEGER NOT NULL CHECK(terms_confirmed IN (0,1)),
  revision INTEGER NOT NULL CHECK(revision > 0),
  CHECK(provider <> 'claude_code' OR enabled = 0 OR terms_confirmed = 1),
  CHECK(provider = 'claude_code' OR terms_confirmed = 0)
) STRICT;

CREATE TABLE external_snapshots (
  id TEXT PRIMARY KEY,
  session_id TEXT NOT NULL REFERENCES web_sessions(id),
  parent_run_id TEXT NOT NULL,
  provider TEXT NOT NULL CHECK(provider IN ('claude_code','codex_cli','cursor_agent','gemini_cli','antigravity_cli','copilot_cli')),
  settings_revision INTEGER NOT NULL CHECK(settings_revision > 0),
  digest TEXT NOT NULL CHECK(length(digest) = 64),
  manifest TEXT NOT NULL CHECK(json_valid(manifest)),
  content BLOB NOT NULL CHECK(length(content) BETWEEN 1 AND 41943040),
  created_at INTEGER NOT NULL
) STRICT;

CREATE INDEX external_snapshots_parent ON external_snapshots(session_id,parent_run_id);

CREATE TABLE external_confirmations (
  delegation_id TEXT PRIMARY KEY REFERENCES delegations(id),
  snapshot_id TEXT NOT NULL REFERENCES external_snapshots(id),
  expires_at INTEGER NOT NULL,
  challenge TEXT NOT NULL UNIQUE CHECK(length(challenge) = 36),
  decision TEXT CHECK(decision IN ('confirmed','owner_selection')),
  decided_at INTEGER,
  CHECK((decision IS NULL) = (decided_at IS NULL))
) STRICT;

CREATE TABLE agent_model_sources (
  agent_id TEXT PRIMARY KEY NOT NULL REFERENCES agents(id),
  source TEXT NOT NULL CHECK(source IN ('codex_cli', 'claude_code', 'cursor_agent', 'gemini_cli', 'antigravity_cli', 'copilot_cli'))
) STRICT;

CREATE TABLE external_helper_limits (
  provider TEXT PRIMARY KEY REFERENCES external_helper_settings(provider),
  timeout_seconds INTEGER NOT NULL CHECK(timeout_seconds BETWEEN 15 AND 1800),
  max_turns INTEGER,
  CHECK((provider = 'claude_code' AND max_turns IS NOT NULL AND max_turns BETWEEN 1 AND 100)
    OR (provider <> 'claude_code' AND max_turns IS NULL))
) STRICT;

INSERT INTO external_helper_settings SELECT * FROM old_external_helper_settings;

INSERT INTO external_snapshots SELECT * FROM old_external_snapshots;

INSERT INTO external_confirmations SELECT * FROM old_external_confirmations;

INSERT INTO agent_model_sources SELECT * FROM old_agent_model_sources;

INSERT INTO external_helper_limits SELECT * FROM old_external_helper_limits;

DROP TABLE old_external_helper_limits;

DROP TABLE old_external_confirmations;

DROP TABLE old_external_snapshots;

DROP TABLE old_external_helper_settings;

DROP TABLE old_agent_model_sources;
