CREATE TABLE agent_workbook_settings (
  agent_id TEXT PRIMARY KEY REFERENCES agents(id),
  enabled INTEGER NOT NULL CHECK(enabled IN (0, 1))
) STRICT;
