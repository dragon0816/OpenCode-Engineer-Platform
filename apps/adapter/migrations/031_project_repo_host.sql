-- Project location: the host that runs the project and its optional Git repository (OEP 1.0.15).
-- A missing row means the project runs on this computer with no recorded repository.
-- Credentials live in protected storage; credential_ref is only an opaque reference.

CREATE TABLE assistant_project_locations (
  agent_id TEXT PRIMARY KEY REFERENCES agents(id),
  host_id TEXT NOT NULL DEFAULT 'local' CHECK(length(host_id) BETWEEN 1 AND 64),
  repo_url TEXT CHECK(repo_url IS NULL OR length(repo_url) <= 2048),
  repo_origin TEXT CHECK(repo_origin IS NULL OR repo_origin IN ('clone', 'existing')),
  credential_ref TEXT CHECK(credential_ref IS NULL OR length(credential_ref) = 32),
  updated_at INTEGER NOT NULL
) STRICT;
