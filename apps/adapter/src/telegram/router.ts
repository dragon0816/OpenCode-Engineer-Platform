import { createHash } from 'node:crypto';
import type { Runtime } from '../../../launcher/src/runtime.ts';
import { parseAsk } from '../../../../packages/knowledge/src/ask.ts';
import type { ChatService } from '../http/chat.ts';
import type { WebStore } from '../runs/web-store.ts';
import type { Intake, Message, TelegramInbox } from './inbox.ts';
import type { TelegramApi } from './poller.ts';
import { legacyBinding, topicKey } from './channel-migration.ts';
import { channelText, intakeStatus } from '../channels/catalog.ts';
import type { ChannelLocale, ChannelReply, Destination } from '../channels/transport.ts';
import { BiService, biProposalServices, intakeReason } from '../bi/service.ts';
import { HttpError } from '../http/errors.ts';
import type { TelegramWorkflowFlow } from './workflow-flow.ts';
import type { WebEvents } from '../http/events.ts';
import { withConversionWarnings, type ProgressResult, type TurnProgress } from './progress.ts';
import { parseIntakeCallback, type IntakeDispatcher, type IntakeReceipt } from '../plugins/intake.ts';
import type { TelegramSalesNotes } from './sales-notes.ts';
import { teamsHintLine } from '../opencode/teams-hint.ts';

export function turnId(accountId: string, update: number) {
  const hex = createHash('sha256').update(accountId + '-' + update).digest('hex').slice(0, 32);
  return hex.replace(/^(........)(....)(....)(....)(............)$/, '$1-$2-$3-$4-$5');
}

/**
 * The owner's Allow (1) or Deny (0) on the inline buttons under a Gateway reply that asked to use a path outside the
 * project (owner decision 2026-12-10). The buttons reuse the inline keyboard of the intake and Workflow choices.
 */
export const pathCallback = (value: unknown) => typeof value === 'string' ? /^oeppath:([a-f\d-]{36}):([01])$/.exec(value) : null;

/** The card under a Telegram reply: the question and its Allow and Deny buttons. */
export function pathRequestReply(locale: ChannelLocale, agent: string, runId: string, request: { path: string; access: 'read' | 'write' },
  text: string): ChannelReply {
  const en = locale === 'en';
  const question = en ? `${agent} wants to ${request.access === 'read' ? 'read' : 'write'} ${request.path}. Allow it?`
    : `${agent} 要${request.access === 'read' ? '讀取' : '寫入'} ${request.path}，是否允許？`;
  return { text: (text ? text.slice(0, 3900 - question.length) + '\n\n' : '') + question,
    buttons: [[{ text: en ? 'Allow' : '允許', callbackData: `oeppath:${runId}:1` }, { text: en ? 'Deny' : '拒絕', callbackData: `oeppath:${runId}:0` }]] };
}

/** The turn text that carries the owner's answer from Telegram, as the desktop card's turn does. */
export function pathAnswerText(locale: ChannelLocale, request: { path: string; access: 'read' | 'write' }, allow: boolean) {
  const en = locale === 'en';
  const verb = request.access === 'read' ? (en ? 'reading' : '讀取') : (en ? 'writing' : '寫入');
  return allow ? (en ? `Allowed ${verb} ${request.path}. Please continue.` : `已允許${verb} ${request.path}，請繼續。`)
    : (en ? `I refused ${verb} ${request.path}. Do not use this path; continue with the rest.`
      : `我拒絕${verb} ${request.path}。請不要使用這個位置，繼續完成其他部分。`);
}

type Lease = { id: string; start: () => void; signal: AbortSignal; progress?: TurnProgress;
  result?: (result: ProgressResult) => void; pluginIntake?: boolean; salesNote?: boolean };

export class TelegramRouter {
  private readonly inbox: TelegramInbox;
  private readonly chat: ChatService;
  private readonly sessions: WebStore;
  private readonly fileApi: (accountId: string) => TelegramApi | undefined;
  private readonly locale: (agentId: string) => ChannelLocale;
  private readonly externalSource: (agentId: string) => boolean;
  private readonly workbench?: () => string | undefined;
  private readonly events?: Pick<WebEvents, 'watchHarness'>;
  private readonly intake?: IntakeDispatcher;
  readonly workflows?: TelegramWorkflowFlow;
  readonly salesNotes?: TelegramSalesNotes;
  readonly bi: BiService;

  constructor(inbox: TelegramInbox, runtime: Runtime, chat: ChatService, sessions: WebStore, biApi?: TelegramApi,
    locale: (agentId: string) => ChannelLocale = () => 'zh-TW', fileApi: (accountId: string) => TelegramApi | undefined = () => biApi,
    biModel: () => string | undefined = () => undefined, externalSource: (agentId: string) => boolean = () => false,
    workflows?: TelegramWorkflowFlow, workbench?: () => string | undefined, events?: Pick<WebEvents, 'watchHarness'>,
    intake?: IntakeDispatcher, salesNotes?: TelegramSalesNotes) {
    this.inbox = inbox;
    this.chat = chat;
    this.sessions = sessions;
    this.fileApi = fileApi;
    this.locale = locale;
    this.externalSource = externalSource;
    this.workflows = workflows;
    this.workbench = workbench;
    this.events = events;
    this.intake = intake;
    this.salesNotes = salesNotes;
    this.bi = new BiService(inbox, biProposalServices(runtime.knowledge, biModel), intake);
  }

  private attachment(origin: Destination, message: Message) {
    const file = message.document ?? message.photo?.at(-1);
    if (!file) return;
    return { name: message.document ? message.document.file_name ?? 'attachment' : 'photo.jpg', size: file.file_size,
      mime: message.document?.mime_type ?? (!message.document ? 'image/jpeg' : undefined),
      read: (limit: number, signal: AbortSignal) => {
        const client = this.fileApi(origin.accountId);
        if (!client) throw new Error('Telegram file unavailable');
        return client.file(file.file_id, limit, signal);
      } };
  }

  wantsIntake(origin: Destination, message: Message) {
    return Boolean(this.intake && (message.callback ? parseIntakeCallback(message.callback) :
      !this.externalSource(origin.agentId) && this.intake.accepts({ type: 'telegram', destination: origin },
        { text: message.text?.trim(), file: this.attachment(origin, message) })));
  }

  recoverIntake(origin: Destination, id: number, callback?: string) {
    return callback ? this.intake?.recoverChoice(origin, callback) : this.intake?.recover(origin, String(id));
  }

  intakeReply(locale: ChannelLocale, receipt: IntakeReceipt): ChannelReply {
    const en = locale === 'en';
    switch (receipt.state) {
      case 'choice':
        return { text: en ? 'Choose how the Application should process this item.' : '請選擇應用程式處理這筆資料的方式。',
          buttons: receipt.candidates.map(({ description, rule, index }) =>
            [{ text: (description?.[locale] ?? rule).slice(0, 60), callbackData: `oepin:${receipt.id}:${index}` }]) };
      case 'settings': {
        const fields = receipt.settings.map(setting => setting.label[locale]).join(en ? ', ' : '、');
        const url = this.workbench?.();
        return (en ? 'Saved. Open the Application page to provide these settings: ' : '已保存。請到應用程式頁填寫設定：') + fields + (url ? '\n' + url : '');
      }
      case 'parked':
        return en ? 'Saved for later. Open the Application page to check the intake.' : '已保存，請到應用程式頁查看收件狀態。';
      case 'succeeded': return en ? 'The Application processed this item.' : '應用程式已處理這筆資料。';
      case 'failed':
        if (receipt.reason === 'rule-changed') return en ? 'The intake rule changed. Submit the item again to use the new rule.' :
          '收件規則已變更。請重新送出資料以使用新規則。';
        return channelText(locale).failed;
      default: return channelText(locale).failed;
    }
  }

  biReply(locale: ChannelLocale, id: number, state: string | undefined) {
    // The source's own target decides which Application it waits for (DECISIONS 2026-12-16).
    const { plugin, application } = this.bi.inboxAvailability(id);
    const messages = channelText(locale);
    const app = application && messages.application[application];
    const prefix = plugin === 'missing' ? messages.biMissing(app) + ' ' :
      plugin === 'disabled' ? messages.biDisabled(app) + ' ' : '';
    const linkIssue = (state === 'blocked' || state === 'rejected') && this.bi.linkIssue(id);
    if (linkIssue) {
      const url = this.workbench?.();
      const detail = locale === 'en' ? linkHelp[linkIssue] : intakeReason('bi-link-' + linkIssue).text;
      return messages.blocked(id) + ' ' + detail + (url ? '\n' + url : '');
    }
    if (state === 'rejected') return prefix + messages.biRejected(id);
    if (state === 'pending_plugin' || state === 'scheduled' && prefix) {
      const supplement = this.bi.supplementNeeded(id);
      const saved = supplement === 'required' ? messages.biSavedNeedsText(id) :
        supplement === 'optional' ? messages.biSavedOptionalText(id) : messages.biSaved(id);
      const next = plugin === 'missing' ? messages.biAfterInstall(app) : plugin === 'disabled' ? messages.biAfterEnable(app) :
        messages.biContinue(app);
      return prefix + saved + ' ' + next;
    }
    const summary = intakeStatus(locale, id, state);
    return state === 'awaiting_review' ? withConversionWarnings(summary, locale, this.bi.conversionWarnings(id)) : summary;
  }

  handle(row: Intake, signal: AbortSignal): Promise<string | undefined>;
  handle(row: Intake, signal: AbortSignal, lease: Lease): Promise<ChannelReply | undefined>;
  async handle(row: Intake, signal: AbortSignal, lease?: Lease) {
    const message = JSON.parse(row.payload) as Message;
    const origin = row.destination ?? { ...legacyBinding(row.bot), conversationKey: topicKey(row.topic) };
    const answer = row.bot === 'main' ? pathCallback(message.callback) : null;
    if (answer) return this.pathAnswer(row, origin, answer[1], answer[2] === '1', signal, lease);
    if (row.bot === 'main' && this.salesNotes && (lease?.salesNote ??
        (!this.workflows?.wants(origin, message.text ?? '') && this.salesNotes.wants(origin, message)))) {
      const reply = await this.salesNotes.handle(origin, row.id, message, signal, () => lease?.result?.('failed'));
      return lease || typeof reply === 'string' ? reply : reply.text;
    }
    if (row.bot === 'main' && this.intake && (lease?.pluginIntake ?? (message.callback ? parseIntakeCallback(message.callback) :
      !this.workflows?.wants(origin, message.text ?? '') && this.wantsIntake(origin, message)))) {
      const locale = this.locale(origin.agentId);
      lease?.progress?.step('plugin');
      const progress = (percent: number) => lease?.progress?.plugin(percent);
      try {
        const receipt = message.callback ? await this.intake.choose(origin, message.callback, signal, progress) :
          await this.intake.submit({ type: 'telegram', destination: origin }, String(row.id),
            { text: message.text?.trim(), file: this.attachment(origin, message) }, signal, progress);
        if (receipt) {
          lease?.result?.(intakeProgressResult(receipt));
          return this.intakeReply(locale, receipt);
        }
      } catch {
        signal.throwIfAborted();
      }
      lease?.result?.('failed');
      return channelText(locale).failed;
    }
    if (row.bot === 'main' && this.workflows && (message.callback || this.workflows.wants(origin, message.text ?? ''))) {
      lease?.start();
      const api = this.fileApi(origin.accountId);
      const file = message.document ?? message.photo?.at(-1);
      const attachment = file && api && { name: message.document?.file_name ?? 'photo.jpg', size: file.file_size,
        read: (limit: number) => api.file(file.file_id, limit, signal) };
      const reply = await this.workflows.handle(origin, row.id, message.text ?? '', signal, message.callback, attachment);
      return lease || typeof reply === 'string' ? reply : reply?.text;
    }
    if (this.externalSource(origin.agentId)) {
      const file = message.document ?? message.photo?.at(-1);
      if (file) return channelText(this.locale(origin.agentId)).externalAttachment(message.document?.file_name ?? 'photo.jpg');
      return this.chatMessage(row, origin, message.text ?? '', signal, lease, true);
    }
    if (row.bot === 'main') return this.chatMessage(row, origin, message.text ?? '', signal, lease);
    const locale = this.locale(origin.agentId);
    const messages = channelText(locale);
    const text = message.text?.trim() ?? '';
    if (text === '/status') {
      const status = this.bi.summary(origin);
      return messages.status(status.total, status.complete);
    }
    if (/^\/status(?:\s|$)/.test(text)) {
      const id = Number(text.match(/^\/status\s+(\d+)$/)?.[1]);
      return this.biReply(locale, id, Number.isSafeInteger(id) ? this.bi.status(origin, id) : undefined);
    }
    if (/^\/supplement(?:\s|$)/.test(text)) {
      const supplement = text.match(/^\/supplement\s+(\d+)\s+([\s\S]+)$/);
      if (!supplement) {
        lease?.result?.('failed');
        return messages.supplementUsage;
      }
      const id = Number(supplement[1]);
      try { await this.bi.supplement(id, supplement[2], signal, origin, lease?.id, step => lease?.progress?.step(step)); }
      catch {
        signal.throwIfAborted();
        lease?.result?.('failed');
        return messages.sourceUnavailable;
      }
      const state = this.bi.status(origin, id);
      lease?.result?.(biProgressResult(state));
      return this.biReply(locale, id, state);
    }
    if (/^\/(?:publish|approve|reject|rollback|reactivate)(?:\s|$)/i.test(text)) return messages.ownerAction;
    const state = await this.bi.intake(row.id, origin, text, this.attachment(origin, message), signal, lease?.id, step => lease?.progress?.step(step));
    if (state === 'ready' || signal.aborted) return;
    lease?.result?.(biProgressResult(state));
    return this.biReply(locale, row.id, state);
  }

  private async chatMessage(row: Intake, owner: Destination, text: string, signal: AbortSignal, lease?: Lease, external = false) {
    const messages = channelText(this.locale(owner.agentId));
    if (!text.trim()) return messages.empty;
    const db = this.inbox.db;
    const binding = this.inbox.conversation(owner, owner.conversationKey);
    let session = this.sessions.sessions().find(({ id }) => id === binding?.session);
    if (/^\/ask(?:\s|$)/.test(text)) {
      const match = text.match(/^\/ask\s+(\S+)\s+([\s\S]+)$/);
      const input = match && parseAsk({ vault: match[1], question: match[2] });
      if (!input) return messages.askUsage;
      const result = !binding || session
        ? await this.chat.askKnowledge(input, AbortSignal.any([signal, AbortSignal.timeout(76_000)]), session, owner)
        : undefined;
      if (result?.state !== 'verified') return messages.askUnavailable;
      return result.citations.map(({ quote, sourceId, sourceVersion, passageID }) =>
        messages.citation(quote, `${sourceId} · ${sourceVersion} · ${passageID}`)).join('\n\n').slice(0, 4000);
    }
    if (session) {
      const previous = this.sessions.turns(session.id).at(-1);
      if (previous && previous.state !== 'verified' && previous.state !== 'failed' && previous.state !== 'cancelled') {
        const failed = db.prepare(`SELECT event_key FROM channel_inbound WHERE account_id=? AND conversation_key=?
          AND binding_revision=? AND lane='work' AND status='failed'`).all(owner.accountId, owner.conversationKey, owner.bindingRevision);
        if (failed.some(({ event_key }) => previous.id === turnId(owner.accountId, Number(event_key)))) session = undefined;
      }
    }
    if (!session) {
      session = await this.chat.create('inspector', undefined, undefined, owner);
      signal.throwIfAborted();
      this.inbox.rememberConversation(owner, owner.conversationKey, session.id);
    }
    const id = turnId(owner.accountId, row.id);
    const started = Date.now();
    const progress = lease?.progress;
    const unsubscribe = !external && progress && this.events?.watchHarness(session.upstreamID, event => {
      if (!signal.aborted && event.at >= started && (event.kind.startsWith('tool-') || event.kind === 'responding' ||
          event.kind === 'recovering') && this.chat.channelProgressDetails(session, owner)) progress.harness(event);
    });
    try {
      // A message to an external helper is sent as the owner wrote it; there is no /confirm step (DECISIONS 2026-11-30).
      await this.chat.submit(session, { id, text, attachments: [], workbook: false }, undefined, owner,
        lease && { ...lease, onWorkflowProgress: lines => progress?.workflow(lines) });
    } catch (error) {
      if (!external || !(error instanceof HttpError)) throw error;
      return messages.externalIssue(error.detail.code, String(error.detail.params?.name ?? ''), error.detail.text);
    } finally { if (unsubscribe) unsubscribe(); }
    return this.turnReply(session, id, owner, signal);
  }

  /** Allow or Deny on the buttons under a reply that asked to use a path outside the project: a turn that carries it. */
  private async pathAnswer(row: Intake, owner: Destination, runId: string, allow: boolean, signal: AbortSignal, lease?: Lease) {
    const locale = this.locale(owner.agentId);
    const answered = locale === 'en' ? 'This request was already answered or no longer exists.' : '這個要求已處理或不存在。';
    const binding = this.inbox.conversation(owner, owner.conversationKey);
    const session = this.sessions.sessions().find(({ id }) => id === binding?.session);
    const request = session && this.sessions.turn(session.id, runId)?.run.pathRequest;
    if (!session || !request || request.decision) return answered;
    const id = turnId(owner.accountId, row.id);
    const progress = lease?.progress;
    try {
      await this.chat.submit(session, { id, text: pathAnswerText(locale, request, allow), attachments: [], workbook: false,
        ...(allow ? { grantPath: request.path } : { denyPath: request.path }), pathAccess: request.access, pathRunId: runId }, undefined, owner,
        lease && { ...lease, onWorkflowProgress: lines => progress?.workflow(lines) });
    } catch (error) {
      // A stale button: the request was answered, or the assistant moved to an external helper since it asked.
      if (error instanceof HttpError && (error.detail.code === 'outside-path-request-missing' ||
        error.detail.code === 'external-path-request-missing')) return answered;
      throw error;
    }
    return this.turnReply(session, id, owner, signal);
  }

  private agentName(agentId: string, locale: ChannelLocale) {
    let name: string | undefined;
    try { name = this.sessions.agents().find(({ id }) => id === agentId)?.name; }
    catch { /* The name is a label only. */ }
    return name?.trim() || (locale === 'en' ? 'The assistant' : '助理');
  }

  async recoveredReply(row: Intake, signal: AbortSignal) {
    const owner = row.destination!;
    const mapping = this.inbox.conversation(owner, owner.conversationKey);
    const session = this.sessions.sessions(true).find(({ id }) => id === mapping?.session);
    if (session) return this.turnReply(session, turnId(owner.accountId, row.id), owner, signal);
  }

  private async turnReply(session: ReturnType<WebStore['sessions']>[number], id: string, owner: Destination, signal: AbortSignal) {
    const messages = channelText(this.locale(owner.agentId));
    const state = await this.chat.state(session);
    signal.throwIfAborted();
    const run = state.runs.find((item) => item.id === id);
    if (run?.state === 'cancelled') return messages.cancelled;
    // A Teams question a helper answered gets OEP's own line under the reply (owner decision 2026-12-12).
    const hint = run && 'externalTeamsHint' in run && run.externalTeamsHint
      ? teamsHintLine(run.externalTeamsHint.code, run.externalTeamsHint.helper, this.locale(owner.agentId)) : '';
    const withHint = (text: string) => hint ? text.slice(0, 4000 - hint.length - 2) + '\n\n' + hint : text;
    if (run?.state === 'failed') return withHint(run.errorDetail && this.sessions.get(id).external
      ? messages.externalIssue(run.errorDetail.code, String(run.errorDetail.params?.name ?? ''), run.errorDetail.text) : messages.failed);
    if (run?.state !== 'verified') return undefined;
    if (!state.messages) return undefined;
    const index = state.messages.findIndex((message) => message.id === this.sessions.get(id).submissionID);
    if (index < 0) return undefined;
    const result = [];
    for (const message of state.messages.slice(index + 1)) {
      if (message.role !== 'assistant') break;
      if (message.text.trim()) result.push(message.text);
    }
    const text = result.join('\n').slice(0, 4000);
    // A request to use a path outside the project gets its Allow and Deny buttons under the reply (2026-12-10).
    if (run.agentPathRequest && !run.agentPathRequest.decision) {
      const locale = this.locale(owner.agentId);
      return pathRequestReply(locale, this.agentName(owner.agentId, locale), run.id, run.agentPathRequest, text);
    }
    return withHint(text || messages.completed);
  }
}

export function biProgressResult(state: string | undefined): ProgressResult {
  if (state === 'awaiting_review') return 'review';
  if (state === 'scheduled' || state === 'pending_plugin') return 'saved';
  return 'failed';
}

export function intakeProgressResult({ state }: IntakeReceipt): ProgressResult {
  if (state === 'succeeded') return 'completed';
  if (state === 'interrupted' || state === 'running') return 'unverified';
  return state === 'failed' ? 'failed' : 'saved';
}

const linkHelp: Record<NonNullable<ReturnType<BiService['linkIssue']>>, string> = {
  unapproved: 'This link does not meet the approved public HTTPS source rules. Use a public HTTPS link or add UTF-8 text in the workbench.',
  'too-large': 'The source exceeds the download limit. HTML pages are limited to 2 MiB. Use a smaller page or add UTF-8 text in the workbench.',
  'not-text': 'This link did not return HTML or plain text. Use the article page or add UTF-8 text in the workbench.',
  unreachable: 'OEP could not reach or retrieve the page. Check that it opens publicly or add UTF-8 text in the workbench.',
  timeout: 'The page took too long to load. Check that it loads and try again, or add UTF-8 text in the workbench.',
};
