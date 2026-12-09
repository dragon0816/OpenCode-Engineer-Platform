// Agent kinds (migration 049, PROPOSAL_PROJECT_ORCHESTRATORS §2). Main orchestrates OEP; BI and the owner's own
// assistants are bots; a project orchestrator belongs to one project and is listed under Projects, not with the bots.
// The kind is read, never back-filled: a recorded choice wins, otherwise the project folder binding decides.
import { readFileSync } from 'node:fs';
import type { DatabaseSync } from 'node:sqlite';
import { atRepo } from '../../../launcher/src/paths.ts';

export type AgentKind = 'main' | 'bot' | 'project';

export function migrateAgentKinds(db: DatabaseSync) {
  db.exec(readFileSync(atRepo('apps/adapter/migrations/049_agent_kinds.sql'), 'utf8'));
}

export function verifyAgentKinds(db: DatabaseSync) {
  db.prepare('SELECT agent_id, kind, chosen_at FROM agent_kind_choices LIMIT 0');
}

/**
 * The effective kind of the `agents` row named by `alias`, as an SQL expression:
 * 1. Main is `main`; BI and the other built-in rows are `bot`.
 * 2. A row in agent_kind_choices gives the kind.
 * 3. Otherwise (assistants from before 049) the assistant holding a folder's write binding is that project's
 *    orchestrator, and so is the holder of the only binding of a folder without a writer. Every other assistant,
 *    read-only bindings included, is a bot. Main's own binding counts as a binding of the folder.
 */
export function agentKindSql(alias: string) {
  return `CASE
    WHEN ${alias}.role='orchestrator' OR ${alias}.builtin_key='main' THEN 'main'
    WHEN ${alias}.builtin_key IS NOT NULL THEN 'bot'
    WHEN EXISTS(SELECT 1 FROM agent_kind_choices k WHERE k.agent_id=${alias}.id)
      THEN (SELECT k.kind FROM agent_kind_choices k WHERE k.agent_id=${alias}.id)
    WHEN EXISTS(SELECT 1 FROM assistant_project_folders f WHERE f.agent_id=${alias}.id AND (f.access='write' OR NOT EXISTS(
      SELECT 1 FROM assistant_project_folders o WHERE o.path_key=f.path_key AND o.agent_id<>f.agent_id))) THEN 'project'
    ELSE 'bot' END`;
}
