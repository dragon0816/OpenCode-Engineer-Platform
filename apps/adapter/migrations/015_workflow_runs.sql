CREATE TABLE workflow_runs (
  id TEXT PRIMARY KEY,
  workflow_id TEXT NOT NULL REFERENCES imported_workflows(id),
  digest TEXT NOT NULL,
  status TEXT NOT NULL CHECK (status IN ('running','succeeded','failed','cancelled','timed-out','interrupted')),
  mode TEXT NOT NULL CHECK (mode IN ('preview','run')),
  assistant TEXT NOT NULL,
  origin TEXT NOT NULL CHECK (origin IN ('owner','chat')),
  started_at INTEGER NOT NULL,
  finished_at INTEGER,
  error TEXT,
  log TEXT NOT NULL DEFAULT '[]',
  outputs TEXT
) STRICT;
CREATE INDEX workflow_runs_history ON workflow_runs(workflow_id,started_at DESC);

CREATE TABLE workflow_approvals (
  workflow_id TEXT PRIMARY KEY REFERENCES imported_workflows(id),
  digest TEXT NOT NULL,
  preview_id TEXT NOT NULL REFERENCES workflow_runs(id),
  approved_at INTEGER NOT NULL
) STRICT;
