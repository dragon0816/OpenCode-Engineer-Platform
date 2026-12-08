-- Run-scoped sub-agents (PROPOSAL_APPLICATIONS_AND_PLUGINS C.5; the core of option A in
-- PROPOSAL_MULTI_PROVIDER_ORCHESTRATION §1). A sub-agent belongs to one turn of a web conversation: it runs inside that
-- turn's tool call as a delegated turn of the same agent, its card shows in that conversation like a delegation's, and
-- it ends when the call returns. It is never an agent of its own and never has a sidebar entry. `kind` says what
-- started it: a plugin agent template through oep_run_plugin_agent. oep_spawn_subagent adds its own kind on the same
-- runner. The template column keeps what the card shows (plugin, agent name, digest), never the template text.
CREATE TABLE IF NOT EXISTS subagent_runs (
  id TEXT PRIMARY KEY,
  parent_session_id TEXT NOT NULL REFERENCES web_sessions(id) ON DELETE RESTRICT ON UPDATE RESTRICT,
  parent_run_id TEXT NOT NULL REFERENCES runs(id) ON DELETE RESTRICT ON UPDATE RESTRICT,
  agent_id TEXT NOT NULL REFERENCES agents(id) ON DELETE RESTRICT ON UPDATE RESTRICT,
  kind TEXT NOT NULL CHECK(kind IN ('plugin-agent')),
  template TEXT NOT NULL CHECK(json_valid(template)),
  task TEXT NOT NULL CHECK(length(task) BETWEEN 1 AND 4000),
  child_session_id TEXT REFERENCES web_sessions(id) ON DELETE RESTRICT ON UPDATE RESTRICT,
  -- Bound in the same transaction that saves the child turn, before its run row is written: checked at commit.
  child_run_id TEXT UNIQUE REFERENCES runs(id) ON DELETE RESTRICT ON UPDATE RESTRICT DEFERRABLE INITIALLY DEFERRED,
  status TEXT NOT NULL CHECK(status IN ('running', 'succeeded', 'failed', 'timed_out', 'cancelled')),
  reason_code TEXT,
  result TEXT CHECK(result IS NULL OR json_valid(result)),
  created_at INTEGER NOT NULL,
  finished_at INTEGER,
  CHECK(child_run_id IS NULL OR child_session_id IS NOT NULL),
  CHECK((status = 'running') = (finished_at IS NULL))
) STRICT;

CREATE INDEX IF NOT EXISTS subagent_runs_parent ON subagent_runs(parent_session_id, created_at);
