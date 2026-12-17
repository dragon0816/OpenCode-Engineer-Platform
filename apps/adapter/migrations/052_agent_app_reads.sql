-- Application repository grants (Knowledge pipeline design §6.3, 2026-12-17). Which repositories of which Application an
-- assistant may read through the Application's agent tools. Separate from agent_knowledge_reads, which keeps holding the
-- legacy vault grants that verifyAgentLedger checks against knowledge.sqlite. No existing row changes, so a rollback to
-- schema 51 finds every row as it was.
CREATE TABLE IF NOT EXISTS agent_app_reads (
  agent_id TEXT NOT NULL REFERENCES agents(id) ON DELETE RESTRICT ON UPDATE RESTRICT,
  plugin_id TEXT NOT NULL CHECK(length(plugin_id) BETWEEN 1 AND 128),
  repo_id TEXT NOT NULL CHECK(length(repo_id) BETWEEN 1 AND 64),
  PRIMARY KEY(agent_id, plugin_id, repo_id)
) STRICT;
