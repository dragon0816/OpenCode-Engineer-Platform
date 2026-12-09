-- Agent kinds (PROPOSAL_PROJECT_ORCHESTRATORS §2, owner decision 2026-12-09). Only a kind OEP or the owner records from
-- now on is kept here; an assistant without a row gets its kind from its project folder binding (agent-kinds.ts). The
-- table is empty when created and no existing row changes, so upgrade reconciliation sees one new empty table and a
-- rollback to schema 48 finds every row as it was.
CREATE TABLE IF NOT EXISTS agent_kind_choices (
  agent_id TEXT PRIMARY KEY REFERENCES agents(id) ON DELETE RESTRICT ON UPDATE RESTRICT,
  kind TEXT NOT NULL CHECK(kind IN ('bot', 'project')),
  chosen_at INTEGER NOT NULL
) STRICT;
