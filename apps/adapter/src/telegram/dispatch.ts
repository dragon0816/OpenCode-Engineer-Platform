import { channelText } from '../channels/catalog.ts';
import type { ChannelLocale, ChannelReply, Destination } from '../channels/transport.ts';
import type { ChatService } from '../http/chat.ts';
import type { Dispatcher } from '../runs/dispatcher.ts';
import type { WorkItem } from '../runs/work-items.ts';
import type { TelegramAccounts } from './accounts.ts';
import type { Intake, Message, TelegramInbox } from './inbox.ts';
import { maxWorkAttempts, retryInterval } from './poller.ts';
import { biProgressResult, commandCallback, intakeProgressResult, pathCallback, turnId } from './router.ts';
import type { TelegramRouter } from './router.ts';
import { TurnProgress, type ProgressResult } from './progress.ts';

type IntakeKey = { bot: Intake['bot']; id: number; topic: number; destination: Destination };
const kind = 'telegram-inbound';

export function dispatchTelegram(dispatcher: Dispatcher, inbox: TelegramInbox, chat: ChatService, router: TelegramRouter,
  accounts: TelegramAccounts, locale: (agentId: string) => ChannelLocale, redact: (text: string) => string,
  messageTrigger: (agentId: string) => boolean = () => true) {
  const envelope = (item: WorkItem) => item.payload.intake as IntakeKey;
  const receipt = (item: WorkItem) => {
    const { destination, id } = envelope(item);
    return inbox.receipt(destination, id, item.id);
  };
  const connection = (item: WorkItem) => {
    const { accountId, bindingRevision, agentId } = envelope(item).destination;
    const live = accounts.connections.get(accountId);
    if (live?.account.bindingRevision === bindingRevision && live.account.agentId === agentId) return live;
  };
  const rowFor = (item: WorkItem, payload = ''): Intake => ({ ...envelope(item), payload });
  const finish = (item: WorkItem, reply: ChannelReply, failed = false, result?: ProgressResult, progress?: TurnProgress) => {
    // The durable reply can be reconstructed before the account has reverified.
    const safe = (text: string) => redact(connection(item)?.redact(text) ?? text).replace(/\b\d+:[A-Za-z0-9_-]{20,}\b/g, '[已遮蔽]');
    const output = typeof reply === 'string' ? safe(reply) : { ...reply, text: safe(reply.text), buttons: reply.buttons?.map(row =>
      row.map(button => ({ ...button, text: safe(button.text) }))) };
    inbox.complete(rowFor(item), output, failed, locale(item.agentId), item.id, result, result && progress?.finish(result));
  };
  const deadline = (item: WorkItem) => finish(item, channelText(locale(item.agentId)).deadline(envelope(item).id), true,
    item.state === 'cancelled' ? 'cancelled' : 'failed');

  dispatcher.register(kind, {
    available(item) {
      const saved = receipt(item);
      if (!connection(item) || saved?.status !== 'handed_off') return false;
      if (envelope(item).bot !== 'bi') return true;
      const { text, document, photo } = JSON.parse(String(saved.payload)) as Message;
      return Boolean(document || photo || router.bi.intakeAvailable(text ?? ''));
    },
    retryBeforeStart(item, now) {
      const { destination, id } = envelope(item);
      const due = Math.min(item.expiresAt!, now + retryInterval);
      if (due > now && inbox.reschedule(destination, id, item.id, due, maxWorkAttempts)) return due;
    },
    async execute(item, start, stop) {
      const saved = receipt(item);
      const live = connection(item);
      if (!saved || !live) return { state: 'failed', reason: 'channel-unavailable' };
      if (!messageTrigger(item.agentId)) {
        finish(item, locale(item.agentId) === 'en' ? 'This assistant has paused incoming messages.' : '這個智能體已暫停接收訊息。', true);
        return { state: 'failed', reason: 'channel-unavailable' };
      }
      // A chat turn has no deadline once it starts (owner decision 2026-12-01): OpenCode or the helper decides when to give
      // up, and the owner can stop it. Other Telegram work (knowledge /ask, BI intake, plugin intake, Workflows) keeps the
      // intake deadline.
      const budget = item.runId ? undefined : AbortSignal.timeout(Math.max(0, item.expiresAt! - Date.now()));
      const signal = AbortSignal.any([...budget ? [budget] : [], stop, live.stop.signal]);
      const { bot, id, destination } = envelope(item);
      const progress = new TurnProgress(locale(item.agentId), text => inbox.progress.update(destination.accountId, id, text));
      progress.step(bot === 'bi' || item.payload.pluginIntake === true ? 'receive' : 'think');
      if (!item.runId) start();
      let reply: ChannelReply | undefined;
      let result: ProgressResult = 'completed';
      try {
        reply = await router.handle(rowFor(item, String(saved.payload)), signal, {
          id: item.id, start, signal, progress, pluginIntake: item.payload.pluginIntake === true,
          salesNote: item.payload.salesNote === true, result: state => { result = state; },
        });
      } catch (error) {
        if (!budget?.aborted || !item.runId || !await chat.recoverTurn(item)) throw error;
        deadline(item);
        return { state: 'timed_out', reason: 'channel-deadline' };
      }
      if (budget?.aborted && reply !== undefined) {
        const savedReply = item.payload.salesNote === true
          ? router.salesNotes?.recover(destination, id, JSON.parse(String(saved.payload)) as Message) : undefined;
        if (savedReply !== undefined) {
          finish(item, savedReply, false, 'completed', progress);
          return { state: 'succeeded' };
        }
        deadline(item);
        return { state: 'timed_out', reason: 'channel-deadline' };
      }
      if (reply === undefined) {
        if (item.runId) return { state: 'indeterminate', reason: 'channel-turn-unverified' };
        deadline(item);
        return { state: 'failed', reason: 'channel-handler-incomplete' };
      }
      const run = item.runId && chat.workRunState(item);
      if (run === 'cancelled' || run === 'failed') result = run;
      finish(item, reply, false, result, progress);
      return { state: run === 'cancelled' || run === 'failed' ? run : 'succeeded' };
    },
    async recover(item) {
      const saved = receipt(item);
      if (saved?.status === 'handled' || saved?.status === 'failed') {
        return { state: saved.status === 'handled' ? 'succeeded' : 'failed' };
      }
      if (item.runId) {
        const outcome = await chat.recoverTurn(item);
        if (outcome && item.state === 'running') {
          const reply = await router.recoveredReply(rowFor(item), AbortSignal.timeout(10_000));
          if (reply !== undefined) {
            finish(item, reply, false, outcome.state === 'succeeded' ? 'completed' : outcome.state === 'cancelled' ? 'cancelled' : 'failed');
            return outcome;
          }
        }
      } else if (item.state === 'running' && saved && item.payload.salesNote === true) {
        const { destination, id } = envelope(item);
        const reply = router.salesNotes?.recover(destination, id, JSON.parse(String(saved.payload)) as Message);
        if (reply !== undefined) {
          finish(item, reply, false, 'completed');
          return { state: 'succeeded' };
        }
      } else if (item.state === 'running' && saved && item.payload.pluginIntake === true) {
        const { id, destination } = envelope(item);
        const { callback } = JSON.parse(String(saved.payload)) as Message;
        const landed = router.recoverIntake(destination, id, callback);
        if (landed) {
          finish(item, router.intakeReply(locale(item.agentId), landed), false, intakeProgressResult(landed));
          return { state: 'succeeded' };
        }
      } else if (item.state === 'running' && typeof item.payload.sourceId === 'number') {
        const state = router.bi.recover(item.payload.sourceId, item.id);
        if (state) {
          finish(item, router.biReply(locale(item.agentId), item.payload.sourceId, state), false, biProgressResult(state));
          return { state: 'succeeded' };
        }
      }
    },
    canResolve: (item, outcome) => item.runId ? chat.canResolveTurn(item, outcome) :
      Promise.resolve(outcome !== 'succeeded' || typeof item.payload.sourceId === 'number' &&
        Boolean(router.bi.recover(item.payload.sourceId, item.id))),
    resolved(item, outcome) {
      if (item.runId) chat.resolveTurn(item, outcome);
      if (typeof item.payload.sourceId === 'number' && outcome !== 'succeeded') router.bi.stopUnverified(item.payload.sourceId, item.id);
      if (outcome === 'succeeded') finish(item, channelText(locale(item.agentId)).completed);
      else if (outcome === 'cancelled') finish(item, channelText(locale(item.agentId)).cancelled, true, 'cancelled');
      else deadline(item);
    },
    expired: deadline,
  });

  function handoff(row: Intake, now: number, expiresAt: number) {
    const { bot, id, topic, destination } = row;
    if (!destination) throw new Error('Missing verified Telegram binding');
    const message = JSON.parse(row.payload) as Message;
    const text = message.text ?? '';
    const ask = bot === 'main' && /^\/ask(?:\s|$)/.test(text);
    const status = bot === 'bi' && /^\/status(?:\s|$)/.test(text.trim());
    const supplement = bot === 'bi' && /^\/supplement(?:\s|$)/.test(text.trim());
    const sourceId = bot === 'bi' && !status ? supplement ? Number(text.trim().match(/^\/supplement\s+(\d+)\s+/)?.[1]) : id : undefined;
    // Allow or Deny on an outside-path request is a chat turn (2026-12-10): it has no deadline once it starts.
    const pathAnswer = bot === 'main' && Boolean(pathCallback(message.callback) || commandCallback(message.callback));
    const workflowForm = bot === 'main' && !pathAnswer && router.workflows?.wants(destination, text);
    const salesNote = bot === 'main' && !pathAnswer && !workflowForm && router.salesNotes?.wants(destination, message) === true;
    const pluginIntake = bot === 'main' && !pathAnswer && !workflowForm && !salesNote && router.wantsIntake(destination, message);
    const run = bot === 'main' && !ask && !salesNote && !pluginIntake && (text.trim() || pathAnswer) && !workflowForm
      ? { store: 'channel' as const, id: turnId(destination.accountId, id) } : undefined;
    const item = dispatcher.enqueue({
      agentId: destination.agentId, source: 'direct', sourceKey: JSON.stringify(['telegram', destination.accountId, id]),
      effectClass: ask || status ? 'verified_read' : 'write',
      // For a chat turn this only bounds the wait before it starts.
      expiresAt, run,
      payload: { kind, intake: { bot, id, topic, destination }, pluginIntake, ...(salesNote && { salesNote }),
        sourceId: Number.isSafeInteger(sourceId) ? sourceId : undefined,
        serialKey: JSON.stringify(['telegram', destination.accountId, destination.conversationKey, destination.bindingRevision]) },
    });
    inbox.handOff(row, item.id, now);
    new TurnProgress(locale(item.agentId), text => inbox.progress.begin(destination, id, text))
      .step(bot === 'bi' || pluginIntake ? 'receive' : 'think', now);
    if (item.state === 'timed_out') deadline(item);
  }

  function reconcile() {
    for (const { id } of inbox.handedOffWork()) {
      const item = dispatcher.items.get(String(id));
      if (!item || item.payload.kind !== kind) continue;
      if (item.state === 'failed' || item.state === 'timed_out' || item.state === 'cancelled') deadline(item);
      else if (item.state === 'succeeded' && item.reasonCode === 'owner-resolved') {
        finish(item, channelText(locale(item.agentId)).completed);
      } else if (item.state === 'indeterminate') {
        const { destination, id: event } = envelope(item);
        inbox.progress.finish(destination.accountId, event, locale(item.agentId), 'unverified');
      }
    }
  }

  return { handoff, reconcile };
}
