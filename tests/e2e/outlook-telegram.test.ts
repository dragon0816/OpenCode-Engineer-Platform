// The owner's Outlook tools in the owner's Telegram chats (owner decision 2026-12-11). The Telegram chat service is a
// separate ChatService; before this fix it never received the Outlook driver, so Telegram turns had no oep_outlook_* tools.
// With a synthetic Telegram bot and the fake Outlook driver (synthetic fixtures only; no real Outlook, no real bot):
// - a Telegram owner turn of the main assistant runs search (with a continuation) → threads → draft (To filled, not sent)
//   → an explicit send request, and every call carries the Telegram conversation, the channel origin and the caller;
// - the negation rule and the draft scope still apply: a desktop draft cannot be sent from Telegram;
// - Outlook closed gives the turn the clear outlook-not-running message;
// - updates from another user, a group or a bot never become turns;
// - the read, calendar and send switches decide which Outlook tools a Telegram turn gets;
// - a Telegram turn of another Gateway assistant gets them too.
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { existsSync, mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';
import { setTimeout as delay } from 'node:timers/promises';
import { DatabaseSync } from 'node:sqlite';
import { startAdapter } from '../../apps/adapter/src/main.ts';
import { OutlookError, OutlookMail, outlookMessages, outlookSentLog, type OutlookTurn } from '../../apps/adapter/src/runs/outlook-mail.ts';
import type { Update } from '../../apps/adapter/src/telegram/inbox.ts';
import { TelegramApi } from '../../apps/adapter/src/telegram/poller.ts';
import { startRuntime } from '../../apps/launcher/src/runtime.ts';
import { until } from '../../scripts/phase0/probe-http.ts';
import { completion, toolCall, type WireRequest } from './synthetic-completion.ts';
import { dataDirectory } from './test-data.ts';
import { waitForFixtureBroker, webAPI } from './web-api.ts';
import { FakeOutlookDriver, syntheticNow } from '../fixtures/outlook/fake-driver.ts';

type Json = Record<string, any>;
const text = (content: unknown) => typeof content === 'string' ? content : JSON.stringify(content);

/** The tool's JSON result inside the tool message, whichever text or MCP content wrapping OpenCode gave it. */
function toolJson(content: unknown): Json {
  let value: unknown = content;
  for (let step = 0; step < 6; step++) {
    if (typeof value === 'string') {
      try { value = JSON.parse(value); continue; } catch { break; }
    }
    if (Array.isArray(value)) { value = value.map(part => (part as Json)?.text ?? '').join(''); continue; }
    if (value && typeof value === 'object' && Array.isArray((value as Json).content)) { value = (value as Json).content; continue; }
    break;
  }
  return value as Json;
}

/** A synthetic Telegram bot for the owner's private chat: the updates the test queues and the replies the bot sends. */
const owner = 5151;
const telegramToken = 'OEP_TELEGRAM_SAMPLE_BOT_TOKEN';
const updates: Update[] = [];
const deliveries: string[] = [];
class SyntheticTelegram extends TelegramApi {
  override async call<T>(method: string, payload: unknown): Promise<T> {
    if (method === 'getMe') return { id: 84, is_bot: true, username: 'SyntheticOutlookBot' } as T;
    if (method === 'getUpdates') {
      const batch = updates.filter(({ update_id }) => update_id >= Number((payload as { offset?: number }).offset ?? 0));
      if (!batch.length) await delay(50);
      return batch as T;
    }
    if (method === 'sendMessage') deliveries.push((payload as { text: string }).text);
    if (method === 'sendMessage' || method === 'editMessageText') return { message_id: deliveries.length + 1 } as T;
    return true as T;
  }
}
const telegram = {
  readCredentials: (names: string[]) => Object.fromEntries(names.map((name) => [name, name === telegramToken ? '84:' + randomUUID() :
    name === 'OEP_TELEGRAM_ALLOWED_USER_ID' ? String(owner) : undefined])),
  createApi: (value: string) => new SyntheticTelegram(value),
};

const outlookNames = ['oep_outlook_calendar', 'oep_outlook_draft', 'oep_outlook_read', 'oep_outlook_reply_draft', 'oep_outlook_search',
  'oep_outlook_send', 'oep_outlook_threads'];
const threadRequest = '幫我在outlook找有關於Siguard的mail thread，並且把各mail thread 的最後一封信件attached到草稿，並且填好收件人 ' +
  'Synthetic Recipient <recipient@example.com>';

test('the owner\'s Telegram turns get the Outlook tools under the Outlook switches, with every send protection', { timeout: 300_000 }, async () => {
  const alias = 'synthetic-outlook-telegram';
  const root = join(dataDirectory(), 'outlook-telegram');
  mkdirSync(root, { recursive: true });
  const driver = new FakeOutlookDriver({ siguard: true });
  // Every Outlook call's turn as OEP passed it, to show Telegram turns carry a conversation and a caller.
  const calls: { tool: string; turn: Omit<OutlookTurn, 'ownerText' | 'previousText'> }[] = [];
  const invoke = OutlookMail.prototype.invoke;
  OutlookMail.prototype.invoke = function (tool, args, turn, signal) {
    calls.push({ tool, turn: { origin: turn.origin, conversation: turn.conversation, turn: turn.turn, caller: turn.caller } });
    return invoke.call(this, tool, args, turn, signal);
  };
  // The Outlook tools offered on the first model request of each marked owner message, and the model's view of results.
  const offered = new Map<string, string[]>();
  const results = new Map<string, Json[]>();
  const seenUser: string[] = [];
  let desktopDraft = '';
  let continuation = '';
  let telegramDraft = '';
  const answer = (model: string, content: string) => completion(model, [{ role: 'assistant', content }], 'stop');
  const synthetic: typeof fetch = async (target, init) => {
    if (String(target).endsWith('/models') || init?.method === 'GET') return Response.json({ object: 'list', data: [{ id: alias }] });
    const raw = String(init?.body);
    if (raw.includes('Reply with exactly OEP-READY.')) return Response.json({ choices: [{ message: { content: 'OEP-READY' }, finish_reason: 'stop' }] });
    const body = JSON.parse(raw) as WireRequest;
    const user = text(body.messages.findLast(message => message.role === 'user')?.content);
    seenUser.push(user);
    const latest = body.messages.findLastIndex(message => message.role === 'user');
    const tools = body.messages.slice(latest).filter(message => message.role === 'tool');
    const done = tools.map(message => toolJson(message.content));
    const rawResult = () => text(tools.at(-1)?.content).slice(0, 2000);
    const names = (body.tools ?? []).map(tool => tool.function?.name ?? '').filter(name => name.startsWith('oep_outlook_')).sort();
    const marker = /\b(DESK-DRAFT|TG-PLAIN|TG-SEARCH|TG-MORE|TG-THREADS|TG-NEGATED|TG-SEND|TG-DESKTOP-DRAFT|TG-DOWN|TG-SWITCH-\w+|TG-ASSISTANT|TG-SENTINEL)\b/
      .exec(user)?.[1];
    if (!marker) return answer(body.model, 'Synthetic default');
    if (!done.length) offered.set(marker, names);
    else results.set(marker, done);
    const step = (tool: string, args: Json) => completion(body.model, toolCall(0, 'call_' + marker.toLowerCase().replace(/-/g, '_') +
      '_' + done.length, tool, args), 'tool_calls');
    const reply = (content: string) => answer(body.model, marker + ' ' + content);
    switch (marker) {
      case 'DESK-DRAFT':
        if (!done.length) return step('oep_outlook_draft', { to: ['desk@example.com'], subject: 'Desktop draft', body: 'Saved on the desktop.' });
        desktopDraft = String(done[0].id ?? '');
        return reply(JSON.stringify(done[0]).slice(0, 300));
      case 'TG-SEARCH':
        if (!done.length) return step('oep_outlook_search', { keyword: 'Siguard', range: 'last-365-days' });
        continuation = String(done[0].continuation ?? '');
        return reply(`rows ${done[0].messages?.length ?? 0} partial ${Boolean(done[0].partial)}`);
      case 'TG-MORE':
        if (!done.length) return step('oep_outlook_search', { continuation });
        return reply(done[0].isError ? 'ERROR ' + done[0].error : `rows ${done[0].messages?.length ?? 0}`);
      case 'TG-THREADS':
        if (done.length === 0) return step('oep_outlook_threads', { keyword: 'Siguard', account: 'all' });
        if (done.length === 1) {
          return step('oep_outlook_draft', { to: ['Synthetic Recipient <recipient@example.com>'], subject: 'Siguard mail threads',
            body: 'Latest message of each thread attached.', attach: (done[0].threads as Json[]).map(thread => thread.latestId) });
        }
        telegramDraft = String(done[1].id ?? '');
        return reply(`threads ${done[0].threadCount} recipients ${done[1].recipients} attachments ${done[1].attachments} sent ${done[1].sent}`);
      case 'TG-NEGATED':
      case 'TG-SEND':
        if (!done.length) return step('oep_outlook_send', { draft: telegramDraft });
        return reply(rawResult());
      case 'TG-DOWN':
        if (!done.length) return step('oep_outlook_search', { keyword: 'Siguard' });
        return reply(rawResult());
      case 'TG-DESKTOP-DRAFT':
        if (!done.length) return step('oep_outlook_send', { draft: desktopDraft });
        return reply(rawResult());
      default:
        return reply('ok');
    }
  };
  const runtime = await startRuntime(root, { url: 'http://example.invalid/v1', alias, key: randomUUID(), fetch: synthetic, isolatedJob: true },
    join(root, 'profile'));
  try {
    const app = await startAdapter(root, runtime, () => {}, true, undefined, telegram, undefined, undefined, undefined,
      { builtinGateway: null, outlook: { driver, now: () => syntheticNow, timeZone: 'Asia/Taipei' } });
    try {
      const api = await webAPI(app.pairURL());
      const json = async (response: Response, status = 200) => {
        const body = await response.json() as Json;
        assert.equal(response.status, status, JSON.stringify(body));
        return body;
      };

      // A paired desktop turn of the main assistant saves a draft to an address the owner typed there.
      using ledger = new DatabaseSync(join(root, 'web.sqlite'), { readOnly: true });
      const runState = ledger.prepare('SELECT state FROM runs WHERE id=?');
      const { id: session } = await json(await api.post('/api/sessions', {}), 201);
      await waitForFixtureBroker(runtime.client, join(root, 'model-work', session));
      const desktopTurn = randomUUID();
      await json(await api.post(`/api/sessions/${session}/turns`, { id: desktopTurn,
        text: 'DESK-DRAFT 幫我存一封草稿給 desk@example.com', attachments: [], workbook: false }), 202);
      await until(async () => {
        const state = String(runState.get(desktopTurn)?.state);
        assert.ok(!['failed', 'cancelled', 'indeterminate'].includes(state), state);
        return state === 'verified' || undefined;
      }, 120_000);
      assert.match(desktopDraft, /^m[a-f\d]+$/, 'the desktop draft was saved');
      assert.equal(calls.at(-1)?.turn.origin, 'web');

      // The synthetic bot is bound to the main assistant.
      const bound = (await json(await api.post('/api/settings/channels', { action: 'bind', confirmed: true, credentialRef: telegramToken,
        agentId: 'main' }))).accounts.find(({ agentId, state }: Json) => agentId === 'main' && state === 'enabled');
      assert.ok(bound, 'the synthetic bot is bound to the main assistant');
      let updateId = 1;
      const push = (message: Json) => { updates.push({ update_id: updateId, message: { message_id: updateId,
        date: Math.floor(Date.now() / 1000), ...message } } as Update); updateId += 1; };
      const telegramTurn = async (message: string) => {
        const marker = message.split(' ')[0];
        const before = deliveries.length;
        push({ chat: { id: owner, type: 'private' }, from: { id: owner }, text: message });
        try { return await until(async () => deliveries.slice(before).find(reply => reply.includes(marker + ' ')), 90_000); }
        catch (error) {
          throw new Error(`no Telegram reply to ${marker}; Outlook tools offered: ${JSON.stringify(offered.get(marker))}; ` +
            `replies: ${JSON.stringify(deliveries.slice(before))}`, { cause: error });
        }
      };

      const plain = await telegramTurn('TG-PLAIN 你好');
      assert.match(plain, /TG-PLAIN ok/);
      assert.deepEqual(offered.get('TG-PLAIN'), [], 'a plain Telegram turn has no Outlook tools');

      // search → continuation → threads → draft, in the owner's Telegram chat.
      driver.partialAfter = 2;
      const searched = await telegramTurn('TG-SEARCH 在outlook找有關 Siguard 的信');
      assert.deepEqual(offered.get('TG-SEARCH'), outlookNames, 'a mail question over Telegram brings every Outlook tool');
      assert.match(searched, /TG-SEARCH rows 2 partial true/);
      assert.match(continuation, /^c[a-f\d]{12}$/);
      const more = await telegramTurn('TG-MORE 再給我下一批信');
      assert.match(more, /TG-MORE rows \d+/, 'a continuation from an earlier Telegram turn of the same chat works');
      driver.partialAfter = undefined;
      const threaded = await telegramTurn('TG-THREADS ' + threadRequest);
      assert.match(threaded, /TG-THREADS threads 6 recipients 1 attachments 6 sent false/);
      assert.equal(driver.newDrafts.length, 2);
      assert.deepEqual(driver.newDrafts[1].to, [{ name: 'Synthetic Recipient', address: 'recipient@example.com' }]);
      assert.deepEqual([driver.sent.length, driver.sentDrafts.length], [0, 0], 'saving a draft sends nothing');

      // Every Telegram Outlook call carries the Telegram conversation, the channel origin and the main assistant.
      const telegramCalls = calls.filter(call => call.turn.origin === 'channel');
      assert.deepEqual(telegramCalls.map(call => call.tool), ['search', 'search', 'threads', 'draft']);
      const conversations = new Set(telegramCalls.map(call => call.turn.conversation));
      assert.equal(conversations.size, 1);
      const [conversation] = conversations;
      assert.ok(conversation && conversation !== session, 'a non-empty Telegram conversation of its own');
      assert.ok(telegramCalls.every(call => call.turn.caller === 'main' && call.turn.turn));

      // The negation rule: the model tries to send although the owner said not to.
      const negated = await telegramTurn('TG-NEGATED 先不要寄出這封草稿');
      assert.match(negated, /outlook-send-refused/);
      assert.match(negated, /no-send-request/);
      assert.equal(driver.sentDrafts.length, 0);

      // A desktop draft cannot be sent from Telegram: its recipients were typed in another conversation and origin.
      const crossed = await telegramTurn('TG-DESKTOP-DRAFT 把 Desktop draft 這封草稿寄出');
      assert.match(crossed, /outlook-send-refused/);
      assert.match(crossed, /recipient-not-from-owner/);
      assert.match(crossed, /desk@example\.com/);
      assert.equal(driver.sentDrafts.length, 0);

      // The owner's explicit send request sends the Telegram draft to the address the owner typed.
      const sent = await telegramTurn('TG-SEND 把剛剛那封 Siguard 草稿寄出');
      assert.match(sent, /"sent":true/);
      assert.deepEqual(driver.sentDrafts.map(ref => ref.entryId), [driver.newDrafts[1].ref.entryId]);
      assert.deepEqual(driver.sendDraftExpected, [['recipient@example.com']]);
      assert.equal(driver.sent.length, 0);
      assert.ok(existsSync(outlookSentLog(join(root, 'plugins'))) || existsSync(outlookSentLog(root)), 'the send is logged');

      // Outlook closed: the Telegram turn gets the clear message in English and zh-TW to answer the owner with.
      driver.failure = new OutlookError('outlook-not-running');
      const down = await telegramTurn('TG-DOWN 在outlook找 Siguard 的信');
      driver.failure = undefined;
      assert.match(down, /outlook-not-running/);
      assert.ok(down.includes(outlookMessages['outlook-not-running']['zh-TW']), down);

      // Another user, a group and a bot never start a turn; the owner's next message is answered.
      push({ chat: { id: 9191, type: 'private' }, from: { id: 9191 }, text: 'TG-STRANGER 在outlook找 Siguard 的信' });
      push({ chat: { id: -100777, type: 'group' }, from: { id: owner }, text: 'TG-GROUP 在outlook找 Siguard 的信' });
      push({ chat: { id: owner, type: 'private' }, from: { id: owner, is_bot: true }, text: 'TG-BOT 在outlook找 Siguard 的信' });
      const outlookBefore = calls.length;
      assert.match(await telegramTurn('TG-SENTINEL 你好'), /TG-SENTINEL ok/);
      assert.ok(!seenUser.some(user => /TG-(?:STRANGER|GROUP|BOT)\b/.test(user)), 'no model request for another user, a group or a bot');
      assert.equal(calls.length, outlookBefore);

      // The Outlook switches decide which tools a Telegram turn gets.
      const setMode = async (mode: string, enabled: boolean) =>
        json(await api.post('/api/settings/outlook', { mode, enabled }));
      await setMode('read', false);
      await telegramTurn('TG-SWITCH-READ 我的信箱有什麼新信');
      assert.deepEqual(offered.get('TG-SWITCH-READ'), ['oep_outlook_calendar', 'oep_outlook_send']);
      await setMode('calendar', false);
      await telegramTurn('TG-SWITCH-CALENDAR 我的信箱有什麼新信');
      assert.deepEqual(offered.get('TG-SWITCH-CALENDAR'), ['oep_outlook_send']);
      await setMode('send', false);
      await telegramTurn('TG-SWITCH-OFF 我的信箱有什麼新信');
      assert.deepEqual(offered.get('TG-SWITCH-OFF'), []);
      for (const mode of ['read', 'calendar', 'send']) await setMode(mode, true);

      // Another Gateway assistant bound to the bot gets the same tools in its Telegram turns.
      const agents = await json(await api.get('/api/agents'));
      const assistant = (await json(await api.post('/api/agents', { revision: agents.revision, name: 'Synthetic mail assistant' }), 201)).agent;
      let lastRebind = '';
      await until(async () => {
        const current = (await json(await api.get('/api/settings/channels'))).accounts.find(({ accountId }: Json) => accountId === bound.accountId);
        const response = await api.post('/api/settings/channels', { action: 'rebind', confirmed: true, accountId: bound.accountId,
          bindingRevision: current.bindingRevision, agentId: assistant.id });
        if (response.status === 409) { lastRebind = JSON.stringify(await response.json()); return undefined; }
        await json(response);
        return true;
      }, 60_000).catch(error => { throw new Error('rebind refused: ' + lastRebind, { cause: error }); });
      const callsBefore = calls.length;
      await telegramTurn('TG-ASSISTANT 在outlook找有關 Siguard 的信');
      assert.deepEqual(offered.get('TG-ASSISTANT'), outlookNames);
      assert.equal(calls.length, callsBefore, 'the assistant answered without calling a tool');
    } finally { await app.close(); }
  } finally {
    OutlookMail.prototype.invoke = invoke;
    await runtime.stop();
  }
});
