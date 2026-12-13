import { createHash, randomUUID } from 'node:crypto';
import { dirname } from 'node:path';
import type { Destination } from '../channels/transport.ts';
import type { ChatService, DelegatedTurnLease, Turn } from '../http/chat.ts';
import { HttpError } from '../http/errors.ts';
import type { BiService } from '../bi/service.ts';
import type { IntakeDispatcher } from '../plugins/intake.ts';
import { delegationArgs, delegationResultArgs, externalDelegationArgs } from '../opencode/delegation-tools.ts';
import { ModelSeat } from '../opencode/model-seat.ts';
import { delegateTool, delegationResultTool, listSpecialistsTool } from '../opencode/permissions.ts';
import { MiB, type AttachmentService } from './attachments.ts';
import { DelegationError, pathRequestReason, type DelegationFollowUp, type DelegationResult, type ProjectDelegation }
  from './delegation-ledger.ts';
import type { Dispatcher } from './dispatcher.ts';
import type { WorkLease, WorkOutcome } from './work-items.ts';
import { DelegationHandoff } from './delegation-handoff.ts';
import type { WebSession, WebStore } from './web-store.ts';
import type { ExternalDelegations } from './external-delegations.ts';
import { externalProvider, type Provider } from './external-ledger.ts';
import { helperReady } from './external-cli.ts';
import { assistantLink, helperBlock, helperFix } from '../opencode/delegation-guidance.ts';
import { blockedExternalText } from './external-sources.ts';
import { verifiedExternalChanges, verifiedExternalOutput } from './external-copy.ts';
import { validOutputName } from './controlled-files.ts';

/** Told to a project orchestrator with each accepted delegation, so it ends its turn instead of waiting for results. */
/** Why Main does not hand work to an OEP bot whose delegation setting is off, and what it tells the owner (2026-12-13). */
export const directOnlyReason = 'Works with the owner only in its own conversation (delegation to it is turned off). ' +
  'Do not do its work in its place: tell the owner plainly to open its conversation, with the open link when there is one.';
export const continuationHint = 'OEP starts your next turn with the results when all delegations of this turn have finished. ' +
  'Finish this turn; do not wait or poll.';

type ParentTurn = { store: WebStore; session: WebSession; input: Turn; channel?: Destination;
  attachments: AttachmentService; workspace: () => string };

export class DelegationService {
  readonly handoff: DelegationHandoff;
  readonly ledger: WebStore['delegations'];
  private readonly central: WebStore;
  private readonly dispatcher: Dispatcher;
  private readonly notify: (sessionID: string) => void;
  private readonly stopped = new Map<string, AbortController>();
  private readonly preparationQueue = new ModelSeat(1);
  private external?: ExternalDelegations;
  /** Resumes a project orchestrator whose delegations settled (ChatService.continueAfterDelegations, 2026-12-09). */
  private settled?: (sessionId: string) => void;

  constructor(central: WebStore, webRoot: string, dispatcher: Dispatcher, notify: (sessionID: string) => void = () => {}) {
    this.central = central;
    this.ledger = central.delegations;
    this.dispatcher = dispatcher;
    this.notify = notify;
    this.handoff = new DelegationHandoff(webRoot);
    this.handoff.clean((id) => this.ledger.hasFiles(id));
  }

  registerExternal(external: ExternalDelegations) { this.external = external; }

  externalStatus(provider: Provider) { return this.external?.status(provider); }

  externalWorker() { return this.external; }

  registerWorker(store: WebStore, chat: ChatService, bi?: Pick<BiService, 'delegate' | 'delegationReceipt'>, intake?: IntakeDispatcher) {
    const landed = (item: WorkLease): Omit<DelegationResult, 'delegationId'> | undefined => {
      const row = this.ledger.get(item.sourceKey);
      if (!row?.childRunId || !row.childSessionId) return;
      const run = store.turn(row.childSessionId, row.childRunId)?.run;
      if (row.targetAgentId === 'bi' && run) {
        const receipt = bi?.delegationReceipt(row.id, run.id);
        if (receipt?.reviewId) {
          if (run.state === 'running' || run.state === 'indeterminate') store.change(run.id, 'verified', { finishedAt: Date.now() });
          return { status: 'succeeded', summary: '已送審', reviewRef: { reviewId: receipt.reviewId } };
        }
        if (receipt && run.state === 'verified') return { status: 'needs_input', reasonCode: 'bi-source-required' };
        return;
      }
      const received = run && intake?.delegation(row.targetAgentId, item.sourceKey);
      if (received === 'succeeded' && run) {
        if (run.state === 'running' || run.state === 'indeterminate') store.change(run.id, 'verified', { finishedAt: Date.now() });
        return { status: 'succeeded', summary: '應用程式已處理這筆資料。' };
      }
      if (run?.state === 'verified' && (received === 'settings' || received === 'choice' || received === 'parked')) {
        return { status: 'needs_input', reasonCode: 'plugin-intake-owner-required' };
      }
      if (run?.state !== 'verified' || typeof run.delegationSummary !== 'string') return;
      const files = this.ledger.files(row.id, 'outbound').map((file) => {
        this.handoff.readExport(row.id, file);
        const { fileId, name, bytes, sha256, mime } = file;
        return { fileId, name, bytes, sha256, mime };
      });
      // A helper that asked to read a path outside the project waits for the owner. The request is shown with its
      // buttons on the delegation card in the orchestrator's chat, and the turn's delegations stay open until the owner
      // answers (2026-12-09). An answer given in the helper's own conversation before this settles is respected.
      const asked = run.external?.pathRequest;
      const waiting = asked && !asked.decision && { status: 'needs_input' as const, reasonCode: pathRequestReason,
        pathRequest: { path: asked.path, ...(asked.exposesData && { exposesData: true as const }) } };
      return { status: 'succeeded', summary: run.delegationSummary, reply: run.delegationReply, files,
        projectFiles: run.delegationProjectFiles, projectReviews: run.delegationProjectReviews, ...waiting };
    };
    this.settled = (sessionId) => chat.continueAfterDelegations(sessionId);
    this.dispatcher.register('delegation', {
      async execute(item, start, stop) {
        start();
        return execute(item, stop);
      },
      finish: (item, result) => {
        let verified: ReturnType<typeof landed>;
        try { verified = landed(item); }
        catch { return this.changed(item.sourceKey, this.ledger.finish(item, 'indeterminate', 'export-verification-unavailable')); }
        const state = verified ? 'succeeded' : result.state === 'succeeded' ? 'indeterminate' : result.state;
        const row = this.ledger.get(item.sourceKey);
        const issue = row?.childSessionId && row.childRunId && store.turn(row.childSessionId, row.childRunId)?.run.external?.issue;
        const reason = (state === 'failed' || state === 'indeterminate') && issue ? issue.code : result.reason ??
          (state === 'indeterminate' ? 'child-receipt-unavailable' : undefined);
        return this.changed(item.sourceKey, this.ledger.finish(item, state, reason, verified,
          state === 'failed' && issue ? { detail: issue.detail, output: issue.diagnostics } : undefined));
      },
      expireInTransaction: (item) => this.ledger.expire(item),
      expired: (item) => this.changed(item.sourceKey, true),
      recover: async (item) => {
        if (landed(item)) return { state: 'succeeded' };
        const row = this.ledger.get(item.sourceKey);
        if (!row?.childRunId) return { state: 'failed', reason: 'child-not-submitted' };
        const run = store.get(row.childRunId);
        if (run.state === 'accepted') {
          chat.resolveTurn(item, 'failed');
          return { state: 'failed', reason: 'child-not-submitted' };
        }
        const outcome = await chat.recoverTurn(item);
        return outcome?.state === 'succeeded' ? undefined : outcome;
      },
      canResolve: async (item, outcome) => {
        if (landed(item)) return outcome === 'succeeded';
        if (outcome === 'succeeded') return false;
        const row = this.ledger.get(item.sourceKey);
        return row?.targetAgentId === 'bi' || chat.canResolveTurn(item, outcome);
      },
      resolve: (item, outcome) => this.changed(item.sourceKey, this.ledger.resolve(item, outcome, landed(item))),
      resolved: (item, outcome) => chat.resolveTurn(item, outcome),
    });
    const execute = async (item: WorkLease, stop: AbortSignal): Promise<{ state: WorkOutcome; reason?: string }> => {
      const id = item.sourceKey;
      const row = this.ledger.get(id)!;
      this.ledger.claim(item);
      this.changed(id, true);
      const stopped = new AbortController();
      this.stopped.set(id, stopped);
      // The delegation budget the owner set bounds a delegated turn; OEP adds no turn limit of its own.
      const limitMs = row.reservedMs;
      const deadline = limitMs ? performance.now() + limitMs : Infinity;
      let reason: string | undefined;
      const abort = (code: string) => {
        reason ??= code;
        stopped.abort();
      };
      const timer = limitMs ? setTimeout(() => abort('execution-deadline'), limitMs) : undefined;
      const signal = AbortSignal.any([stop, stopped.signal]);
      const projectRevision = item.payload.projectRevision;
      const project = item.payload.project as ProjectDelegation | undefined;
      const agentId = project?.agentId ?? row.targetAgentId;
      const currentProject = () => {
        if (!project || !this.ledger.activeOrchestrator(project.parentAgentId)) return false;
        const parent = store.sessions(false, row.parentSessionId)[0];
        return Boolean(parent && store.conversationSource(project.parentAgentId, parent) === 'gateway' &&
          JSON.stringify(this.projectDelegation(project.parentAgentId, row.targetAgentId)) === JSON.stringify(project));
      };
      const check = () => {
        if (performance.now() >= deadline) abort('execution-deadline');
        signal.throwIfAborted();
        this.ledger.checkTarget(row.targetAgentId, Boolean(project?.provider), !project);
        if (project ? !currentProject() : store.agentModelSource(row.targetAgentId) !== 'gateway' ||
            (row.targetAgentId === 'bi' ? undefined : this.central.assistantProjects?.get(row.targetAgentId)?.revision) !== projectRevision) {
          throw new DelegationError('DELEGATION_TARGET_UNAVAILABLE');
        }
      };
      const meter = (kind: 'tools' | 'requests', cap: number) => {
        check();
        if (!this.ledger.meter(id, kind, cap)) abort(kind === 'tools' ? 'child-tool-cap' : 'child-model-cap');
        signal.throwIfAborted();
      };
      const ready = Promise.withResolvers<void>();
      const release = Promise.withResolvers<void>();
      try {
        // Queue preparation in dispatch order so a later child cannot take the shared model seat first.
        const preparation = this.preparationQueue.run(() => {
          ready.resolve();
          return release.promise;
        }, signal);
        await Promise.race([ready.promise, preparation]);
        check();
        if (row.targetAgentId === 'bi' && !bi) return { state: 'failed', reason: 'bi-delegation-unavailable' };
        const workspaceID = store.defaultWorkspace(agentId);
        if (!workspaceID || !item.runId) throw new DelegationError('DELEGATION_TARGET_UNAVAILABLE');
        const inbound = this.ledger.files(id, 'inbound');
        if (inbound.length > 4 || inbound.reduce((n, file) => n + file.bytes + (file.projection?.bytes ?? 0), 0) > 40 * MiB) {
          throw new DelegationError('DELEGATION_ATTACHMENT_LIMIT');
        }
        // A follow-up (a path request the owner allowed) continues in the helper conversation that asked.
        const followUp = item.payload.followUp as DelegationFollowUp | undefined;
        const session = followUp ? store.sessions(false, followUp.sessionId)[0] : await chat.create('inspector', 'default', undefined,
          undefined, { agentId, workspaceID, origin: 'delegation' }, signal);
        if (!session) throw new DelegationError('DELEGATION_CHILD_UNAVAILABLE');
        this.ledger.bindChild(id, session.id);
        const normalizePath = (text: string) => text.toLowerCase().replaceAll('\\', '/');
        const privateRoot = normalizePath(dirname(dirname(chat.workspace(session))));
        const toolCap = row.reservedTools;
        const classification = this.ledger.workspaceClassification(workspaceID) === 'confidential' ||
          inbound.some((file) => file.classification === 'confidential') ||
          store.executionKnowledgeReads(row.targetAgentId, workspaceID).length ? 'confidential' : 'unclassified';
        const context: DelegatedTurnLease = {
          id: item.id, start: check, signal, delegation: {
            id, toolCap, projectRevision: typeof projectRevision === 'number' ? projectRevision : undefined,
            ...(project && { project: { writable: project.writable, provider: project.provider, current: () => Boolean(currentProject()) } }),
            beforeTool: () => meter('tools', toolCap), beforeRequest: () => {
              if (!project?.provider) return meter('requests', row.reservedRequests);
              check();
              this.ledger.chargeExternal(id);
            },
            result: (files) => {
              check();
              if (files.some(({ data }) => normalizePath(data.toString('utf8')).includes(privateRoot))) {
                throw new DelegationError('DELEGATION_EXPORT_PRIVATE_PATH');
              }
              const exports = this.handoff.export(id, files, classification);
              check();
              this.ledger.prepareExports(id, exports);
            },
          },
        };
        const sources = inbound.map((file) => { check(); return { file, ...this.handoff.read(id, file) }; });
        check();
        const input: Turn = { id: item.runId, text: String(item.payload.task), attachments: [], workbook: false,
          ...(followUp && { grantPath: followUp.grantPath }) };
        const intakeContext = { type: 'delegation' as const, assistant: row.targetAgentId };
        const only = sources.length === 1 ? sources[0] : undefined;
        const pluginInput = {
          text: input.text.trim(), confidential: true,
          file: only && { name: only.file.name, mime: only.file.mime, size: only.data.length, read: async () => only.data },
        };
        if (row.targetAgentId === 'bi' && bi) {
          chat.acceptDelegatedDomainRun(session, input, context);
          store.change(input.id, 'running');
          const pending = bi.delegate({ id, runId: input.id, workId: item.id, model: session.alias, task: input.text,
            files: sources.map(({ file, data }) => ({ name: file.name, data })) }, signal, context.delegation.beforeRequest);
          release.resolve();
          const receipt = await pending;
          if (receipt?.reviewId || !signal.aborted && receipt) {
            store.change(input.id, 'verified', { finishedAt: Date.now() });
            return { state: 'succeeded' };
          }
          store.change(input.id, signal.aborted ? 'cancelled' : 'failed', { finishedAt: Date.now() });
          if (!signal.aborted) return { state: 'failed', reason: 'bi-proposal-unavailable' };
        } else if (!project?.provider && intake && sources.length <= 1 && intake.accepts(intakeContext, pluginInput)) {
          chat.acceptDelegatedDomainRun(session, input, context);
          store.change(input.id, 'running');
          release.resolve();
          const receipt = await intake.submit(intakeContext, id, pluginInput, signal);
          if (receipt && ['succeeded', 'settings', 'choice', 'parked'].includes(receipt.state)) {
            store.change(input.id, 'verified', { finishedAt: Date.now() });
            return { state: 'succeeded' };
          }
          if (receipt?.state === 'interrupted') return { state: 'indeterminate', reason: 'plugin-intake-unverified' };
          store.change(input.id, 'failed', { finishedAt: Date.now() });
          return { state: 'failed', reason: 'plugin-intake-failed' };
        } else {
          input.attachments = sources.map(({ file, data, projection }) => {
            check();
            const attachmentId = chat.attachments.importVerified(session.id, chat.workspace(session),
              { name: file.name, mime: file.mime }, data, projection);
            this.ledger.classifyImport(workspaceID, attachmentId, file.sha256, file.classification);
            return attachmentId;
          });
          check();
          const pending = chat.submit(session, input, undefined, undefined, context);
          release.resolve();
          const run = await pending;
          if (run.state === 'verified') return { state: 'succeeded' };
          if (run.state === 'indeterminate') return { state: 'indeterminate', reason: 'child-outcome-unknown' };
          if (!signal.aborted) return { state: 'failed', reason: run.state === 'cancelled' ? 'child-tool-or-turn-limit' : 'child-failed' };
        }
      } catch (error) {
        const childState = chat.workRunState(item);
        if (childState && childState !== 'accepted' && childState !== 'failed' && childState !== 'cancelled') {
          return { state: 'indeterminate', reason: 'child-outcome-unknown' };
        }
        if (childState === 'accepted') chat.resolveTurn(item, 'cancelled');
        if (!signal.aborted) return { state: 'failed', reason: error instanceof DelegationError ? error.code :
          project?.provider && error instanceof HttpError ? error.detail.code : 'child-execution-unavailable' };
      } finally {
        release.resolve();
        clearTimeout(timer);
        this.stopped.delete(id);
      }
      if (reason === 'execution-deadline') return { state: 'timed_out', reason };
      if (reason) return { state: 'failed', reason };
      return { state: 'cancelled', reason: stop.aborted ? 'service-stopping' : 'cancelled-by-owner' };
    };
  }

  async cancel(id: string) {
    const row = this.ledger.cancel(id);
    if (!row) return;
    this.changed(id, true);
    const active = this.stopped.get(id);
    active?.abort();
    if (active || this.external?.cancel(id)) await this.dispatcher.wait(row.workId);
    return this.ledger.inspect(id);
  }

  /**
   * The owner's Stop of a parent turn ends what it delegated: queued delegations are cancelled and running ones,
   * helper runs included, are stopped like the card's Stop (Tech Lead decision 2026-12-04). Never throws.
   */
  async cancelForParent(store: WebStore['runStore'], runId: string) {
    await this.cancelAll(() => this.ledger.openForParent(store, runId));
  }

  /** Archiving or deleting an assistant ends the delegations of its conversations, wherever their child runs. */
  async cancelForAgent(agentId: string) {
    await this.cancelAll(() => this.ledger.openForAgent(agentId));
  }

  private async cancelAll(open: () => readonly string[]) {
    let ids: readonly string[];
    try { ids = open(); }
    catch {
      console.error('OEP could not list the delegations of a stopped turn');
      return;
    }
    const results = await Promise.allSettled(ids.map((id) => this.cancel(id)));
    if (results.some(({ status }) => status === 'rejected')) console.error('OEP could not stop every delegation of a stopped turn');
  }

  private changed(id: string, committed: boolean) {
    if (committed) {
      const row = this.ledger.get(id);
      if (row) this.notify(row.parentSessionId);
      // A settled delegation may complete its turn's delegations. The check runs after the current transaction and
      // callback, never inside them.
      if (row?.parentStore === 'web' && row.finishedAt) this.wake(row.parentSessionId);
    }
    return committed;
  }

  /** Checks, outside the caller's work, whether the conversation's project orchestrator is resumed. Never throws. */
  wake(sessionId: string) {
    const settled = this.settled;
    if (!settled) return;
    setImmediate(() => {
      try { settled(sessionId); }
      catch { console.error('OEP could not check whether to resume a project orchestrator'); }
    });
  }

  /**
   * The owner's answer to a helper's path request, given on the delegation card in the orchestrator's chat (2026-12-09).
   * Deny keeps the path unreadable and lets the orchestrator continue with the helper's reply. Allow continues the same
   * helper conversation with the path readable, as a follow-up delegation of the same turn; when it settles, the
   * orchestrator is resumed with both. No approval is added: this is the request the helper's own chat already showed.
   */
  answerPath(sessionId: string, id: string, allow: boolean, store: WebStore) {
    const row = this.ledger.get(id);
    const result = row?.result ? JSON.parse(row.result) as DelegationResult : undefined;
    const request = result?.reasonCode === pathRequestReason ? result.pathRequest : undefined;
    if (!row || row.parentStore !== 'web' || row.parentSessionId !== sessionId || !request || !row.childSessionId || !row.childRunId) {
      throw new HttpError(404, 'delegation-not-found');
    }
    if (request.decision) {
      if (request.decision === (allow ? 'allowed' : 'denied')) return this.ledger.cards(sessionId).find(card => card.delegationId === id);
      throw new HttpError(409, 'external-path-request-missing');
    }
    const [child] = store.sessions(false, row.childSessionId);
    if (!child) throw new HttpError(404, 'delegation-not-found');
    if (!allow) {
      const run = store.turn(child.id, row.childRunId)?.run;
      this.ledger.atomic(() => {
        if (!this.ledger.decidePath(id, 'denied')) throw new HttpError(409, 'external-path-request-missing');
        if (run?.external?.pathRequest && !run.external.pathRequest.decision) store.decidePathRequest(run.id, request.path, 'denied');
      });
    } else {
      const work = store.workItems.get(row.workId);
      const payload = work?.payload as { project?: ProjectDelegation; projectRevision?: number } | undefined;
      const project = payload?.project && this.projectDelegation(payload.project.parentAgentId, row.targetAgentId);
      if (!project?.provider || !project.writable) throw new HttpError(409, 'external-settings-changed');
      const followUp: DelegationFollowUp = { sessionId: child.id, grantPath: request.path, delegationId: id };
      const task = `The owner allowed reading ${request.path}. Continue the task you were given.`;
      const parent = { store: 'web' as const, sessionId, runId: row.parentRunId };
      const args = { specialistId: row.targetAgentId, task, requestKey: `path-grant:${id}` };
      this.ledger.atomic(() => {
        if (!this.ledger.decidePath(id, 'allowed')) throw new HttpError(409, 'external-path-request-missing');
        this.ledger.admit(randomUUID(), randomUUID(), parent, args, this.requestHash([args.specialistId, task, followUp, project]), [],
          undefined, project.revision, project, followUp);
      });
      this.dispatcher.kick();
    }
    this.changed(id, true);
    return this.ledger.cards(sessionId).find(card => card.delegationId === id);
  }

  exportFile(id: string, fileId: string) {
    if (this.ledger.get(id)?.status !== 'succeeded') return;
    const file = this.ledger.files(id, 'outbound').find((item) => item.fileId === fileId);
    if (file) return { name: file.name, mime: file.mime, sha256: file.sha256, data: this.handoff.readExport(id, file) };
  }

  exportExternalChanges(id: string, directory: string, digest: string) {
    const changes = verifiedExternalChanges(directory, digest);
    const files = changes.flatMap(({ path, after }, index) => after && validOutputName(path.split('/').at(-1))
      ? [index] : []).slice(0, 4).map((index) => {
      const output = verifiedExternalOutput(directory, digest, index);
      if (!output) throw new DelegationError('external-changed');
      return output;
    });
    const saved = this.handoff.export(id, files, 'unclassified');
    this.ledger.prepareExports(id, saved);
    return saved.map(({ fileId, name, bytes, sha256, mime }) => ({ fileId, name, bytes, sha256, mime }));
  }

  allows(id: string, store: WebStore['runStore']) {
    const work = this.dispatcher.items.byRun(store, id);
    return work?.state === 'running' && work.source === 'direct' && this.ledger.activeOrchestrator(work.agentId) &&
      (work.agentId === 'main' || store === 'web' && Boolean(this.central.assistantProjects?.get(work.agentId))) ? work.agentId : undefined;
  }

  private projectDelegation(parentAgentId: string, target: string): ProjectDelegation | undefined {
    const folders = this.central.assistantProjects;
    const parent = folders?.get(parentAgentId);
    if (!folders || !parent || target === parentAgentId || target === 'bi') return;
    const standing = externalProvider(target);
    // Standing specialists take the folder's configured writer and settings. Named specialists keep their own binding.
    const writer = standing && folders.writerFor(parent.identity);
    const agentId = standing ? writer ?? parentAgentId : target;
    const binding = folders.get(agentId);
    if (!binding || binding.identity !== parent.identity || !this.central.defaultWorkspace(agentId)) return;
    const source = standing ?? this.central.agentModelSource(target);
    return { parentAgentId, parentRevision: parent.revision, agentId, revision: binding.revision,
      writable: binding.access === 'write', ...(source !== 'gateway' && { provider: source }) };
  }

  invoke(name: string, args: Record<string, unknown>, turn: ParentTurn, signal: AbortSignal) {
    if (name !== listSpecialistsTool && name !== delegateTool && name !== delegationResultTool) return;
    // Why a project helper refused the delegation and how the owner fixes it, added to the error result.
    let explain: { reason: string; fix: string; open?: string } | undefined;
    try {
      signal.throwIfAborted();
      const { store, session, input, channel } = turn;
      const owner = store.sessionOwner(session);
      const run = store.turn(session.id, input.id);
      // An assistant's model source lives in the central store; a channel store such as Telegram's has no such table.
      if (!owner ||
          this.central.conversationSource(owner.agentID, session) !== 'gateway' ||
          owner.origin !== (channel ? 'channel' : 'web') || store.runStore !== (channel ? 'channel' : 'web') ||
          channel && (owner.channelAccount !== channel.accountId || owner.conversationKey !== channel.conversationKey ||
            owner.bindingRevision !== channel.bindingRevision || channel.agentId !== owner.agentID) ||
          run?.run.sessionID !== session.upstreamID || run.run.state !== 'running' ||
          run.hash !== this.requestHash(input) || this.allows(input.id, store.runStore) !== owner.agentID) {
        throw new DelegationError('DELEGATION_FORBIDDEN');
      }
      if (name === delegationResultTool) {
        // The orchestrator reads a result of its own conversation again, whenever it needs it. Reading changes nothing.
        if (!delegationResultArgs(args)) throw new DelegationError('DELEGATION_ARGUMENTS_INVALID');
        const result = this.ledger.resultFor(store.runStore, session.id, args.delegationId);
        // A finished result read in a turn is that turn's: OEP does not resume the orchestrator for it (2026-12-09).
        if (result && store.runStore === 'web') this.ledger.markRead(args.delegationId);
        return result ?? { errorCode: 'DELEGATION_NOT_FOUND' };
      }
      const external = channel ? undefined : this.external;
      if (name === listSpecialistsTool && !Object.keys(args).length) {
        // Main also learns the OEP bots that work only in their own conversation (delegation setting off, such as the
        // built-in 業務訪談 assistant), with the link the owner opens, so it points there instead of answering in their
        // place (2026-12-13). They stay refused as targets.
        const directOnly = owner.agentID === 'main' ? this.ledger.namedAssistants().filter(({ delegable }) => !delegable)
          .map(({ id, name }) => ({ id, name, status: 'direct-only', reason: directOnlyReason,
            ...(!channel && { open: assistantLink(id) }) })) : [];
        return [...this.ledger.specialists(Boolean(external), owner.agentID === 'main').flatMap<Record<string, unknown>>((item) => {
          const provider = externalProvider(item.id) ?? this.central.agentModelSource(String(item.id));
          const project = this.central.assistantProjects?.get(String(item.id));
          const shared = !channel && this.projectDelegation(owner.agentID, String(item.id));
          // A helper always proposes changes. With a read-only binding they could only be staged as a change the owner
          // cannot apply, so such a helper is not offered (F8).
          if (shared && (provider === 'gateway' || shared.writable && external && helperReady(external.status(provider)) &&
              this.central.external.settings(provider).enabled)) {
            return [{ ...item, project: true, readOnly: !shared.writable, ...(provider !== 'gateway' && { external: true, provider }) }];
          }
          // A project orchestrator learns why a standing helper cannot take work and how the owner fixes it, so it can
          // say so instead of reporting that it has no such helper (owner decision 2026-12-07).
          if (owner.agentID !== 'main') {
            const standing = shared && external && externalProvider(item.id);
            if (!standing) return [];
            const block = helperBlock(shared.writable, this.central.external.settings(standing).enabled, external.status(standing));
            return block ? [{ ...item, status: 'unavailable', project: true, external: true, provider: standing,
              reason: block, fix: helperFix(standing, block) }] : [];
          }
          if (project && item.id !== 'bi') return provider === 'gateway' ? [{ ...item, project: true, readOnly: true }] : [];
          if (provider === 'gateway') return [item];
          const target = this.central.defaultWorkspace(String(item.id));
          if (!target || !external) return [];
          return helperReady(external.status(provider)) && this.central.external.settings(provider).enabled
            ? [{ ...item, external: true, provider }] : [];
        }), ...directOnly];
      }
      if (name === delegateTool && externalDelegationArgs(args)) {
        if (!external || owner.agentID !== 'main') throw new DelegationError('DELEGATION_ARGUMENTS_INVALID');
        return external.admit(session, input.id, args);
      }
      if (name !== delegateTool || !delegationArgs(args)) throw new DelegationError('DELEGATION_ARGUMENTS_INVALID');
      const refs = args.attachmentIds ?? [];
      if (refs.some((id) => !input.attachments.includes(id))) throw new DelegationError('DELEGATION_ATTACHMENT_UNAVAILABLE');
      const provider = externalProvider(args.specialistId) ?? this.central.agentModelSource(args.specialistId);
      const project = args.specialistId === 'bi' ? undefined : this.central.assistantProjects?.get(args.specialistId);
      const shared = !channel ? this.projectDelegation(owner.agentID, args.specialistId) : undefined;
      if (owner.agentID === 'main' && this.ledger.namedAssistants().some(({ id, delegable }) => id === args.specialistId && !delegable)) {
        explain = { reason: 'direct-only', fix: directOnlyReason, ...(!channel && { open: assistantLink(args.specialistId) }) };
      }
      if (!shared && (owner.agentID !== 'main' || project && provider !== 'gateway')) {
        throw new DelegationError('DELEGATION_TARGET_UNAVAILABLE');
      }
      if (provider !== 'gateway' && !shared) {
        if (!external) throw new DelegationError('DELEGATION_TARGET_UNAVAILABLE');
        this.ledger.checkTarget(args.specialistId, true);
        if (!input.text.includes(args.task)) throw new DelegationError('external-reference-unverified');
        return external.admitTurn(session, input.id, provider, args);
      }
      if (shared?.provider) {
        const block = helperBlock(shared.writable, Boolean(external && this.central.external.settings(shared.provider).enabled),
          external?.status(shared.provider));
        if (block) explain = { reason: block, fix: helperFix(shared.provider, block) };
        if (!shared.writable) throw new DelegationError('DELEGATION_TARGET_UNAVAILABLE');
        if (!external || !this.central.external.settings(shared.provider).enabled) throw new DelegationError('external-disabled');
        external.requiresReady(shared.provider);
        if (blockedExternalText.test(args.task)) throw new DelegationError('external-secret');
      }
      const parent = { store: store.runStore, runId: input.id, sessionId: session.id, channel };
      let bytes = 0;
      const files = [];
      if (refs.length) {
        for (const { record, data, projection } of turn.attachments.verifiedSelection(session.id, turn.workspace(), refs)) {
          bytes += data.length + (projection?.length ?? 0);
          if (bytes > 40 * MiB) throw new DelegationError('DELEGATION_ATTACHMENT_LIMIT');
          files.push({ record, data, projection, classification:
            this.ledger.attachmentClassification(owner.workspaceID, record.id, record.original.sha256) });
        }
      }
      const hashes = files.map(({ record }) => [record.original.sha256, record.projection?.sha256 ?? '']);
      const hash = this.requestHash(shared ? [args.specialistId, args.task, hashes.sort(), shared] : [args.specialistId, args.task, hashes.sort()]);
      // A project orchestrator is resumed with the results once its turn's delegations settle (2026-12-09); a repeated
      // call is told the same.
      const hinted = <R extends { status: string }>(receipt: R) => shared && !channel && owner.agentID !== 'main' &&
        (receipt.status === 'queued' || receipt.status === 'running') ? { ...receipt, next: continuationHint } : receipt;
      const prior = this.ledger.atomic(() => this.ledger.replay(parent, args.requestKey, hash));
      if (prior) return hinted(prior);
      this.ledger.checkTarget(args.specialistId, Boolean(shared?.provider), !shared);
      this.ledger.checkBudget(parent, Boolean(shared?.provider));
      const id = randomUUID();
      try {
        const manifest = this.handoff.stage(id, files);
        signal.throwIfAborted();
        const receipt = this.ledger.atomic(() => this.ledger.replay(parent, args.requestKey, hash) ??
          this.ledger.admit(id, randomUUID(), parent, args, hash, manifest, undefined, shared?.revision ?? project?.revision, shared));
        this.changed(receipt.delegationId, true);
        return hinted(receipt);
      } finally {
        if (files.length && !this.ledger.hasFiles(id)) this.handoff.discard(id);
        this.dispatcher.kick();
      }
    } catch (error) {
      if (error instanceof DelegationError) return { errorCode: error.code, ...(error.item && { item: error.item }), ...explain };
      return { errorCode: 'DELEGATION_HANDOFF_UNAVAILABLE' };
    }
  }

  private requestHash(value: unknown) {
    return createHash('sha256').update(JSON.stringify(value)).digest('hex');
  }
}
