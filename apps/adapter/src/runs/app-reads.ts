// Application repository grants (migration 052): which repositories of which Application each assistant may read
// through that Application's agent tools. Kept apart from the legacy agent_knowledge_reads vault grants.
import { readFileSync } from 'node:fs';
import type { DatabaseSync } from 'node:sqlite';
import { atRepo } from '../../../launcher/src/paths.ts';

/** One grant as the Agents page sends it: `<application id>/<repository id>`. */
export type AppRead = { plugin: string; repo: string };
export const appReadKey = ({ plugin, repo }: AppRead) => `${plugin}/${repo}`;
export function parseAppRead(value: string): AppRead | undefined {
  const at = value.lastIndexOf('/');
  const plugin = value.slice(0, at), repo = value.slice(at + 1);
  return at > 0 && repo && plugin.length <= 128 && repo.length <= 64 ? { plugin, repo } : undefined;
}

export function migrateAgentAppReads(db: DatabaseSync) {
  db.exec(readFileSync(atRepo('apps/adapter/migrations/052_agent_app_reads.sql'), 'utf8'));
}

export function verifyAgentAppReads(db: DatabaseSync) {
  db.prepare('SELECT agent_id, plugin_id, repo_id FROM agent_app_reads LIMIT 0');
}

export class AppReads {
  private readonly db: DatabaseSync;
  constructor(db: DatabaseSync) { this.db = db; }

  /** The repositories of one Application the assistant may read, sorted. */
  granted(agent: string, plugin: string) {
    return (this.db.prepare('SELECT repo_id AS repo FROM agent_app_reads WHERE agent_id=? AND plugin_id=? ORDER BY repo_id')
      .all(agent, plugin) as { repo: string }[]).map(({ repo }) => repo);
  }

  /** Every grant the assistant holds as `<application>/<repository>` keys, sorted. */
  keys(agent: string) {
    return (this.db.prepare('SELECT plugin_id AS plugin, repo_id AS repo FROM agent_app_reads WHERE agent_id=? ORDER BY plugin_id, repo_id')
      .all(agent) as AppRead[]).map(appReadKey);
  }

  /** Replaces the assistant's grants with these. */
  replace(agent: string, reads: readonly AppRead[]) {
    this.db.prepare('DELETE FROM agent_app_reads WHERE agent_id=?').run(agent);
    const add = this.db.prepare('INSERT OR IGNORE INTO agent_app_reads VALUES (?,?,?)');
    for (const { plugin, repo } of reads) add.run(agent, plugin, repo);
  }

  /** Drops every grant for a removed Application, or for one of its repositories when repo is given. */
  revoke(plugin: string, repo?: string) {
    if (repo === undefined) this.db.prepare('DELETE FROM agent_app_reads WHERE plugin_id=?').run(plugin);
    else this.db.prepare('DELETE FROM agent_app_reads WHERE plugin_id=? AND repo_id=?').run(plugin, repo);
  }
}
