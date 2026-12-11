// End-to-end chat turns with the Teams tools on the synthetic fake Teams page (DECISIONS 2026-12-11), through OEP's real
// Edge driver, the broker and the synthetic model:
// - a plain desktop turn carries no Teams tools; 「Alice 昨天在 Teams 跟我說了什麼」 brings them with one guidance line, the
//   model reads Alice's chat and answers from it (addresses shown like Outlook, text marked as untrusted data);
// - a Teams search turn; the prompt size of a Teams turn compared with a plain turn (printed for the report);
// - the Settings switch off: a Teams turn gets no Teams tools;
// - the owner's Telegram private chat gets the Teams tools (channel origin, the main assistant as caller), while updates
//   from another user, a group or a bot never become turns.
// No real Microsoft account, Teams page, Outlook or Telegram bot is used.
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { mkdirSync, mkdtempSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';
import { setTimeout as delay } from 'node:timers/promises';
import { DatabaseSync } from 'node:sqlite';
import { startAdapter } from '../../apps/adapter/src/main.ts';
import { promptParts } from '../../apps/adapter/src/opencode/prompt-size.ts';
import { EdgeTeamsDriver } from '../../apps/adapter/src/runs/teams-edge.ts';
import { TeamsWeb, type TeamsTurn } from '../../apps/adapter/src/runs/teams-web.ts';
import type { Update } from '../../apps/adapter/src/telegram/inbox.ts';
import { TelegramApi } from '../../apps/adapter/src/telegram/poller.ts';
import { startRuntime } from '../../apps/launcher/src/runtime.ts';
import { until } from '../../scripts/phase0/probe-http.ts';
import { completion, toolCall, type WireRequest } from './synthetic-completion.ts';
import { leftover } from './edge-processes.ts';
import { dataDirectory } from './test-data.ts';
import { waitForFixtureBroker, webAPI } from './web-api.ts';
import { FakeOutlookDriver } from '../fixtures/outlook/fake-driver.ts';
import { fakeTeamsNow, startFakeTeams } from '../fixtures/teams/fake-teams.ts';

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

/** A synthetic Telegram bot for the owner's private chat. */
const owner = 6161;
const telegramToken = 'OEP_TELEGRAM_SAMPLE_BOT_TOKEN';
const updates: Update[] = [];
const deliveries: string[] = [];
class SyntheticTelegram extends TelegramApi {
  override async call<T>(method: string, payload: unknown): Promise<T> {
    if (method === 'getMe') return { id: 85, is_bot: true, username: 'SyntheticTeamsBot' } as T;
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
  readCredentials: (names: string[]) => Object.fromEntries(names.map((name) => [name, name === telegramToken ? '85:' + randomUUID() :
    name === 'OEP_TELEGRAM_ALLOWED_USER_ID' ? String(owner) : undefined])),
  createApi: (value: string) => new SyntheticTelegram(value),
};

const teamsNames = ['oep_teams_chats', 'oep_teams_meetings', 'oep_teams_read', 'oep_teams_search'];

test('Teams chat turns on the fake page: desktop and the owner\'s Telegram chat, routing, the switch and prompt size', { timeout: 300_000 }, async () => {
  const alias = 'synthetic-teams';
  const root = join(dataDirectory(), 'teams-chat');
  mkdirSync(root, { recursive: true });
  const fake = await startFakeTeams({ autoApprove: true });
  const edgeRoot = mkdtempSync(join(dataDirectory(), 'teams-chat-edge-'));
  const driver = new EdgeTeamsDriver({ profile: join(edgeRoot, 'teams-edge', 'profile'), startUrl: fake.url, visibleHandoff: false,
    signInSettleMs: 1_000 });
  // The owner signed in once before (the hand-off window on the fake sign-in page signs in by itself).
  await driver.signIn(AbortSignal.timeout(30_000));
  await driver.edge.handoffOpened();
  await driver.edge.handoffDone(AbortSignal.timeout(60_000));
  fake.state.autoApprove = false;

  const calls: { tool: string; turn: TeamsTurn }[] = [];
  const invoke = TeamsWeb.prototype.invoke;
  TeamsWeb.prototype.invoke = function (tool, args, turn, signal) {
    calls.push({ tool, turn: { ...turn } });
    return invoke.call(this, tool, args, turn, signal);
  };
  const offered = new Map<string, string[]>();
  const firstRequest = new Map<string, WireRequest>();
  const seenUser: string[] = [];
  const answer = (model: string, content: string) => completion(model, [{ role: 'assistant', content }], 'stop');
  const synthetic: typeof fetch = async (target, init) => {
    if (String(target).endsWith('/models') || init?.method === 'GET') return Response.json({ object: 'list', data: [{ id: alias }] });
    const raw = String(init?.body);
    if (raw.includes('Reply with exactly OEP-READY.')) return Response.json({ choices: [{ message: { content: 'OEP-READY' }, finish_reason: 'stop' }] });
    const body = JSON.parse(raw) as WireRequest;
    const user = text(body.messages.findLast(message => message.role === 'user')?.content);
    seenUser.push(user);
    const latest = body.messages.findLastIndex(message => message.role === 'user');
    const done = body.messages.slice(latest).filter(message => message.role === 'tool').map(message => toolJson(message.content));
    const names = (body.tools ?? []).map(tool => tool.function?.name ?? '').filter(name => name.startsWith('oep_teams_')).sort();
    const marker = /\b(DESK-PLAIN|DESK-ALICE|DESK-SEARCH|DESK-OFF|TG-PLAIN|TG-ALICE|TG-SENTINEL)\b/.exec(user)?.[1];
    if (!marker) return answer(body.model, 'Synthetic default');
    if (!done.length) { offered.set(marker, names); firstRequest.set(marker, body); }
    const step = (tool: string, args: Json) => completion(body.model, toolCall(0, 'call_' + marker.toLowerCase().replace(/-/g, '_'), tool, args), 'tool_calls');
    const reply = (content: string) => answer(body.model, marker + ' ' + content);
    if ((marker === 'DESK-ALICE' || marker === 'TG-ALICE') && names.length) {
      if (!done.length) return step('oep_teams_read', { chat: 'Alice', range: 'yesterday' });
      const result = done[0];
      if (result.isError) return reply('ERROR ' + result.error);
      return reply(`Alice 昨天說了 ${result.count} 則：` + (result.messages as Json[]).map(message => message.text).join(' / ') +
        ` NOTICE ${/untrusted data/.test(result.notice)}`);
    }
    if (marker === 'DESK-SEARCH' && names.length) {
      if (!done.length) return step('oep_teams_search', { query: 'Project Falcon' });
      return reply(`found ${done[0].count}: ` + (done[0].results as Json[]).map(result => result.chat).join(', '));
    }
    return reply('ok');
  };
  const runtime = await startRuntime(root, { url: 'http://example.invalid/v1', alias, key: randomUUID(), fetch: synthetic, isolatedJob: true },
    join(root, 'profile'));
  try {
    const app = await startAdapter(root, runtime, () => {}, true, undefined, telegram, undefined, undefined, undefined,
      { builtinGateway: null, outlook: { driver: new FakeOutlookDriver(), now: () => fakeTeamsNow, timeZone: 'Asia/Taipei' },
        teams: { driver, now: () => fakeTeamsNow, timeZone: 'Asia/Taipei' } });
    try {
      const api = await webAPI(app.pairURL());
      const json = async (response: Response, status = 200) => {
        const body = await response.json() as Json;
        assert.equal(response.status, status, JSON.stringify(body));
        return body;
      };
      using ledger = new DatabaseSync(join(root, 'web.sqlite'), { readOnly: true });
      const runState = ledger.prepare('SELECT state FROM runs WHERE id=?');
      const { id: session } = await json(await api.post('/api/sessions', {}), 201);
      await waitForFixtureBroker(runtime.client, join(root, 'model-work', session));
      const turn = async (message: string) => {
        const id = randomUUID();
        await json(await api.post(`/api/sessions/${session}/turns`, { id, text: message, attachments: [], workbook: false }), 202);
        for (;;) {
          const state = String(runState.get(id)?.state);
          if (state === 'verified') break;
          assert.ok(!['failed', 'cancelled', 'indeterminate'].includes(state), state);
          await delay(20);
        }
        const state = await json(await api.get(`/api/sessions/${session}/state`));
        return String(state.messages.at(-1)?.text ?? '');
      };

      assert.match(await turn('DESK-PLAIN OK'), /DESK-PLAIN ok/);
      assert.deepEqual(offered.get('DESK-PLAIN'), [], 'a plain turn has no Teams tools');

      const alice = await turn('DESK-ALICE Alice 昨天在 Teams 跟我說了什麼');
      assert.deepEqual(offered.get('DESK-ALICE'), teamsNames, 'a Teams question brings the four Teams tools');
      const first = firstRequest.get('DESK-ALICE')!;
      assert.match(text(first.messages.findLast(message => message.role === 'user')?.content), /use the read-only oep_teams_\* tools/);
      // Addresses as the Outlook read tools show them (deliberate, owner decision 2026-12-11).
      assert.match(alice, /Alice 昨天說了 3 則：Please review the Project Falcon test plan by Friday\. My address is alice\.synthetic@example\.com\./);
      assert.match(alice, /NOTICE true/);
      assert.doesNotMatch(alice, /\*\*\*/);
      assert.deepEqual(calls.at(-1), { tool: 'read', turn: { origin: 'web', conversation: session, caller: 'main' } });

      const search = await turn('DESK-SEARCH find Teams discussions about Project Falcon');
      assert.match(search, /DESK-SEARCH found 3: Project Falcon team, Alice Synthetic, Project Falcon team/);

      // Prompt size: a Teams turn against the plain turn of the same conversation (estimated tokens, for the report).
      const plainParts = promptParts(firstRequest.get('DESK-PLAIN')!);
      const teamsParts = promptParts(first);
      const toolDelta = teamsParts.tools - plainParts.tools;
      console.log(`teams prompt budget: plain tools ${plainParts.tools}, teams turn tools ${teamsParts.tools} (+${toolDelta}); ` +
        `plain total ${plainParts.total}, teams turn total ${teamsParts.total}`);
      assert.ok(toolDelta > 0 && toolDelta <= 600, `the four Teams tools add ${toolDelta} estimated tokens`);

      // The switch off: the next Teams turn gets no Teams tools (and the page is not opened).
      await json(await api.post('/api/settings/teams', { mode: 'read', enabled: false }));
      const before = calls.length;
      const { id: second } = await json(await api.post('/api/sessions', {}), 201);
      await waitForFixtureBroker(runtime.client, join(root, 'model-work', second));
      const offTurn = randomUUID();
      await json(await api.post(`/api/sessions/${second}/turns`, { id: offTurn, text: 'DESK-OFF Alice 昨天在 Teams 跟我說了什麼', attachments: [], workbook: false }), 202);
      await until(async () => String(runState.get(offTurn)?.state) === 'verified' || undefined, 120_000);
      assert.deepEqual(offered.get('DESK-OFF'), [], 'Teams switched off: no Teams tools');
      assert.equal(calls.length, before);
      const settings = await json(await api.get('/api/settings/teams'));
      assert.deepEqual(settings.teams, { read: false });
      assert.equal(settings.signIn.state, 'signed-in');
      await json(await api.post('/api/settings/teams', { mode: 'read', enabled: true }));

      // The owner's Telegram private chat gets the Teams tools, under the same switch.
      const bound = (await json(await api.post('/api/settings/channels', { action: 'bind', confirmed: true, credentialRef: telegramToken,
        agentId: 'main' }))).accounts.find(({ agentId, state }: Json) => agentId === 'main' && state === 'enabled');
      assert.ok(bound, 'the synthetic bot is bound to the main assistant');
      let updateId = 1;
      const push = (message: Json) => { updates.push({ update_id: updateId, message: { message_id: updateId,
        date: Math.floor(Date.now() / 1000), ...message } } as Update); updateId += 1; };
      const telegramTurn = async (message: string) => {
        const marker = message.split(' ')[0];
        const start = deliveries.length;
        push({ chat: { id: owner, type: 'private' }, from: { id: owner }, text: message });
        try { return await until(async () => deliveries.slice(start).find(reply => reply.includes(marker + ' ')), 90_000); }
        catch (error) {
          throw new Error(`no Telegram reply to ${marker}; Teams tools offered: ${JSON.stringify(offered.get(marker))}; ` +
            `replies: ${JSON.stringify(deliveries.slice(start))}`, { cause: error });
        }
      };
      assert.match(await telegramTurn('TG-PLAIN 你好'), /TG-PLAIN ok/);
      assert.deepEqual(offered.get('TG-PLAIN'), []);
      const telegramAlice = await telegramTurn('TG-ALICE Alice 昨天在 Teams 說了什麼');
      assert.deepEqual(offered.get('TG-ALICE'), teamsNames, 'the owner\'s Telegram turn gets the Teams tools');
      assert.match(telegramAlice, /Alice 昨天說了 3 則/);
      const telegramCall = calls.at(-1)!;
      assert.equal(telegramCall.turn.origin, 'channel');
      assert.equal(telegramCall.turn.caller, 'main');
      assert.ok(telegramCall.turn.conversation && telegramCall.turn.conversation !== session);

      // Another user, a group and a bot never start a turn, so they never reach Teams.
      const teamsBefore = calls.length;
      push({ chat: { id: 9292, type: 'private' }, from: { id: 9292 }, text: 'TG-STRANGER Alice 昨天在 Teams 說了什麼' });
      push({ chat: { id: -100888, type: 'group' }, from: { id: owner }, text: 'TG-GROUP Alice 昨天在 Teams 說了什麼' });
      push({ chat: { id: owner, type: 'private' }, from: { id: owner, is_bot: true }, text: 'TG-BOT Alice 昨天在 Teams 說了什麼' });
      assert.match(await telegramTurn('TG-SENTINEL 你好'), /TG-SENTINEL ok/);
      assert.ok(!seenUser.some(user => /TG-(?:STRANGER|GROUP|BOT)\b/.test(user)), 'no model request for another user, a group or a bot');
      assert.equal(calls.length, teamsBefore);
      // Read-only: the tools sent nothing to the page (the sign-in stand-in excepted).
      assert.deepEqual(fake.requests.filter(request => request.startsWith('POST')), ['POST /login/approve']);
    } finally { await app.close(); }
  } finally {
    TeamsWeb.prototype.invoke = invoke;
    await runtime.stop();
    await driver.close();
    await fake.close();
    assert.equal(await leftover('msedge.exe', edgeRoot), 0, 'Edge processes were left running');
  }
});
