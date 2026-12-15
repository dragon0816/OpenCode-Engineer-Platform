import { createHash } from 'node:crypto';
import { extname } from 'node:path';
import type { DatabaseSync } from 'node:sqlite';
import { ApprovedLinkError, approvedLink, readApprovedLink, type ApprovedLinkIssue } from '../../../../packages/knowledge/src/bi/link-intake.ts';
import { key } from '../../../../packages/knowledge/src/ingest.ts';
import type { KnowledgeStore } from '../../../../packages/knowledge/src/store.ts';
import type { BiProvenance } from '../../../../packages/knowledge/src/bi/ownership.ts';
import type { Runtime } from '../../../launcher/src/runtime.ts';
import type { Destination } from '../channels/transport.ts';
import { proposeReview } from '../http/review.ts';
import { codeForFallback, webMessage } from '../http/messages.ts';
import { maxUpload } from '../runs/attachments.ts';
import { legacyBiReviewKey } from './source-ownership.ts';
import { biDocumentFile, documentFileLimit, type BiProgress, type DocumentInput, type InboxBuild } from './document-extraction.ts';
import type { ConvertIssue } from './convert-bundle.ts';
import type { IntakeDispatcher, IntakeFile } from '../plugins/intake.ts';

const extensions = new Set(['.txt', '.md', '.csv', '.png', '.jpg', '.jpeg', '.pdf', '.xlsx']);
const textExtensions = new Set(['.txt', '.md', '.csv']);
const legacySupplementReason = '原始檔已保存，請補充 UTF-8 文字供審核。';
const needsSupplement = 'telegram-text-supplement-required';
const prefersSupplement = 'telegram-text-supplement-optional';
const rejectedSource = 'telegram-source-rejected';
const telegramSources = "o.origin='telegram' AND o.agent_id='bi' AND o.account_id='telegram-bi'";
const resumable = `${telegramSources} AND (s.state='scheduled'
  OR (s.state='pending_plugin' AND (s.reason<>? OR s.supplement IS NOT NULL))
  OR (s.state='blocked' AND s.reason=? AND s.bytes IS NOT NULL AND substr(lower(s.ref),-5)<>'.xlsx'))`;
const batchSize = 25;

export function intakeSupplement(source?: { state?: unknown; reason?: unknown; supplemented?: unknown }) {
  if (source?.state !== 'pending_plugin' || source.supplemented) return;
  if (source.reason === needsSupplement) return 'required';
  if (source.reason === prefersSupplement) return 'optional';
}

export function intakeReason(reason: string) {
  const code = linkReasonCodes.find(code => code === reason) ??
    (reason === needsSupplement || reason === prefersSupplement || reason === rejectedSource
      ? reason : codeForFallback(reason) ?? 'intake-blocked');
  return webMessage(code);
}

const linkReasons = {
  unapproved: 'bi-link-unapproved', limit: 'bi-link-too-large', format: 'bi-link-not-text', upstream: 'bi-link-unreachable',
} as const satisfies Record<ApprovedLinkIssue, string>;
const linkTimeoutReason = 'bi-link-timeout';
const linkReasonCodes = [...Object.values(linkReasons), linkTimeoutReason] as const;
type IntakeLinkIssue<Code = (typeof linkReasonCodes)[number]> = Code extends `bi-link-${infer Issue}` ? Issue : never;
function intakeLinkIssue(reason: unknown) {
  return linkReasonCodes.find(code => code === reason)?.slice('bi-link-'.length) as IntakeLinkIssue | undefined;
}
const linkReason = (error: unknown) => error instanceof ApprovedLinkError && error.timedOut ? linkTimeoutReason :
  linkReasons[error instanceof ApprovedLinkError ? error.issue : 'upstream'];
const isWebLink = (ref: string) => /^https?:\/\//i.test(ref);
const incompleteBuild = '轉檔或擷取未產生可送審的卡片。請查看 BI 知識庫的執行詳情。';

type Storage = { db: DatabaseSync; transaction<T>(work: () => T): T };
type ProposalStore = Pick<KnowledgeStore, 'reviewBase' | 'hasReview' | 'uploadReviewSource' | 'reviewSource' | 'stage' |
  'installReviewSchema' | 'enqueueBi' | 'runBi' | 'biCompleted'>;
type ProposalServices = { store: ProposalStore; complete: NonNullable<Runtime['knowledge']>['propose'] };
type DelegatedSource = { id: string; runId: string; workId: string; model: string; task: string;
  files: { name: string; data: Buffer }[] };
export type BiPluginStatus = 'enabled' | 'disabled' | 'missing';
// The knowledge inbox runs in BI Knowledge or Knowledge-Base. A target (knowledge base) selects the Application that
// owns it; without one the inbox uses Knowledge-Base when it can, else BI Knowledge (DECISIONS 2026-12-16).
export type ScheduledPipeline = { status(target?: string): BiPluginStatus; available(target?: string): boolean;
  owner?(target?: string): string;
  /** The Application to name in messages about this target, when naming it tells the owner which one to fix. */
  named?(target?: string): string | undefined;
  conversionWarnings?: (review: string) => ConvertIssue[];
  run(input: DocumentInput, target: string, review: string, provenance: BiProvenance, signal: AbortSignal,
    options?: InboxBuild): Promise<string | undefined> };

export function biProposalServices(knowledge: Runtime['knowledge'], model: () => string | undefined): ProposalServices | undefined {
  if (!knowledge) return;
  const store = knowledge.reviewStore;
  return { complete: (prompt, input, signal, selected = model(), beforeRequest) =>
    knowledge.propose(prompt, input, signal, selected, beforeRequest), store: {
    reviewBase: store.reviewBase.bind(store), hasReview: store.hasReview.bind(store),
    uploadReviewSource: store.uploadReviewSource.bind(store), reviewSource: store.reviewSource.bind(store),
    stage: store.stage.bind(store), installReviewSchema: store.installReviewSchema.bind(store),
    enqueueBi: store.enqueueBi.bind(store), runBi: store.runBi.bind(store), biCompleted: store.biCompleted.bind(store),
  } };
}

export class BiService {
  private readonly storage: Storage;
  private readonly proposal?: ProposalServices;
  private readonly intakeRules?: IntakeDispatcher;
  private readonly staging = new Map<number, Promise<void>>();
  scheduledTarget?: () => string | undefined;
  pluginStatus: (target?: string) => BiPluginStatus = () => 'enabled';
  pipeline?: ScheduledPipeline;
  scheduledLinkFailed?: (id: number, destination: Destination) => void;

  constructor(storage: Storage, proposal?: ProposalServices, intakeRules?: IntakeDispatcher) {
    this.storage = storage;
    this.proposal = proposal;
    this.intakeRules = intakeRules;
  }

  config(name: string) {
    return String(this.storage.db.prepare('SELECT value FROM bi_config WHERE name=?').get(name)?.value ?? '');
  }

  approvedOrigins(): string[] { return JSON.parse(this.config('origins') || '[]'); }

  intakeAvailable(text: string) {
    const target = this.scheduledTarget?.() || this.config('target') || undefined;
    return !isWebLink(text.trim()) || !this.pipeline || this.pluginStatus(target) !== 'enabled' ||
      Boolean(this.scheduledTarget?.()) || this.pipeline.available(target);
  }

  // Only the transport can admit owner text. Recheck the exact saved URL when processing later.
  private ownerSelected(id: number, origin: Destination, ref: string) {
    const row = this.storage.db.prepare(`SELECT json_extract(payload,'$.text') AS text FROM channel_inbound
      WHERE account_id=? AND event_key=? AND conversation_key=? AND binding_revision=? AND agent_id=?
      AND status IN ('pending','handed_off','handled','failed')`)
      .get(origin.accountId, String(id), origin.conversationKey, origin.bindingRevision, origin.agentId);
    return typeof row?.text === 'string' && row.text.trim() === ref;
  }

  linkIssue(id: number) { return intakeLinkIssue(this.source(id)?.reason); }

  configure(domain: unknown, origins: unknown, target: unknown = '') {
    const name = key(domain);
    if (name.length > 60 || !Array.isArray(origins) || origins.length > 30) throw new Error('Invalid inbox settings');
    const approved = origins.map((origin) => {
      const url = new URL(origin);
      if (url.protocol !== 'https:' || url.origin !== origin) throw new Error('Invalid approved source');
      return url.origin;
    });
    const vault = target === '' ? '' : key(target);
    if (vault && this.proposal?.store.reviewBase(vault).vault?.kind !== 'bi') throw new Error('Expected an active BI vault');
    this.storage.transaction(() => {
      const save = this.storage.db.prepare('INSERT INTO bi_config VALUES (?,?) ON CONFLICT(name) DO UPDATE SET value=excluded.value');
      save.run('domain', name);
      save.run('origins', JSON.stringify(approved));
      save.run('target', vault);
    });
  }

  private sourceState(id: number, origin?: Destination) {
    const db = this.storage.db;
    if (!origin) return db.prepare(`SELECT s.state FROM bi_sources s JOIN bi_source_ownership o ON o.source_id=s.id
      WHERE s.id=? AND o.agent_id='bi'`).get(id)?.state as string | undefined;
    return db.prepare(`SELECT s.state FROM bi_sources s JOIN bi_source_ownership o ON o.source_id=s.id
      WHERE s.id=? AND o.origin='telegram' AND o.agent_id=? AND o.account_id=? AND o.conversation_key=? AND o.binding_revision=?`)
      .get(id, origin.agentId, origin.accountId, origin.conversationKey, origin.bindingRevision)?.state as string | undefined;
  }

  status(origin: Destination, source: number) {
    return this.sourceState(source, origin);
  }

  supplementNeeded(id: number) {
    const source = this.storage.db.prepare(`SELECT s.state,s.reason,s.supplement IS NOT NULL AS supplemented FROM bi_sources s
      JOIN bi_source_ownership o ON o.source_id=s.id WHERE s.id=? AND ${telegramSources}`).get(id);
    return intakeSupplement(source);
  }

  summary(origin: Destination) {
    const row = this.storage.db.prepare(`SELECT count(*) AS total, count(*) FILTER(WHERE s.state='awaiting_review') AS complete
      FROM bi_sources s JOIN bi_source_ownership o ON o.source_id=s.id
      WHERE o.origin='telegram' AND o.agent_id=? AND o.account_id=? AND o.conversation_key=? AND o.binding_revision=?`)
      .get(origin.agentId, origin.accountId, origin.conversationKey, origin.bindingRevision);
    return { total: Number(row?.total), complete: Number(row?.complete) };
  }

  async intake(id: number, origin: Destination, text: string, file: IntakeFile | undefined, signal: AbortSignal,
    workId?: string, progress?: BiProgress) {
    if (origin.agentId !== 'bi' || origin.accountId !== 'telegram-bi') {
      throw new Error('Invalid BI intake owner');
    }
    const db = this.storage.db;
    let state = this.sourceState(id);
    if (state && !this.sourceState(id, origin)) return;
    if (!state) {
      if (this.intakeRules && !this.intakeRules.bi({ type: 'telegram', destination: origin }, { text, file })) return 'rejected';
      const scheduledTarget = this.scheduledTarget?.();
      const target = scheduledTarget ?? this.config('target');
      const parked = this.pluginStatus(target || undefined) !== 'enabled';
      const isLink = !file && isWebLink(text);
      const ref = file ? file.name.slice(0, 200) : isLink ? text : scheduledTarget || parked ? 'telegram-message.txt' : 'Telegram 文字';
      let bytes: Uint8Array | null = null;
      state = parked ? 'pending_plugin' : scheduledTarget ? 'scheduled' : 'ready';
      let reason = '';
      try {
        if (file) {
          progress?.('read');
          const extension = extname(ref).toLowerCase();
          const supported = scheduledTarget || parked ? biDocumentFile(ref) : textExtensions.has(extension);
          const limit = supported && (scheduledTarget || parked) ? documentFileLimit : maxUpload;
          if (!(extensions.has(extension) || supported) || Number(file.size) > limit) throw new Error('Unsupported file');
          bytes = await file.read(limit, signal);
          if (!bytes.length || bytes.length > limit) throw new Error('Invalid file size');
          if (parked) {
            if (!supported) reason = needsSupplement;
            else if (supported === 'pdf' || supported === 'image') reason = prefersSupplement;
          } else if (!supported) {
            state = 'blocked';
            reason = legacySupplementReason;
          }
        } else if (isLink) {
          const origins = new Set(this.approvedOrigins());
          const url = approvedLink(ref, origins, this.ownerSelected(id, origin, ref));
          if (!scheduledTarget && !parked && !this.pipeline) {
            progress?.('read');
            origins.add(url.origin);
            bytes = await readApprovedLink(ref, origins, signal);
          }
        } else if (text) bytes = Buffer.from(text);
        else throw new Error('Missing source');
      } catch (error) {
        if (signal.aborted) return;
        bytes = null;
        state = parked && !isLink ? 'rejected' : 'blocked';
        reason = isLink ? linkReason(error) : parked ? rejectedSource : '無法讀取來源。請確認核准來源或上傳 UTF-8 補件。';
      }
      signal.throwIfAborted();
      this.storage.transaction(() => {
        const inserted = db.prepare('INSERT OR IGNORE INTO bi_sources(id,ref,state,reason,bytes,domain,target) VALUES (?,?,?,?,?,?,?)')
          .run(id, ref, state!, reason, bytes, this.config('domain') || 'telegram', target);
        if (inserted.changes) db.prepare(`INSERT INTO bi_source_ownership VALUES (?,?,?,'telegram',?,?,?,NULL,?,NULL)`)
          .run(id, legacyBiReviewKey(id), origin.agentId, origin.accountId, origin.conversationKey, origin.bindingRevision, workId ?? null);
      });
    }
    if (this.sourceState(id, origin) === 'ready') await this.stage(id, signal, workId, progress);
    signal.throwIfAborted();
    return this.sourceState(id, origin);
  }

  async delegate(input: DelegatedSource, signal: AbortSignal, beforeRequest: () => void) {
    const db = this.storage.db;
    if (!this.proposal) throw new Error('BI proposal unavailable');
    const file = input.files.length === 1 ? input.files[0] : undefined;
    const link = !input.files.length && isWebLink(input.task.trim()) ? input.task.trim() : undefined;
    if (this.intakeRules && !this.intakeRules.bi({ type: 'delegation', assistant: 'bi' }, {
      text: input.task.trim(), file: file && { name: file.name, size: file.data.length, read: async () => file.data },
    })) return;
    let bytes = file?.data ?? null;
    let ready = Boolean(file && textExtensions.has(extname(file.name).toLowerCase()));
    let reason = '請提供可審核的 UTF-8 文字。';
    if (link) {
      try {
        const origins = new Set(this.approvedOrigins());
        approvedLink(link, origins);
        if (!this.pipeline || this.pluginStatus(this.config('target') || undefined) !== 'enabled') {
          bytes = Buffer.from(await readApprovedLink(link, origins, signal));
        }
        ready = true;
      } catch (error) { signal.throwIfAborted(); reason = linkReason(error); }
    }
    signal.throwIfAborted();
    const id = this.storage.transaction(() => {
      // Telegram source IDs use positive update IDs. Allocate delegation IDs separately in this DB.
      const id = Number(db.prepare('SELECT MIN(0,COALESCE(MIN(id),0))-1 AS id FROM bi_sources').get()?.id);
      db.prepare('INSERT INTO bi_sources(id,ref,state,reason,bytes,domain,target) VALUES (?,?,?,?,?,?,?)')
        .run(id, file?.name ?? link ?? '交辦來源', ready ? 'ready' : 'blocked', ready ? '' : reason,
          bytes, this.config('domain') || 'delegation', this.config('target'));
      db.prepare("INSERT INTO bi_source_ownership VALUES (?,?, 'bi','delegation',NULL,NULL,NULL,?,?,NULL)")
        .run(id, 'delegation-' + input.runId, input.id, input.workId);
      return id;
    });
    if (ready) await this.stageSource(id, signal, input.workId, (prompt, body, stop) =>
      this.proposal!.complete(prompt, body, stop, input.model, beforeRequest), undefined, { model: input.model, beforeRequest });
    return this.delegationReceipt(input.id, input.runId);
  }

  delegationSource(delegationId: string, runId: string) {
    const row = this.storage.db.prepare(`SELECT s.id,s.state,s.bytes IS NOT NULL AS hasFile FROM bi_source_ownership o
      JOIN bi_sources s ON s.id=o.source_id WHERE o.origin='delegation' AND o.agent_id='bi' AND o.delegation_id=? AND o.source_key=?`)
      .get(delegationId, 'delegation-' + runId);
    if (row) return { id: Number(row.id), state: String(row.state), hasFile: Boolean(row.hasFile) };
  }

  delegationReceipt(delegationId: string, runId: string) {
    const intake = this.delegationSource(delegationId, runId);
    if (!intake) return;
    const { id } = intake;
    const source = this.source(id)!;
    const job = String(source.source_key);
    const vault = String(source.target || `intake-${source.domain}-${id}`);
    if (this.proposal?.store.hasReview(job, vault, this.provenance(source))) {
      this.received(id, job);
      return { reviewId: job, sourceId: id };
    }
    if (source.state === 'blocked') return { sourceId: id };
  }

  validateSupplement(id: number, text: unknown) {
    if (typeof text !== 'string' || !text.trim() || text.length > 100_000 || !Number.isSafeInteger(id)) {
      throw new Error('Invalid supplement');
    }
    return text;
  }

  canSupplement(id: number) { return this.sourceState(id) === 'blocked' || Boolean(this.supplementNeeded(id)); }

  supplement(id: number, text: unknown, signal: AbortSignal, origin?: Destination, workId?: string, progress?: BiProgress) {
    const supplement = this.validateSupplement(id, text);
    const source = this.source(id);
    const parked = Boolean(source && (intakeSupplement({ state: source.state, reason: source.reason, supplemented: source.supplement }) ||
      source.origin === 'telegram' && source.state === 'blocked' && this.pluginStatus(String(source.target || '') || undefined) !== 'enabled'));
    const scheduled = source?.origin === 'telegram' && source.target && this.scheduledTarget?.() === source.target;
    this.storage.transaction(() => {
      const state = this.sourceState(id, origin);
      if (state !== 'blocked' && !(parked && state === 'pending_plugin')) throw new Error('Source unavailable');
      this.storage.db.prepare("UPDATE bi_sources SET supplement=?,state=?,reason='' WHERE id=?")
        .run(Buffer.from(supplement), parked ? 'pending_plugin' : scheduled ? 'scheduled' : 'ready', id);
      if (workId) this.recordWork(id, workId);
    });
    return scheduled || parked ? Promise.resolve() : this.stage(id, signal, workId, progress);
  }

  private recordWork(id: number, workId: string) {
    this.storage.db.prepare("UPDATE bi_source_ownership SET work_id=? WHERE source_id=? AND agent_id='bi'").run(workId, id);
  }

  stage(id: number, signal: AbortSignal, workId?: string, progress?: BiProgress) {
    const pending = this.staging.get(id);
    if (pending) return pending;
    if (workId) this.recordWork(id, workId);
    const task = this.stageSource(id, signal, workId, undefined, progress).finally(() => this.staging.delete(id));
    this.staging.set(id, task);
    return task;
  }

  conversionWarnings(id: number) {
    const source = this.source(id);
    return source?.state === 'awaiting_review' ? this.pipeline?.conversionWarnings?.(String(source.source_key)) ?? [] : [];
  }

  private source(id: number) {
    return this.storage.db.prepare(`SELECT s.*,o.source_key,o.origin,o.account_id,o.conversation_key,o.binding_revision,o.work_id
      FROM bi_sources s JOIN bi_source_ownership o ON o.source_id=s.id
      WHERE s.id=? AND o.agent_id='bi'`).get(id);
  }

  private provenance(source: NonNullable<ReturnType<BiService['source']>>): BiProvenance {
    if (source.origin === 'delegation') {
      const sourceKey = String(source.source_key);
      return { origin: 'owner', sourceKey, runId: sourceKey.slice('delegation-'.length) };
    }
    return source.origin === 'telegram' ? { origin: 'telegram', sourceKey: String(source.source_key), destination: {
      accountId: String(source.account_id), conversationKey: String(source.conversation_key),
      bindingRevision: Number(source.binding_revision), agentId: 'bi',
    } } : { origin: 'legacy' };
  }

  private received(id: number, job: string) {
    this.storage.transaction(() => {
      this.storage.db.prepare("UPDATE bi_sources SET state='awaiting_review' WHERE id=?").run(id);
      this.storage.db.prepare('UPDATE bi_source_ownership SET review_id=? WHERE source_id=?').run(job, id);
    });
  }

  recover(id: number, workId: string) {
    const source = this.source(id);
    if (source?.work_id !== workId) return;
    if (['blocked', 'awaiting_review', 'scheduled', 'pending_plugin', 'rejected'].includes(String(source.state))) return String(source.state);
    const store = this.proposal?.store;
    const job = String(source.source_key);
    if (store?.hasReview(job, String(source.target || `intake-${source.domain}-${id}`), this.provenance(source)) ||
        !source.target && store?.biCompleted(job)) {
      this.received(id, job);
      return 'awaiting_review';
    }
  }

  /**
   * Which Application a source's inbox work waits for, and whether it can run: the source's own target, else the
   * configured inbox target, else the schedule's target (DECISIONS 2026-12-16). `application` is set only when the
   * message should name it.
   */
  inboxAvailability(id?: number) {
    const row = id === undefined ? undefined : this.storage.db.prepare('SELECT target FROM bi_sources WHERE id=?').get(id);
    const target = String(row?.target || '') || this.config('target') || this.scheduledTarget?.() || undefined;
    return { plugin: this.pluginStatus(target), application: this.pipeline?.named?.(target) };
  }

  /**
   * Telegram sources that wait for their Application, counted per target: scheduled ones and ones saved while it was
   * unavailable. A target whose Application can run them is left out.
   */
  pausedInbox() {
    const rows = this.storage.db.prepare(`SELECT s.target, count(*) AS count FROM bi_sources s
      JOIN bi_source_ownership o ON o.source_id=s.id WHERE ${telegramSources} AND s.state IN ('scheduled','pending_plugin')
      GROUP BY s.target`).all() as { target: string; count: number }[];
    const paused = rows.map(({ target, count }) => {
      const vault = target || this.config('target') || this.scheduledTarget?.() || undefined;
      return { plugin: this.pluginStatus(vault), application: this.pipeline?.named?.(vault), count: Number(count) };
    }).filter(({ plugin }) => plugin !== 'enabled');
    if (!paused.length) return null;
    const applications = new Set(paused.map(({ application }) => application));
    return { plugin: paused.some(({ plugin }) => plugin === 'missing') ? 'missing' as const : 'disabled' as const,
      count: paused.reduce((sum, { count }) => sum + count, 0),
      ...applications.size === 1 && paused[0].application ? { application: paused[0].application } : {} };
  }

  resumableIntakes() {
    return this.storage.db.prepare(`SELECT s.target, count(*) AS count FROM bi_sources s
      JOIN bi_source_ownership o ON o.source_id=s.id WHERE ${resumable} GROUP BY s.target`)
      .all(needsSupplement, legacySupplementReason);
  }

  prepareResume(target: string) {
    // Once assigned, the target is durable even if enqueueing is interrupted.
    this.storage.db.prepare(`UPDATE bi_sources SET state='scheduled',target=?,reason='' WHERE id IN (
      SELECT s.id FROM bi_sources s JOIN bi_source_ownership o ON o.source_id=s.id
      WHERE ${resumable} AND s.state<>'scheduled' AND (s.target='' OR s.target=?))`)
      .run(target, needsSupplement, legacySupplementReason, target);
  }

  scheduledIds(target: string) {
    return this.storage.db.prepare(`SELECT s.id FROM bi_sources s JOIN bi_source_ownership o ON o.source_id=s.id
      WHERE s.state='scheduled' AND s.target=? AND ${telegramSources} ORDER BY s.id`).all(target).map(({ id }) => Number(id));
  }

  async scheduled(target: string, pipeline: ScheduledPipeline, signal: AbortSignal, only?: number,
    progress?: (source: number, destination: Destination) => BiProgress | undefined,
    onResult?: (source: number, destination: Destination, state: 'blocked' | 'awaiting_review' | 'interrupted') => void) {
    const db = this.storage.db;
    const items = db.prepare(`SELECT s.id FROM bi_sources s JOIN bi_source_ownership o ON o.source_id=s.id
      WHERE s.state='scheduled' AND s.target=? AND ${telegramSources} AND (? IS NULL OR s.id=?) ORDER BY s.id LIMIT ?`)
      .all(target, only ?? null, only ?? null, batchSize);
    let staged = 0;
    for (const { id } of items) {
      signal.throwIfAborted();
      if (!pipeline.available(target)) throw new Error('BI inbox pipeline unavailable');
      const source = this.source(Number(id));
      if (source?.state !== 'scheduled') continue;
      const provenance = this.provenance(source);
      if (provenance.origin !== 'telegram' || !provenance.destination) continue;
      const destination = provenance.destination;
      const stage = progress?.(Number(id), destination);
      const review = String(source.source_key);
      if (!this.proposal?.store.hasReview(review, target, provenance)) {
        const payload = source.supplement ?? source.bytes;
        const ref = source.supplement ? String(source.ref).slice(0, 190) + '.txt' : String(source.ref);
        if (payload instanceof Uint8Array && (!payload.length || payload.length > documentFileLimit || !biDocumentFile(ref))) {
          db.prepare("UPDATE bi_sources SET state='blocked',reason=? WHERE id=? AND state='scheduled'").run(needsSupplement, id);
          onResult?.(Number(id), destination, 'blocked');
          continue;
        }
        const input: DocumentInput = payload instanceof Uint8Array ? { ref, bytes: Buffer.from(payload) } : { url: ref };
        const plugin = pipeline.owner?.(target) ?? 'oep.bi-knowledge';
        if (this.intakeRules && !this.intakeRules.bi({ type: 'schedule', plugin }, 'url' in input ?
          { text: input.url } : { file: { name: input.ref, size: input.bytes.length, read: async () => input.bytes } })) {
          throw new Error('BI scheduled intake rule unavailable');
        }
        let result: string | undefined;
        let reason = incompleteBuild;
        try {
          result = await pipeline.run(input, target, review, provenance, signal, {
            ownerSelected: 'url' in input && this.ownerSelected(Number(id), destination, input.url), progress: stage,
          });
        } catch (error) {
          if (!(error instanceof ApprovedLinkError)) throw error;
          reason = linkReason(error);
        }
        signal.throwIfAborted();
        if (!result) {
          this.storage.transaction(() => {
            db.prepare("UPDATE bi_sources SET state='blocked',reason=? WHERE id=? AND state='scheduled'").run(reason, id);
            if (intakeLinkIssue(reason)) this.scheduledLinkFailed?.(Number(id), destination);
          });
          onResult?.(Number(id), destination, 'blocked');
          continue;
        }
        if (result !== review) throw new Error('BI inbox review receipt mismatch');
      }
      this.received(Number(id), review);
      onResult?.(Number(id), destination, 'awaiting_review');
      staged++;
    }
    return staged;
  }

  stopUnverified(id: number, workId: string) {
    this.storage.db.prepare(`UPDATE bi_sources SET state='blocked',reason='工作結果已由擁有者處理。'
      WHERE id=? AND state='ready' AND EXISTS (SELECT 1 FROM bi_source_ownership WHERE source_id=? AND work_id=?)`).run(id, id, workId);
  }

  private async stageSource(id: number, signal: AbortSignal, workId?: string, complete = this.proposal?.complete,
    progress?: BiProgress, delegated?: Pick<InboxBuild, 'model' | 'beforeRequest'>) {
    const db = this.storage.db;
    const source = this.source(id);
    const proposal = this.proposal;
    if (source?.state !== 'ready' || !proposal || !complete) return;
    const { store } = proposal;
    const job = String(source.source_key);
    const vault = `intake-${source.domain}-${id}`;
    const provenance = this.provenance(source);
    if (this.pipeline && !source.supplement && !source.bytes && isWebLink(String(source.ref))) {
      const ref = String(source.ref);
      let reason = incompleteBuild;
      try {
        const target = String(source.target || vault);
        const existing = store.hasReview(job, target, provenance);
        const review = existing ? job : await this.pipeline.run({ url: ref }, target, job, provenance, signal, {
          ownerSelected: provenance.origin === 'telegram' && !!provenance.destination && this.ownerSelected(id, provenance.destination, ref),
          untargeted: !source.target, progress, ...delegated,
        });
        signal.throwIfAborted();
        if (review === job) { this.received(id, job); return; }
        if (review) throw new Error('BI inbox review receipt mismatch');
      } catch (error) {
        signal.throwIfAborted();
        if (error instanceof ApprovedLinkError) reason = linkReason(error);
        else throw error;
      }
      db.prepare("UPDATE bi_sources SET state='blocked',reason=? WHERE id=? AND state='ready'").run(reason, id);
      return;
    }
    try {
      signal.throwIfAborted();
      progress?.('convert');
      const text = new TextDecoder('utf-8', { fatal: true }).decode((source.supplement ?? source.bytes) as Uint8Array);
      if (!text.trim() || text.length > 100_000) throw new Error('Invalid UTF-8 source');
      if (source.target) {
        progress?.('extract');
        const target = String(source.target);
        if (!store.hasReview(job, target, provenance)) {
          const base = store.reviewBase(target);
          const bytes = Buffer.from(text);
          const hash = createHash('sha256').update(bytes).digest('hex');
          store.uploadReviewSource(hash, bytes);
          const result = await proposeReview(store, { id: job, vault: target, parent: base.parent,
            schema: base.schema.sha256, sha256: hash, ref: source.ref }, complete, signal, provenance);
          if ('rejected' in result) {
            db.prepare("UPDATE bi_sources SET state='blocked',reason=? WHERE id=?")
              .run('提案缺少可核對的原文引文，請補件後再試。', id);
            return;
          }
        }
        progress?.('review');
        this.received(id, job);
        return;
      }
      const schema = store.installReviewSchema(vault, 'telegram-intake', '1', ['content']);
      const title = (source.origin === 'delegation' ? 'BI 交辦收件 ' : 'Telegram 收件 ') + id;
      store.enqueueBi(job, {
        vault: { id: vault, kind: 'bi', title }, schema: schema.sha256,
        sources: [{ id: 'source', ref: String(source.ref), original: text, markdown: text }],
        cards: [{ id: 'record', type: 'record', key: 'record', title, version: '1',
          fields: { content: text.slice(0, 4000) } }],
        evidence: [{ sourceId: 'source', cardId: 'record', field: 'content', start: 0, end: Math.min(text.length, 4000) }],
        relationships: [],
      }, provenance.origin, workId);
      progress?.('review');
      store.runBi(job, provenance);
      if (store.biCompleted(job)) this.received(id, job);
    } catch {
      if (signal.aborted) return;
      db.prepare("UPDATE bi_sources SET state='blocked',reason=? WHERE id=?")
        .run(source.target ? '無法產生提案。請確認目標知識庫、模型及 UTF-8 補件。' : '請提供可審核的 UTF-8 文字。', id);
    }
  }
}
