CREATE TABLE skill_revisions (
  name TEXT NOT NULL REFERENCES installed_skills(name) ON DELETE CASCADE,
  revision INTEGER NOT NULL CHECK (revision > 0),
  state TEXT NOT NULL CHECK (state IN ('draft','checked','installed','previous','discarded')),
  base_digest TEXT NOT NULL,
  description TEXT NOT NULL,
  source_md TEXT NOT NULL,
  PRIMARY KEY (name, revision)
) STRICT;
CREATE UNIQUE INDEX skill_pending_revision ON skill_revisions(name) WHERE state IN ('draft','checked');
CREATE UNIQUE INDEX skill_installed_revision ON skill_revisions(name) WHERE state='installed';

CREATE TABLE workflow_revisions (
  workflow_id TEXT PRIMARY KEY REFERENCES imported_workflows(id),
  base_id TEXT NOT NULL REFERENCES imported_workflows(id),
  discarded INTEGER NOT NULL DEFAULT 0 CHECK (discarded IN (0,1)),
  CHECK (workflow_id <> base_id)
) STRICT;
CREATE INDEX workflow_revisions_by_base ON workflow_revisions(base_id);
