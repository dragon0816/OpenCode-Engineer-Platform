import { randomUUID } from 'node:crypto';
import { existsSync, mkdirSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { verifyKnowledgePath } from '../../../launcher/src/knowledge.ts';
import { canonical, record, string, validateSnapshot, type Snapshot } from '../../../../packages/knowledge/src/snapshot.ts';
import { checkDirectory } from '../runs/workspace.ts';
import { defaults, type PipelineSettings } from './pipeline-settings.ts';
import { domainList, normalizeDomain, unclassified, validDomainLabel, type Domain } from '../../../../packages/knowledge/src/bi/domains.ts';
import type { AssistAudit, AssistClassification, AssistDraft, AssistMessage, AssistRevision, AssistScope } from './assist-types.ts';
import type { Classification } from '../runs/delegation-ledger.ts';
import type { DomainPacks } from './domain-packs.ts';

export type Workspace = { id: string; title: string; allowModel: boolean; schema: Snapshot['schema']; version: number;
  conflicts: number; snapshot?: Snapshot; sourceFolder?: string; domains?: Domain[]; packs?: DomainPacks };

export class BiWorkspaces {
  readonly root: string;
  private database?: DatabaseSync;

  constructor(dataRoot: string, pluginId = 'oep.bi-knowledge') { this.root = join(dataRoot, 'plugin-data', pluginId); }

  private db() {
    if (this.database) return this.database;
    const parent = dirname(this.root);
    checkDirectory(dirname(parent));
    mkdirSync(parent, { recursive: true });
    checkDirectory(parent);
    mkdirSync(this.root, { recursive: true });
    const path = join(this.root, 'workspaces.sqlite');
    verifyKnowledgePath(path);
    const database = new DatabaseSync(path);
    try {
      database.exec(`CREATE TABLE IF NOT EXISTS workspaces (id TEXT PRIMARY KEY, body TEXT NOT NULL) STRICT;
        CREATE TABLE IF NOT EXISTS stage_settings (target TEXT PRIMARY KEY, body TEXT NOT NULL) STRICT;
        CREATE TABLE IF NOT EXISTS domains (vault TEXT PRIMARY KEY, body TEXT NOT NULL) STRICT;
        CREATE TABLE IF NOT EXISTS question_sets (target TEXT NOT NULL, name TEXT NOT NULL, body TEXT NOT NULL,
          PRIMARY KEY(target, name)) STRICT;
        CREATE TABLE IF NOT EXISTS assist_classifications (vault TEXT NOT NULL, domain TEXT NOT NULL,
          label TEXT NOT NULL, revision INTEGER NOT NULL, PRIMARY KEY(vault, domain)) STRICT;
        CREATE TABLE IF NOT EXISTS assist_revisions (scope TEXT NOT NULL, revision INTEGER NOT NULL,
          action TEXT NOT NULL, at INTEGER NOT NULL, draft TEXT NOT NULL, PRIMARY KEY(scope, revision)) STRICT;
        CREATE TABLE IF NOT EXISTS assist_audit (id INTEGER PRIMARY KEY, scope TEXT NOT NULL,
          at INTEGER NOT NULL, action TEXT NOT NULL, provider TEXT, revision INTEGER, issue TEXT, message TEXT) STRICT;
        CREATE INDEX IF NOT EXISTS assist_audit_scope ON assist_audit(scope,id);`);
      if (!database.prepare("SELECT 1 FROM pragma_table_info('assist_audit') WHERE name='message'").get()) {
        database.exec('ALTER TABLE assist_audit ADD COLUMN message TEXT');
      }
      database.exec(`CREATE INDEX IF NOT EXISTS assist_chat_scope ON assist_audit(
        json_extract(scope,'$.vault'), json_extract(scope,'$.domain'), json_extract(scope,'$.stage'), id)
        WHERE message IS NOT NULL`);
    } catch (error) { database.close(); throw error; }
    return this.database = database;
  }

  close() { this.database?.close(); }

  domains(vault: string): Domain[] {
    if (!this.database && !existsSync(join(this.root, 'workspaces.sqlite'))) return [];
    const row = this.db().prepare('SELECT body FROM domains WHERE vault=?').get(vault);
    return row ? JSON.parse(String(row.body)) as Domain[] : [];
  }

  setDomain(vault: string, current: () => Domain[], id: unknown, value: unknown, confidential?: unknown) {
    if (confidential !== undefined && typeof confidential !== 'boolean') throw new Error('Invalid domain classification');
    if (!validDomainLabel(value)) throw new Error('Invalid domain name');
    const label = value.trim();
    const db = this.db();
    db.exec('BEGIN IMMEDIATE');
    try {
      const domains = current().filter(domain => domain.id !== unclassified.id);
      if (domains.some(domain => domain.id !== id && normalizeDomain(domain.label) === normalizeDomain(label))) {
        throw new Error('Domain name already exists');
      }
      if (id === undefined) {
        if (domains.length >= 100) throw new Error('Domain limit reached');
        const slug = domainList(label)[0]?.id;
        domains.push({ id: slug && !domains.some(domain => domain.id === slug) ? slug : 'domain-' + randomUUID(), label,
          ...(confidential === true && { classification: 'confidential' }) });
      } else {
        const match = domains.find(domain => domain.id === id);
        if (!match) throw new Error('Unknown BI domain');
        match.label = label;
        if (confidential === true) match.classification = 'confidential';
        if (confidential === false && match.classification === 'confidential') match.classification = 'unclassified';
      }
      db.prepare('INSERT INTO domains VALUES (?,?) ON CONFLICT(vault) DO UPDATE SET body=excluded.body')
        .run(vault, JSON.stringify(domains));
      db.exec('COMMIT');
    } catch (error) { db.exec('ROLLBACK'); throw error; }
  }

  settings(target: string, base = defaults): PipelineSettings {
    const row = this.db().prepare('SELECT body FROM stage_settings WHERE target=?').get(target);
    if (!row) return base;
    const stored = JSON.parse(String(row.body)) as Partial<PipelineSettings>;
    return { ...base, ...stored, ingest: { ...base.ingest, ...stored.ingest }, convert: { ...base.convert, ...stored.convert } };
  }

  configure(target: string, settings: PipelineSettings, saveQuestions = false) {
    const db = this.db();
    db.exec('BEGIN IMMEDIATE');
    try {
      this.writeSettings(target, settings);
      if (saveQuestions) this.writeQuestions(target, settings.testing);
      db.exec('COMMIT');
    } catch (error) { db.exec('ROLLBACK'); throw error; }
  }

  configureProject(target: string, rulesTarget: string, settings: PipelineSettings, saveQuestions: boolean) {
    const db = this.db();
    db.exec('BEGIN IMMEDIATE');
    try {
      this.writeSettings(target, settings);
      if (target !== rulesTarget) {
        const rules = this.settings(rulesTarget, settings);
        this.writeSettings(rulesTarget, { ...rules, ingest: settings.ingest });
      }
      if (saveQuestions) this.writeQuestions(target, settings.testing);
      db.exec('COMMIT');
    } catch (error) { db.exec('ROLLBACK'); throw error; }
  }

  private writeSettings(target: string, settings: PipelineSettings) {
    this.db().prepare('INSERT INTO stage_settings VALUES (?,?) ON CONFLICT(target) DO UPDATE SET body=excluded.body')
      .run(target, JSON.stringify(settings));
  }

  private writeQuestions(target: string, testing: PipelineSettings['testing']) {
    this.db().prepare(`INSERT INTO question_sets VALUES (?,?,?)
      ON CONFLICT(target,name) DO UPDATE SET body=excluded.body`).run(target, testing.name, JSON.stringify(testing));
  }

  assistClassification(vault: string, domain: string): AssistClassification {
    const row = this.db().prepare('SELECT label,revision FROM assist_classifications WHERE vault=? AND domain=?').get(vault, domain);
    return { label: (row?.label ?? 'unclassified') as Classification, revision: Number(row?.revision ?? 0) };
  }

  classifyAssist(vault: string, domain: string, label: Classification) {
    const current = this.assistClassification(vault, domain);
    if (label === current.label) return;
    this.db().prepare(`INSERT INTO assist_classifications VALUES (?,?,?,?)
      ON CONFLICT(vault,domain) DO UPDATE SET label=excluded.label,revision=excluded.revision`)
      .run(vault, domain, label, current.revision + 1);
  }

  assistRevision(scope: string) {
    return Number(this.db().prepare('SELECT MAX(revision) AS revision FROM assist_revisions WHERE scope=?').get(scope)?.revision ?? 0);
  }

  assistVersion(scope: string, revision: number): AssistRevision | undefined {
    const row = this.db().prepare('SELECT revision,action,at,draft FROM assist_revisions WHERE scope=? AND revision=?').get(scope, revision);
    if (row) return { ...row, draft: JSON.parse(String(row.draft)) } as AssistRevision;
  }

  assistHistory(scope: string, { vault, domain, stage }: AssistScope, editor?: string) {
    const db = this.db();
    return {
      revisions: db.prepare(`SELECT revision,action,at FROM assist_revisions WHERE scope=?
        ORDER BY revision DESC LIMIT 100`).all(scope) as Omit<AssistRevision, 'draft'>[],
      audit: db.prepare(`SELECT action,at,provider,revision,issue FROM assist_audit WHERE scope=?
        ORDER BY id DESC LIMIT 50`).all(scope) as Omit<AssistAudit, 'message'>[],
      transcript: db.prepare(`SELECT issue,message FROM assist_audit WHERE message IS NOT NULL
        AND json_extract(scope,'$.vault')=? AND json_extract(scope,'$.domain')=? AND json_extract(scope,'$.stage')=?
        AND json_extract(scope,'$.editor') IS ?
        ORDER BY id DESC LIMIT ?`).all(vault, domain, stage, editor ?? null, editor === undefined ? 50 : 8).reverse()
        .map(({ issue, message }) => ({ ...JSON.parse(String(message)) as AssistMessage, issue })),
    };
  }

  auditAssist(scope: string, { action, at, provider, revision, issue, message }: AssistAudit) {
    this.db().prepare('INSERT INTO assist_audit(scope,at,action,provider,revision,issue,message) VALUES (?,?,?,?,?,?,?)')
      .run(scope, at, action, provider ?? null, revision ?? null, issue ?? null, message ? JSON.stringify(message) : null);
  }

  saveAssist(scope: string, key: string, settings: PipelineSettings, before: AssistDraft, after: AssistDraft,
    audit: Pick<AssistAudit, 'provider' | 'issue'> & { action: 'accepted' | 'reverted' }) {
    const db = this.db();
    db.exec('BEGIN IMMEDIATE');
    try {
      let revision = this.assistRevision(scope);
      const record = db.prepare('INSERT INTO assist_revisions VALUES (?,?,?,?,?)');
      const at = Date.now();
      if (!revision || canonical(this.assistVersion(scope, revision)!.draft) !== canonical(before)) {
        record.run(scope, ++revision, 'baseline', at, JSON.stringify(before));
      }
      record.run(scope, ++revision, audit.action, at, JSON.stringify(after));
      this.writeSettings(key, settings);
      if (after.stage === 'testing') this.writeQuestions(key, settings.testing);
      this.auditAssist(scope, { ...audit, at, revision });
      db.exec('COMMIT');
      return revision;
    } catch (error) { db.exec('ROLLBACK'); throw error; }
  }

  adopt(workspace: Workspace, schema: Workspace['schema'], sourceFolder: string | undefined, before: string, after: string,
    settings: PipelineSettings, packs = workspace.packs) {
    const db = this.db();
    db.exec('BEGIN IMMEDIATE');
    try {
      db.prepare('UPDATE workspaces SET body=? WHERE id=?')
        .run(JSON.stringify({ ...workspace, schema, sourceFolder, packs, domains: domainList([
          ...workspace.domains ?? [], ...packs?.domains ?? [],
        ]) }), workspace.id);
      if (before !== after) {
        this.writeSettings(after, settings);
        db.prepare('INSERT OR IGNORE INTO question_sets SELECT ?,name,body FROM question_sets WHERE target=?').run(after, before);
      }
      db.exec('COMMIT');
    } catch (error) { db.exec('ROLLBACK'); throw error; }
  }

  questionSets(target: string) {
    return this.db().prepare('SELECT name FROM question_sets WHERE target=? ORDER BY name').all(target).map(({ name }) => String(name));
  }

  testing(target: string, name: string) {
    const row = this.db().prepare('SELECT body FROM question_sets WHERE target=? AND name=?').get(target, name);
    return row ? JSON.parse(String(row.body)) as PipelineSettings['testing'] : undefined;
  }

  list() {
    return this.db().prepare(`SELECT json_remove(body,'$.snapshot','$.packs') AS body,
      coalesce(json_array_length(body,'$.snapshot.cards'),0) AS cardCount FROM workspaces ORDER BY rowid DESC`).all()
      .map(({ body, cardCount }) => ({ ...JSON.parse(String(body)) as Omit<Workspace, 'snapshot'>, cardCount: Number(cardCount) }));
  }

  get(id: string) {
    const row = this.db().prepare('SELECT body FROM workspaces WHERE id=?').get(id);
    return row ? JSON.parse(String(row.body)) as Workspace : undefined;
  }

  create(title: string, schema: Snapshot['schema'], allowModel: boolean, snapshot?: Snapshot, conflicts = 0, sourceFolder?: string,
    domains?: Domain[], id = 'bi-work-' + randomUUID(), packs?: DomainPacks) {
    const item: Workspace = { id, title, schema, allowModel, version: 0, conflicts, sourceFolder, domains, packs,
      ...(snapshot && { snapshot: { ...snapshot, vault: { ...snapshot.vault, id, title } } }) };
    this.db().prepare('INSERT INTO workspaces VALUES (?,?)').run(id, JSON.stringify(item));
    return item;
  }

  save(workspace: Workspace, version: number) {
    const next = { ...workspace, version: version + 1 };
    const result = this.db().prepare("UPDATE workspaces SET body=? WHERE id=? AND json_extract(body,'$.version')=?")
      .run(JSON.stringify(next), workspace.id, version);
    if (result.changes !== 1) throw new Error('BI working draft changed');
    return next;
  }

  edit(id: string, version: unknown, cardId: unknown, title: unknown, value: unknown) {
    const workspace = this.get(id);
    if (!workspace?.snapshot || workspace.version !== version) throw new Error('BI working draft changed');
    const { snapshot } = workspace;
    const card = snapshot.cards.find(({ id }) => id === cardId);
    if (!card) throw new Error('Unknown BI card');
    card.title = string(title, 'card title', 300).trim();
    const fields = record(value, 'card fields');
    if (Buffer.byteLength(canonical(fields)) > 32_000) throw new Error('BI card exceeds the edit limit');
    const changed = new Set([...Object.keys(card.fields), ...Object.keys(fields)].filter(field =>
      canonical(Object.hasOwn(fields, field) ? fields[field] : null) !== canonical(Object.hasOwn(card.fields, field) ? card.fields[field] : null)));
    const removed = new Set<string>();
    if (snapshot.repository?.evidence) snapshot.repository.evidence = snapshot.repository.evidence.filter(row => {
      if (row.card_id !== card.id || !changed.has(String(row.field))) return true;
      for (const id of Array.isArray(row.passageIds) ? row.passageIds : []) removed.add(String(id));
      return false;
    });
    for (const field of changed) {
      const ids = card.fieldProvenance?.[field];
      if (Array.isArray(ids)) for (const id of ids) removed.add(String(id));
      if (card.fieldProvenance) delete card.fieldProvenance[field];
      if (card.fieldStates) delete card.fieldStates[field];
    }
    card.fields = fields;
    snapshot.passages = snapshot.passages.filter(({ id }) => !removed.has(id));
    snapshot.relationships = snapshot.relationships.filter(({ from, provenance }) => from !== card.id ||
      !changed.has(String(provenance?.sourceField ?? provenance?.source_field)));
    validateSnapshot(snapshot);
    return this.save(workspace, workspace.version);
  }
}
