import { readFileSync } from 'node:fs';
import type { DatabaseSync } from 'node:sqlite';

// Rebuild empty helper tables in fixtures made by opening a current WebStore.
export function restoreCursorHelperSchema(db: DatabaseSync, withLimits: boolean) {
  db.exec(`DROP TABLE external_helper_limits; DROP TABLE external_confirmations; DROP TABLE external_snapshots;
    DROP TABLE external_helper_settings; DROP TABLE agent_model_sources;`);
  const creates = readFileSync(new URL('../../../apps/adapter/migrations/020_cursor_agent.sql', import.meta.url), 'utf8')
    .split(';').map((sql) => sql.trim()).filter((sql) => sql.startsWith('CREATE '));
  db.exec(creates.join(';\n'));
  if (withLimits) db.exec(readFileSync(new URL('../../../apps/adapter/migrations/024_external_helper_limits.sql', import.meta.url), 'utf8'));
}
