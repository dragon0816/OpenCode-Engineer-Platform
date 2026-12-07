import type { DatabaseSync } from 'node:sqlite';

// Recreate the grant schema in fixtures built by downgrading a current WebStore.
export function restoreProjectGrantsSchema(db: DatabaseSync, keepJournal = false) {
  if (!keepJournal) db.exec('DROP TABLE IF EXISTS assistant_project_acl_pending');
  db.exec(`ALTER TABLE assistant_project_grants DROP COLUMN identity;
    ALTER TABLE assistant_project_grants DROP COLUMN path;`);
}
