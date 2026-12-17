import { randomUUID } from 'node:crypto';
import { canonical, sha256 } from '../../../../packages/knowledge/src/snapshot.ts';
import { DelegationError, externalCopyUnsafe, type DelegationFile, type DelegationParent, type DelegationResult } from './delegation-ledger.ts';
import type { Dispatcher } from './dispatcher.ts';
import { helperReady, unavailableHelper, type HelperAuthAction, type HelperStatus } from './external-cli.ts';
import { ExternalExecutionUnknown, type ExternalExecutor } from './external-executor.ts';
import type { HelperInstaller, HelperInstallResult, InstallableHelper, InstallStage } from './external-install.ts';
import type { LoginRelay } from './external-login.ts';
import { externalProvider, helpers, isProvider, type Provider, type Snapshot, type SnapshotFile } from './external-ledger.ts';
import { blockedExternalText, externalExtension, maxExternalInput, type ExternalSources } from './external-sources.ts';
import { verifiedExternalChanges, verifiedExternalOutput } from './external-copy.ts';
import type { ExternalDelegationInput } from '../opencode/delegation-tools.ts';
import type { DelegationInput } from '../opencode/delegation-tools.ts';
import type { WebSession, WebStore } from './web-store.ts';
import type { WorkOutcome } from './work-items.ts';
import { delegationSummaryText, usablePathRoots } from './local-path-redaction.ts';

export type ExternalWorkerOptions = {
  executor?: ExternalExecutor;
  synthetic?: (snapshot: Snapshot) => void;
  intakeFixture?: (provider: Provider) => HelperStatus | undefined;
  installHelper?: HelperInstaller;
  // Check every helper in the background when the adapter starts, as after an upgrade or a settings restart, so Settings
  // never shows a helper as unchecked.
  checkOnStart?: boolean;
  /** Tests only: a shorter cap for Applications' helper runs. */
  appHelperTimeoutMs?: number;
};

/** Why an Application's helper is not ready (helpers.list, requirement R1). */
export type AppHelperReason = 'disabled' | 'missing' | 'signed-out' | 'checking' | 'probe-failed' | 'probe-timeout' | 'unavailable';
/** A typed helpers.run failure (requirement R2): never a generic error. */
export type AppHelperFailure = { failure: 'unavailable'; reason: AppHelperReason } |
  { failure: 'secret' | 'input-limit' | 'stop-unverified' | 'timeout' | 'output-missing' | 'output-invalid' | 'cancelled' | 'failed' };
/** The existing ten-minute cap of the staged helper runs. */
export const appHelperTimeoutMs = 600_000;

/** Each helper extraction run gets two minutes plus twenty seconds per chunk, at most ten minutes. */
export const biExtractionTimeout = (chunks: number) => Math.min(600_000, 120_000 + 20_000 * chunks);

export class ExternalDelegations {
  private readonly store: WebStore;
  private readonly dispatcher: Dispatcher;
  private readonly sources: ExternalSources;
  private readonly notify: (id: string) => void;
  private readonly options: ExternalWorkerOptions;
  private readonly active = new Map<string, { stop: AbortController; checkPolicy: () => void }>();
  private checks: Promise<unknown> = Promise.resolve();
  // Checks queued or running per helper, so Settings can show 「正在檢查」 instead of an unchecked helper.
  private readonly pendingChecks = new Map<Provider, number>();
  private installing = false;
  private readonly closing = new AbortController();

  constructor(store: WebStore, dispatcher: Dispatcher, sources: ExternalSources,
    notify: (id: string) => void, options: ExternalWorkerOptions = {},
    exportChanges?: (id: string, directory: string, digest: string) => DelegationFile[], redact = (text: string) => text) {
    this.store = store;
    this.dispatcher = dispatcher;
    this.sources = sources;
    this.notify = notify;
    this.options = options;
    const ledger = store.delegations;
    const landed = new Map<string, Omit<DelegationResult, 'delegationId'>>();
    // What the helper itself reported for a failed delegation, kept until the outcome is recorded.
    const details = new Map<string, { detail?: string; output?: DelegationResult['helperOutput'] }>();
    dispatcher.register('external-delegation', {
      available: () => Boolean(options.executor || options.synthetic),
      recoverBeforeStart: true,
      execute: async (item, start, shutdown): Promise<{ state: WorkOutcome; reason?: string }> => {
        const id = item.sourceKey;
        const row = ledger.get(id)!;
        // No run deadline: the helper decides when to give up, and the owner can cancel the delegation.
        const stopped = new AbortController();
        const signal = AbortSignal.any([stopped.signal, shutdown]);
        const check = () => signal.throwIfAborted();
        let watch: NodeJS.Timeout | undefined;
        try {
          ledger.claim(item);
          this.changed(id);
          const approval = store.external.confirmation(id);
          const snapshot = approval?.decision && store.external.snapshot(approval.snapshotId);
          if (!snapshot || approval.expiresAt <= Date.now()) throw new DelegationError('external-confirmation-expired');
          const validate = () => {
            if ((externalProvider(row.targetAgentId) ?? store.agentModelSource(row.targetAgentId)) !== snapshot.provider ||
                row.parentRunId !== snapshot.parentRunId ||
                row.parentSessionId !== snapshot.sessionId) throw new DelegationError('external-provenance-missing');
            ledger.checkTarget(row.targetAgentId, true);
            this.validate(snapshot, row.targetAgentId);
          };
          check();
          validate();
          if (Math.min(row.reservedTools, row.reservedRequests) < 1 || !item.runId) {
            throw new DelegationError('external-budget-unavailable');
          }
          const checkPolicy = () => {
            try { validate(); }
            catch (error) { stopped.abort(error instanceof DelegationError ? error.code : 'external-changed'); }
          };
          this.active.set(id, { stop: stopped, checkPolicy });
          if (!options.executor) {
            ledger.event(id, 'running', 'external-gate-passed');
            start();
            options.synthetic?.(snapshot);
            return { state: 'succeeded' };
          }
          const result = await options.executor.execute(snapshot, item.runId, { agent: row.targetAgentId },
            signal, check, (version) => {
              ledger.atomic(() => {
                validate();
                check();
                start();
                ledger.chargeExternal(id);
                ledger.event(id, 'running', 'external-gate-passed', {
                  version, settingsRevision: snapshot.settingsRevision, sourceCount: 1 + snapshot.manifest.inputs.length,
                });
              });
              watch = setInterval(checkPolicy, 1000);
            }, (reason, members) => {
              ledger.event(id, 'running', reason, members === undefined ? undefined : { members, orphans: 0 });
            }, validate);
          const files = exportChanges?.(id, result.copyDirectory, result.changes.manifestSha256);
          // The reply goes to the conversation that asked: only its project's folders (and the SDK) stay usable.
          const reply = delegationSummaryText(result.reply, redact, usablePathRoots(row.parentStore === 'web' ? row.parentSessionId : undefined));
          landed.set(id, { status: 'succeeded', summary: reply.slice(0, 2000).toWellFormed() || result.summary, reply,
            changes: result.changes, files });
          return { state: 'succeeded' };
        } catch (error) {
          if (error instanceof ExternalExecutionUnknown) return { state: 'indeterminate', reason: 'external-stop-unverified' };
          const reason = shutdown.aborted ? 'service-stopping' : stopped.signal.aborted ? String(stopped.signal.reason) :
            error instanceof DelegationError ? error.code : 'external-cli-failed';
          if (error instanceof DelegationError && (error.detail || error.diagnostics) && !signal.aborted) {
            const { exit = null, ...tails } = error.diagnostics ?? {};
            details.set(id, { ...(error.detail && { detail: redact(error.detail) }), ...(error.diagnostics && { output: { exit,
              ...Object.fromEntries(Object.entries(tails).map(([key, value]) => [key, redact(String(value))])) } }) });
          }
          ledger.event(id, 'running', reason);
          return { state: signal.aborted ? 'cancelled' : 'failed', reason };
        } finally {
          this.active.delete(id);
          clearInterval(watch);
        }
      },
      finish: (item, outcome) => {
        const result = landed.get(item.sourceKey);
        landed.delete(item.sourceKey);
        const detail = details.get(item.sourceKey);
        details.delete(item.sourceKey);
        const done = ledger.finish(item, outcome.state, outcome.reason, result, outcome.state === 'failed' ? detail : undefined);
        if (done) this.changed(item.sourceKey);
        return done;
      },
      expireInTransaction: (item) => ledger.expire(item),
      expired: (item) => this.changed(item.sourceKey),
      recover: async (item) => {
        const row = ledger.get(item.sourceKey);
        if (row?.status === 'queued' || ledger.inspect(item.sourceKey)?.events.some(({ reasonCode }) => reasonCode === 'external-copy-discarded')) {
          return { state: 'failed', reason: 'external-interrupted' };
        }
        return { state: 'indeterminate', reason: 'external-stop-unverified' };
      },
      canResolve: async () => false,
      resolve: (item, outcome) => ledger.resolve(item, outcome),
    });
  }

  status(provider: Provider) {
    return this.options.intakeFixture?.(provider) ?? this.options.executor?.status(provider) ?? unavailableHelper;
  }

  models(provider: Provider) { return this.options.executor?.models(provider) ?? []; }

  requiresReady(provider: Provider) {
    if (this.options.synthetic) return;
    this.requiresInstalled(provider);
    if (!helperReady(this.status(provider))) throw new DelegationError('external-cli-login-unavailable');
  }

  async executeTurn(snapshot: Snapshot, signal: AbortSignal, start: Parameters<ExternalExecutor['executeTurn']>[2], validate: () => Promise<unknown>,
    options: Parameters<ExternalExecutor['executeTurn']>[4]) {
    this.requiresReady(snapshot.provider);
    if (!this.options.executor) throw new DelegationError('external-model-execution-unavailable');
    return this.options.executor.executeTurn(snapshot, signal, start, validate, options);
  }

  /**
   * One restricted helper run for a BI stage: a staged, read-only copy of the inputs, the helper's sandbox on, no search
   * and no MCP server, and one JSON result file read from the verified changes. Conversion and extraction share it.
   */
  private async biHelperRun(assistant: string, request: { operation: 'bi-conversion' | 'bi-extraction'; task: string;
    inputs: { name: string; bytes: Buffer; kind: SnapshotFile['kind'] }[]; output: string; outputLimit: number; timeoutMs: number },
    signal: AbortSignal) {
    let output: unknown;
    await this.stagedRun(assistant, request, signal, (provider) => provider !== 'gemini_cli' && provider !== 'antigravity_cli' &&
      provider !== 'copilot_cli', (directory, digest) => {
      const index = verifiedExternalChanges(directory, digest).findIndex(({ path }) => path === request.output);
      const file = index >= 0 ? verifiedExternalOutput(directory, digest, index) : undefined;
      if (!file || file.data.length > request.outputLimit) throw new DelegationError(externalCopyUnsafe);
      try { output = JSON.parse(file.data.toString('utf8')); }
      catch (error) {
        // Extraction retries a malformed result once; conversion keeps failing as it did.
        if (request.operation === 'bi-conversion') throw error;
        output = undefined;
      }
    }, 'bi-convert:');
    return output;
  }

  /**
   * The staged run shared by the BI stages and Applications' helpers.run: a read-only copy of the inputs, the helper's
   * sandbox on, no search and no MCP server, the input limit and secret check, and the verified changes handed to
   * `consume`. Serialized per helper by the assistant's writer lock.
   */
  private async stagedRun(assistant: string, request: { operation: string; task: string;
    inputs: { name: string; bytes: Buffer; kind: SnapshotFile['kind'] }[]; timeoutMs?: number },
    signal: AbortSignal, allowed: (provider: Provider) => boolean, consume: (directory: string, digest: string) => void, lock: string) {
    const agent = this.store.agents().find(({ id }) => id === assistant);
    const provider = agent?.modelSource;
    if (!agent || !isProvider(provider) || !allowed(provider) || agent.state !== 'active') {
      throw new DelegationError('external-disabled');
    }
    const settings = this.store.external.settings(provider);
    const validate = () => {
      signal.throwIfAborted();
      const current = this.store.agents().find(({ id }) => id === assistant);
      if (!current || current.state !== 'active' || current.revision !== agent.revision) throw new DelegationError('external-settings-changed');
      if (!this.store.external.settings(provider).enabled) throw new DelegationError('external-disabled');
      if (this.store.external.settings(provider).revision !== settings.revision) throw new DelegationError('external-settings-changed');
      this.requiresReady(provider);
    };
    validate();
    if (!this.options.executor) throw new DelegationError('external-helper-unavailable');
    const id = randomUUID();
    const task = Buffer.from(request.task);
    const content = Buffer.concat([task, ...request.inputs.map(({ bytes }) => bytes)]);
    if (content.length > maxExternalInput) throw new DelegationError('external-input-limit');
    // Every staged text file is checked for secret-like text; the original source of a conversion is binary and stays as it is.
    if ([task, ...request.inputs.filter(({ kind }) => kind !== 'attachment').map(({ bytes }) => bytes)]
      .some(bytes => blockedExternalText.test(bytes.toString()))) throw new DelegationError('external-secret');
    const describe = (name: string, bytes: Buffer, kind: SnapshotFile['kind']): SnapshotFile =>
      ({ sourceId: randomUUID(), kind, name, bytes: bytes.length, sha256: sha256(bytes), provenance: { operation: request.operation }, parents: [] });
    const manifest = { task: describe('message.txt', task, 'owner_text'),
      inputs: request.inputs.map(({ name, bytes, kind }) => describe(name, bytes, kind)) };
    const snapshot: Snapshot = { id, sessionId: id, parentRunId: id, provider, settingsRevision: settings.revision,
      digest: sha256(canonical({ manifest, provider, settingsRevision: settings.revision })), manifest, content };
    const launch = () => this.options.executor!.execute(snapshot, id, { timeoutMs: request.timeoutMs, purpose: 'bi-conversion' }, signal,
      validate, validate, () => {}, validate, true, consume);
    const folders = this.store.assistantProjects!;
    try {
      if (folders.get(assistant)) await folders.withWriter(assistant, id, signal, launch);
      else await folders.writers.run(lock + assistant, id, signal, launch);
    } catch (error) {
      if (error instanceof ExternalExecutionUnknown) throw new DelegationError('external-stop-unverified');
      signal.throwIfAborted();
      if (error instanceof DelegationError) throw error;
      throw new DelegationError('external-cli-failed');
    }
  }

  /**
   * Readiness of a helper for Applications' helpers.list (design KNOWLEDGE_PIPELINE_APP §6.2, requirement R1): `checking`
   * only while a check is queued or running; a check that timed out or failed is `probe-timeout` or `probe-failed`,
   * never `checking` or `signed-out`. A helper that was never checked is checked now.
   */
  helperReadiness(provider: Provider, enabled: boolean): { ready: true } | { ready: false; reason: AppHelperReason } {
    if (!enabled || !this.store.external.settings(provider).enabled) return { ready: false, reason: 'disabled' };
    if (!this.options.executor && !this.options.intakeFixture) return { ready: false, reason: 'unavailable' };
    this.checkUnknown(provider);
    if (this.checking(provider)) return { ready: false, reason: 'checking' };
    const status = this.status(provider);
    if (helperReady(status)) return { ready: true };
    if (status.issue === 'timeout') return { ready: false, reason: 'probe-timeout' };
    if (status.issue === 'failed') return { ready: false, reason: 'probe-failed' };
    if (status.installation === 'missing') return { ready: false, reason: 'missing' };
    if (status.installation !== 'detected') return { ready: false, reason: 'unavailable' };
    if (status.login === 'signedOut' || status.login === 'reauthRequired') return { ready: false, reason: 'signed-out' };
    if (status.login === 'probeFailed') return { ready: false, reason: 'probe-failed' };
    return { ready: false, reason: 'unavailable' };
  }

  /** Applications' helpers: Claude Code and Codex assistants, each with its readiness (R1). `recheck` probes again. */
  appHelpers(recheck = false) {
    const agents = this.store.agents().filter(({ modelSource }) => modelSource === 'claude_code' || modelSource === 'codex_cli');
    if (recheck) {
      for (const provider of new Set(agents.map(({ modelSource }) => modelSource as Provider))) {
        void this.check(provider, this.closing.signal, true).catch(() => {});
      }
    }
    return agents.map(({ id, name, modelSource, state }) => ({ id, label: name, provider: modelSource as Provider,
      ...this.helperReadiness(modelSource as Provider, state === 'active') }));
  }

  /**
   * One helper run for an Application page (helpers.run): the staged run with the app's prompt and input files. The
   * helper writes Markdown files into `output/` of its working copy; those files come back, nothing else. The run has
   * the existing ten-minute cap of the staged helper runs. Failures are typed (requirement R2), never generic.
   */
  async appHelperRun(assistant: string, request: { prompt: string; inputs: { name: string; bytes: Buffer }[] }, signal: AbortSignal):
    Promise<{ files: { path: string; bytes: Buffer }[] } | AppHelperFailure> {
    const agent = this.store.agents().find(({ id }) => id === assistant);
    const provider = agent?.modelSource;
    if (!agent || (provider !== 'claude_code' && provider !== 'codex_cli')) return { failure: 'unavailable', reason: 'missing' };
    const readiness = this.helperReadiness(provider, agent.state === 'active');
    if (!readiness.ready) return { failure: 'unavailable', reason: readiness.reason };
    const timeoutMs = this.options.appHelperTimeoutMs ?? appHelperTimeoutMs;
    const timer = AbortSignal.timeout(timeoutMs);
    const run = AbortSignal.any([signal, timer]);
    const files: { path: string; bytes: Buffer }[] = [];
    try {
      // The cap is this run's own signal, so its end is told apart from a helper that failed.
      await this.stagedRun(assistant, { operation: 'app-helper',
        task: request.prompt + '\n\nThe input files are in oep-inputs/ and are read-only. Write each result as one Markdown (.md) ' +
          'file in the folder output/ of the working copy. Nothing else you write is kept.',
        inputs: request.inputs.map(({ name, bytes }) => ({ name, bytes, kind: 'derived' as const })) }, run,
      candidate => candidate === 'claude_code' || candidate === 'codex_cli', (directory, digest) => {
        verifiedExternalChanges(directory, digest).forEach(({ path }, index) => {
          if (!/^output\/(?:[^/]+\/)*[^/]+\.md$/i.test(path)) return;
          const file = verifiedExternalOutput(directory, digest, index);
          if (file) files.push({ path: path.slice('output/'.length), bytes: file.data });
        });
      }, 'app-helper:');
    } catch (error) {
      if (signal.aborted) return { failure: 'cancelled' };
      if (timer.aborted) return { failure: 'timeout' };
      const code = error instanceof DelegationError ? error.code : 'external-cli-failed';
      if (code === 'external-secret') return { failure: 'secret' };
      if (code === 'external-input-limit') return { failure: 'input-limit' };
      if (code === 'external-stop-unverified') return { failure: 'stop-unverified' };
      if (code === externalCopyUnsafe) return { failure: 'output-invalid' };
      if (['external-disabled', 'external-settings-changed', 'external-cli-login-unavailable', 'external-cli-unsupported',
        'external-helper-unavailable', 'external-auth-busy'].includes(code)) {
        const now = this.helperReadiness(provider, this.store.agents().find(({ id }) => id === assistant)?.state === 'active');
        return { failure: 'unavailable', reason: now.ready ? 'unavailable' : now.reason };
      }
      return { failure: 'failed' };
    }
    return files.length ? { files } : { failure: 'output-missing' };
  }

  biConversion() {
    const list = () => this.store.agents().flatMap(({ id, name, modelSource, state }) =>
      state === 'active' && isProvider(modelSource) && modelSource !== 'gemini_cli' && modelSource !== 'antigravity_cli' && modelSource !== 'copilot_cli'
        ? [{ id, label: name, provider: modelSource }] : []);
    return { list, run: (assistant: string, prompt: string,
      input: { ref: string; bytes: Buffer; segments: { locator: string; text: string }[] }, signal: AbortSignal) => this.biHelperRun(assistant, {
      operation: 'bi-conversion', output: 'conversion.json', outputLimit: 2 * 1024 * 1024,
      task: prompt + '\nWrite the JSON result to conversion.json in the working copy and leave the inputs untouched.',
      inputs: [{ name: 'source' + externalExtension(input.ref), bytes: input.bytes, kind: 'attachment' },
        { name: 'projection.json', bytes: Buffer.from(JSON.stringify({ sections: input.segments })), kind: 'derived' }],
      timeoutMs: Math.min(300_000, 120_000 + Math.ceil(input.bytes.length / (1024 * 1024)) * 1500 + input.segments.length * 1250),
    }, signal),
    // Extraction sends converted text chunks, the schema and the extraction Skill, never the original file.
    extract: (assistant: string, prompt: string, input: { chunks: { id: string; text: string }[][]; schema: unknown; skill: string },
      signal: AbortSignal) => this.biHelperRun(assistant, {
      operation: 'bi-extraction', output: 'candidates.json', outputLimit: 2 * 1024 * 1024,
      task: prompt + '\n\nThe inputs are chunks.json (the document chunks; segment IDs are unique across chunks), schema.json ' +
        '(fields, labels, narrative and assessment fields) and extraction-skill.md (the extraction Skill). Follow the Skill. ' +
        'Return at most six candidates per chunk. Write candidates.json in the working copy as ' +
        '{"candidates":[{"name":"…","fields":{"<field>":{"value":"…","quote":"…","segment":"<id>"}}}]} and leave the inputs untouched.',
      inputs: [{ name: 'chunks.json', bytes: Buffer.from(JSON.stringify({ chunks: input.chunks })), kind: 'derived' },
        { name: 'schema.json', bytes: Buffer.from(JSON.stringify(input.schema)), kind: 'derived' },
        { name: 'extraction-skill.md', bytes: Buffer.from(input.skill), kind: 'derived' }],
      timeoutMs: biExtractionTimeout(input.chunks.length),
    }, signal) };
  }

  requiresInstalled(provider: Provider) {
    const status = this.status(provider);
    if (!this.options.executor && !this.options.intakeFixture) throw new DelegationError('external-helper-unavailable');
    if (status.installation !== 'detected') throw new DelegationError('external-cli-unsupported');
  }

  async refresh(provider: Provider, signal = this.closing.signal) {
    await this.check(provider, signal, true);
    return this.status(provider);
  }

  async install(provider: InstallableHelper, client: AbortSignal, redact: (text: string) => string,
    progress: (stage: InstallStage) => void): Promise<HelperInstallResult> {
    if (!this.options.installHelper) return { issue: 'unavailable' };
    if (this.installing) return { issue: 'busy' };
    this.installing = true;
    const signal = AbortSignal.any([client, this.closing.signal]);
    try {
      progress('checking');
      const initial = await this.refresh(provider, signal);
      signal.throwIfAborted();
      if (initial.installation === 'detected') return { status: initial };
      if (initial.installation !== 'missing') return { issue: 'not-found' };
      progress('installing');
      const result = await this.options.installHelper(provider, signal, redact, () => progress('working'));
      signal.throwIfAborted();
      if ('issue' in result) return result;
      progress('checking');
      const status = await this.refresh(provider, signal);
      return status.installation === 'detected' ? { status } : { issue: 'not-found', ...(result.output && { output: result.output }) };
    } finally { this.installing = false; }
  }

  // Checks run one at a time, so 「全部重新檢查」 does not start every helper CLI at once on a slow computer. Each check
  // gets its own deadline when its turn comes.
  private check(provider: Provider, signal = this.closing.signal, again = false) {
    if (this.options.executor) this.pendingChecks.set(provider, (this.pendingChecks.get(provider) ?? 0) + 1);
    const turn = this.checks.then(() => signal.aborted ? undefined :
      this.options.executor?.refresh(provider, AbortSignal.any([AbortSignal.timeout(provider === 'antigravity_cli' ? 90_000 : 30_000), signal]), again));
    this.checks = turn.catch(() => {});
    return turn.finally(() => {
      if (!this.options.executor) return;
      const left = (this.pendingChecks.get(provider) ?? 1) - 1;
      if (left > 0) this.pendingChecks.set(provider, left);
      else this.pendingChecks.delete(provider);
    });
  }

  // Whether a check of this helper is queued or running.
  checking(provider: Provider) {
    return this.pendingChecks.has(provider);
  }

  // Starts a background check of a helper that has never been checked (for example when Settings reads the list before
  // the start checks reached it again after an interrupted check).
  checkUnknown(provider: Provider) {
    if (!this.options.executor || this.options.intakeFixture || this.checking(provider) || this.closing.signal.aborted) return;
    const status = this.status(provider);
    if (status.installation === 'unknown' && !status.issue) void this.check(provider).catch(() => {});
  }

  // A start or restart forgets every check, so every helper is checked again in the background. Helpers that are not
  // enabled are checked too, so Settings shows whether their CLI is installed without a manual 「重新檢查」.
  checkAll() {
    if (!this.options.checkOnStart || !this.options.executor) return;
    for (const provider of Object.keys(helpers) as Provider[]) void this.check(provider).catch(() => {});
  }

  close() {
    this.closing.abort();
    return this.checks;
  }

  async authenticate(provider: Provider, action: HelperAuthAction, signal: AbortSignal, relay?: LoginRelay) {
    // Signing in works as soon as the CLI is found.
    if (!this.options.executor) throw new DelegationError('external-helper-unavailable');
    return this.options.executor.authenticate(provider, action, AbortSignal.any([signal, this.closing.signal]), relay);
  }

  recheckActive() {
    for (const { checkPolicy } of this.active.values()) checkPolicy();
  }

  cancel(id: string) {
    const active = this.active.get(id);
    active?.stop.abort('cancelled-by-owner');
    return Boolean(active);
  }

  admit(session: WebSession, runId: string, input: ExternalDelegationInput) {
    const provider = externalProvider(input.specialistId);
    const snapshot = this.store.external.snapshot(input.publicInputId);
    if (!provider || !snapshot || snapshot.provider !== provider || snapshot.sessionId !== session.id ||
        snapshot.parentRunId !== runId) throw new DelegationError('external-provenance-missing');
    return this.admitSnapshot(session, { ...input, task: '' }, snapshot);
  }

  admitTurn(session: WebSession, runId: string, provider: Provider, input: DelegationInput) {
    this.requiresReady(provider);
    const target = externalProvider(input.specialistId) ? undefined : input.specialistId;
    const snapshot = this.sources.createForDelegation(session, runId, provider, input.task, input.attachmentIds ?? [], target);
    return this.admitSnapshot(session, input, snapshot);
  }

  private admitSnapshot(session: WebSession, input: DelegationInput, snapshot: Snapshot) {
    const { provider, parentRunId: runId } = snapshot;
    const parent: DelegationParent = { store: 'web', sessionId: session.id, runId };
    const ledger = this.store.delegations;
    const external = this.store.external;
    const requestHash = sha256(JSON.stringify([provider, snapshot.digest]));
    const receipt = ledger.atomic(() => {
      const previous = ledger.replay(parent, input.requestKey, requestHash);
      if (previous) return previous;
      this.requiresReady(provider);
      this.sources.revalidate(session, snapshot, externalProvider(input.specialistId) ? undefined : input.specialistId);
      const id = randomUUID();
      // The owner's own request starts the delegation; there is no per-run confirmation (DECISIONS 2026-11-30, 1.0.23 gates).
      // Delegations queued for confirmation by an older version can still be confirmed through confirm().
      const result = ledger.admit(id, randomUUID(), parent, { ...input, task: '' }, requestHash, [], {
        // 0 reserves no execution time: an external helper run has no OEP deadline (owner decision 2026-12-01).
        wait: false, executionMs: 0,
      });
      const work = this.store.workItems.get(ledger.get(id)!.workId)!;
      external.addConfirmation(id, snapshot.id, work.expiresAt!, false, work.enqueuedAt);
      ledger.event(id, 'queued', 'external-gate-passed');
      ledger.event(id, 'queued', 'external-owner-selection');
      return result;
    });
    this.changed(receipt.delegationId);
    this.dispatcher.kick();
    const waiting = receipt.status === 'queued' && this.pending(receipt.delegationId);
    return waiting ? { ...receipt, status: 'awaiting_confirmation' } : receipt;
  }

  private validate(snapshot: Snapshot, targetAgent: string) {
    const [session] = this.store.sessions(false, snapshot.sessionId);
    if (!session || this.store.sessionOwner(session)?.agentID !== 'main') throw new DelegationError('external-provenance-missing');
    this.sources.revalidate(session, snapshot, externalProvider(targetAgent) ? undefined : targetAgent);
  }

  pending(id: string) {
    return this.store.external.confirmation(id)?.decision === null;
  }

  ownerDetails(id: string) {
    const approval = this.store.external.confirmation(id);
    if (!approval) return;
    const snapshot = this.store.external.snapshot(approval.snapshotId);
    if (!snapshot) return;
    const { provider, parentRunId, digest, settingsRevision, manifest, content } = snapshot;
    const task = Buffer.from(content.subarray(0, manifest.task.bytes)).toString('utf8');
    let offset = manifest.task.bytes;
    const inputs = manifest.inputs.map(({ name, displayName, kind, bytes, sha256, projection }) => {
      const body = content.subarray(offset, offset + bytes);
      offset += bytes + (projection?.bytes ?? 0);
      const excerpt = kind === 'citation' || kind === 'derived' || kind === 'owner_text' ? Buffer.from(body).toString('utf8') : undefined;
      return { name: displayName ?? name, kind, bytes, sha256, projection, excerpt };
    });
    return { provider, parentRunId, digest, settingsRevision, task, inputs, bytes: content.length,
      expiresAt: approval.expiresAt, challenge: approval.challenge, decision: approval.decision, decidedAt: approval.decidedAt };
  }

  confirm(id: string, input: Record<string, unknown>, now = Date.now()) {
    const ledger = this.store.delegations;
    const external = this.store.external;
    try {
      ledger.atomic(() => {
        const approval = external.confirmation(id);
        const row = ledger.get(id);
        const snapshot = approval && external.snapshot(approval.snapshotId);
        if (!row || !approval || !snapshot) throw new DelegationError('external-provenance-missing');
        if (approval.decision) throw new DelegationError('external-confirmation-replayed');
        if (approval.expiresAt <= now) throw new DelegationError('external-confirmation-expired');
        if (row.status !== 'queued' || Object.keys(input).length !== 5 || input.challenge !== approval.challenge ||
            input.provider !== snapshot.provider || input.parentRunId !== snapshot.parentRunId ||
            input.digest !== snapshot.digest || input.settingsRevision !== snapshot.settingsRevision) {
          throw new DelegationError('external-confirmation-invalid');
        }
        this.requiresReady(snapshot.provider);
        this.validate(snapshot, row.targetAgentId);
        if (!external.confirm(id, now) || !this.store.workItems.makeReady(row.workId, now)) {
          throw new DelegationError('external-confirmation-expired');
        }
        ledger.event(id, 'queued', 'external-owner-confirmed');
      });
    } catch (error) {
      if (error instanceof DelegationError && this.pending(id) && error.code !== 'external-confirmation-invalid') {
        ledger.event(id, 'queued', error.code);
      }
      throw error;
    }
    this.changed(id);
    this.dispatcher.kick();
    return { status: 'queued' };
  }

  private changed(id: string) {
    const row = this.store.delegations.get(id);
    if (row) this.notify(row.parentSessionId);
  }
}
