CREATE TABLE share_installations (
  binding TEXT NOT NULL,
  family TEXT NOT NULL,
  identity TEXT NOT NULL,
  kind TEXT NOT NULL CHECK(kind IN ('skill','workflow')),
  source_sha TEXT NOT NULL,
  local_id TEXT NOT NULL,
  local_sha TEXT NOT NULL,
  active INTEGER NOT NULL CHECK(active IN (0,1)),
  PRIMARY KEY(binding,identity)
) STRICT;
CREATE UNIQUE INDEX share_active_family ON share_installations(binding,family) WHERE active=1;
CREATE UNIQUE INDEX share_active_local ON share_installations(kind,local_id) WHERE active=1;
