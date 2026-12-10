// A Gateway assistant asks before it reads or writes outside the project (owner decision 2026-12-10): one consent card per
// path and kind, a grant for the whole conversation only, Deny told to the model, 409 on a second answer, excluded paths
// never asked, and scheduled or delegated work still refused. Synthetic fixtures only.
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, win32 } from 'node:path';
import { test } from 'node:test';
import { startAdapter } from '../../apps/adapter/src/main.ts';
import { startBrokerMcp } from '../../apps/adapter/src/opencode/broker-mcp.ts';
import { readFileTool, writeFileTool } from '../../apps/adapter/src/opencode/permissions.ts';
import { discoverRemoteMcp } from '../../apps/adapter/src/opencode/remote-mcp-broker.ts';
import { ToolTickets } from '../../apps/adapter/src/opencode/tool-tickets.ts';
import { fileReadArgs, fileWriteArgs } from '../../apps/adapter/src/runs/controlled-files.ts';
import { conversationPathGrants, excludedOutsidePath, installRoot, insidePath, outsidePathAskable, outsidePathTarget,
  projectRelative } from '../../apps/adapter/src/runs/outside-paths.ts';
import { TelegramApi } from '../../apps/adapter/src/telegram/poller.ts';
import type { Runtime } from '../../apps/launcher/src/runtime.ts';
import { until } from '../../scripts/phase0/probe-http.ts';
import { webAPI } from '../e2e/web-api.ts';
import { projectSessionTransport } from '../fixtures/project-session-runtime.ts';

type Json = Record<string, any>;

test('outside paths resolve to one spelling and the exclusions hold', () => {
  const project = 'C:\\Synthetic\\project';
  assert.equal(outsidePathTarget('..\\shared\\plan.txt', project), 'C:\\Synthetic\\shared\\plan.txt');
  assert.equal(outsidePathTarget('docs/../../shared', project), 'C:\\Synthetic\\shared');
  assert.equal(outsidePathTarget('docs/readme.md', project), 'C:\\Synthetic\\project\\docs\\readme.md');
  assert.equal(projectRelative('C:\\Synthetic\\project\\docs\\readme.md', project), 'docs/readme.md');
  assert.equal(projectRelative('C:\\Synthetic\\shared\\plan.txt', project), undefined);
  assert.equal(outsidePathTarget('relative.txt'), undefined, 'a relative path without a project is not asked');
  assert.equal(outsidePathTarget('\\\\?\\E:\\Drawings'), 'E:\\Drawings');
  assert.equal(outsidePathTarget('\\\\.\\pipe\\synthetic'), undefined);
  assert.equal(outsidePathTarget('\\\\?\\GLOBALROOT\\Device'), undefined);
  assert.equal(outsidePathTarget('E:\\plan\u202e.txt'), undefined, 'bidirectional formatting is refused');
  assert.equal(outsidePathTarget('E:\\plan\n.txt'), undefined);
  const data = 'C:\\Synthetic\\oep-data';
  assert.equal(excludedOutsidePath('C:\\Synthetic\\oep-data\\web.sqlite', [data]), true);
  assert.equal(excludedOutsidePath(win32.join(installRoot, 'package.json'), [data, installRoot]), true);
  assert.equal(excludedOutsidePath('E:\\shared\\.env', [data]), true);
  assert.equal(excludedOutsidePath('E:\\shared\\credentials.json', [data]), true);
  assert.equal(excludedOutsidePath('E:\\shared\\site.pem', [data]), true);
  assert.equal(excludedOutsidePath('E:\\shared\\plan.txt', [data]), false);
  assert.equal(insidePath('e:\\SHARED\\plan.txt', 'E:\\shared\\'), true);
  // Only the owner's own desktop or Telegram turns can be answered.
  assert.equal(outsidePathAskable({ origin: 'web', task: false, delegated: false }), true);
  assert.equal(outsidePathAskable({ origin: 'channel', task: false, delegated: false }), true);
  assert.equal(outsidePathAskable({ origin: 'web', task: true, delegated: false }), false, 'scheduled agent task');
  assert.equal(outsidePathAskable({ origin: 'delegation', task: false, delegated: true }), false, 'delegated or sub-agent turn');
  assert.equal(outsidePathAskable({ origin: 'schedule', task: false, delegated: false }), false);
  // A grant counts up to the turn being run, never a later one, and only in its own conversation (turn list).
  const turns = [{ id: 'a' }, { id: 'b', pathGrant: { path: 'E:\\x', access: 'read' as const } }, { id: 'c' }];
  assert.deepEqual(conversationPathGrants(turns, 'a'), []);
  assert.deepEqual(conversationPathGrants(turns, 'c'), [{ path: 'E:\\x', access: 'read' }]);
  // The tools take an absolute path next to the earlier arguments.
  assert.equal(fileReadArgs({ path: 'E:\\x' }), true);
  assert.equal(fileWriteArgs({ path: 'E:\\x', content: 'text' }), true);
  assert.equal(fileWriteArgs({ path: 'E:\\x' }), false);
});

test('a Gateway assistant asks before reading or writing outside the project, per path, kind and conversation', { timeout: 180_000 }, async () => {
  const root = mkdtempSync(join(process.env.OEP_DATA_DIR!, 'outside-'));
  const shared = mkdtempSync(join(tmpdir(), 'oep-outside-'));
  const notes = join(shared, 'notes.txt');
  writeFileSync(notes, 'Synthetic outside notes ALPHA-7\n');
  mkdirSync(join(shared, 'folder'));
  writeFileSync(join(shared, 'folder', 'a.txt'), 'a');
  writeFileSync(join(shared, 'folder', '.env'), 'SYNTHETIC=1');
  writeFileSync(join(shared, '.env'), 'SYNTHETIC=1');
  const alias = 'synthetic-outside-model';
  const toolTickets = new ToolTickets();
  const broker = await startBrokerMcp(toolTickets, await discoverRemoteMcp([], text => text));
  const results = new Map<string, unknown[]>();
  const record = (key: string, value: unknown) => results.set(key, [...results.get(key) ?? [], value]);
  const model = projectSessionTransport({ root, version: '2.3.2', alias, aliases: [alias], builtInAliases: [alias], credentialsConfigured: true,
    toolTickets, redact: (text: string) => text,
    endpoint: { prewarm: async () => {}, request: async () => new Response(null, { status: 503 }) },
  } as unknown as Runtime, join(root, 'transcript.json'), async (text, tools, invoke) => {
    assert.ok(tools.includes(readFileTool) && tools.includes(writeFileTool), tools.join(', '));
    const tag = /\[(\w+)\]/.exec(text)?.[1] ?? 'none';
    const target = /<<(.+?)>>/.exec(text)?.[1] ?? '';
    if (text.includes('[EXCLUDED]')) {
      for (const path of [join(root, 'web.sqlite'), join(shared, '.env'), win32.join(installRoot, 'package.json'),
        '\\\\.\\pipe\\synthetic', 'E:\\plan\u202e.txt']) record('excluded', await invoke(readFileTool, { path }));
      record('excluded', await invoke(writeFileTool, { path: join(shared, '.env'), content: 'x' }));
      return 'Excluded checked.';
    }
    const granted = /已允許讀取 (.+?)，請繼續/.exec(text)?.[1];
    if (granted) {
      record('allowed', await invoke(readFileTool, { path: granted }));
      return 'Read after the answer.';
    }
    if (text.includes('[REREAD]')) {
      record('REREAD', await invoke(readFileTool, { path: notes }));
      record('REREAD', await invoke(readFileTool, { path: shared }));
      return 'Read again.';
    }
    if (text.includes('我拒絕寫入')) {
      record('after-deny', await invoke(writeFileTool, { path: notes, content: 'Synthetic replaced' }));
      return 'Continuing without it.';
    }
    if (text.includes('[TWO]')) {
      record('two', await invoke(readFileTool, { path: notes }));
      record('two', await invoke(readFileTool, { path: join(shared, 'folder', 'a.txt') }));
      return 'Waiting for the owner.';
    }
    if (text.includes('[WRITE]')) {
      record('write', await invoke(writeFileTool, { path: target, content: 'Synthetic replaced' }));
      return 'Waiting for the owner.';
    }
    if (text.includes('[READ]') || text.includes('[OTHER]') || text.includes('[SCHEDULED]')) {
      record(tag, await invoke(readFileTool, { path: target }));
      return 'Waiting for the owner.';
    }
    return 'Synthetic default';
  });

  // The scheduler's clock is moved by hand; the dispatcher's own expiry uses the real time, so start just before now.
  const hour = 3_600_000;
  let now = (Math.floor(Date.now() / hour) - 3) * hour;
  const app = await startAdapter(root, model, () => {}, true, undefined, undefined, undefined, undefined, undefined,
    { agentScheduleClock: () => now });
  try {
    const api = await webAPI(app.pairURL());
    const json = async (response: Response, status = 200) => {
      const body = await response.json() as Json;
      assert.equal(response.status, status, JSON.stringify(body));
      return body;
    };
    const conversation = async () => {
      const { id } = await json(await api.post('/api/sessions', {}), 201);
      const route = '/api/sessions/' + id;
      const state = () => api.get(route + '/state').then(response => json(response));
      const post = (text: string, extra: object = {}) => api.post(route + '/turns', { id: randomUUID(), text, attachments: [], workbook: false, ...extra });
      const send = async (text: string, extra: object = {}) => {
        const turn = randomUUID();
        await json(await api.post(route + '/turns', { id: turn, text, attachments: [], workbook: false, ...extra }), 202);
        return until(async () => {
          const current = await state();
          const run = current.runs.find((item: Json) => item.id === turn);
          if (run?.state === 'failed') assert.fail(JSON.stringify(run));
          if (run?.state === 'verified') return { state: current, run };
        }, 30_000);
      };
      return { id, state, post, send };
    };
    const first = await conversation();

    // An outside read creates a pending request (a card), not a refusal, and the file is not read.
    const asked = await first.send(`[READ] Please read <<${notes}>>`);
    const waiting = results.get('READ')![0] as Json;
    assert.equal(waiting.status, 'waiting-for-owner');
    assert.equal(waiting.access, 'read');
    assert.doesNotMatch(JSON.stringify(waiting), /ALPHA-7/);
    assert.deepEqual(asked.run.agentPathRequest, { path: notes, access: 'read' });
    // The card waits in attention like the helper card: approvals group, important.
    const attention = await json(await api.get('/api/attention'));
    const item = attention.items.find((entry: Json) => entry.id === 'agent-path:' + asked.run.id);
    assert.equal(item?.kind, 'agent-path-request');
    assert.equal(item.group, 'approvals');
    assert.equal(item.important, true);
    assert.equal(item.target.session, first.id);

    // One request per turn: a second path in the same turn is not asked.
    await first.send('[TWO] Two paths');
    const [, second] = results.get('two')! as Json[];
    assert.equal(second.error, 'outside-path-one-request');

    // Excluded paths are never asked, and leave no card.
    const excludedTurn = await first.send('[EXCLUDED] Read OEP data, a secret name, the install folder and device forms');
    assert.deepEqual((results.get('excluded') as Json[]).map(result => result.error),
      ['outside-path-refused', 'outside-path-refused', 'outside-path-refused', 'outside-path-invalid', 'outside-path-invalid', 'outside-path-refused']);
    assert.equal(excludedTurn.run.agentPathRequest, undefined);

    // An answer for a path nobody asked about is a conflict.
    assert.equal((await json(await first.post('Allowed', { grantPath: join(shared, 'other.txt') }), 409)).errorDetail.code, 'outside-path-request-missing');
    // Allow grants exactly that path and kind for this conversation, and the follow-up turn reads it.
    const allowed = await first.send(`已允許讀取 ${notes}，請繼續。`, { grantPath: notes });
    assert.match(JSON.stringify(results.get('allowed')![0]), /ALPHA-7/);
    const decided = (await first.state()).runs.find((run: Json) => run.id === asked.run.id);
    assert.deepEqual(decided.agentPathRequest, { path: notes, access: 'read', decision: 'allowed' });
    assert.ok(allowed.run.id);
    // A second answer to the same card returns 409, Allow or Deny.
    assert.equal((await json(await first.post('again', { grantPath: notes }), 409)).errorDetail.code, 'outside-path-request-missing');
    assert.equal((await json(await first.post('again', { denyPath: notes }), 409)).errorDetail.code, 'outside-path-request-missing');
    assert.ok(!(await json(await api.get('/api/attention'))).items.some((entry: Json) => entry.id === 'agent-path:' + asked.run.id));
    // The grant holds for later turns of the same conversation, and it is exactly the file: its folder asks its own card.
    const reread = await first.send('[REREAD] Read the notes again');
    const [again, folder] = results.get('REREAD')! as Json[];
    assert.match(JSON.stringify(again), /ALPHA-7/);
    assert.equal(folder.status, 'waiting-for-owner');
    assert.deepEqual(reread.run.agentPathRequest, { path: shared, access: 'read' });
    // A folder grant lists the folder, without secret-bearing names.
    await first.send(`已允許讀取 ${shared}，請繼續。`, { grantPath: shared });
    const listing = results.get('allowed')!.at(-1) as Json;
    assert.equal(listing.kind, 'folder');
    assert.deepEqual(listing.entries, ['folder/', 'notes.txt']);

    // A read grant does not allow a write: the write asks its own card and nothing is written.
    const writeAsked = await first.send(`[WRITE] Replace <<${notes}>>`);
    assert.equal((results.get('write')![0] as Json).status, 'waiting-for-owner');
    assert.deepEqual(writeAsked.run.agentPathRequest, { path: notes, access: 'write' });
    assert.equal(readFileSync(notes, 'utf8'), 'Synthetic outside notes ALPHA-7\n');
    // Deny is recorded and the model is told in a turn; it continues without the path and is not asked again.
    await first.send(`我拒絕寫入 ${notes}。請不要使用這個位置，繼續完成其他部分。`, { denyPath: notes });
    assert.equal((results.get('after-deny')![0] as Json).error, 'outside-path-denied');
    const denied = (await first.state()).runs.find((run: Json) => run.id === writeAsked.run.id);
    assert.equal(denied.agentPathRequest.decision, 'denied');
    assert.equal(readFileSync(notes, 'utf8'), 'Synthetic outside notes ALPHA-7\n');
    assert.equal((await json(await first.post('again', { grantPath: notes }), 409)).errorDetail.code, 'outside-path-request-missing');

    // Another conversation does not inherit the grant: it asks again.
    const other = await conversation();
    const otherAsked = await other.send(`[OTHER] Read <<${notes}>>`);
    assert.equal((results.get('OTHER')![0] as Json).status, 'waiting-for-owner');
    assert.deepEqual(otherAsked.run.agentPathRequest, { path: notes, access: 'read' });
    await other.send(`已允許讀取 ${notes}，請繼續。`, { grantPath: notes });
    assert.match(JSON.stringify(results.get('allowed')!.at(-1)), /ALPHA-7/);

    // Scheduled work keeps refusing: nobody is there to answer.
    const endpoint = '/api/jobs/agent-tasks';
    const { id: task } = await json(await api.post(endpoint, { action: 'save', name: 'Synthetic outside read', type: 'agent',
      assistantId: 'main', instruction: `[SCHEDULED] Read <<${notes}>>`, recurrence: { kind: 'interval', hours: 1, zone: 'UTC' } }));
    now += hour;
    await until(async () => {
      const history = (await json(await api.get(endpoint + '/history/' + task))).history as Json[];
      if (history[0]?.state === 'failed') assert.fail(JSON.stringify(history[0]));
      return history.find(entry => entry.state === 'succeeded');
    }, 60_000);
    assert.equal((results.get('SCHEDULED')![0] as Json).error, 'outside-path-unavailable');
  } finally {
    try { await app.close(); await broker.close(); toolTickets.close(); }
    finally {
      rmSync(root, { recursive: true, force: true });
      rmSync(shared, { recursive: true, force: true });
    }
  }
});

test('on Telegram the request gets Allow and Deny buttons under the reply, and Allow continues the turn', { timeout: 180_000 }, async () => {
  const root = mkdtempSync(join(process.env.OEP_DATA_DIR!, 'outside-tg-'));
  const shared = mkdtempSync(join(tmpdir(), 'oep-outside-tg-'));
  const notes = join(shared, 'notes.txt');
  writeFileSync(notes, 'Synthetic Telegram notes BRAVO-3\n');
  const alias = 'synthetic-outside-telegram';
  const toolTickets = new ToolTickets();
  const broker = await startBrokerMcp(toolTickets, await discoverRemoteMcp([], text => text));
  const results: unknown[] = [];
  const model = projectSessionTransport({ root, version: '2.3.2', alias, aliases: [alias], builtInAliases: [alias], credentialsConfigured: true,
    toolTickets, redact: (text: string) => text,
    endpoint: { prewarm: async () => {}, request: async () => new Response(null, { status: 503 }) },
  } as unknown as Runtime, join(root, 'transcript.json'), async (text, _tools, invoke) => {
    const result = await invoke(readFileTool, { path: notes });
    results.push(result);
    return text.includes('已允許讀取') ? `Read: ${(result as Json).text?.trim()}` : 'I am waiting for your answer.';
  });
  const owner = 42;
  const updates: Json[] = [];
  const sent: { text: string; keyboard: { text: string; callback_data: string }[][] }[] = [];
  class SyntheticTelegram extends TelegramApi {
    override async call<T>(method: string, payload: unknown): Promise<T> {
      if (method === 'getMe') return { id: 71, is_bot: true, username: 'SyntheticOutsideBot' } as T;
      if (method === 'getUpdates') {
        const offset = Number((payload as { offset?: number }).offset ?? 0);
        const batch = updates.filter(({ update_id }) => update_id >= offset);
        if (!batch.length) await new Promise(resolve => setTimeout(resolve, 50));
        return batch as T;
      }
      if (method === 'sendMessage') {
        const { text, reply_markup } = payload as { text: string; reply_markup?: { inline_keyboard: { text: string; callback_data: string }[][] } };
        sent.push({ text, keyboard: reply_markup?.inline_keyboard ?? [] });
        return { message_id: sent.length } as T;
      }
      if (method === 'editMessageText') return { message_id: sent.length } as T;
      return true as T;
    }
  }
  const app = await startAdapter(root, model, () => {}, true, undefined, {
    readCredentials: () => ({ OEP_TELEGRAM_ALLOWED_USER_ID: String(owner), OEP_TELEGRAM_MAIN_BOT_TOKEN: '71:synthetic-fixture' }),
    createApi: value => new SyntheticTelegram(value),
  });
  try {
    const privateMessage = { message_id: 1, date: Math.floor(Date.now() / 1000), chat: { id: owner, type: 'private' }, from: { id: owner } };
    updates.push({ update_id: 1, message: { ...privateMessage, text: 'Please read the synthetic notes outside the project.' } });
    const asked = await until(async () => sent.find(reply => reply.keyboard.length) ?? undefined, 60_000);
    assert.match(asked.text, /I am waiting for your answer\./);
    assert.ok(asked.text.includes(`要讀取 ${notes}，是否允許？`), asked.text);
    assert.deepEqual(asked.keyboard[0].map(button => button.text), ['允許', '拒絕']);
    assert.equal((results[0] as Json).status, 'waiting-for-owner');
    const allow = asked.keyboard[0][0].callback_data;
    assert.match(allow, /^oeppath:[0-9a-f-]{36}:1$/);
    updates.push({ update_id: 2, callback_query: { id: 'synthetic-2', from: { id: owner }, message: privateMessage, data: allow } });
    const continued = await until(async () => sent.find(reply => reply.text.includes('BRAVO-3')) ?? undefined, 60_000);
    assert.equal(continued.keyboard.length, 0);
    // The same button again is an answered request, not a second grant.
    updates.push({ update_id: 3, callback_query: { id: 'synthetic-3', from: { id: owner }, message: privateMessage, data: allow } });
    await until(async () => sent.some(reply => reply.text.includes('這個要求已處理或不存在')) || undefined, 60_000);
  } finally {
    try { await app.close(); await broker.close(); toolTickets.close(); }
    finally {
      rmSync(root, { recursive: true, force: true });
      rmSync(shared, { recursive: true, force: true });
    }
  }
});
