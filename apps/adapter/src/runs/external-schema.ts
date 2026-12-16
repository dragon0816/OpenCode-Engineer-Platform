import { readFileSync } from 'node:fs';
import type { DatabaseSync } from 'node:sqlite';
import { atRepo } from '../../../launcher/src/paths.ts';

export const externalTables = ['external_helper_settings', 'external_sources', 'external_snapshots', 'external_confirmations'];
const definitions = () => readFileSync(atRepo('apps/adapter/migrations/006_external_helpers.sql'), 'utf8');
const modelSources = () => readFileSync(atRepo('apps/adapter/migrations/007_agent_model_sources.sql'), 'utf8');
const cursorAgent = () => readFileSync(atRepo('apps/adapter/migrations/020_cursor_agent.sql'), 'utf8');
const helperLimits = () => readFileSync(atRepo('apps/adapter/migrations/024_external_helper_limits.sql'), 'utf8');
const geminiCli = () => readFileSync(atRepo('apps/adapter/migrations/032_gemini_cli.sql'), 'utf8');
const antigravityCli = () => readFileSync(atRepo('apps/adapter/migrations/042_antigravity_cli.sql'), 'utf8');
const copilotCli = () => readFileSync(atRepo('apps/adapter/migrations/051_copilot_cli.sql'), 'utf8');
const creates = (sql: string) => sql.split(';').map((part) => part.trim()).filter((part) => part.startsWith('CREATE '));
const cursorDefinitions = () => creates(cursorAgent());
const geminiDefinitions = () => creates(geminiCli());
const antigravityDefinitions = () => creates(antigravityCli());
const copilotDefinitions = () => creates(copilotCli());
const notTable = (...tables: string[]) => (sql: string) => !tables.some((table) => sql.startsWith(`CREATE TABLE ${table} `));
const sources = () => definitions().split(';').find((sql) => sql.trim().startsWith('CREATE TABLE external_sources '))!;

export function migrateExternalHelpers(db: DatabaseSync) {
  db.exec(definitions());
}

export function verifyExternalHelpers(db: DatabaseSync, tables = copilotDefinitions()) {
  verifyDefinitions(db, externalTables, [sources(), ...tables.filter(notTable('agent_model_sources', 'external_helper_limits'))].join(';'));
}

export function migrateExternalHelperLimits(db: DatabaseSync) {
  db.exec(helperLimits());
}

export function verifyExternalHelperLimits(db: DatabaseSync, tables = copilotDefinitions()) {
  verifyDefinitions(db, ['external_helper_limits'], tables.find((sql) => sql.startsWith('CREATE TABLE external_helper_limits '))!);
}

export function migrateAgentModelSources(db: DatabaseSync) {
  db.exec(modelSources());
}

export function verifyAgentModelSources(db: DatabaseSync, tables = copilotDefinitions()) {
  verifyDefinitions(db, ['agent_model_sources'], tables.find((sql) => sql.startsWith('CREATE TABLE agent_model_sources '))!);
}

export function migrateCursorAgent(db: DatabaseSync) {
  verifyDefinitions(db, externalTables, definitions());
  verifyDefinitions(db, ['agent_model_sources'], modelSources());
  db.exec(cursorAgent());
}

// Adds Gemini CLI to the provider checks. SQLite cannot change a CHECK constraint, so the tables are rebuilt from the
// Cursor Agent definitions (020) and the helper limits (024), which must match exactly before the copy. Tables that
// already have the Gemini CLI definitions are left as they are.
export function migrateGeminiCli(db: DatabaseSync) {
  if ([geminiDefinitions(), antigravityDefinitions(), copilotDefinitions()].some(tables => matches(db, tables))) return;
  verifyDefinitions(db, externalTables, [sources(), ...cursorDefinitions().filter(notTable('agent_model_sources'))].join(';'));
  verifyDefinitions(db, ['agent_model_sources'], cursorDefinitions().find((sql) => sql.startsWith('CREATE TABLE agent_model_sources '))!);
  verifyDefinitions(db, ['external_helper_limits'], helperLimits());
  db.exec(geminiCli());
}

export function migrateAntigravityCli(db: DatabaseSync) {
  // Tables that already have these or later definitions (a store reopened at an older version) stay as they are.
  if ([antigravityDefinitions(), copilotDefinitions()].some(tables => matches(db, tables))) return;
  const gemini = geminiDefinitions();
  verifyExternalHelpers(db, gemini);
  verifyAgentModelSources(db, gemini);
  verifyExternalHelperLimits(db, gemini);
  db.exec(antigravityCli());
}

// Adds GitHub Copilot CLI to the provider checks, the same way as Antigravity (042).
export function migrateCopilotCli(db: DatabaseSync) {
  if (matches(db, copilotDefinitions())) return;
  const antigravity = antigravityDefinitions();
  verifyExternalHelpers(db, antigravity);
  verifyAgentModelSources(db, antigravity);
  verifyExternalHelperLimits(db, antigravity);
  db.exec(copilotCli());
}

/** Whether the helper tables have exactly these definitions. */
function matches(db: DatabaseSync, tables: string[]) {
  try {
    verifyExternalHelpers(db, tables);
    verifyAgentModelSources(db, tables);
    verifyExternalHelperLimits(db, tables);
    return true;
  } catch { return false; }
}

function verifyDefinitions(db: DatabaseSync, tables: string[], definitions: string) {
  const rows = db.prepare('SELECT sql FROM sqlite_schema WHERE tbl_name IN (SELECT value FROM json_each(?)) AND sql IS NOT NULL')
    .all(JSON.stringify(tables));
  const normalize = (sql: string) => sql.trim().replace('CREATE TABLE IF NOT EXISTS ', 'CREATE TABLE ').replace(/\s+/g, ' ');
  const actual = new Set(rows.map(({ sql }) => normalize(String(sql))));
  const expected = definitions.split(';').map(normalize).filter(Boolean);
  if (actual.size !== expected.length || expected.some((sql) => !actual.has(sql))) {
    throw new Error('External helper tables or indexes do not match the migration');
  }
}
