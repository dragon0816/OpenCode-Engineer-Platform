-- Git knowledge-base publishing, LAN pilot (docs/design/KB_GIT_PUBLISHING.md).
-- Credentials and the signing key live in protected storage; these rows keep only opaque references.

CREATE TABLE kb_git_signer (
  id INTEGER PRIMARY KEY CHECK(id = 1),
  public_key TEXT NOT NULL,
  credential_ref TEXT NOT NULL,
  created_at INTEGER NOT NULL
) STRICT;

CREATE TABLE kb_git_publishers (
  vault TEXT PRIMARY KEY,
  repository_id TEXT NOT NULL UNIQUE,
  epoch INTEGER NOT NULL CHECK(epoch > 0),
  remote_url TEXT,
  credential_ref TEXT,
  window_days INTEGER NOT NULL DEFAULT 90 CHECK(window_days BETWEEN 1 AND 365),
  date_fields TEXT NOT NULL DEFAULT '{}',
  updated_at INTEGER NOT NULL
) STRICT;

CREATE TABLE kb_git_editions (
  vault TEXT NOT NULL REFERENCES kb_git_publishers(vault) ON DELETE CASCADE,
  revision TEXT NOT NULL,
  commit_oid TEXT NOT NULL,
  parent_oid TEXT,
  manifest_sha256 TEXT NOT NULL,
  payload_sha256 TEXT NOT NULL,
  prepared_at TEXT NOT NULL,
  state TEXT NOT NULL CHECK(state IN ('committed', 'queued', 'published', 'conflict', 'failed', 'superseded')),
  sequence INTEGER CHECK(sequence IS NULL OR sequence > 0),
  tag_oid TEXT,
  published_at TEXT,
  error TEXT,
  updated_at INTEGER NOT NULL,
  PRIMARY KEY(vault, revision)
) STRICT;

CREATE TABLE kb_git_subscriptions (
  id TEXT PRIMARY KEY,
  url TEXT NOT NULL,
  signer_key TEXT NOT NULL,
  credential_ref TEXT,
  repository_id TEXT,
  epoch INTEGER,
  vault TEXT,
  title TEXT,
  auto_follow TEXT NOT NULL DEFAULT '[]',
  created_at INTEGER NOT NULL,
  checked_at INTEGER,
  verified_at INTEGER,
  published_at TEXT,
  sequence INTEGER,
  head_oid TEXT,
  state TEXT NOT NULL DEFAULT 'pending' CHECK(state IN ('pending', 'current', 'offline', 'blocked', 'expired')),
  error TEXT,
  UNIQUE(url, signer_key)
) STRICT;
