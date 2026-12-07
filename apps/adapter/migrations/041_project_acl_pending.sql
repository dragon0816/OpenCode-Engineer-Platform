CREATE TABLE IF NOT EXISTS assistant_project_acl_pending (
  path_key TEXT PRIMARY KEY,
  path TEXT NOT NULL,
  identity TEXT NOT NULL,
  old_grant TEXT,
  new_grant TEXT NOT NULL
);

-- The lookup key folds Unicode and is not necessarily a valid NTFS path.
ALTER TABLE assistant_project_grants ADD COLUMN path TEXT;
ALTER TABLE assistant_project_grants ADD COLUMN identity TEXT;
UPDATE assistant_project_grants AS grant_record SET (path, identity) = (
  SELECT folder.path, folder.identity FROM assistant_project_folders AS folder
  WHERE folder.path_key = grant_record.path_key
  ORDER BY (folder.access = 'write') DESC, folder.agent_id LIMIT 1
);
