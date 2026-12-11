// Project computer names (migration 050). Each project folder binding records the name of the computer it was opened
// on. Existing bindings are seeded with this computer's name when the table is created, because every binding made
// before 050 was made by this OEP instance on this computer (only the local project host exists).
import { readFileSync } from 'node:fs';
import { hostname } from 'node:os';
import type { DatabaseSync } from 'node:sqlite';
import { atRepo } from '../../../launcher/src/paths.ts';

/** This computer's name as recorded with a project, or null when the OS reports none the table can hold. */
export function thisComputerName() {
  const name = hostname().trim();
  return name && name.length <= 255 ? name : null;
}

/** The rows migration 050 seeds: one per existing project folder binding, named after this computer. */
export function legacyProjectComputers(db: DatabaseSync, name = thisComputerName()) {
  if (!name || !db.prepare("SELECT 1 FROM sqlite_schema WHERE type='table' AND name='assistant_project_folders'").get()) return [];
  return (db.prepare('SELECT agent_id FROM assistant_project_folders ORDER BY agent_id').all() as { agent_id: string }[])
    .map(({ agent_id: agent }) => [agent, name] as const);
}

/**
 * Creates the table and seeds the existing bindings. A table that already exists is left as it is, so running the
 * migration again changes nothing, and upgrade reconciliation compares it like any other existing table.
 */
export function migrateProjectComputers(db: DatabaseSync) {
  if (db.prepare("SELECT 1 FROM sqlite_schema WHERE type='table' AND name='assistant_project_computers'").get()) return;
  db.exec(readFileSync(atRepo('apps/adapter/migrations/050_project_computers.sql'), 'utf8'));
  const insert = db.prepare('INSERT OR IGNORE INTO assistant_project_computers VALUES (?, ?)');
  for (const [agent, name] of legacyProjectComputers(db)) insert.run(agent, name);
}

export function verifyProjectComputers(db: DatabaseSync) {
  db.prepare('SELECT agent_id, computer_name FROM assistant_project_computers LIMIT 0');
}
