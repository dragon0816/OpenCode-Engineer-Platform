// The built-in 業務訪談 (Sales interview) assistant end to end (owner request 2026-12-11), through OEP's real runtime,
// broker and a scripted Gateway model that plays the sales-interview Skill from the conversation it is sent:
// - one click creates the assistant from its template (Gateway, only the sales-interview Skill) in zh-TW and en;
// - desktop (zh-TW): one required field missing → the follow-up asks only for it; 「不知道」 marks it 待確認; declining to
//   save saves nothing; saying yes saves one card in Sales 筆記 with the right fields, next to an existing photo note;
// - the save tool is offered only to the interview assistant, never to Main;
// - Telegram (en): the owner's private chat with a bot bound to the English assistant records and saves an interview.
// Synthetic data only; no real Gateway, Telegram bot or customer.
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';
import { setTimeout as delay } from 'node:timers/promises';
import { DatabaseSync } from 'node:sqlite';
import { startAdapter } from '../../apps/adapter/src/main.ts';
import { salesInterviewTool } from '../../apps/adapter/src/opencode/sales-interview-tools.ts';
import { salesNotesVault, salesNoteFields, salesSource } from '../../apps/adapter/src/runs/sales-notes-workflow.ts';
import { workflowNoteId } from '../../apps/adapter/src/runs/workflow-note.ts';
import type { Update } from '../../apps/adapter/src/telegram/inbox.ts';
import { TelegramApi } from '../../apps/adapter/src/telegram/poller.ts';
import { startRuntime } from '../../apps/launcher/src/runtime.ts';
import { until } from '../../scripts/phase0/probe-http.ts';
import { completion, toolCall, type WireRequest } from './synthetic-completion.ts';
import { dataDirectory } from './test-data.ts';
import { waitForFixtureBroker, webAPI } from './web-api.ts';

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

const required = ['Application', 'Budget', 'End customer', 'Decision', 'Time'];
const zhLabels: Record<string, string> = { 應用: 'Application', 預算: 'Budget', 終端客戶: 'End customer', 決策: 'Decision', 決策者: 'Decision',
  時程: 'Time', 競爭對手: 'Competitor', 客戶: 'Customer/company', 聯絡人: 'Contact', 日期: 'Date' };
const zhNames: Record<string, string> = { Application: '應用', Budget: '預算', 'End customer': '終端客戶', Decision: '決策', Time: '時程',
  Competitor: '競爭對手', 'Customer/company': '客戶／公司', Contact: '聯絡人', Date: '日期' };
const unknown = /不知道|不確定|沒問到|unknown|not sure|don't know/i;

/**
 * The scripted model's reading of the interview so far: "label：value" pieces from every user message of the history it
 * was sent (so a follow-up only works when OEP sends the earlier turns), later values replacing earlier ones.
 */
function draft(users: string[]) {
  const fields: Record<string, string> = {};
  for (const user of users) {
    for (const piece of user.replace(/^\S+-\d+\s*/, '').split(/[；;\n]/)) {
      const match = /^\s*([^：:]+?)\s*[：:]\s*(.+?)\s*$/.exec(piece);
      if (!match) continue;
      const key = zhLabels[match[1]] ?? [...required, 'Competitor', 'Customer/company', 'Contact', 'Date'].find(name => name.toLowerCase() === match[1].toLowerCase());
      if (key) fields[key] = unknown.test(match[2]) ? '待確認' : match[2];
    }
  }
  return fields;
}

const owner = 7272;
const telegramToken = 'OEP_TELEGRAM_SAMPLE_BOT_TOKEN';
const updates: Update[] = [];
const deliveries: string[] = [];
class SyntheticTelegram extends TelegramApi {
  override async call<T>(method: string, payload: unknown): Promise<T> {
    if (method === 'getMe') return { id: 86, is_bot: true, username: 'SyntheticInterviewBot' } as T;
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
  readCredentials: (names: string[]) => Object.fromEntries(names.map((name) => [name, name === telegramToken ? '86:' + randomUUID() :
    name === 'OEP_TELEGRAM_ALLOWED_USER_ID' ? String(owner) : undefined])),
  createApi: (value: string) => new SyntheticTelegram(value),
};

test('業務訪談 assistant: template, follow-up, 待確認, decline, save to Sales 筆記, zh-TW and en, Telegram', { timeout: 300_000 }, async () => {
  const alias = 'synthetic-interview';
  const root = join(dataDirectory(), 'sales-interview-' + randomUUID().slice(0, 8));
  mkdirSync(root, { recursive: true });
  const offered = new Map<string, boolean>();
  const systems = new Map<string, string>();
  const saves: Json[] = [];
  const answer = (model: string, content: string) => completion(model, [{ role: 'assistant', content }], 'stop');
  const synthetic: typeof fetch = async (target, init) => {
    if (String(target).endsWith('/models') || init?.method === 'GET') return Response.json({ object: 'list', data: [{ id: alias }] });
    const raw = String(init?.body);
    if (raw.includes('Reply with exactly OEP-READY.')) return Response.json({ choices: [{ message: { content: 'OEP-READY' }, finish_reason: 'stop' }] });
    const body = JSON.parse(raw) as WireRequest;
    const users = body.messages.filter(message => message.role === 'user').map(message => text(message.content));
    const user = users.at(-1) ?? '';
    const marker = /\b((?:ZH|EN|TG|MAIN)-\d+)\b/.exec(user)?.[1];
    if (!marker) return answer(body.model, 'Synthetic default');
    const latest = body.messages.findLastIndex(message => message.role === 'user');
    const done = body.messages.slice(latest).filter(message => message.role === 'tool').map(message => toolJson(message.content));
    const tools = (body.tools ?? []).map(tool => tool.function?.name ?? '');
    if (!done.length) {
      offered.set(marker, tools.includes(salesInterviewTool));
      systems.set(marker, text(body.messages.find(message => message.role === 'system')?.content));
    }
    const en = /^(?:EN|TG)-/.test(marker);
    const reply = (content: string) => answer(body.model, marker + ' ' + content);
    if (marker.startsWith('MAIN-')) return reply('main');
    if (done.length) {
      const result = done[0];
      if (result.isError) return reply('ERROR ' + result.error);
      return reply(en ? `Saved to Sales notes: ${result.title} (ID ${result.shortId})` : `已儲存至 Sales 筆記：${result.title}（ID ${result.shortId}）`);
    }
    // History excluding the current message: the previous assistant reply decides whether this is a save answer.
    const previous = text(body.messages.slice(0, latest).findLast(message => message.role === 'assistant')?.content);
    const askedToSave = /要儲存這筆訪談紀錄嗎|Save this interview record\?/.test(previous);
    // Fields come from the user messages after the last save; a saved record is not reused.
    const assistants = body.messages.slice(0, latest).filter(message => message.role === 'assistant').map(message => text(message.content));
    const savedAt = assistants.findLastIndex(content => /已儲存至 Sales 筆記|Saved to Sales notes/.test(content));
    const fields = draft(users.slice(savedAt + 1));
    const body0 = user.replace(/^\S+-\d+\s*/, '');
    if (askedToSave && /^(?:要|好|儲存|yes|save)/i.test(body0)) {
      return completion(body.model, toolCall(0, 'call_' + marker.toLowerCase().replace(/-/g, '_'), salesInterviewTool,
        { fields, notes: users.slice(savedAt + 1).map(value => value.replace(/^\S+-\d+\s*/, '')).join('\n') }), 'tool_calls');
    }
    const have = Object.keys(fields).filter(key => required.includes(key));
    const missing = required.filter(key => !fields[key]);
    const name = (key: string) => en ? key : zhNames[key] + (fields[key] === '待確認' ? '（待確認）' : '');
    const status = en ? `Have: ${have.map(name).join(', ') || '—'}\nMissing: ${missing.map(name).join(', ') || '—'}` :
      `已有：${have.map(name).join('、') || '—'}\n還缺：${missing.map(name).join('、') || '—'}`;
    if (askedToSave && /^(?:先不要|不要|no)/i.test(body0)) {
      return reply(status + (en ? '\nNot saved. The draft is kept; tell me what to change.' : '\n好的，先不儲存，草稿保留，需要修改請告訴我。'));
    }
    if (missing.length) {
      const ask = missing.slice(0, 2).map(key => en ? key : zhNames[key]).join(en ? ' and ' : '和');
      return reply(status + (en ? `\nWhat is the ${ask}?` : `\n請問${ask}是？`));
    }
    const record = Object.entries(fields).map(([key, value]) => `${en ? key : zhNames[key]}：${value}`).join('\n');
    return reply(status + '\n' + record + (en ? '\nSave this interview record?' : '\n要儲存這筆訪談紀錄嗎？'));
  };
  const runtime = await startRuntime(root, { url: 'http://example.invalid/v1', alias, key: randomUUID(), fetch: synthetic, isolatedJob: true },
    join(root, 'profile'));
  try {
    const app = await startAdapter(root, runtime, () => {}, true, undefined, telegram, undefined, undefined, undefined, { builtinGateway: null });
    try {
      const api = await webAPI(app.pairURL());
      const json = async (response: Response, status = 200) => {
        const body = await response.json() as Json;
        assert.equal(response.status, status, JSON.stringify(body));
        return body;
      };
      using ledger = new DatabaseSync(join(root, 'web.sqlite'), { readOnly: true });
      const runState = ledger.prepare('SELECT state FROM runs WHERE id=?');
      const store = runtime.knowledge!.reviewStore;
      const cards = () => store.snapshot(salesNotesVault.id)?.cards ?? [];

      // An earlier Telegram photo note already sits in Sales 筆記 (written the way the photo Workflow writes it).
      const photoOperation = JSON.stringify(['sales-notes', 'synthetic-photo']);
      const photoId = workflowNoteId(photoOperation);
      store.upsertWorkflowCard({ vault: salesNotesVault, id: photoId, operation: photoOperation, title: 'Pale Heron Labs',
        fields: Object.fromEntries(salesNoteFields.map(key => [key, key === 'Customer/company' ? 'Pale Heron Labs' : key === 'Budget' ? '300,000 TWD' : null])),
        confidence: { Budget: 0.9 }, provenance: { Budget: { source: salesSource(photoId), basis: 'vision', evidence: 'Budget: 300,000 TWD' } },
        raw: { text: 'Budget: 300,000 TWD', metadata: { origin: 'telegram' }, photos: [] } }, () => {});

      // One click: the template creates a Gateway assistant with only the sales-interview Skill.
      const created = await json(await api.post('/api/agents', { template: 'sales-interview', locale: 'zh-TW' }), 201);
      const zhBot = created.agent;
      assert.equal(zhBot.name, '業務訪談');
      assert.equal(zhBot.modelSource, 'gateway');
      assert.deepEqual(zhBot.skills, ['sales-interview']);
      assert.equal(zhBot.replyLocale, 'zh-TW');
      assert.ok(created.skills.some((skill: Json) => skill.name === 'sales-interview'), 'the bundled Skill is installed');
      const enBot = (await json(await api.post('/api/agents', { template: 'sales-interview', locale: 'en' }), 201)).agent;
      assert.equal(enBot.name, 'Sales interview');
      assert.deepEqual(enBot.skills, ['sales-interview']);
      await json(await api.post('/api/agents', { template: 'unknown-template', locale: 'en' }), 400);
      const main = (await json(await api.get('/api/agents'))).agents.find((agent: Json) => agent.id === 'main');
      assert.ok(!main.skills.includes('sales-interview'), 'Main does not get the interview Skill');

      const conversation = async (agent: Json) => {
        const workspace = agent.workspaces.find((value: Json) => value.isDefault).id;
        const sessions = `/api/agents/${agent.id}/workspaces/${workspace}/sessions`;
        const { id } = await json(await api.post(sessions, {}), 201);
        await waitForFixtureBroker(runtime.client, join(root, ...(agent.id === 'main' ? [] : ['agents', agent.id]), 'model-work', id));
        return async (message: string) => {
          const turn = randomUUID();
          await json(await api.post(`${sessions}/${id}/turns`, { id: turn, text: message, attachments: [], workbook: false }), 202);
          await until(async () => {
            const state = String(runState.get(turn)?.state);
            assert.ok(!['failed', 'cancelled', 'indeterminate'].includes(state), state);
            return state === 'verified' || undefined;
          }, 120_000);
          const state = await json(await api.get(`${sessions}/${id}/state`));
          return String(state.messages.at(-1)?.text ?? '');
        };
      };

      // Desktop, zh-TW: Decision is missing; the follow-up asks only for it.
      const zh = await conversation(zhBot);
      const first = await zh('ZH-1 客戶：合成光電；應用：產線鏡頭對位檢測；預算：約 50 萬 TWD（暫定）；終端客戶：車用模組廠；時程：Q3 前導入');
      assert.equal(offered.get('ZH-1'), true, 'the interview assistant gets the save tool');
      const catalog = /<available_skills>[\s\S]*?<\/available_skills>/.exec(systems.get('ZH-1')!)?.[0] ?? '';
      assert.deepEqual([...catalog.matchAll(/<id>([^<]+)<\/id>/g)].map(match => match[1]), ['sales-interview'], 'only the interview Skill is offered');
      assert.match(first, /已有：應用、預算、終端客戶、時程/);
      assert.match(first, /還缺：決策\n請問決策是？/);
      // 「不知道」 marks the field 待確認; the record is complete and the assistant asks before saving.
      const second = await zh('ZH-2 決策：不知道');
      assert.match(second, /還缺：—/);
      assert.match(second, /決策（待確認）/);
      assert.match(second, /預算：約 50 萬 TWD（暫定）/);
      assert.match(second, /要儲存這筆訪談紀錄嗎？/);
      // Declining saves nothing and keeps the draft.
      assert.match(await zh('ZH-3 先不要'), /先不儲存，草稿保留/);
      assert.deepEqual(cards().map(card => card.id), [photoId], 'nothing saved after declining');
      // Asked again after an edit, then yes: one card with the user's own wording.
      assert.match(await zh('ZH-4 競爭對手：Rival Bench'), /要儲存這筆訪談紀錄嗎？/);
      const saved = await zh('ZH-5 要，儲存');
      const zhCard = cards().find(card => card.id !== photoId);
      assert.ok(zhCard, 'a card was saved');
      assert.match(saved, new RegExp(`已儲存至 Sales 筆記：合成光電（ID ${zhCard.id.slice(0, 8)}）`));
      assert.equal(zhCard.title, '合成光電');
      const today = new Date().toISOString().slice(0, 10);
      assert.deepEqual(zhCard.fields, { Application: '產線鏡頭對位檢測', Budget: '約 50 萬 TWD（暫定）', 'End customer': '車用模組廠',
        Decision: '待確認', Time: 'Q3 前導入', Competitor: 'Rival Bench', 'Customer/company': '合成光電', Contact: null, Date: today,
        'Source note': salesSource(zhCard.id) });
      assert.equal((zhCard.fieldProvenance?.Budget as Json).basis, 'sales-interview');
      const zhSource = store.workflowCardSourceDetails(salesNotesVault.id, zhCard.id)!;
      assert.equal(zhSource.metadata.origin, 'chat-interview');
      assert.equal(zhSource.metadata.assistant, zhBot.id);
      assert.match(zhSource.text, /End customer: 車用模組廠/);

      // Main never gets the save tool.
      const mainTurn = await conversation(main);
      assert.match(await mainTurn('MAIN-1 幫我記錄客戶訪談'), /MAIN-1 main/);
      assert.equal(offered.get('MAIN-1'), false);

      // Telegram, en: the owner's private chat with a bot bound to the English assistant.
      const bound = (await json(await api.post('/api/settings/channels', { action: 'bind', confirmed: true, credentialRef: telegramToken,
        agentId: enBot.id }))).accounts.find(({ agentId, state }: Json) => agentId === enBot.id && state === 'enabled');
      assert.ok(bound, 'the synthetic bot is bound to the English interview assistant');
      let updateId = 1;
      const telegramTurn = async (message: string) => {
        const marker = message.split(' ')[0];
        const start = deliveries.length;
        updates.push({ update_id: updateId, message: { message_id: updateId, date: Math.floor(Date.now() / 1000),
          chat: { id: owner, type: 'private' }, from: { id: owner }, text: message } } as Update);
        updateId += 1;
        try { return await until(async () => deliveries.slice(start).find(reply => reply.includes(marker + ' ')), 90_000); }
        catch (error) { throw new Error(`no Telegram reply to ${marker}: ${JSON.stringify(deliveries.slice(start))}`, { cause: error }); }
      };
      const tg1 = await telegramTurn('TG-1 Customer/company: Quiet Lark Systems; Application: thermal camera calibration; Budget: USD 40k; Time: before March');
      assert.equal(offered.get('TG-1'), true, 'the Telegram turn of the interview assistant gets the save tool');
      assert.match(tg1, /Have: Application, Budget, Time/);
      assert.match(tg1, /Missing: End customer, Decision\nWhat is the End customer and Decision\?/);
      const tg2 = await telegramTurn('TG-2 End customer: a synthetic drone maker; Decision: not sure');
      assert.match(tg2, /Missing: —/);
      assert.match(tg2, /Save this interview record\?/);
      const tg3 = await telegramTurn('TG-3 yes, save it');
      const enCard = cards().find(card => card.id !== photoId && card.id !== zhCard.id);
      assert.ok(enCard, 'the Telegram interview was saved');
      assert.match(tg3, new RegExp(`Saved to Sales notes: Quiet Lark Systems \\(ID ${enCard.id.slice(0, 8)}\\)`));
      assert.equal(enCard.fields['End customer'], 'a synthetic drone maker');
      assert.equal(enCard.fields.Decision, '待確認');
      assert.equal(enCard.fields.Budget, 'USD 40k');
      assert.equal(store.workflowCardSourceDetails(salesNotesVault.id, enCard.id)!.metadata.origin, 'telegram-interview');

      // The saved interviews show up with the photo note: the Sales 筆記 list, card detail and search.
      const vaults = await json(await api.get('/api/knowledge/vaults'));
      assert.ok(vaults.vaults.some((entry: Json) => entry.id === salesNotesVault.id && entry.title === 'Sales 筆記'));
      const listing = await json(await api.post('/api/knowledge/browse', { vault: salesNotesVault.id }));
      assert.equal(listing.total, 3);
      assert.deepEqual(new Set(listing.cards.map((card: Json) => card.id)), new Set([photoId, zhCard.id, enCard.id]));
      const found = await until(async () => {
        const result = await json(await api.post('/api/knowledge/browse', { vault: salesNotesVault.id, query: '車用模組廠' }));
        return result.ready && result.passages.length ? result : undefined;
      }, 30_000);
      assert.ok(found.passages.some((passage: Json) => JSON.stringify(passage).includes(zhCard.id)), JSON.stringify(found.passages));
    } finally { await app.close(); }
  } finally { await runtime.stop(); }
});
