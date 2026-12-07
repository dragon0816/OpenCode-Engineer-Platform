import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { PluginRegistry } from '../../../apps/adapter/src/plugins/registry.ts';
import { CapabilityLibrary } from '../../../apps/adapter/src/runs/capability-library.ts';
import { KnowledgeStore } from '../../../packages/knowledge/src/store.ts';
import { canonical, sha256 } from '../../../packages/knowledge/src/snapshot.ts';
import { goldFixture } from '../knowledge/gold.ts';
import { samplePlugin } from '../plugins/package.ts';

export const currentVault = 'synthetic-current';

// Adds state from a browser-flavor installation in regular use to a data root migrated by browser version 1.0.15
// (Web 31, knowledge 9) or newer: default Skills including the three web Skills and one of the
// owner's own, a scheduled task with history, an assistant project folder with a repository location, web tool
// audit rows, finished work items, a second published vault with many passages that an assistant reads, an
// installed plugin, SearXNG files and settings audit rows. All values are synthetic.
export function seedCurrentBrowserFixture(data: string, projectFolder: string) {
  const web = join(data, 'web');
  const knowledgeFile = join(web, 'knowledge.sqlite');
  const { snapshot } = goldFixture();
  snapshot.vault = { ...snapshot.vault, id: currentVault, title: 'Synthetic Current' };
  snapshot.publication.revision = currentVault + '.v1';
  for (let index = 0; index < 400; index++) {
    const id = 'current-card-' + index;
    const text = 'Synthetic current observation ' + index;
    snapshot.cards.push({ id, type: 'fixture', key: id, title: id, version: '1', fields: {} });
    snapshot.passages.push({ id, sourceId: snapshot.sources[0].id, cardId: id, locator: 'section ' + index, text, sha256: sha256(text) });
    snapshot.relationships.push({ from: id, to: 'current-card-' + ((index + 1) % 400), kind: 'references' });
  }
  const knowledge = new KnowledgeStore(knowledgeFile);
  try { knowledge.import(snapshot, Buffer.from(canonical(snapshot))); }
  finally { knowledge.close(); }

  using db = new DatabaseSync(join(web, 'web.sqlite'));
  db.exec('PRAGMA foreign_keys = ON');
  const transaction = <T>(work: () => T) => {
    db.exec('BEGIN IMMEDIATE');
    try { const result = work(); db.exec('COMMIT'); return result; }
    catch (error) { db.exec('ROLLBACK'); throw error; }
  };
  const library = new CapabilityLibrary(db, transaction);
  library.seed();
  library.install(new Map([['SKILL.md', Buffer.from('---\nname: synthetic-owner-notes\n' +
    'description: Keep synthetic meeting notes in a fixed outline.\n---\n\n# Synthetic owner notes\n\nWrite three short sections.\n')]]),
  'Owner upload');

  const now = Date.UTC(2026, 10, 27, 1, 0, 0);
  db.prepare('INSERT INTO agent_knowledge_reads VALUES (?,?)').run('main', currentVault);
  db.prepare('INSERT INTO scheduled_agent_tasks VALUES (?,?,?,?,?,?,?)').run('task-daily-summary', 'Synthetic daily summary',
    JSON.stringify({ assistantId: 'main', capabilities: { skills: [], workflows: [], mcp: [] }, approvedEffects: [],
      instruction: 'Summarize the synthetic notes.', recurrence: { kind: 'daily', zone: 'Asia/Taipei', time: '09:00' } }),
    'active', now - 86_400_000, now + 3_600_000, 2);
  db.prepare(`INSERT INTO scheduled_agent_occurrences(id,task_id,occurrence_key,due_at,state,started_at,finished_at,session_id,reason)
    VALUES (?,?,?,?,?,?,?,?,?)`).run('occurrence-1', 'task-daily-summary', '2026-11-27T09:00', now - 3_600_000, 'succeeded',
    now - 3_590_000, now - 3_500_000, 'visible', null);
  db.prepare('INSERT INTO assistant_project_folders VALUES (?,?,?,?,?,?,?,?,?,?)').run('main', projectFolder,
    projectFolder.toLowerCase(), 'synthetic-identity', 'public', 'review', 'write', 1, 'npm test', 'main');
  db.prepare('INSERT INTO assistant_project_grants (path_key,profile,runtime_sid,helper_sid,helper_access) VALUES (?,?,?,?,?)')
    .run(projectFolder.toLowerCase(), 'synthetic-profile',
    'S-1-15-2-1-2-3-4-5-6-7', null, null);
  db.prepare('INSERT INTO assistant_project_locations VALUES (?,?,?,?,?,?)').run('main', 'local',
    'https://example.invalid/synthetic/project.git', 'existing', null, now);
  const audit = db.prepare('INSERT INTO web_tool_audit(agent_id,kind,target,attempted_at) VALUES (?,?,?,?)');
  for (let index = 0; index < 52; index++) {
    audit.run('main', index % 3 ? 'read' : 'search', index % 3 ? 'https://example.invalid/page-' + index : 'synthetic query ' + index,
      now + index * 1000);
  }
  const workItem = db.prepare(`INSERT INTO agent_work_items(id,agent_id,source,source_key,effect_class,state,enqueued_at,ready_at,payload)
    VALUES (?,?,?,?,?,?,?,?,?)`);
  for (let index = 0; index < 23; index++) {
    workItem.run('work-' + index, 'main', 'direct', 'synthetic-' + index, 'verified_read', index % 5 ? 'succeeded' : 'failed',
      now + index, now + index, JSON.stringify({ text: 'Synthetic request ' + index }));
  }
  const settings = db.prepare('INSERT INTO web_settings_audit(section,changed_at) VALUES (?,?)');
  for (const [index, section] of ['models', 'assistants', 'skills', 'web', 'search', 'projects'].entries()) settings.run(section, now + index);
  db.prepare('INSERT INTO external_helper_settings VALUES (?,?,?,?,?)').run('codex_cli', 0, 1, 0, 1);
  db.prepare('INSERT INTO web_model_notes VALUES (?,?,?)').run('synthetic-default', null, 'Synthetic note');

  const plugins = new PluginRegistry(db, data, '1.0.15');
  plugins.install(plugins.preview(samplePlugin(), 'synthetic owner').token, true, 'synthetic owner');

  const searxng = join(data, 'searxng');
  mkdirSync(join(searxng, 'pycache'), { recursive: true });
  writeFileSync(join(searxng, 'settings.yml'), 'use_default_settings: true\nsearch:\n  safe_search: 1\n');
  writeFileSync(join(searxng, 'pycache', 'synthetic.cpython-312.pyc'), Buffer.from('synthetic bytecode'));
}
