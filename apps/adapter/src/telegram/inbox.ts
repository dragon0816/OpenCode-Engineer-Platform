import { existsSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import { pathToFileURL } from 'node:url';
import { ChannelSpool } from '../channels/spool.ts';
import type { Binding, ChannelLocale, ChannelReply, Destination, InboundEnvelope, Lane } from '../channels/transport.ts';
import { channelText } from '../channels/catalog.ts';
import { verifyBiSourceOwners } from '../bi/source-ownership.ts';
import { checkTelegramSchema, legacyBinding, migrateTelegramSpool, telegramLane, topicKey } from './channel-migration.ts';
import type { Bot } from './channel-migration.ts';
import { TelegramProgressStore, type ProgressResult } from './progress.ts';

export { telegramInboxVersion } from './channel-migration.ts';
export type { Bot } from './channel-migration.ts';
export type { Lane } from '../channels/transport.ts';
export type Message = {
  from?: { id: number; is_bot?: boolean; first_name?: string; last_name?: string; username?: string };
  date?: number;
  chat: { id: number; type: string };
  message_thread_id?: number;
  message_id?: number;
  media_group_id?: string;
  reply_to_message?: { message_id: number };
  text?: string;
  caption?: string;
  callback?: string;
  document?: { file_id: string; file_name?: string; file_size?: number; mime_type?: string };
  photo?: { file_id: string; file_size?: number }[];
};
export type Update = { update_id: number; message?: Message;
  callback_query?: { id: string; from: Message['from']; message?: Message; data?: string } };
export type Intake = { bot: Bot; id: number; topic: number; payload: string; destination?: Destination };

function preflightSchema(path: string) {
  if (path === ':memory:' || !existsSync(path)) return;
  // The launcher and maintenance serialize access to the data root. Inspect any committed WAL
  // frames with a private index so rejecting a schema cannot checkpoint the WAL or update its SHM.
  const uri = pathToFileURL(path);
  uri.searchParams.set('vfs', process.platform === 'win32' ? 'win32-longpath-none' : 'unix-none');
  using db = new DatabaseSync(uri.href, { readOnly: true });
  db.exec('PRAGMA locking_mode=EXCLUSIVE');
  checkTelegramSchema(db);
}

export function telegramBatch(bot: Bot, owner: string, updates: Update[], checkpoint: string, now: number, legacy = true) {
  let next = Number(checkpoint || 0);
  const events: InboundEnvelope[] = [];
  for (const update of [...updates].sort((a, b) => a.update_id - b.update_id)) {
    if (!Number.isSafeInteger(update.update_id) || update.update_id < 0 || update.update_id === Number.MAX_SAFE_INTEGER) {
      throw new Error('Invalid Telegram update');
    }
    next = Math.max(next, update.update_id + 1);
    const eventKey = String(update.update_id);
    const callback = update.callback_query;
    const message = callback ? callback.message && { ...callback.message, from: callback.from } : update.message;
    const topic = message?.message_thread_id ?? 0;
    const authorized = message?.chat?.type === 'private' && String(message.chat.id) === owner &&
      String(message.from?.id) === owner && !message.from?.is_bot && Number.isSafeInteger(topic) && topic >= 0 &&
      (!callback || bot === 'main' && typeof callback.data === 'string' &&
        /^(?:oepwf:\d{1,16}:\d{1,2}|oepin:[a-f\d-]{36}:\d{1,2}|oeppath:[a-f\d-]{36}:[01]|oepcmd:[a-f\d-]{36}:[01])$/.test(callback.data));
    if (!authorized) {
      events.push({ eventKey, receivedAt: now, conversationKey: '', lane: 'work', reasonCode: 'unauthorized-update' });
      continue;
    }
    const { text, document, photo, caption } = message;
    const message_id = Number.isSafeInteger(message.message_id) && message.message_id! > 0 ? message.message_id : undefined;
    const date = Number.isSafeInteger(message.date) && message.date! > 0 && message.date! < 253402300800 ? message.date : undefined;
    const group = typeof message.media_group_id === 'string' && /^[\dA-Za-z_-]{1,80}$/.test(message.media_group_id) ? message.media_group_id : undefined;
    const replyId = message.reply_to_message?.message_id;
    const reply = Number.isSafeInteger(replyId) && replyId! > 0 ? { message_id: replyId! } : undefined;
    const conversationKey = legacy ? topicKey(topic) : `chat:${owner}:${topicKey(topic)}`;
    events.push({ eventKey, receivedAt: now, conversationKey, lane: telegramLane(bot, callback ? undefined : text),
      payload: callback ? { callback: callback.data } : { text, document, photo, caption, message_id, date,
        media_group_id: group, reply_to_message: reply, ...(photo && { from: { id: message.from!.id } }) } });
  }
  return { events, nextCheckpoint: String(next) };
}

export class TelegramInbox extends ChannelSpool {
  readonly db: DatabaseSync;
  readonly progress: TelegramProgressStore;

  constructor(path: string, recoverSending = true) {
    preflightSchema(path);
    const db = new DatabaseSync(path, { timeout: 5000 });
    super(db);
    this.db = db;
    this.progress = new TelegramProgressStore(db);
    try {
      checkTelegramSchema(db);
      db.exec('PRAGMA journal_mode=WAL; PRAGMA synchronous=FULL; PRAGMA foreign_keys=ON');
      this.transaction(() => {
        migrateTelegramSpool(db, path);
        verifyBiSourceOwners(db);
      });
      // A process can die after Telegram accepts a send and before SQLite records the reply.
      if (recoverSending) {
        this.recoverSending();
        this.progress.recover();
      }
    } catch (error) {
      db.close();
      throw error;
    }
  }

  offset(bot: Bot) {
    return Number(this.checkpoint(legacyBinding(bot).accountId));
  }

  admit(bot: Bot, owner: string, updates: Update[], now = Date.now()) {
    const binding = legacyBinding(bot);
    const checkpoint = this.checkpoint(binding.accountId);
    const { events, nextCheckpoint } = telegramBatch(bot, owner, updates, checkpoint, now);
    this.admitBatch(binding, events, nextCheckpoint, now, checkpoint);
  }

  next(bot: Bot, lane: Lane, now: number) {
    const row = this.nextInbound(legacyBinding(bot), lane, now);
    if (!row) return;
    return { bot, id: Number(row.eventKey), topic: Number(row.conversationKey.slice('topic:'.length)),
      payload: row.payload, started: row.started, attempts: row.attempts };
  }

  nextBound(bot: Bot, binding: Binding, lane: Lane, now: number, ordered = false) {
    const row = this.nextInbound(binding, lane, now, ordered);
    if (!row) return;
    const { conversationKey } = row;
    return { bot, id: Number(row.eventKey), topic: Number(conversationKey.split(':').at(-1)), payload: row.payload,
      started: row.started, attempts: row.attempts, destination: { ...binding, conversationKey } };
  }

  attempt(row: Intake, now: number, due: number) {
    this.attemptInbound({ accountId: row.destination?.accountId ?? legacyBinding(row.bot).accountId, eventKey: String(row.id) }, now, due);
  }

  handOff(row: Intake, id: string, now: number) {
    const owner = row.destination!;
    const result = this.db.prepare(`UPDATE channel_inbound SET status='handed_off',work_id=?,
      first_attempt_at=COALESCE(first_attempt_at,?),attempts=attempts+1
      WHERE account_id=? AND binding_revision=? AND agent_id=? AND event_key=? AND status='pending'`)
      .run(id, now, owner.accountId, owner.bindingRevision, owner.agentId, String(row.id));
    if (!result.changes) throw new Error('Telegram work no longer matches its intake record');
  }

  receipt(destination: Destination, event: number, workId: string) {
    return this.db.prepare(`SELECT status,payload FROM channel_inbound WHERE account_id=? AND binding_revision=?
      AND agent_id=? AND conversation_key=? AND event_key=? AND work_id=?`)
      .get(destination.accountId, destination.bindingRevision, destination.agentId, destination.conversationKey, String(event), workId);
  }

  album(destination: Destination, group: string) {
    return this.db.prepare(`SELECT event_key AS id, received_at AS received, payload FROM channel_inbound
      WHERE account_id=? AND binding_revision=? AND agent_id=? AND conversation_key=?
      AND json_extract(payload, '$.media_group_id')=? AND json_type(payload, '$.photo')='array' ORDER BY rowid LIMIT 11`)
      .all(destination.accountId, destination.bindingRevision, destination.agentId, destination.conversationKey, group)
      .map(row => ({ id: Number(row.id), received: Number(row.received), message: JSON.parse(String(row.payload)) as Message }));
  }

  relatedMessage(destination: Destination, messageId: number) {
    const result = this.db.prepare(`SELECT i.event_key AS id, i.payload FROM channel_inbound i
      WHERE i.account_id=? AND i.binding_revision=? AND i.agent_id=? AND i.conversation_key=? AND
      (json_extract(i.payload, '$.message_id')=? OR i.event_key IN (SELECT substr(o.effect_key, 8) FROM channel_outbound o
        WHERE o.account_id=i.account_id AND o.binding_revision=i.binding_revision AND o.agent_id=i.agent_id
        AND o.conversation_key=i.conversation_key AND o.state='sent' AND o.provider_receipt=? AND o.effect_key GLOB 'update-*')) LIMIT 1`)
      .get(destination.accountId, destination.bindingRevision, destination.agentId, destination.conversationKey, messageId, String(messageId));
    if (result) return { id: Number(result.id), message: JSON.parse(String(result.payload)) as Message };
  }

  receivedAt(accountId: string, event: number) {
    return Number(this.db.prepare('SELECT received_at FROM channel_inbound WHERE account_id=? AND event_key=?')
      .get(accountId, String(event))?.received_at ?? Date.now());
  }

  handedOffWork() {
    return this.db.prepare("SELECT work_id AS id FROM channel_inbound WHERE status='handed_off' AND work_id IS NOT NULL").all();
  }

  reschedule(destination: Destination, event: number, workId: string, due: number, limit: number) {
    return Boolean(this.db.prepare(`UPDATE channel_inbound SET attempts=attempts+1,due_at=? WHERE
      account_id=? AND agent_id=? AND binding_revision=? AND conversation_key=? AND event_key=?
      AND work_id=? AND status='handed_off' AND attempts<?`).run(due, destination.accountId, destination.agentId,
      destination.bindingRevision, destination.conversationKey, String(event), workId, limit).changes);
  }

  notify(bot: Bot, id: string, topic: number, text: string, locale: ChannelLocale = 'zh-TW') {
    this.enqueueOutbound({ ...legacyBinding(bot), conversationKey: topicKey(topic), effectKey: id, locale, text });
  }

  notifyReviews(intents: readonly { review?: unknown; destination?: unknown; sourceKey?: unknown; origin?: unknown }[], locale: ChannelLocale = 'zh-TW') {
    const find = this.db.prepare(`SELECT account_id AS accountId, conversation_key AS conversationKey,
      binding_revision AS bindingRevision, agent_id AS agentId FROM bi_source_ownership
      WHERE source_key=? AND origin='telegram' AND agent_id='bi'`);
    for (const { review, destination: receipt, sourceKey, origin } of intents) {
      if (typeof review !== 'string' || origin && origin !== 'telegram' && origin !== 'legacy') continue;
      const destination = typeof sourceKey === 'string' ? find.get(sourceKey) as Destination | undefined : undefined;
      if ((origin === 'telegram' || receipt) && (!destination || receipt !== JSON.stringify(destination))) continue;
      const message = { effectKey: 'review-' + review, text: channelText(locale).published, locale };
      // Historical intents without a known destination used the original BI bot's default topic.
      this.enqueueOutbound({ ...(destination ?? { ...legacyBinding('bi'), conversationKey: topicKey(0) }), ...message });
    }
  }

  hasDelivery(destination: Destination, effectKey: string) {
    return Boolean(this.db.prepare(`SELECT 1 FROM channel_outbound WHERE account_id=? AND conversation_key=?
      AND binding_revision=? AND agent_id=? AND effect_key=?`).get(destination.accountId, destination.conversationKey,
      destination.bindingRevision, destination.agentId, effectKey));
  }

  resend(bot: unknown, id: unknown) {
    if ((bot !== 'main' && bot !== 'bi') || typeof id !== 'string') throw new Error('Delivery is unavailable for resend');
    this.retryOutbound(legacyBinding(bot).accountId, id);
  }

  complete(row: Intake, reply: ChannelReply, failed = false, locale: ChannelLocale = 'zh-TW', workId?: string,
    result: ProgressResult = failed ? 'failed' : 'completed', progressText?: string) {
    const destination = row.destination ?? { ...legacyBinding(row.bot), conversationKey: topicKey(row.topic) };
    this.completeInbound(String(row.id), { ...destination, effectKey: 'update-' + row.id, locale,
      ...(typeof reply === 'string' ? { text: reply } : reply) }, failed, workId,
    () => {
      try { this.progress.finish(destination.accountId, row.id, locale, result, progressText); }
      catch { /* Preserve the normal durable reply when activity is unavailable. */ }
    });
  }

  conversation(binding: Binding, conversationKey: string) {
    return this.db.prepare(`SELECT session_id AS session FROM channel_conversations
      WHERE account_id=? AND conversation_key=? AND binding_revision=? AND agent_id=?`)
      .get(binding.accountId, conversationKey, binding.bindingRevision, binding.agentId);
  }

  rememberConversation(binding: Binding, conversationKey: string, session: string) {
    this.db.prepare(`INSERT INTO channel_conversations VALUES (?,?,?,?,?)
      ON CONFLICT(account_id,conversation_key,binding_revision) DO UPDATE SET session_id=excluded.session_id
      WHERE channel_conversations.agent_id=excluded.agent_id`)
      .run(binding.accountId, conversationKey, binding.bindingRevision, binding.agentId, session);
  }
}
