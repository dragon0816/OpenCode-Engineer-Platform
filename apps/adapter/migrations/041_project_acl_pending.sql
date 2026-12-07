CREATE TABLE IF NOT EXISTS assistant_project_acl_pending (
  path_key TEXT PRIMARY KEY,
  path TEXT NOT NULL,
  identity TEXT NOT NULL,
  old_grant TEXT,
  new_grant TEXT NOT NULL
);
