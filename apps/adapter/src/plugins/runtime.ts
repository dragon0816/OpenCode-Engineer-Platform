import { randomUUID } from 'node:crypto';
import { existsSync, mkdirSync, readdirSync, renameSync, rmSync, unlinkSync, writeFileSync } from 'node:fs';
import type { ServerResponse } from 'node:http';
import { dirname, join } from 'node:path';
import semver, { gte } from 'semver';
import { zipSync } from 'fflate';
import { redactFields, redactJson } from '../../../../scripts/phase0/probe-redaction.ts';
import { readApprovedLink } from '../../../../packages/knowledge/src/bi/link-intake.ts';
import { sourceUploadLimit } from '../../../../packages/knowledge/src/ingest.ts';
import { sensitiveKnowledgeKey, sensitiveKnowledgeText } from '../../../../packages/knowledge/src/portable.ts';
import type { Runtime } from '../../../launcher/src/runtime.ts';
import { biDocumentFile, type DocumentExtraction, type DocumentInput } from '../bi/document-extraction.ts';
import { defaultOcr, documentOcr, ocrFrameLimit, ocrMethods, parseOcr } from '../bi/document-ocr.ts';
import type { DocumentOcr, OcrOptions } from '../bi/document-ocr.ts';
import type { BiProvenance } from '../../../../packages/knowledge/src/bi/ownership.ts';
import { convertAssetMethod, convertAssetReceiver, documentResult, type CustomConvert, type documentWorker } from '../bi/document-worker.ts';
import { SourceBatch, sourceFolder, type BatchConverter, type PickedRoot } from '../bi/source-batch.ts';
import { workingRepositoryLimit } from '../bi/working-repository.ts';
import { HttpError } from '../http/errors.ts';
import { proposeReview } from '../http/review.ts';
import type { ReferencePicker } from '../runs/reference-picker.ts';
import { windowsCredentials, type CredentialEnvironment } from '../runs/custom-mcp-credentials.ts';
import type { WebStore } from '../runs/web-store.ts';
import { checkDirectory, openWorkspaceFile, scopedPath } from '../runs/workspace.ts';
import { kbSourcesPlugin, reportSourceFailure, type KnowledgeSources } from '../knowledge-sources/service.ts';
import { AttachmentError } from '../../../../packages/knowledge/src/bi/attachments.ts';
import { ImageRefused } from '../knowledge-attachments/images.ts';
import { AttachmentSecretFound } from '../knowledge-attachments/scan.ts';
import { Ajv, type ValidateFunction } from 'ajv';
import { bridgeVersion, digestPattern, sha256, strictJSON, uiExtension, uiTypes, type IntakeRule, type VerifiedPlugin } from './package.ts';
import type { IntakeInput } from './intake-store.ts';
import type { IntakeDispatcher } from './intake.ts';
import type { PluginEvents } from './events.ts';
import type { PluginKnowledge } from './knowledge.ts';
import { JobOutputs, handlePattern, stageJob, type FilePick, type JobStaging } from './job-staging.ts';
import { pluginRequest } from './network.ts';
import { AppRepositories, repositoryId, repositoryPath, type Identity } from './repositories.ts';
import type { ServiceRepositories } from '../knowledge-service/repos.ts';
import { runPython } from './python.ts';
import { helperInputName, readTree, writeTree } from './app-files.ts';
import type { ExternalDelegations } from '../runs/external-delegations.ts';
import { GenerateError, type GenerateResult } from '../opencode/app-models.ts';
import type { PluginRegistry } from './registry.ts';
import { PluginError, requirePlugin } from './zip.ts';

type Grant = { id: string; page: string; owner: string; generation: string; plugin: VerifiedPlugin; expires: number;
  sources: Map<string, Source>; stop: AbortController; picks?: Map<string, PickedRoot[]>;
  // files.pick (§6.2): what the host's dialog returned, known to the page only by handle.
  filePicks?: Map<string, FilePick>;
  // A page with its own code (§2.2): its UI folder, and the folders and files the host's pick dialog returned, which
  // the frame knows only by handle.
  ui?: { root: string; paths: Map<string, string> } };
type BiBuilder = { extraction: DocumentExtraction; picker: ReferencePicker; modelNotes: WebStore['modelNotes'];
  sources?: KnowledgeSources;
  inbox?: { status(): unknown; save(vault: string, zone: string, time: string): unknown;
    state(value: unknown): unknown; resume(vault: string): unknown } };
type Source = { id: string; name: string; sha256: string; confidential: boolean; bytes: Buffer; mime?: string };
type Proposal = { draft: string; proposal: string } & ({ source: string } | { editionId: string; cardIds: string[] });
type State = 'starting' | 'running' | 'succeeded' | 'failed' | 'cancelled' | 'timed-out';
type Update = { id: string; state: State; percent: number; error?: string; result?: unknown; review?: string; output?: string };
type Job = { plugin: string; owner: string; generation: string; sources: Map<string, Source>; controller: AbortController;
  dashboardRead?: true;
  // A job started with staging (§6.2): the repository it may read and change, its in/ and out/ folders, the output
  // handles it staged, and the output handle of its own out/files/ once it succeeded.
  repo?: string; workspace?: { input: string; output: string }; stagedOutputs?: string[]; output?: string;
  // A read-only agent tool job (§5): it may only read its staged files and its repository.
  tool?: true;
  update: Update; done: Promise<void>; streams: Set<ServerResponse>; proposal?: Proposal; models: number; writes: number; drafts: number;
  progress?: (percent: number) => void; beforeRequest?: () => void; signal: AbortSignal; redact?: (value: string) => string };
type DashboardServices = {
  knowledge?: PluginKnowledge;
  readCredentials?: CredentialEnvironment['readCredentials'];
  markSecret?: (value: string) => void;
  redact?: (value: string) => string;
  request?: Parameters<typeof pluginRequest>[3];
  /** models.generate (design KNOWLEDGE_PIPELINE_APP §6.2): the launcher's unscoped Applications relay. */
  generate?: (system: string, user: string, signal: AbortSignal, beforeRequest?: () => void) => Promise<GenerateResult>;
  /** helpers.list / helpers.run (design KNOWLEDGE_PIPELINE_APP §6.2): Claude Code and Codex through the staged run. */
  helpers?: Pick<ExternalDelegations, 'appHelpers' | 'appHelperRun'>;
  /** The generic Application calls of §6.2: repositories, job outputs, the host's file dialog and Explorer. */
  repositories?: AppRepositories;
  outputs?: JobOutputs;
  /** repo.service, repo.serviceList, repo.clone, repo.remote: the knowledge service of §3.5 (core holds the connection). */
  service?: ServiceRepositories;
  picker?: ReferencePicker;
  openFolder?: (path: string) => Promise<void>;
  /** The repositories of an Application granted to an agent (agent_app_reads), for agent tools (§5). */
  appGrants?: (agent: string, plugin: string) => string[];
};
export type AgentTool = VerifiedPlugin['manifest']['components']['agentTools'][number];
/** A tool call that cannot run: not granted, unknown, bad arguments, or the job did not finish. */
export class ToolRefused extends Error {
  readonly code: string;
  constructor(code: string) { super(code); this.code = code; }
}
type RepoPreview = { plugin: string; owner: string; repo: string; path: string; expires: number };
const previewLifetime = 10 * 60_000;
type Draft = { id: string; title: string; reviewType: string };
export const sourceLimit = 8 * 1024 * 1024;
const dataLimit = 128 * 1024;
const idPattern = /^[a-f\d]{8}-(?:[a-f\d]{4}-){3}[a-f\d]{12}$/;
const expiresAfter = 30 * 60_000;
const terminal = (state: State) => state !== 'starting' && state !== 'running';
const describeSource = ({ bytes, ...source }: Source) => ({ ...source, size: bytes.length });
const failure = (error: unknown) => error instanceof PluginError ? error.code : 'operation-failed';
export const biPlugin = 'oep.bi-knowledge';
const biPage = biPlugin + '.build';
/** The first versions of the two builder Applications that ship the builder page themselves (§4.1, owner answer 2). */
export const builderPageVersions: Readonly<Record<string, string>> = { [biPlugin]: '1.9.0', [kbSourcesPlugin]: '1.2.0' };
type InboxPlugin = { id: string; status: string; version: string; intake?: readonly IntakeRule[] };
/** BI Knowledge (any version) and Knowledge-Base from the version that declares the inbox intake (1.2.9). */
const inboxCapable = (plugin: InboxPlugin) => plugin.id === biPlugin ||
  plugin.id === kbSourcesPlugin && (plugin.intake ?? []).some(rule => rule.handler.pipeline === 'bi');
/** Whether an inbox Application (of `owners`, default both) is enabled, installed but disabled, or missing. */
export function knowledgeInboxStatus(plugins: readonly InboxPlugin[], owners: readonly string[] = [kbSourcesPlugin, biPlugin]) {
  const installed = plugins.filter(plugin => owners.includes(plugin.id) && inboxCapable(plugin));
  return installed.some(({ status }) => status === 'enabled') ? 'enabled' as const : installed.length ? 'disabled' as const : 'missing' as const;
}
const viewerKey = /^[a-z\d][a-z\d._:-]{0,127}$/i;
const viewerLimit = { keys: 64, bytes: 4096, file: 512 * 1024 };
const viewerReserved = new Set(['__proto__', 'constructor', 'prototype']);
const pickPrefix = 'oep-pick:';
const applicationsPrefix = '/api/applications/';

function text(input: unknown, max: number) {
  requirePlugin(typeof input === 'string' && input.trim() && input.length <= max, 'runtime-input');
  return input;
}

function id(input: unknown) {
  const value = text(input, 36);
  requirePlugin(idPattern.test(value), 'runtime-input');
  return value;
}

function directory(path: string) {
  checkDirectory(dirname(path));
  if (!existsSync(path)) mkdirSync(path);
  checkDirectory(path);
  return path;
}

function safeWrite(root: string, name: string, bytes: Uint8Array, maximum = dataLimit) {
  const target = scopedPath(root, name);
  let folder = root;
  for (const part of name.split('/').slice(0, -1)) folder = directory(join(folder, part));
  if (existsSync(target)) openWorkspaceFile(root, name, maximum);
  const temporary = join(folder, randomUUID() + '.tmp');
  try {
    writeFileSync(temporary, bytes, { flag: 'wx' });
    renameSync(temporary, target);
  } finally {
    if (existsSync(temporary)) unlinkSync(temporary);
  }
}

function safeSettings(value: unknown, redact?: (value: string) => string, depth = 0): boolean {
  if (depth > 16) return false;
  if (typeof value === 'string') return !sensitiveKnowledgeText(value) && (!redact || redact(value) === value);
  if (Array.isArray(value)) return value.every(item => safeSettings(item, redact, depth + 1));
  return !value || typeof value !== 'object' || Object.entries(value).every(([key, item]) =>
    !sensitiveKnowledgeKey.test(key) && !/^token$/i.test(key) && safeSettings(key, redact, depth + 1) && safeSettings(item, redact, depth + 1));
}

const convertTemplatePrefix = 'payload/convert-template/';
/** The conversion Skill template a Knowledge-Base Application 1.1.0 or later ships next to its worker. */
function convertTemplate(plugin: VerifiedPlugin) {
  return new Map(plugin.manifest.files.filter(({ path }) => ('payload/' + path).startsWith(convertTemplatePrefix))
    .map(({ path }) => [('payload/' + path).slice(convertTemplatePrefix.length), plugin.payload.get('payload/' + path)!]));
}

export class PluginRuntime {
  private readonly grants = new Map<string, Grant>();
  private readonly jobs = new Map<string, Job>();
  private readonly previews = new Map<string, RepoPreview>();
  /** How long a worker may take to start (`runtime.ts` start timer); tests shorten it. */
  startTimeoutMs = 30_000;
  // Tool jobs wait here for a slot instead of failing with runtime-busy (§6.3).
  private readonly slotWaiters = new Set<() => void>();
  private readonly toolValidator = new Ajv({ strict: false, ownProperties: true, addUsedSchema: false });
  private readonly toolChecks = new WeakMap<object, ValidateFunction>();
  private schemaProjection?: { grant: Grant; inputHash: string; result: unknown };
  // Folder and multi-file conversions: one runs at a time, the latest few stay readable for their result lists.
  private readonly batches = new Map<string, { batch: SourceBatch; owner: string; plugin: string;
    build: Promise<string | undefined>; rebind(next: Grant): void }>();
  private readonly batchStop = new AbortController();
  private closed = false;
  private readonly registry: PluginRegistry;
  private readonly root: string;
  private readonly knowledge: Runtime['knowledge'];
  private readonly bi?: BiBuilder;
  private readonly multiSource?: BiBuilder;
  private readonly intake?: IntakeDispatcher;
  private readonly mailbox?: PluginEvents;
  private readonly dashboard: DashboardServices;
  private readonly reference: (session: string, source: string, sha256: string) =>
    { name: string; bytes: Buffer; confidential: boolean };
  /** Output handles of helper runs (and, with core's job staging, of jobs). */

  /** Tests only: replaces documentOcr, to observe the options and vision a job's recognizer is built with. */
  ocrFactory: (options: OcrOptions, vision: NonNullable<Runtime['knowledge']>['ocrVision'] | undefined) => DocumentOcr = documentOcr;

  constructor(registry: PluginRegistry, root: string, knowledge: Runtime['knowledge'], reference: PluginRuntime['reference'],
    bi?: BiBuilder, intake?: IntakeDispatcher, mailbox?: PluginEvents, dashboard: DashboardServices = {}, multiSource?: BiBuilder) {
    this.multiSource = multiSource;
    this.registry = registry;
    this.root = root;
    this.knowledge = knowledge;
    this.reference = reference;
    this.bi = bi;
    this.intake = intake;
    this.mailbox = mailbox;
    this.dashboard = dashboard;
    registry.onDeactivate = (plugin) => this.deactivate(plugin);
  }

  private deactivate(plugin: string) {
    this.mailbox?.stopPlugin(plugin);
    for (const [token, grant] of this.grants) if (grant.id === plugin) this.retire(token);
    for (const [key, job] of this.jobs) {
      if (job.plugin !== plugin) continue;
      job.controller.abort('cancelled');
      for (const stream of job.streams) stream.end();
      if (terminal(job.update.state)) this.jobs.delete(key);
    }
  }

  async close() {
    this.closed = true;
    this.batchStop.abort();
    for (const token of this.grants.keys()) this.retire(token);
    for (const job of this.jobs.values()) {
      job.controller.abort('cancelled');
      for (const stream of job.streams) stream.end();
    }
    await Promise.all([...this.jobs.values()].map(({ done }) => done));
    this.jobs.clear();
  }

  private retire(token: string) {
    if (this.schemaProjection?.grant === this.grants.get(token)) this.schemaProjection = undefined;
    this.grants.get(token)?.stop.abort('cancelled');
    this.grants.delete(token);
  }

  page(pluginId: string, component: string, digest: string, owner: string) {
    const { plugin, generation } = this.registry.active(pluginId, digest);
    requirePlugin(plugin.manifest.components.pages.some(({ id }) => id === component), 'page-not-found');
    const view = plugin.views.find(({ id }) => id === component)!;
    const now = Date.now();
    for (const [token, grant] of this.grants) if (grant.expires <= now) this.retire(token);
    const verified = [...this.grants.values()].find((grant) => grant.id === pluginId && grant.generation === generation)?.plugin ?? plugin;
    if (this.grants.size >= 16) this.retire(this.grants.keys().next().value!);
    const token = randomUUID();
    const pageUi = view.ui;
    this.grants.set(token, { id: pluginId, page: component, owner, generation, plugin: verified, expires: now + expiresAfter,
      sources: new Map(), stop: new AbortController(),
      ...(pageUi && { ui: { root: pageUi.entry.slice(0, pageUi.entry.lastIndexOf('/') + 1), paths: new Map() } }) });
    const builder = Boolean(this.bi && pluginId === biPlugin && component === biPage ||
      this.multiSource && pluginId === kbSourcesPlugin && component === kbSourcesPlugin + '.build');
    if (pageUi) {
      // The page brings its own code. The host loads it in a sandboxed frame from the UI route and answers its bridge;
      // `builder` tells the host this grant passed the first-party builder ID gate (owner answer 1).
      return { id: view.id, title: view.title, paragraphs: view.paragraphs, token,
        approvedSources: plugin.manifest.permissions.sourceBroker === 'approved-sources',
        ui: { entry: pageUi.entry.slice(pageUi.entry.lastIndexOf('/') + 1), bridge: bridgeVersion, range: pageUi.bridge,
          minHeight: pageUi.minHeight },
        ...(builder && { builder: true, knowledgeSources: pluginId === kbSourcesPlugin }) };
    }
    // An older builder package without page code keeps the frozen legacy builder in 1.0.60 and 1.0.61, with a notice
    // that a newer Application brings the newest page (owner answer 2).
    const updateNotice = builder && semver.lt(plugin.manifest.version, builderPageVersions[pluginId]);
    return { ...view, token, approvedSources: plugin.manifest.permissions.sourceBroker === 'approved-sources',
      ...(updateNotice && { updateNotice: true }),
      ...(this.intake && plugin.manifest.components.intake.some(rule => !rule.handler.pipeline) && {
        intake: true, intakeKinds: [...new Set(plugin.manifest.components.intake.filter(rule => rule.sources
          .some(selector => selector.type === 'web' && selector.page === component)).flatMap(rule => rule.match.kinds))],
      }),
      ...(this.bi && pluginId === biPlugin && component === biPage && { biBuilder: true }),
      ...(this.multiSource && pluginId === kbSourcesPlugin && component === kbSourcesPlugin + '.build' &&
        { biBuilder: true, knowledgeSources: true }) };
  }

  /**
   * A file of a page's own code for the UI route (§2.2). The grant token in the path is the capability: the sandboxed
   * frame has an opaque origin and sends no cookies. Only files under the page's UI folder of the verified package
   * that grant was minted for, while the grant is live and its package is still the active one.
   */
  uiAsset(plugin: string, token: string, path: string) {
    const grant = this.grants.get(token);
    requirePlugin(grant && grant.id === plugin && grant.ui && grant.expires > Date.now(), 'runtime-forbidden');
    this.active(grant);
    this.touch(token, grant);
    const name = grant.ui.root + path;
    const type = uiTypes[uiExtension(path)];
    const listed = grant.plugin.manifest.files.find(file => file.path === name);
    requirePlugin(type && listed && !path.split('/').some(part => part === '' || part === '.' || part === '..'), 'page-not-found');
    const html = type.startsWith('text/html');
    requirePlugin(!html || grant.plugin.views.some(view => view.id === grant.page && view.ui?.entry === name), 'page-not-found');
    return { bytes: grant.plugin.payload.get('payload/' + name)!, type, html };
  }

  /** Ends a page grant the host no longer trusts, such as a frame that loaded a second document (§2.2). */
  revoke(plugin: string, owner: string, token: string) {
    const grant = this.grants.get(token);
    if (grant && grant.id === plugin && grant.owner === owner) this.retire(token);
  }

  authorize(plugin: string, owner: string, token: string) {
    const grant = this.grants.get(token);
    requirePlugin(grant && grant.id === plugin && grant.owner === owner && grant.expires > Date.now(), 'runtime-forbidden');
    this.active(grant);
    this.touch(token, grant);
    return grant;
  }

  /**
   * A page in use keeps its grant: each authorized request moves the expiry 30 minutes on and makes the grant the last one
   * the 16-grant limit would retire. A fixed expiry ended a builder page left open for 30 minutes with
   * `plugin-runtime-forbidden` on every call (1.2.11 field report, review publish then 關閉卡片審核).
   */
  private touch(token: string, grant: Grant) {
    grant.expires = Date.now() + expiresAfter;
    this.grants.delete(token);
    this.grants.set(token, grant);
  }

  private active(grant: Grant) {
    requirePlugin(!this.closed && this.registry.current(grant.id, grant.generation), 'runtime-forbidden');
  }

  addSource(grant: Grant, name: string, bytes: Buffer, confidential = false, mime?: string) {
    this.active(grant);
    requirePlugin(grant.plugin.manifest.permissions.sourceBroker === 'approved-sources', 'runtime-forbidden');
    requirePlugin(bytes.length > 0 && bytes.length <= sourceLimit && grant.sources.size < 16 &&
      [...grant.sources.values()].reduce((total, source) => total + source.bytes.length, bytes.length) <= 16 * 1024 * 1024 &&
      typeof name === 'string' && name.trim() && name.length <= 200 && !/[\p{Cc}\p{Cf}\p{Cs}]/u.test(name), 'runtime-input');
    requirePlugin(!mime || mime.length <= 150 && /^[a-z\d][a-z\d.+-]*\/[a-z\d][a-z\d.+-]*$/i.test(mime), 'runtime-input');
    const entry = { id: randomUUID(), name, sha256: sha256(bytes), bytes, confidential, ...(mime && { mime: mime.toLowerCase() }) };
    grant.sources.set(entry.id, entry);
    return describeSource(entry);
  }

  private job(grant: Grant, key: unknown) {
    const job = this.jobs.get(id(key));
    requirePlugin(job && job.plugin === grant.id && job.owner === grant.owner &&
      job.generation === grant.generation, 'runtime-forbidden');
    return job;
  }

  private emit(job: Job, update: Partial<Update>) {
    job.update = { ...job.update, ...update };
    for (const response of job.streams) this.frame(job, response);
    if (update.percent !== undefined) job.progress?.(update.percent);
  }

  private frame(job: Job, response: ServerResponse) {
    if (response.destroyed || response.writableEnded) return;
    const frame = 'data: ' + JSON.stringify(job.update) + '\n\n';
    if (terminal(job.update.state)) response.end(frame);
    else if (!response.write(frame)) response.destroy();
  }

  stream(grant: Grant, key: string, response: ServerResponse) {
    const job = this.job(grant, key);
    requirePlugin(job.streams.size < 4, 'runtime-busy');
    response.writeHead(200, { 'Content-Type': 'text/event-stream', 'X-Accel-Buffering': 'no' });
    job.streams.add(response);
    response.once('close', () => job.streams.delete(response));
    this.frame(job, response);
  }

  private start(grant: Grant, params: Record<string, unknown>) {
    const worker = grant.plugin.manifest.components.pythonWorkers.find(({ id }) => id === params.worker);
    requirePlugin(worker, 'runtime-forbidden');
    const selected = params.sources ?? [];
    requirePlugin(Array.isArray(selected) && selected.length <= 16 && new Set(selected).size === selected.length, 'runtime-input');
    const sources = new Map(selected.map((key) => {
      const source = grant.sources.get(id(key));
      requirePlugin(source, 'runtime-forbidden');
      return [source.id, source];
    }));
    const input = params.input ?? {};
    requirePlugin(Buffer.byteLength(JSON.stringify(input)) <= 32_000, 'runtime-input');
    // documents.ocr options (design KNOWLEDGE_PIPELINE_APP §6.2): the existing parseOcr, default language and mode auto.
    const ocr = params.ocr === undefined ? defaultOcr : parseOcr(params.ocr);
    requirePlugin(ocr, 'runtime-input');
    return this.launch(grant, worker, input, sources, undefined, undefined, undefined, undefined, undefined, undefined,
      undefined, this.staging(grant, params), undefined, ocr).update;
  }

  /**
   * `documents.ocr` for a normal job of any Application (owner C2): the existing reading, built on the job's first OCR
   * call. Windows OCR first; the Gateway image model only when the Application holds modelBroker. The existing per-job
   * bounds of documentOcr apply unchanged. `bi.ocr` stays the frozen apps' alias only.
   */
  private genericOcr(grant: Grant, options: OcrOptions) {
    let recognize: DocumentOcr | undefined;
    const vision = grant.plugin.manifest.permissions.modelBroker === 'approved-gateway' ? this.knowledge?.ocrVision : undefined;
    const frozen = grant.id === biPlugin || grant.id === kbSourcesPlugin;
    return { methods: new Set<unknown>(frozen ? ocrMethods : ['documents.ocr']),
      recognize: ((params, signal) => (recognize ??= this.ocrFactory(options, vision))(params, signal)) as DocumentOcr };
  }

  /**
   * The `picks`, `outputs` and `repo` of `jobs.start` (§6.2). A job that names any of them gets `in/` (with
   * `staging.json`) and `out/`; the others run as before.
   */
  private staging(grant: Grant, params: Record<string, unknown>): JobStaging | undefined {
    if (params.picks === undefined && params.outputs === undefined && params.repo === undefined) return;
    const list = (value: unknown) => {
      const items = value ?? [];
      requirePlugin(Array.isArray(items) && items.every(item => typeof item === 'string' && handlePattern.test(item)) &&
        new Set(items).size === items.length, 'runtime-input');
      return items as string[];
    };
    const picks = list(params.picks).map(handle => {
      const pick = grant.filePicks?.get(handle);
      requirePlugin(pick, 'runtime-forbidden');
      return { handle, pick };
    });
    const outputs = list(params.outputs);
    requirePlugin(!outputs.length || this.dashboard.outputs, 'runtime-forbidden');
    for (const handle of outputs) this.dashboard.outputs!.path(grant.id, handle);
    let repo: JobStaging['repo'];
    if (params.repo !== undefined) {
      const repositories = this.repositories(grant);
      requirePlugin(params.repo && typeof params.repo === 'object' && !Array.isArray(params.repo), 'runtime-input');
      const { id: value, stage = [], ...rest } = params.repo as Record<string, unknown>;
      requirePlugin(!Object.keys(rest).length && Array.isArray(stage) && stage.length <= 256 &&
        stage.every(path => typeof path === 'string'), 'runtime-input');
      const id = repositoryId(value);
      for (const path of stage as string[]) repositoryPath(path, true);
      repositories.directory(grant.id, id);
      repo = { id, stage: stage as string[] };
    }
    return { picks, outputs, repo };
  }

  private repositories(grant: Grant) {
    // The Application's own repositories live in its data folder: they need the existing workspace data scope.
    requirePlugin(this.dashboard.repositories && grant.plugin.manifest.permissions.dataScope === 'plugin-workspace', 'runtime-forbidden');
    return this.dashboard.repositories;
  }

  private identity(grant: Grant): Identity {
    const name = grant.plugin.manifest.name.en.replace(/[<>\n]/g, '').trim() || grant.id;
    return { name, email: grant.id + '@oep.invalid' };
  }

  private launch(grant: Grant, worker: VerifiedPlugin['manifest']['components']['pythonWorkers'][number], input: unknown,
    sources: Map<string, Source>, parent?: AbortSignal, resultLimit?: number, recognize?: DocumentOcr, dashboardRead?: true,
    intake?: { progress: (percent: number) => void; beforeRequest?: () => void }, convertFiles?: ReadonlyMap<string, Uint8Array>,
    assets?: ReturnType<typeof convertAssetReceiver>, staging?: JobStaging, tool?: true, ocr: OcrOptions = defaultOcr) {
    requirePlugin(this.slotFree(grant.id, dashboardRead), 'runtime-busy');
    if (this.jobs.size >= 32) {
      const oldest = [...this.jobs].find(([, job]) => terminal(job.update.state));
      if (oldest) this.jobs.delete(oldest[0]);
    }
    const controller = new AbortController();
    const update: Update = { id: randomUUID(), state: 'starting', percent: 0 };
    const signal = parent ? AbortSignal.any([controller.signal, parent]) : controller.signal;
    const job: Job = { plugin: grant.id, owner: grant.owner, generation: grant.generation, sources, controller, update, dashboardRead, signal,
      ...intake,
      done: Promise.resolve(), streams: new Set(), models: 0, writes: 0, drafts: 0 };
    if (staging?.repo) job.repo = staging.repo.id;
    if (tool) job.tool = true;
    this.jobs.set(update.id, job);
    // A staged job's 30 s start timer begins after its files are copied: large staging is not a slow start (§6.2).
    let timer: NodeJS.Timeout | undefined = staging ? undefined : setTimeout(() => controller.abort('timed-out'), this.startTimeoutMs);
    const documentJob = parent && !intake && !tool && grant.owner !== 'plugin-event';
    // Legacy document jobs keep the recognizer their builder passes; every other job except reads for a dashboard (and
    // the tool jobs that join that class) gets the generic one.
    const generic = !recognize && !documentJob && !dashboardRead ? this.genericOcr(grant, ocr) : undefined;
    job.done = Promise.resolve().then(() => {
      this.active(grant);
      signal.throwIfAborted();
      const environment = this.workerCredentials(grant, job);
      return runPython(this.root, grant.plugin, worker, input, signal, () => {
        clearTimeout(timer);
        timer = setTimeout(() => controller.abort('timed-out'), worker.timeoutMs);
        this.emit(job, { state: 'running' });
      }, (method, params) => {
        if (recognize && ocrMethods.has(method)) {
          this.active(grant);
          signal.throwIfAborted();
          return recognize(params, signal);
        }
        if (generic?.methods.has(method)) {
          this.active(grant);
          signal.throwIfAborted();
          return generic.recognize(params, signal);
        }
        if (assets && method === convertAssetMethod) {
          this.active(grant);
          signal.throwIfAborted();
          return Promise.resolve(assets.accept(params));
        }
        requirePlugin(!documentJob || method === 'sources.read', 'runtime-forbidden');
        return this.call(grant, method, params, job);
      }, resultLimit ?? (documentJob ? 2 * 1024 * 1024 : undefined), recognize || assets || generic ? ocrFrameLimit : undefined, environment, convertFiles,
      staging && {
        stage: async (input, output) => {
          job.workspace = { input, output };
          job.stagedOutputs = staging.outputs;
          await stageJob(grant.id, staging, input, signal, this.dashboard.outputs ?? new JobOutputs(this.root), this.dashboard.repositories);
          this.active(grant);
          signal.throwIfAborted();
          timer = setTimeout(() => controller.abort('timed-out'), this.startTimeoutMs);
        },
        collect: async (workspace) => {
          const files = join(workspace, 'output', 'files');
          if (!tool && this.dashboard.outputs && existsSync(files)) job.output = await this.dashboard.outputs.register(grant.id, files, signal);
        },
      });
    }).then(async (result) => {
      this.active(grant);
      signal.throwIfAborted();
      const review = job.proposal && await this.propose(grant, job, job.proposal);
      this.emit(job, { state: 'succeeded', percent: 100, result: job.redact ? redactJson(result, job.redact) : result, review,
        ...(job.output && { output: job.output }) });
    }).catch((error: unknown) => {
      const reason = signal.reason;
      this.emit(job, reason === 'cancelled' || reason === 'timed-out' ? { state: reason } :
        { state: 'failed', error: failure(error) });
    }).finally(() => {
      clearTimeout(timer);
      job.sources.clear();
      job.workspace = undefined;
      job.proposal = undefined;
      job.redact = undefined;
      if (!this.registry.current(grant.id, grant.generation)) this.jobs.delete(update.id);
      for (const wake of [...this.slotWaiters]) wake();
    });
    return job;
  }

  /** Fewer than three jobs run at once, and an Application runs one job plus one dashboard-read or tool job (§6.3). */
  private slotFree(plugin: string, dashboardRead?: true) {
    const active = [...this.jobs.values()].filter(({ update }) => !terminal(update.state));
    return active.length < 3 && !active.some(job => job.plugin === plugin && job.dashboardRead === dashboardRead);
  }

  /** Waits until `slotFree` may have changed: a job ended, or the caller's budget ran out. */
  private slotChanged(signal: AbortSignal) {
    return new Promise<void>(resolve => {
      const wake = () => {
        this.slotWaiters.delete(wake);
        signal.removeEventListener('abort', wake);
        resolve();
      };
      this.slotWaiters.add(wake);
      signal.addEventListener('abort', wake, { once: true });
    });
  }

  /**
   * The agent tools of enabled Applications (§5). A name two Applications declare is offered from the first by id.
   */
  agentTools() {
    const seen = new Set<string>();
    const tools: { plugin: string; name: string; tool: AgentTool; title: string }[] = [];
    for (const installed of this.registry.list().filter(({ status }) => status === 'enabled').sort((a, b) => a.id.localeCompare(b.id))) {
      let plugin: VerifiedPlugin;
      try { plugin = this.registry.active(installed.id, installed.digest).plugin; } catch { continue; }
      for (const tool of plugin.manifest.components.agentTools ?? []) {
        if (seen.has(tool.name)) continue;
        seen.add(tool.name);
        tools.push({ plugin: installed.id, name: tool.name, tool, title: plugin.manifest.name.en });
      }
    }
    return tools;
  }

  /**
   * The repositories an assistant can be granted on the Agents page (§6.3): those of enabled Applications that declare
   * agent tools, built from the repository record files.
   */
  grantableRepositories() {
    const repositories = this.dashboard.repositories;
    if (!repositories) return [];
    const apps = new Map<string, string>();
    for (const { plugin, title } of this.agentTools()) apps.set(plugin, title);
    return [...apps].flatMap(([plugin, app]) => {
      try { return repositories.records(plugin).map(({ id, title }) => ({ plugin, app, id, title })); } catch { return []; }
    });
  }

  /** The agent tools this agent may use now: those of enabled Applications that granted it at least one repository. */
  agentToolsFor(agent: string) {
    const grants = this.dashboard.appGrants;
    if (!grants || !this.dashboard.repositories) return [];
    return this.agentTools().filter(({ plugin }) => grants(agent, plugin).some(id => this.dashboard.repositories!.record(plugin, id)));
  }

  /**
   * Runs one agent tool call as a read-only worker job (§5, §6.3). The grant is checked before any job starts; a call
   * that finds no free slot waits for one, within the caller's tool budget (`signal`). Returns the worker's answer.
   */
  async runTool(name: string, args: unknown, agent: string, signal: AbortSignal): Promise<unknown> {
    const entry = this.agentToolsFor(agent).find(tool => tool.name === name);
    if (!entry) throw new ToolRefused('tool-unavailable');
    const { plugin: pluginId, tool } = entry;
    if (!args || typeof args !== 'object' || Array.isArray(args)) throw new ToolRefused('tool-input');
    let check = this.toolChecks.get(tool.inputSchema);
    if (!check) {
      try { check = this.toolValidator.compile(tool.inputSchema); } catch { throw new ToolRefused('tool-unavailable'); }
      this.toolChecks.set(tool.inputSchema, check);
    }
    if (!check(args) || Buffer.byteLength(JSON.stringify(args)) > 16_000) throw new ToolRefused('tool-input');
    const repositories = this.dashboard.repositories!;
    const granted = this.dashboard.appGrants!(agent, pluginId).filter(id => repositories.record(pluginId, id));
    const record = (id: string) => repositories.record(pluginId, id)!;
    let staging: JobStaging;
    let input: Record<string, unknown>;
    if ('argument' in tool.repository) {
      const id = (args as Record<string, unknown>)[tool.repository.argument];
      // Refused calls never start a job (§5).
      if (typeof id !== 'string' || !granted.includes(id)) throw new ToolRefused('not-granted');
      const head = await repositories.head(repositories.directory(pluginId, id));
      staging = { picks: [], outputs: [], repo: { id, stage: tool.stage } };
      input = { format: 'oep.app.tool/v1', tool: name, args, repository: id, head };
    } else {
      const repos = await Promise.all(granted.map(async id => {
        const { title, about } = record(id);
        return { id, title, about, head: await repositories.head(repositories.directory(pluginId, id)) };
      }));
      staging = { picks: [], outputs: [], repos: granted.map(id => ({ id, stage: tool.stage })) };
      input = { format: 'oep.app.tool/v1', tool: name, args, repositories: repos };
    }
    const installed = this.registry.list().find(({ id, status }) => id === pluginId && status === 'enabled');
    if (!installed) throw new ToolRefused('tool-unavailable');
    const { plugin, generation } = this.registry.active(pluginId, installed.digest);
    const worker = plugin.manifest.components.pythonWorkers.find(({ id }) => id === tool.worker);
    if (!worker) throw new ToolRefused('tool-unavailable');
    const grant: Grant = { id: pluginId, page: '', owner: 'agent-tool', plugin, generation, expires: Date.now(),
      sources: new Map(), stop: new AbortController() };
    while (!this.slotFree(pluginId, true)) {
      signal.throwIfAborted();
      await this.slotChanged(signal);
    }
    signal.throwIfAborted();
    const job = this.launch(grant, worker, input, grant.sources, signal, undefined, undefined, true, undefined, undefined, undefined,
      staging, true);
    try {
      await job.done;
      signal.throwIfAborted();
      if (job.update.state !== 'succeeded') throw new ToolRefused(job.update.state === 'failed' ? job.update.error ?? 'worker-failed' : job.update.state);
      return job.update.result;
    } finally { this.jobs.delete(job.update.id); }
  }

  private workerCredentials(grant: Grant, job: Job) {
    const names = grant.plugin.manifest.permissions.credentialNames;
    if (!names) return;
    try {
      const read = this.dashboard.readCredentials ?? (process.platform === 'win32' && !process.env.NODE_TEST_CONTEXT ?
        windowsCredentials(Object.fromEntries(names.map(name => [name, 'OEP/PLUGIN/' + name]))).readCredentials : undefined);
      requirePlugin(read, 'credential-unavailable');
      const values = read(names);
      const entries = names.flatMap(name => {
        const value = Object.hasOwn(values, name) ? values[name] : undefined;
        if (value === undefined || value === '') return [];
        requirePlugin(typeof value === 'string' && value.trim() && value.length <= 4096 && !value.includes('\0'), 'credential-unavailable');
        return [['OEP_CREDENTIAL_' + name.toUpperCase().replaceAll('-', '_'), value] as const];
      });
      if (!entries.length) return;
      const markers = entries.flatMap(([, value]) => {
        const bytes = Buffer.from(value);
        this.dashboard.markSecret?.(value);
        return [value, bytes.toString('base64'), bytes.toString('base64url'), bytes.toString('hex')];
      });
      const redact = redactFields(markers);
      job.redact = value => {
        const safe = redact(value);
        if (safe !== value) return safe;
        // A worker API may wrap arbitrary bytes, including secrets, in a base64 string.
        if (value.length >= 4 && /^[a-z\d+/_-]+={0,2}$/i.test(value)) {
          const decoded = Buffer.from(value, 'base64').toString('utf8');
          if (redact(decoded) !== decoded) return '[redacted]';
        }
        return value;
      };
      return Object.fromEntries(entries);
    } catch { throw new PluginError('credential-unavailable'); }
  }

  async runEvent(pluginId: string, workerId: string, input: Record<string, unknown>, signal: AbortSignal) {
    const installed = this.registry.list().find(({ id }) => id === pluginId);
    requirePlugin(installed, 'handler-unavailable');
    const { plugin, generation } = this.registry.active(pluginId, installed.digest);
    const worker = plugin.manifest.components.pythonWorkers.find(({ id }) => id === workerId);
    requirePlugin(worker, 'handler-unavailable');
    const grant: Grant = { id: pluginId, page: '', owner: 'plugin-event', plugin, generation, expires: Date.now(),
      sources: new Map(), stop: new AbortController() };
    const job = this.launch(grant, worker, input, grant.sources, signal);
    try {
      await job.done;
      signal.throwIfAborted();
      requirePlugin(job.update.state === 'succeeded', 'worker-failed');
    } finally { this.jobs.delete(job.update.id); }
  }

  async runIntake(pluginId: string, rule: IntakeRule, input: IntakeInput, bytes: Buffer, settings: Record<string, string>,
    signal: AbortSignal, progress: (percent: number) => void, beforeRequest?: () => void) {
    const selected = this.registry.list().find(({ id }) => id === pluginId);
    requirePlugin(selected, 'not-installed');
    const { plugin, generation } = this.registry.active(pluginId, selected.digest);
    const declared = plugin.manifest.components.intake.find(({ id }) => id === rule.id);
    requirePlugin(!rule.handler.pipeline && JSON.stringify(declared) === JSON.stringify(rule), 'runtime-forbidden');
    const worker = plugin.manifest.components.pythonWorkers.find(({ id }) => id === rule.handler.worker)!;
    const grant: Grant = { id: pluginId, page: '', owner: 'plugin-intake', plugin, generation, expires: Date.now(),
      sources: new Map(), stop: new AbortController() };
    const source = this.addSource(grant, input.name ?? (input.kind === 'url' ? 'url.txt' : 'message.txt'), bytes, input.confidential);
    const job = this.launch(grant, worker, { format: 'oep.plugin.intake.work/v1', kind: input.kind, source: source.id, settings },
      grant.sources, signal, undefined, undefined, undefined, { progress, beforeRequest });
    await job.done;
    this.jobs.delete(job.update.id);
    signal.throwIfAborted();
    requirePlugin(job.update.state !== 'cancelled' && job.update.state !== 'timed-out', 'intake-interrupted');
    requirePlugin(job.update.state === 'succeeded', 'worker-failed');
  }

  private biAccess(grant: Grant) {
    const permissions = grant.plugin.manifest.permissions;
    const builder = grant.id === biPlugin ? this.bi : grant.id === kbSourcesPlugin ? this.multiSource : undefined;
    const worker = grant.plugin.manifest.components.pythonWorkers.find(({ id }) => id === grant.id + '.document');
    requirePlugin(builder && grant.page === grant.id + '.build' && worker &&
      permissions.operations.includes('review.submit') && permissions.operations.includes('publish.request') &&
      permissions.modelBroker === 'approved-gateway' && permissions.sourceBroker === 'approved-sources', 'runtime-forbidden');
    const bundles = Boolean(builder.sources) || gte(grant.plugin.manifest.version, '1.7.0');
    const run: typeof documentWorker = async <T>([operation, ...args]: string[], bytes: Buffer, parent: AbortSignal,
      recognize?: DocumentOcr, custom?: CustomConvert) => {
      this.active(grant);
      parent.throwIfAborted();
      const inputHash = sha256(bytes);
      const projection = operation === 'schema' && args.length === 0;
      // Export selection, workspace creation, and schema import can project the same bytes.
      // Reuse one successful result within the active page grant.
      if (projection && this.schemaProjection?.grant === grant && this.schemaProjection.inputHash === inputHash) {
        return documentResult<T>(this.schemaProjection.result);
      }
      const source = { id: randomUUID(), sha256: inputHash, bytes, name: operation, confidential: false };
      const sources = new Map([[source.id, source]]);
      if (custom) {
        requirePlugin(bundles && operation === 'convert-custom', 'runtime-forbidden');
        const extra = { id: randomUUID(), sha256: sha256(custom.projection), bytes: custom.projection, name: 'projection', confidential: false };
        sources.set(extra.id, extra);
        args.push(extra.id);
      }
      const resultLimit = operation === 'worktree' ? workingRepositoryLimit : operation === 'schema' ? 2 * 1024 * 1024 : undefined;
      // Preview analytics only reads a bounded snapshot. It has its own slot so
      // the live Verify panel cannot block a conversion, schema import or ingest.
      const assets = operation === 'convert-bundle' || operation === 'convert-custom' ? convertAssetReceiver() : undefined;
      const job = this.launch(grant, worker, { operation, args, source: source.id, streamAssets: Boolean(assets) }, sources, parent, resultLimit,
        recognize, operation === 'dashboard' ? true : undefined, undefined, custom?.files, assets);
      try {
        await job.done;
        parent.throwIfAborted();
        requirePlugin(job.update.state === 'succeeded', job.update.error ?? 'worker-failed');
        const result = documentResult<T>(job.update.result);
        if (projection) this.schemaProjection = { grant, inputHash, result: job.update.result };
        return assets ? assets.restore(result) : result;
      } finally { this.jobs.delete(job.update.id); }
    };
    return { ...builder, run, bundles };
  }

  /**
   * The knowledge inbox (Telegram `bi` assistant, its schedule and delegation) runs in BI Knowledge or Knowledge-Base
   * (DECISIONS 2026-12-16). A source or schedule with a target belongs to the Application whose builder lists that
   * knowledge base: Knowledge-Base for its own knowledge bases, BI Knowledge for every other one (its own and the
   * earlier BI ones). Intake without a target goes to Knowledge-Base when it runs the inbox, else to BI Knowledge.
   */
  inboxOwner(vault?: string) {
    if (vault) {
      if (this.multiSource?.extraction.scheduleTarget(vault)) return kbSourcesPlugin;
      return biPlugin;
    }
    return this.inboxEnabled(kbSourcesPlugin) ? kbSourcesPlugin : biPlugin;
  }

  private inboxEnabled(id: string) {
    return this.registry.list().some(plugin => plugin.id === id && plugin.status === 'enabled' && inboxCapable(plugin) &&
      (id !== biPlugin || gte(plugin.version, '1.2.0')));
  }

  /** Whether the inbox can run for a target (or for untargeted intake): `missing`, `disabled` or `enabled`. */
  inboxStatus(vault?: string): 'enabled' | 'disabled' | 'missing' {
    return knowledgeInboxStatus(this.registry.list(), vault ? [this.inboxOwner(vault)] : undefined);
  }

  /**
   * The Application a message about a target's inbox should name: its owner, when the other inbox Application is also
   * installed and a generic "knowledge base Application" would not say which one to install or enable.
   */
  inboxNamedOwner(vault?: string) {
    if (!vault) return;
    const owner = this.inboxOwner(vault);
    const other = owner === biPlugin ? kbSourcesPlugin : biPlugin;
    return this.registry.list().some(plugin => plugin.id === other && inboxCapable(plugin)) ? owner : undefined;
  }

  private inboxBuilder(id: string) { return id === kbSourcesPlugin ? this.multiSource : id === biPlugin ? this.bi : undefined; }

  scheduledAvailable(vault?: string) {
    const owner = this.inboxOwner(vault);
    const builder = this.inboxBuilder(owner);
    return Boolean(!this.closed && builder && !builder.extraction.busy() && this.inboxEnabled(owner));
  }

  originalPDF(grant: Grant, run: string) {
    const { extraction } = this.biAccess(grant);
    return extraction.originalPDF(id(run));
  }

  runScheduled(input: DocumentInput, vault: string, reviewId: string, provenance: BiProvenance, signal: AbortSignal,
    inbox?: import('../bi/document-extraction.ts').InboxBuild) {
    const owner = this.inboxOwner(inbox?.untargeted ? undefined : vault);
    const active = this.inboxEnabled(owner) && this.registry.list().find(({ id, status }) => id === owner && status === 'enabled');
    requirePlugin(active, 'runtime-forbidden');
    const { plugin, generation } = this.registry.active(owner, active.digest);
    const grant: Grant = { id: owner, page: owner + '.build', owner: 'scheduled-bi-inbox', plugin, generation, expires: Date.now(),
      sources: new Map(), stop: new AbortController() };
    const { extraction, run, bundles } = this.biAccess(grant);
    return extraction.runScheduled(input, vault, { id: reviewId, provenance, pluginVersion: active.version },
      { worker: run, signal, inbox, bundles }, () => this.active(grant));
  }

  scheduledConversionWarnings(review: string) {
    const warnings = this.bi?.extraction.reviewConversionWarnings(review) ?? [];
    return warnings.length ? warnings : this.multiSource?.extraction.reviewConversionWarnings(review) ?? [];
  }

  /**
   * The one inbox schedule belongs to the Application that owns its target. While that Application can run the inbox,
   * only its page may replace, pause or resume the schedule; otherwise either inbox Application may take it over.
   */
  private inboxScheduleOwner(grant: Grant, inbox: NonNullable<BiBuilder['inbox']>) {
    const schedule = (inbox.status() as { schedule?: { target?: string } | null } | null)?.schedule;
    const owner = schedule?.target ? this.inboxOwner(schedule.target) : undefined;
    // A distinct code, so the frozen BI 1.9.8 page (which shows the host's localized text) says why (DECISIONS 2026-12-16).
    requirePlugin(!owner || owner === grant.id || !this.inboxEnabled(owner), 'inbox-owned');
  }

  private inboxState(inbox: NonNullable<BiBuilder['inbox']>, state: unknown) {
    const value = state as { schedule?: { target?: string } | null } | null;
    const owner = value?.schedule?.target ? this.inboxOwner(value.schedule.target) : undefined;
    // `owner` names the Application that holds the schedule while it can run the inbox (pages of the other one show it).
    return value && owner && this.inboxEnabled(owner) ? { ...value, owner } : value;
  }

  private async build(grant: Grant, method: string, params: Record<string, unknown>, client?: AbortSignal) {
    const { extraction, picker, inbox, modelNotes, run, bundles, sources } = this.biAccess(grant);
    const { signal } = grant.stop;
    signal.throwIfAborted();
    const requestSignal = client ? AbortSignal.any([signal, client]) : signal;
    const candidateRepair = Boolean(sources) || gte(grant.plugin.manifest.version, '1.6.0');
    switch (method) {
      case 'bi.sourcepick': {
        requirePlugin(sources && (params.kind === 'file' || params.kind === 'folder'), 'runtime-input');
        const [path] = await picker(params.kind, params.locale === 'en' ? 'en' : 'zh-TW', signal, 'bi-sources');
        this.active(grant);
        if (!grant.ui || !path) return { path };
        // A page with its own code gets a handle and the display name, never the absolute path (§2.5 Sources).
        const handle = this.pickHandle(grant, path);
        return { path: handle, handle, name: path.split(/[\\/]/).filter(Boolean).at(-1) ?? path };
      }
      case 'bi.gitcredential': {
        // Only the host calls this, with a value from OEP's own secret entry; the frame asks with secrets.request and
        // gets { set } back (§3.2). The credential name is the one the Git source uses.
        requirePlugin(sources && (params.action === 'status' || params.action === 'store' || params.action === 'clear'), 'runtime-input');
        return { set: sources.gitCredential(params.action, params) };
      }
      case 'bi.source': {
        requirePlugin(sources, 'runtime-forbidden');
        try { return await sources.author(text(params.vault, 192), text(params.action, 30), this.picked(grant, params), requestSignal); }
        catch (error) { return reportSourceFailure(error); }
      }
      case 'bi.catalog': {
        const aliases = [...this.knowledge!.benchmarks.keys()];
        return { choices: extraction.choices(true), runs: extraction.recent(true), aliases, modelNotes: modelNotes(aliases), candidateRepair, bundles,
          convertTemplate: bundles && convertTemplate(grant.plugin).size > 0,
          attachments: Boolean(sources && extraction.attachments) };
      }
      case 'bi.convertertemplate': {
        // The template comes from the verified package, so it always matches the worker that runs it.
        const files = convertTemplate(grant.plugin);
        requirePlugin(bundles && files.size, 'runtime-forbidden');
        const archive = zipSync(Object.fromEntries([...files].map(([path, data]) => ['convert-template/' + path, data])),
          { mtime: new Date('2026-01-01T00:00:00Z') });
        return { name: 'convert-template.zip', base64: Buffer.from(archive).toString('base64') };
      }
      case 'bi.convertoptions':
      case 'bi.configureconversion':
      case 'bi.importconverter': {
        requirePlugin(bundles, 'runtime-forbidden');
        if (method === 'bi.convertoptions') return extraction.conversionOptions(params.schema, params.domain);
        if (method === 'bi.configureconversion') return extraction.configureConversion(params.schema, params.domain, params.choice);
        if (params.source !== undefined) {
          const source = grant.sources.get(id(params.source));
          requirePlugin(source && /\.zip$/i.test(source.name), 'runtime-input');
          const result = extraction.importConverter(params.schema, params.domain, source.bytes);
          grant.sources.delete(source.id);
          return result;
        }
        const [path] = await picker('folder', params.locale === 'en' ? 'en' : 'zh-TW', signal, 'bi-sources');
        this.active(grant);
        return path ? extraction.importConverter(params.schema, params.domain, path) : { cancelled: true };
      }
      case 'bi.projectsettings': {
        requirePlugin(bundles, 'runtime-forbidden');
        return extraction.projectSettings(params.schema, params.domain, params.action, grant.owner,
          params.locale === 'en' ? 'en' : 'zh-TW', run, signal, params.confirmation);
      }
      case 'bi.configure': return extraction.configure(params.schema, params.stage, params.value, [...this.knowledge!.benchmarks.keys()], params.domain);
      case 'bi.questions': return extraction.questionSets(text(params.schema, 64),
        params.name === undefined ? undefined : text(params.name, 80), params.domain);
      case 'bi.inbox': return inbox ? this.inboxState(inbox, inbox.status()) : null;
      case 'bi.inboxschedule': {
        const vault = text(params.vault, 192);
        requirePlugin(inbox && extraction.scheduleTarget(vault), 'runtime-input');
        this.inboxScheduleOwner(grant, inbox);
        return this.inboxState(inbox, inbox.save(vault, text(params.zone, 100), text(params.time, 5)));
      }
      case 'bi.inboxstate': {
        if (!inbox) return null;
        this.inboxScheduleOwner(grant, inbox);
        return this.inboxState(inbox, inbox.state(params.state));
      }
      case 'bi.inboxresume': {
        const vault = text(params.vault, 192);
        requirePlugin(inbox && extraction.scheduleTarget(vault), 'runtime-input');
        return this.inboxState(inbox, inbox.resume(vault));
      }
      case 'bi.pick': {
        requirePlugin(params.locale === 'en' || params.locale === 'zh-TW', 'runtime-input');
        const purpose = params.purpose ?? 'bi-export';
        requirePlugin(purpose === 'bi-export' || purpose === 'bi-schema', 'runtime-input');
        const [folder] = await picker('folder', params.locale, signal, purpose);
        return { folder: grant.ui && folder ? this.pickHandle(grant, folder) : folder };
      }
      case 'bi.picksources': {
        // The page keeps the selection handle and names, including for a folder path the owner supplied.
        requirePlugin(params.locale === 'en' || params.locale === 'zh-TW', 'runtime-input');
        requirePlugin(params.kind === 'file' || params.kind === 'folder', 'runtime-input');
        const kind = params.kind;
        requirePlugin(params.path === undefined || kind === 'folder', 'runtime-input');
        const paths = params.path === undefined ? await picker(kind, params.locale, signal, 'bi-sources') : [sourceFolder(params.path)];
        if (!paths.length) return { cancelled: true };
        const pick = randomUUID();
        grant.picks ??= new Map();
        if (grant.picks.size >= 8) grant.picks.delete(grant.picks.keys().next().value!);
        grant.picks.set(pick, paths.map(path => ({ path, kind })));
        return { id: pick, kind, count: paths.length, names: paths.slice(0, 20).map(path => path.split(/[\\/]/).filter(Boolean).pop() ?? path) };
      }
      case 'bi.startbatch': {
        const roots = grant.picks?.get(id(params.selection));
        requirePlugin(roots, 'runtime-forbidden');
        requirePlugin(!extraction.busy() && ![...this.batches.values()].some(({ batch }) => batch.active()), 'runtime-busy');
        requirePlugin(typeof params.allowModel === 'boolean', 'runtime-input');
        const title = params.title === undefined ? undefined : text(params.title, 100);
        const schema = params.schema;
        const allowModel = params.allowModel;
        const { domain, packDomain } = params;
        let current = grant;
        const converter: BatchConverter = {
          supported: (name: string) => Boolean(biDocumentFile(name)),
          busy: () => extraction.busy(),
          status: (key: string) => extraction.status(key),
          start: (input, batchSignal) => {
            // Web intake matching checks file metadata only. Office bytes are read by the host converter.
            const size = 'office' in input ? input.office.size : input.bytes.length;
            requirePlugin(!this.intake || this.intake.bi({ type: 'web', plugin: current.id, page: current.page },
              { file: { name: input.ref, size } }), 'runtime-forbidden');
            const access = this.biAccess(current);
            return extraction.start(input, schema, allowModel,
              { worker: access.run, signal: AbortSignal.any([current.stop.signal, batchSignal]), title, mode: 'step', domain, packDomain,
                bundles: access.bundles, choices: params.choices });
          },
        };
        const batch = new SourceBatch(roots, converter, this.batchStop.signal);
        const build = batch.done.then(() => this.closed ? undefined : extraction.createBatch(batch.id,
          batch.view().items.flatMap(({ state, run }) => state === 'converted' && run ? [run] : [])));
        void build.catch(() => { /* The final progress request reports the failure. */ });
        grant.picks!.delete(String(params.selection));
        for (const [key, { batch: earlier }] of this.batches) if (!earlier.active() && this.batches.size >= 4) this.batches.delete(key);
        // Each progress request rebinds the batch to the newest page token, so a long batch outlives a renewed token.
        this.batches.set(batch.id, { batch, build, owner: grant.owner, plugin: grant.id, rebind: next => { current = next; } });
        return batch.view();
      }
      case 'bi.batch':
      case 'bi.cancelbatch': {
        const entry = this.batches.get(id(params.id));
        requirePlugin(entry && entry.owner === grant.owner && entry.plugin === grant.id, 'runtime-forbidden');
        entry.rebind(grant);
        if (method === 'bi.cancelbatch') entry.batch.cancel();
        const view = entry.batch.view();
        return { ...view, ...(entry.batch.active() ? {} : { build: await entry.build }) };
      }
      case 'bi.schemas': {
        try { return await extraction.importSchemas(this.pickedFolder(grant, params.folder), signal, run); }
        catch {
          signal.throwIfAborted();
          throw new HttpError(422, 'bi-document-import');
        }
      }
      case 'bi.create':
      case 'bi.importdraft': {
        requirePlugin(method !== 'bi.importdraft' || !sources, 'runtime-forbidden');
        requirePlugin(!extraction.busy(), 'runtime-busy');
        requirePlugin(typeof params.allowModel === 'boolean', 'runtime-input');
        if (method === 'bi.create') requirePlugin(params.folder === undefined, 'runtime-input');
        const title = params.title === undefined ? undefined : text(params.title, 100);
        if (method === 'bi.create' && sources) {
          requirePlugin(params.source && typeof params.source === 'object' && !Array.isArray(params.source), 'runtime-input');
          const source = this.picked(grant, params.source as Record<string, unknown>);
          try {
            const created = await sources.create(source, (id, snapshot, sourceTitle) => {
              this.active(grant);
              return extraction.createWorkspace(title ?? snapshot?.vault.title ?? sourceTitle, params.schema, params.allowModel as boolean, params.domains, id, snapshot);
            }, requestSignal, title);
            return { ...created, choices: extraction.choices(true) };
          } catch (error) { return reportSourceFailure(error); }
        }
        const workspace = method === 'bi.create' ? extraction.createWorkspace(title, params.schema, params.allowModel, params.domains) :
          await extraction.importWorkspace(text(this.pickedFolder(grant, params.folder), 2048), title, params.schema, params.allowModel, signal, run);
        return { workspace, choices: extraction.choices(true) };
      }
      case 'bi.attachsources':
      case 'bi.attach':
      case 'bi.detach':
      case 'bi.detachall':
      case 'bi.attachment': {
        // HTML attachments are display-only and belong to the Knowledge-Base Application builder (DECISIONS 2026-12-08).
        requirePlugin(sources && extraction.attachments, 'runtime-forbidden');
        try {
          if (method === 'bi.attachsources') return { sources: extraction.attachmentSources(params.schema) };
          if (method === 'bi.detach') return extraction.detach(params.schema, params.target);
          if (method === 'bi.detachall') return extraction.detachAll(params.schema);
          if (method === 'bi.attachment') return extraction.attachment(params.schema, params.edition, params.target);
          requirePlugin((params.source === undefined) !== (params.run === undefined), 'runtime-input');
          if (params.run !== undefined) return await extraction.attach(params.schema, params.target, { run: id(params.run) }, requestSignal);
          const upload = grant.sources.get(id(params.source));
          requirePlugin(upload, 'runtime-forbidden');
          grant.sources.delete(upload.id);
          return await extraction.attach(params.schema, params.target, { name: upload.name, bytes: upload.bytes }, requestSignal);
        } catch (error) {
          if (error instanceof AttachmentError) return { issue: error.issue };
          if (error instanceof AttachmentSecretFound) return { issue: 'attachment-secret', attachment: error.attachment };
          if (error instanceof ImageRefused) return { issue: 'attachment-invalid' };
          throw error;
        }
      }
      case 'bi.useschema':
        requirePlugin(!extraction.busy(), 'runtime-busy');
        return extraction.useSchema(text(params.schema, 64), text(params.template, 64), params.domain);
      case 'bi.workspace': {
        const offset = params.offset ?? 0;
        requirePlugin(typeof offset === 'number' && Number.isSafeInteger(offset) && offset >= 0, 'runtime-input');
        return extraction.workspace(text(params.vault, 192), offset, params.card === undefined ? undefined : text(params.card, 192),
          params.domain === undefined ? undefined : text(params.domain, 100));
      }
      case 'bi.inspect': {
        const offset = params.offset ?? 0;
        requirePlugin(typeof offset === 'number' && Number.isSafeInteger(offset) && offset >= 0, 'runtime-input');
        const edition = params.edition;
        requirePlugin(edition === undefined || edition === 'working' || edition === 'published', 'runtime-input');
        return extraction.inspect(text(params.schema, 64), { edition, offset,
          query: params.query === undefined ? undefined : text(params.query, 200),
          type: params.type === undefined ? undefined : text(params.type, 192),
          domain: params.domain === undefined ? undefined : text(params.domain, 100),
          card: params.card === undefined ? undefined : text(params.card, 192), dashboard: params.dashboard === true,
          preview: params.preview === true, run: params.run === undefined ? undefined : id(params.run) }, run,
        requestSignal);
      }
      case 'bi.domain': return extraction.setDomain(text(params.schema, 64), params.id, params.label, params.confidential);
      case 'bi.editworkspace': return extraction.editWorkspace(text(params.vault, 192), params.version, params.card, params.title, params.fields);
      case 'bi.prepareworkspace': return extraction.prepareWorkspace(text(params.vault, 192), params.version);
      case 'bi.workingdeletion':
        return extraction.workingDeletion(text(params.schema, 64), params.kind, params.ids,
          params.run === undefined ? undefined : id(params.run), params.includeDerived, params.token);
      case 'bi.sourcepage': return extraction.sourcePage(text(params.schema, 64), params.before);
      case 'bi.start': {
        requirePlugin(!extraction.busy(), 'runtime-busy');
        requirePlugin(typeof params.allowModel === 'boolean', 'runtime-input');
        const mode = params.mode ?? 'automatic';
        requirePlugin(mode === 'automatic' || mode === 'step', 'runtime-input');
        const title = params.title === undefined ? undefined : text(params.title, 100);
        const ocr = parseOcr(params.ocr);
        requirePlugin(params.ocr === undefined || ocr, 'runtime-input');
        const options = { worker: run, signal, title, mode, ocr, domain: params.domain, packDomain: params.packDomain,
          bundles, choices: params.choices } as const;
        if (params.url !== undefined) {
          requirePlugin(params.source === undefined, 'runtime-input');
          const url = text(params.url, 2048);
          requirePlugin(!this.intake || this.intake.bi({ type: 'web', plugin: grant.id, page: grant.page }, { text: url }), 'runtime-forbidden');
          return extraction.start({ url }, params.schema, params.allowModel, options);
        }
        const source = grant.sources.get(id(params.source));
        // A confidential label is informational since 2026-11-30; it no longer stops a plugin from using its source.
        requirePlugin(source, 'runtime-forbidden');
        requirePlugin(!this.intake || this.intake.bi({ type: 'web', plugin: grant.id, page: grant.page },
          { file: { name: source.name, size: source.bytes.length, read: async () => source.bytes } }), 'runtime-forbidden');
        const status = extraction.start({ ref: source.name, bytes: source.bytes }, params.schema, params.allowModel, options);
        grant.sources.delete(source.id);
        return status;
      }
      case 'bi.status':
      case 'bi.resume':
      case 'bi.benchmark':
      case 'bi.ratebenchmark':
      case 'bi.sourcedomain':
      case 'bi.reconvert':
      case 'bi.compareconversion':
      case 'bi.ackconversion':
      case 'bi.decidetrial':
      case 'bi.candidatepassage':
      case 'bi.proposecandidate':
      case 'bi.renamecandidate':
      case 'bi.correctcandidate':
      case 'bi.selectcandidates':
      case 'bi.savecandidatemarkdown':
      case 'bi.conversionmarkdown':
      case 'bi.conversionasset':
      case 'bi.originalhtml':
      case 'bi.reviseconversion':
      case 'bi.reviewdomain':
      case 'bi.assigndomain':
      case 'bi.submit': {
        const key = id(params.id);
        const status = extraction.status(key);
        requirePlugin(status?.vault, 'runtime-forbidden');
        if (method === 'bi.submit') return extraction.submit(key, undefined, grant.plugin.manifest.version);
        if (method === 'bi.assigndomain') return extraction.overrideDomain(key, params.candidate, params.domain);
        if (method === 'bi.candidatepassage') return extraction.candidatePassage(key, params.segment, params.conversion);
        if (method === 'bi.proposecandidate') {
          requirePlugin(candidateRepair, 'runtime-forbidden');
          return extraction.proposeCandidateRepair(key, params, client ? AbortSignal.any([signal, client]) : signal,
            () => this.active(grant));
        }
        if (method === 'bi.renamecandidate') return extraction.repairCandidateName(key, params, run, signal);
        if (method === 'bi.conversionmarkdown') return extraction.conversionMarkdown(key);
        if (method === 'bi.compareconversion') return extraction.compareConversion(key);
        if (method === 'bi.ackconversion') return extraction.acknowledgeConversion(key);
        if (method === 'bi.decidetrial') return extraction.decideTrial(key, params.decision, params.acknowledged === true);
        if (method === 'bi.conversionasset') return extraction.conversionAsset(key, params.asset);
        if (method === 'bi.originalhtml') return extraction.originalHTML(key);
        if (method === 'bi.reviseconversion') return extraction.reviseConversion(key, params.revision, params.markdown);
        if (method === 'bi.savecandidatemarkdown') return extraction.saveCandidateMarkdown(key, params.candidate, params.version,
          params.conversion, params.markdown);
        if (method === 'bi.reviewdomain') return extraction.reviewDomain(key, params.domain);
        if (method === 'bi.selectcandidates') return extraction.selectCandidates(key, params.action, params.selection,
          params.domain, params.conversion, { worker: run, signal }, params.reason, params.note);
        if (method === 'bi.correctcandidate') return extraction.correctCandidate(key, params.candidate, params.action,
          params.field, params.value, params.quote, params.segment, params.version, params.start, params.conversion, params.reason, params.note);
        if (method === 'bi.sourcedomain') return extraction.sourceDomain(key, params.domain);
        if (method === 'bi.benchmark') return extraction.benchmark(key, { worker: run, signal });
        if (method === 'bi.ratebenchmark') return extraction.rateBenchmark(key, params.evaluation, params.choices);
        if (method === 'bi.reconvert') {
          const source = params.source === undefined ? undefined : grant.sources.get(id(params.source));
          requirePlugin(params.source === undefined || source, 'runtime-forbidden');
          // A file converted from a folder is named by its path inside the folder; the owner re-chooses the file itself.
          const ref = source && status.source.ref.split('/').pop() === source.name ? status.source.ref : source?.name;
          const result = extraction.reconvert(key, source && { ref: ref!, bytes: source.bytes },
            { worker: run, signal, bundles, choices: params.choices, conversionConsent: params.allowModel === true });
          if (source) grant.sources.delete(source.id);
          return result;
        }
        if (method === 'bi.resume') {
          // An optional selection of converted files to ingest (Knowledge-Base builder); without one, every file is ingested.
          const sources = params.sources;
          requirePlugin(sources === undefined || Array.isArray(sources) && sources.length > 0 && sources.length <= 2000, 'runtime-input');
          return extraction.resume(key, { worker: run, signal }, (sources as unknown[] | undefined)?.map(item => id(item)));
        }
        return status;
      }
      default: throw new PluginError('runtime-forbidden');
    }
  }

  private metadata(grant: Grant) {
    const registry = directory(join(this.root, 'plugins'));
    return directory(join(directory(join(registry, 'runtime')), grant.id));
  }

  /**
   * Per-viewer page state (§2.5 `viewer.*`): replaces localStorage, which an opaque-origin frame does not have. One small
   * store per Application in OEP's own runtime folder (not the Application's data folder its workers read), 64 keys of
   * at most 4 KiB. OEP has one owner, so the store is not split further.
   */
  /** Source input with a pick handle replaced by the path the host's dialog returned for this grant. */
  private pickHandle(grant: Grant, path: string) {
    requirePlugin(grant.ui && grant.ui.paths.size < 64, 'runtime-busy');
    const handle = pickPrefix + randomUUID();
    grant.ui!.paths.set(handle, path);
    return handle;
  }

  /** A picker handle given back by a page with its own code, as the path it stands for; other values unchanged. */
  private pickedFolder(grant: Grant, value: unknown) {
    if (typeof value !== 'string' || !value.startsWith(pickPrefix)) return value;
    const path = grant.ui?.paths.get(value);
    requirePlugin(path, 'runtime-input');
    return path;
  }

  private picked(grant: Grant, input: Record<string, unknown>) {
    const path = this.pickedFolder(grant, input.path);
    return path === input.path ? input : { ...input, path };
  }

  private viewer(grant: Grant, method: string, params: Record<string, unknown>) {
    const root = this.metadata(grant);
    const name = 'viewer.json';
    const values: Record<string, string> = existsSync(join(root, name)) ?
      Object.assign(Object.create(null), strictJSON(openWorkspaceFile(root, name, viewerLimit.file).data)) : Object.create(null);
    if (method === 'viewer.list') return { values: { ...values } };
    const key = text(params.key, 128);
    requirePlugin(viewerKey.test(key) && !viewerReserved.has(key), 'runtime-input');
    if (method === 'viewer.get') return { value: Object.hasOwn(values, key) ? values[key] : null };
    if (method === 'viewer.set') {
      requirePlugin(typeof params.value === 'string' && Buffer.byteLength(params.value) <= viewerLimit.bytes, 'runtime-input');
      requirePlugin(Object.hasOwn(values, key) || Object.keys(values).length < viewerLimit.keys, 'runtime-busy');
      values[key] = params.value;
    } else delete values[key];
    const bytes = Buffer.from(JSON.stringify(values));
    // Escaped characters make the file larger than the values: a write that the next read could not load is refused.
    requirePlugin(bytes.length <= viewerLimit.file, 'runtime-busy');
    safeWrite(root, name, bytes, viewerLimit.file);
    return { ok: true };
  }

  private dataRoot(grant: Grant) {
    return directory(join(directory(join(this.root, 'plugin-data')), grant.id));
  }

  private settings(grant: Grant, method: string, params: Record<string, unknown>) {
    requirePlugin(grant.plugin.views.some(view => view.id === grant.page && view.settings), 'runtime-forbidden');
    const root = this.dataRoot(grant);
    const path = 'settings.json';
    const read = method === 'settings.read';
    requirePlugin(Object.keys(params).length === (read ? 0 : 1) && (read || Object.hasOwn(params, 'settings')), 'runtime-input');
    const value = read ? (existsSync(join(root, path)) ? strictJSON(openWorkspaceFile(root, path, dataLimit).data) : {}) : params.settings;
    requirePlugin(value && typeof value === 'object' && !Array.isArray(value) && safeSettings(value, this.dashboard.redact), 'runtime-input');
    if (!read) {
      const bytes = Buffer.from(JSON.stringify(value, null, 2) + '\n');
      requirePlugin(bytes.length <= dataLimit, 'runtime-input');
      safeWrite(root, path, bytes);
    }
    return { settings: value };
  }

  private draft(grant: Grant, value: unknown) {
    return JSON.parse(openWorkspaceFile(this.metadata(grant), 'draft-' + id(value) + '.json', dataLimit).data.toString()) as Draft;
  }

  private createDraft(grant: Grant, params: Record<string, unknown>) {
    requirePlugin(this.knowledge, 'runtime-forbidden');
    const { plugin } = grant;
    const type = plugin.manifest.components.reviewTypes.find(({ id }) => id === params.reviewType);
    requirePlugin(type, 'runtime-forbidden');
    const schema = plugin.manifest.components.dataSchemas.find(({ id }) => id === type.schema)!;
    const doc = strictJSON(plugin.payload.get('payload/' + schema.entry)!) as Record<string, unknown>;
    const title = text(params.title, 100);
    requirePlugin(!/[\p{Cc}\p{Cf}\p{Cs}]/u.test(title), 'runtime-input');
    const draft: Draft = { id: randomUUID(), title, reviewType: type.id };
    const file = join(this.metadata(grant), 'draft-' + draft.id + '.json');
    writeFileSync(file, JSON.stringify(draft), { flag: 'wx' });
    try { this.knowledge.reviewStore.installReviewSchema(draft.id, schema.id, schema.version, doc.fields); }
    catch (error) { unlinkSync(file); throw error; }
    return draft;
  }

  private async propose(grant: Grant, job: Job, proposal: Proposal) {
    const { controller: { signal } } = job;
    const draft = this.draft(grant, proposal.draft);
    let source: { bytes: Buffer; sha256: string; ref: string } | undefined;
    if ('source' in proposal) {
      const selected = job.sources.get(proposal.source);
      if (selected) source = { bytes: selected.bytes, sha256: selected.sha256, ref: 'plugin-source:' + selected.id };
    } else {
      const evidence = this.dashboard.knowledge?.evidence(proposal.editionId, proposal.cardIds, grant.plugin.manifest.permissions.knowledgeBases);
      if (evidence) source = { ...evidence, sha256: sha256(evidence.bytes) };
    }
    requirePlugin(this.knowledge && source && source.bytes.length <= sourceUploadLimit, 'runtime-forbidden');
    const store = this.knowledge.reviewStore;
    const base = store.reviewBase(draft.id);
    const id = job.update.id;
    const vault = { id: draft.id, title: draft.title, kind: 'bi' } as const;
    // Write ownership before staging. A receipt without a review has no effect and cannot be published.
    const file = join(this.metadata(grant), 'review-' + id + '.json');
    writeFileSync(file, JSON.stringify({ draft: draft.id, type: draft.reviewType }), { flag: 'wx' });
    try {
      store.uploadReviewSource(source.sha256, source.bytes);
      const result = await proposeReview(store, { id, vault: draft.id, parent: base.parent, schema: base.schema.sha256,
        sha256: source.sha256, ref: source.ref }, async () => {
        this.active(grant);
        signal.throwIfAborted();
        return { content: proposal.proposal };
      }, signal, undefined, vault);
      requirePlugin('id' in result && result.id, 'proposal-evidence');
      return result.id;
    } catch (error) {
      unlinkSync(file);
      throw error;
    }
  }

  /**
   * helpers.run (design KNOWLEDGE_PIPELINE_APP §6.2): `inputs` name files of this Application's own repositories
   * (`repo: { id, paths }`) and its output handles (`outputs`), never page bytes. They are staged in the helper's
   * `oep-inputs/` as `repo/<path>` and `outputs/<handle>/<path>`, a leading dot of a name becoming `dot-` (`.index` is
   * `dot-index`), and listed for the helper in its prompt. The helper's Markdown files come back as a new output handle; helper failures are typed
   * codes (requirement R2): `helper-missing`, `helper-signed-out` or `helper-failed`, with `params { helper, failure, reason? }`.
   */
  private async helperRun(grant: Grant, params: Record<string, unknown>, client?: AbortSignal) {
    const helpers = this.dashboard.helpers;
    requirePlugin(helpers, 'runtime-forbidden');
    requirePlugin(Object.keys(params).every(key => ['helper', 'prompt', 'inputs'].includes(key)), 'runtime-input');
    const helper = text(params.helper, 128);
    const prompt = text(params.prompt, 64 * 1024);
    const inputs = (params.inputs ?? {}) as Record<string, unknown>;
    requirePlugin(inputs && typeof inputs === 'object' && !Array.isArray(inputs) &&
      Object.keys(inputs).every(key => key === 'repo' || key === 'outputs'), 'runtime-input');
    const files: { name: string; bytes: Buffer }[] = [];
    if (inputs.repo !== undefined) {
      const repo = inputs.repo as Record<string, unknown>;
      requirePlugin(repo && typeof repo === 'object' && Object.keys(repo).every(key => key === 'id' || key === 'paths') &&
        Array.isArray(repo.paths) && repo.paths.length > 0 && repo.paths.length <= 256, 'runtime-input');
      const repositories = this.repositories(grant);
      const root = repositories.directory(grant.id, repositoryId(repo.id));
      const read: { path: string; bytes: Buffer }[] = [];
      for (const path of new Set(repo.paths.map(path => repositoryPath(path, true).join('/')))) readTree(root, path, read, 'repo/');
      files.push(...read.map(({ path, bytes }) => ({ name: helperInputName(path), bytes })));
    }
    if (inputs.outputs !== undefined) {
      // An output is a handle (all its files) or { handle, paths } (only the named files or folders), so a long text
      // split into parts goes to one helper run per part (design §2.4).
      requirePlugin(Array.isArray(inputs.outputs) && inputs.outputs.length <= 256 && this.dashboard.outputs, 'runtime-input');
      const named = new Map<string, Set<string> | undefined>();
      for (const item of inputs.outputs as unknown[]) {
        if (typeof item === 'string') { named.set(item, undefined); continue; }
        requirePlugin(item && typeof item === 'object' && !Array.isArray(item) &&
          Object.keys(item).every(key => key === 'handle' || key === 'paths') && typeof (item as { handle?: unknown }).handle === 'string', 'runtime-input');
        const { handle, paths } = item as { handle: string; paths?: unknown };
        requirePlugin(Array.isArray(paths) && paths.length > 0 && paths.length <= 256, 'runtime-input');
        if (named.has(handle) && named.get(handle) === undefined) continue;
        const set = named.get(handle) ?? new Set<string>();
        for (const path of paths) set.add(repositoryPath(path, true).join('/'));
        named.set(handle, set);
      }
      for (const [handle, paths] of named) {
        const folder = this.dashboard.outputs.path(grant.id, handle);
        const read: { path: string; bytes: Buffer }[] = [];
        for (const entry of paths ?? readdirSync(folder).sort()) readTree(folder, entry, read);
        files.push(...read.map(({ path, bytes }) => ({ name: helperInputName(`outputs/${handle}/${path}`), bytes })));
      }
    }
    requirePlugin(files.length > 0, 'runtime-input');
    requirePlugin(this.dashboard.outputs, 'runtime-forbidden');
    const signal = AbortSignal.any([grant.stop.signal, ...client ? [client] : []]);
    const result = await helpers.appHelperRun(helper, { prompt, inputs: files }, signal);
    this.active(grant);
    if ('failure' in result) {
      const reason = 'reason' in result ? result.reason : undefined;
      const code = reason === 'missing' ? 'helper-missing' : reason === 'signed-out' ? 'helper-signed-out' : 'helper-failed';
      throw new PluginError(code, { helper, failure: result.failure, ...reason !== undefined && { reason } });
    }
    // The helper's files become an output handle like a job's `out/files/`, so later jobs stage them with `outputs`.
    const folder = join(this.root, 'plugins', 'runtime', 'helper-output-' + randomUUID());
    try {
      let written;
      // A file name the helper chose that no folder can hold is the helper's output failing, not the page's input.
      try { written = writeTree(folder, result.files); } catch (error) {
        if (error instanceof PluginError && (error.code === 'runtime-input' || error.code === 'runtime-forbidden')) {
          throw new PluginError('helper-failed', { helper, failure: 'output-invalid' });
        }
        throw error;
      }
      const output = await this.dashboard.outputs.register(grant.id, folder, signal);
      return { output, files: written.map(({ path, bytes }) => ({ path, bytes: bytes.length })) };
    } finally { rmSync(folder, { recursive: true, force: true }); }
  }

  /** The file behind a repo-preview link of this owner and Application (§6.2), checked again when it is served. */
  previewFile(plugin: string, owner: string, token: string) {
    const preview = this.previews.get(token);
    requirePlugin(preview && preview.plugin === plugin && preview.owner === owner && preview.expires > Date.now() &&
      this.registry.list().some(({ id, status }) => id === plugin && status === 'enabled') && this.dashboard.repositories, 'runtime-forbidden');
    return this.dashboard.repositories.file(plugin, preview.repo, preview.path);
  }

  panel(grant: Grant, component: string) {
    requirePlugin(grant.plugin.manifest.components.panels.some(({ id }) => id === component), 'page-not-found');
    return grant.plugin.views.find(({ id }) => id === component)!;
  }

  async call(grant: Grant, method: string, params: Record<string, unknown>, job?: Job, client?: AbortSignal): Promise<unknown> {
    this.active(grant);
    job?.signal.throwIfAborted();
    // A tool job only retrieves (§5): no writes, no Git, no models, no network, no events.
    requirePlugin(!job?.tool || method === 'repo.read' || method === 'progress.emit', 'runtime-forbidden');
    const { permissions, components } = grant.plugin.manifest;
    if (job?.redact && method !== 'network.request') {
      const json = JSON.stringify(params);
      requirePlugin(job.redact(json) === json && JSON.stringify(redactJson(params, job.redact)) === json, 'runtime-forbidden');
    }
    const allow = (operation: typeof permissions.operations[number]) =>
      requirePlugin(permissions.operations.includes(operation), 'runtime-forbidden');
    const sources = job?.sources ?? grant.sources;
    const selected = () => {
      requirePlugin(permissions.sourceBroker === 'approved-sources', 'runtime-forbidden');
      const source = sources.get(id(params.id));
      requirePlugin(source, 'runtime-forbidden');
      return source;
    };
    switch (method) {
      case 'knowledge.editions.list':
        allow('knowledge.read');
        requirePlugin(this.dashboard.knowledge, 'runtime-forbidden');
        return this.dashboard.knowledge.list(params, permissions.knowledgeBases);
      case 'knowledge.cards.list':
        allow('knowledge.read');
        requirePlugin(this.dashboard.knowledge, 'runtime-forbidden');
        return this.dashboard.knowledge.cards(params, permissions.knowledgeBases);
      case 'network.request':
        requirePlugin(job && permissions.outboundHosts, 'runtime-forbidden');
        return pluginRequest(permissions.outboundHosts, params, job.signal, this.dashboard.request);
      case 'sources.list':
        requirePlugin(permissions.sourceBroker === 'approved-sources', 'runtime-forbidden');
        return [...sources.values()].map(describeSource);
      case 'sources.read': {
        const source = selected();
        return { ...describeSource(source), base64: source.bytes.toString('base64') };
      }
      case 'data.read': {
        allow('data.read');
        const root = this.dataRoot(grant);
        return { base64: openWorkspaceFile(root, text(params.path, 200), dataLimit).data.toString('base64') };
      }
      case 'data.write': {
        allow('data.write');
        requirePlugin(!job || ++job.writes <= 32, 'runtime-busy');
        const encoded = params.base64;
        requirePlugin(typeof encoded === 'string' && encoded.length <= Math.ceil(dataLimit / 3) * 4, 'runtime-input');
        const bytes = Buffer.from(encoded, 'base64');
        requirePlugin(bytes.length <= dataLimit && bytes.toString('base64') === encoded, 'runtime-input');
        const root = this.dataRoot(grant);
        safeWrite(root, text(params.path, 200), bytes);
        return { bytes: bytes.length, sha256: sha256(bytes) };
      }
      case 'reviews.status': {
        allow('review.submit');
        const key = id(params.id);
        const root = this.metadata(grant);
        const name = 'review-' + key + '.json';
        requirePlugin(existsSync(join(root, name)), 'runtime-forbidden');
        const meta = JSON.parse(openWorkspaceFile(root, name, dataLimit).data.toString());
        const status = this.knowledge?.reviewStore.reviewStatus(key);
        requirePlugin(status?.vault === meta.draft, 'runtime-forbidden');
        return { ...status, reviewType: meta.type };
      }
      case 'drafts.create':
        allow('review.submit');
        requirePlugin(!job || ++job.drafts <= 2, 'runtime-busy');
        return this.createDraft(grant, params);
    }
    if (job) {
      switch (method) {
        case 'event.post':
          requirePlugin(this.mailbox && !job.dashboardRead, 'runtime-forbidden');
          return this.mailbox.post(grant.plugin.manifest, params);
        case 'progress.emit':
          allow('progress.emit');
          requirePlugin(typeof params.percent === 'number' && Number.isInteger(params.percent) &&
            params.percent >= job.update.percent && params.percent <= 99, 'runtime-input');
          this.emit(job, { percent: params.percent });
          return null;
        case 'models.complete': {
          requirePlugin(permissions.modelBroker === 'approved-gateway' && this.knowledge && ++job.models <= 8, 'runtime-forbidden');
          const prompt = text(params.prompt, 4_000);
          const input = params.input ?? null;
          requirePlugin(Buffer.byteLength(JSON.stringify(input)) <= 24_000, 'runtime-input');
          const response = await this.knowledge.propose(prompt, input, job.signal, undefined, job.beforeRequest);
          requirePlugin('content' in response && Buffer.byteLength(response.content) <= 24_000, 'model-unavailable');
          return { content: response.content };
        }
        case 'models.generate': {
          // The model's own limits (owner Q1): no call count, no prompt or size caps beyond the worker frame, no
          // max_tokens and no own timeout; the job's timeout and cancel end it. The frozen apps keep models.complete.
          requirePlugin(permissions.modelBroker === 'approved-gateway' && this.dashboard.generate, 'runtime-forbidden');
          requirePlugin(Object.keys(params).every(key => key === 'system' || key === 'user') &&
            typeof params.system === 'string' && typeof params.user === 'string' && params.user.trim(), 'runtime-input');
          try { return await this.dashboard.generate(params.system, params.user, job.signal, job.beforeRequest); }
          catch (error) {
            job.signal.throwIfAborted();
            throw error instanceof GenerateError ? new PluginError(error.code) : new PluginError('model-unavailable');
          }
        }
        case 'repo.read': {
          requirePlugin(job.repo, 'runtime-forbidden');
          return this.repositories(grant).read(grant.id, job.repo, params);
        }
        case 'repo.apply': {
          requirePlugin(job.repo && job.workspace && !job.dashboardRead, 'runtime-forbidden');
          const result = await this.repositories(grant).apply(grant.id, job.repo, job.workspace.output, params, this.identity(grant), job.signal);
          // The run's waiting outputs are part of the commit now (§3.3).
          if ('committed' in result && result.committed && job.stagedOutputs?.length) this.dashboard.outputs?.release(grant.id, job.stagedOutputs);
          return result;
        }
        case 'reviews.propose':
          allow('review.submit');
          requirePlugin(!job.proposal, 'runtime-forbidden');
          const proposal = JSON.stringify(params.proposal ?? null);
          requirePlugin(Buffer.byteLength(proposal) <= 24_000, 'runtime-input');
          const draft = this.draft(grant, params.draft).id;
          if (params.editionId !== undefined || params.cardIds !== undefined) {
            allow('knowledge.read');
            requirePlugin(params.source === undefined && typeof params.editionId === 'string' &&
              Array.isArray(params.cardIds) && params.cardIds.every(card => typeof card === 'string'), 'runtime-input');
            requirePlugin(this.dashboard.knowledge, 'runtime-forbidden');
            this.dashboard.knowledge.evidence(params.editionId, params.cardIds, permissions.knowledgeBases);
            job.proposal = { draft, editionId: params.editionId, cardIds: params.cardIds, proposal };
          } else {
            const source = id(params.source);
            requirePlugin(sources.has(source), 'runtime-forbidden');
            job.proposal = { draft, source, proposal };
          }
          return { queued: true };
        default: throw new PluginError('runtime-forbidden');
      }
    }
    switch (method) {
      case 'viewer.get':
      case 'viewer.set':
      case 'viewer.delete':
      case 'viewer.list': return this.viewer(grant, method, params);
      case 'settings.read':
      case 'settings.write': return this.settings(grant, method, params);
      case 'components.list':
        return { panels: components.panels.map(({ id }) => id), reviewTypes: components.reviewTypes,
          collections: components.collections, workers: components.pythonWorkers.map(({ id }) => id) };
      case 'jobs.start': return this.start(grant, params);
      case 'helpers.list':
        requirePlugin(this.dashboard.helpers, 'runtime-forbidden');
        requirePlugin(Object.keys(params).every(key => key === 'recheck') &&
          (params.recheck === undefined || typeof params.recheck === 'boolean'), 'runtime-input');
        return { helpers: this.dashboard.helpers.appHelpers(params.recheck === true) };
      case 'helpers.run': return this.helperRun(grant, params, client);
      case 'files.pick': {
        // The host's file dialog without the builder gate (§6.2): files multi-select, one folder per pick.
        requirePlugin(permissions.sourceBroker === 'approved-sources' && this.dashboard.picker, 'runtime-forbidden');
        requirePlugin(params.kind === 'file' || params.kind === 'folder', 'runtime-input');
        const kind = params.kind;
        const paths = await this.dashboard.picker(kind, params.locale === 'en' ? 'en' : 'zh-TW', grant.stop.signal);
        this.active(grant);
        if (!paths.length) return { cancelled: true };
        const handle = randomUUID();
        grant.filePicks ??= new Map();
        grant.filePicks.set(handle, { kind, paths: kind === 'folder' ? paths.slice(0, 1) : paths });
        const names = (kind === 'folder' ? paths.slice(0, 1) : paths).map(path => path.split(/[\\/]/).filter(Boolean).pop() ?? path);
        return { handle, kind, count: names.length, names: names.slice(0, 200) };
      }
      case 'repo.list': return this.repositories(grant).list(grant.id);
      case 'repo.create': return this.repositories(grant).create(grant.id, params);
      case 'repo.update': return this.repositories(grant).update(grant.id, params);
      case 'repo.delete': return this.repositories(grant).delete(grant.id, params);
      case 'repo.revert': return this.repositories(grant).revert(grant.id, params, this.identity(grant));
      case 'repo.service':
      case 'repo.serviceList':
      case 'repo.clone':
      case 'repo.remote': {
        // The knowledge service for the Application's own repositories (§3.5); the same scope as the other repo calls.
        this.repositories(grant);
        const service = this.dashboard.service;
        requirePlugin(service, 'runtime-forbidden');
        const signal = AbortSignal.any([grant.stop.signal, ...client ? [client] : []]);
        const result = method === 'repo.service' ? await service.service(params, signal) :
          method === 'repo.serviceList' ? await service.list(grant.id, signal) :
            method === 'repo.clone' ? await service.clone(grant.id, params, signal) : await service.remote(grant.id, params, signal);
        this.active(grant);
        return result;
      }
      case 'repo.discard': return this.repositories(grant).discard(grant.id, params);
      case 'repo.preview': {
        // nav.open { target: 'repo-file' }: a short-lived link to the read-only preview endpoint (§6.2).
        const repositories = this.repositories(grant);
        const id = repositoryId(params.id);
        const path = repositoryPath(params.path).join('/');
        repositories.file(grant.id, id, path);
        const now = Date.now();
        for (const [key, preview] of this.previews) if (preview.expires <= now) this.previews.delete(key);
        const token = randomUUID();
        this.previews.set(token, { plugin: grant.id, owner: grant.owner, repo: id, path, expires: now + previewLifetime });
        return { url: applicationsPrefix + grant.id + '/repo-preview/' + token, name: path.split('/').at(-1) };
      }
      case 'repo.reveal': {
        // nav.open { target: 'repo-folder' }: the repository folder in Explorer, for looking and copying (§1, §3.3).
        const repositories = this.repositories(grant);
        requirePlugin(this.dashboard.openFolder, 'runtime-forbidden');
        await this.dashboard.openFolder(repositories.directory(grant.id, repositoryId(params.id)));
        return { opened: true };
      }
      case 'intake.list':
        requirePlugin(this.intake, 'runtime-forbidden');
        return this.intake.list(grant.id, grant.page);
      case 'intake.resume':
        requirePlugin(this.intake, 'runtime-forbidden');
        return this.intake.resume(grant.id, grant.page, id(params.id), params.choice, params.settings, grant.stop.signal);
      case 'intake.submit': {
        requirePlugin(this.intake && (params.source === undefined) !== (params.text === undefined), 'runtime-input');
        const request = id(params.id);
        const source = params.source === undefined ? undefined : selected();
        const input = source ? { confidential: source.confidential,
          file: { name: source.name, size: source.bytes.length, mime: source.mime, read: async () => source.bytes } } :
          { text: text(params.text, 8_192).trim() };
        try {
          const result = await this.intake.submit({ type: 'web', plugin: grant.id, page: grant.page }, request, input, grant.stop.signal);
          requirePlugin(result, 'runtime-input');
          return result;
        } finally { if (source) grant.sources.delete(source.id); }
      }
      case 'jobs.status': return this.job(grant, params.id).update;
      case 'jobs.cancel': {
        const job = this.job(grant, params.id);
        if (!terminal(job.update.state)) job.controller.abort('cancelled');
        return job.update;
      }
      case 'sources.reference': {
        requirePlugin(permissions.sourceBroker === 'approved-sources' && typeof params.sha256 === 'string' &&
          digestPattern.test(params.sha256), 'runtime-forbidden');
        const { name, bytes, confidential } = this.reference(id(params.session), id(params.source), params.sha256);
        return this.addSource(grant, name, bytes, confidential);
      }
      case 'sources.url': {
        requirePlugin(permissions.sourceBroker === 'approved-sources', 'runtime-forbidden');
        const url = new URL(text(params.url, 2_048));
        const bytes = await readApprovedLink(url.href, new Set([url.origin]), AbortSignal.timeout(8_000));
        return this.addSource(grant, url.hostname, bytes);
      }
      case 'publish.request': {
        allow('publish.request');
        const status = await this.call(grant, 'reviews.status', params);
        return { status, route: '#review' };
      }
      default:
        if (method.startsWith('bi.')) return this.build(grant, method, params, client);
        throw new PluginError('runtime-forbidden');
    }
  }
}
