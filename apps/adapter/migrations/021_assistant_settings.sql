CREATE TABLE agent_delegation_settings (
  agent_id TEXT PRIMARY KEY REFERENCES agents(id) ON DELETE RESTRICT ON UPDATE RESTRICT,
  enabled INTEGER NOT NULL CHECK(enabled IN (0, 1))
) STRICT;
