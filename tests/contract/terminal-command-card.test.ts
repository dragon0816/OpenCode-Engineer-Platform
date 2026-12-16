// The approval card for a `cmd /c` line past the agent terminal's scope (owner decision 2026-12-16): the line does not
// run until the owner answers; Allow once runs exactly that command once; Deny is told to the model and not asked
// again; a line inside the scope runs without a card; elevation is refused without one; Telegram gets the card as
// buttons. Synthetic model, synthetic Telegram bot, Main's own work folder under a temp data folder.
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { mkdtempSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';
import { startAdapter } from '../../apps/adapter/src/main.ts';
import { startBrokerMcp } from '../../apps/adapter/src/opencode/broker-mcp.ts';
import { terminalTool } from '../../apps/adapter/src/opencode/terminal-tools.ts';
import { discoverRemoteMcp } from '../../apps/adapter/src/opencode/remote-mcp-broker.ts';
import { ToolTickets } from '../../apps/adapter/src/opencode/tool-tickets.ts';
import { TelegramApi } from '../../apps/adapter/src/telegram/poller.ts';
import type { Runtime } from '../../apps/launcher/src/runtime.ts';
import { until } from '../../scripts/phase0/probe-http.ts';
import { webAPI } from '../e2e/web-api.ts';
import { projectSessionTransport } from '../fixtures/project-session-runtime.ts';

type Json = Record<string, any>;
const outOfScope = { program: 'cmd', cwd: 'folder', args: ['/d', '/c', 'echo synthetic-card> card.txt'] };
const readBack = { program: 'cmd', cwd: 'folder', args: ['/d', '/c', 'type card.txt'] };
const inScope = { program: 'cmd', cwd: 'folder', args: ['/d', '/c', 'mkdir web && cd web && echo in-scope-ran'] };
const inSubfolder = { program: 'node', cwd: 'folder', subfolder: 'web', args: ['-e', 'console.log(require("path").basename(process.cwd()))'] };
const elevated = { program: 'cmd', cwd: 'folder', args: ['/c', 'runas /user:Administrator cmd'] };
// PowerShell named directly always asks, by any spelling of its name, except the Outlook Skill's helper (owner decision
// 2026-12-17: 「PowerShell 一律跳卡片，Outlook 技能例外」).
const powershell = { program: 'PowerShell.EXE', cwd: 'folder', args: ['-NoProfile', '-Command', 'Write-Output synthetic'] };
const outlookHelper = { program: 'powershell', cwd: 'folder',
  args: ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', 'oep-outlook-draft.ps1', '-LoadOnly'] };

const runtimeFor = (root: string, alias: string, toolTickets: ToolTickets, script: Parameters<typeof projectSessionTransport>[2],
  toolBudgetMs?: number) =>
  projectSessionTransport({ root, version: '2.3.2', alias, aliases: [alias], builtInAliases: [alias], credentialsConfigured: true,
    toolTickets, redact: (text: string) => text, toolBudgetMs,
    endpoint: { prewarm: async () => {}, request: async () => new Response(null, { status: 503 }) },
  } as unknown as Runtime, join(root, 'transcript.json'), script);

test('a cmd line past the scope waits for the owner: Allow once runs it once, Deny does not run it', { timeout: 180_000 }, async () => {
  const root = mkdtempSync(join(process.env.OEP_DATA_DIR!, 'command-card-'));
  const toolTickets = new ToolTickets();
  const broker = await startBrokerMcp(toolTickets, await discoverRemoteMcp([], text => text));
  const results = new Map<string, Json[]>();
  const record = (key: string, value: unknown) => results.set(key, [...results.get(key) ?? [], value as Json]);
  const model = runtimeFor(root, 'synthetic-command-card', toolTickets, async (text, tools, invoke) => {
    assert.ok(tools.includes(terminalTool), tools.join(', '));
    if (text.includes('Allowed once')) {
      record('allowed', await invoke(terminalTool, outOfScope));
      record('allowed', await invoke(terminalTool, readBack));
      // The answer allowed one run: the same line again asks again.
      record('allowed', await invoke(terminalTool, outOfScope));
      return 'Ran it once.';
    }
    if (text.includes('I refused')) {
      record('denied', await invoke(terminalTool, outOfScope));
      record('denied', await invoke(terminalTool, readBack));
      return 'Continuing without it.';
    }
    if (text.includes('[ASK]')) {
      record('ask', await invoke(terminalTool, outOfScope));
      record('ask', await invoke(terminalTool, readBack));
      return 'Waiting for your answer on the card.';
    }
    if (text.includes('[PS]')) {
      record('ps', await invoke(terminalTool, outlookHelper));
      record('ps', await invoke(terminalTool, powershell));
      return 'Waiting for your answer on the card.';
    }
    if (text.includes('[SCOPE]')) {
      record('scope', await invoke(terminalTool, inScope));
      record('scope', await invoke(terminalTool, inSubfolder));
      record('scope', await invoke(terminalTool, elevated));
      record('scope', await invoke(terminalTool, { ...inSubfolder, subfolder: 'missing' }));
      return 'Checked the scope.';
    }
    return 'Synthetic default';
  });
  const app = await startAdapter(root, model, () => {}, true);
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
        }, 60_000);
      };
      return { id, state, post, send };
    };

    // Inside the scope: runs without a card, in a subfolder too; elevation is refused without a card.
    const scoped = await conversation();
    const scopeTurn = await scoped.send('[SCOPE] Build in web');
    const [made, cwd, refused, missing] = results.get('scope')!;
    assert.equal(made.exitCode, 0, JSON.stringify(made));
    assert.match(made.stdout, /in-scope-ran/);
    assert.equal(cwd.exitCode, 0, JSON.stringify(cwd));
    assert.equal(cwd.stdout.trim(), 'web');
    assert.equal(refused.error, 'terminal-command-refused');
    assert.equal(missing.error, 'terminal-subfolder-missing');
    assert.equal(scopeTurn.run.agentCommandRequest, undefined);

    // PowerShell: the Outlook helper runs without a card; any other PowerShell call waits for the owner.
    const shells = await conversation();
    const shellTurn = await shells.send('[PS] Use PowerShell');
    const [helperRan, shellAsked] = results.get('ps')!;
    assert.equal(helperRan.exitCode, 0, JSON.stringify(helperRan));
    assert.equal(shellAsked.status, 'waiting-for-owner', JSON.stringify(shellAsked));
    assert.equal(shellAsked.reason, 'shell');
    assert.equal(shellTurn.run.agentCommandRequest.reason, 'shell');
    assert.match(shellTurn.run.agentCommandRequest.command, /^PowerShell\.EXE -NoProfile -Command/);

    // Past the scope: a card, and nothing ran.
    const first = await conversation();
    const asked = await first.send('[ASK] Write the card file');
    const [waiting, before] = results.get('ask')!;
    assert.equal(waiting.status, 'waiting-for-owner');
    assert.equal(waiting.reason, 'redirect');
    assert.match(waiting.message, /End your turn now/);
    assert.notEqual(before.exitCode, 0, 'the file must not exist before the answer: ' + JSON.stringify(before));
    const card = asked.run.agentCommandRequest;
    assert.equal(card.command, 'cmd /d /c "echo synthetic-card> card.txt"');
    assert.equal(card.reason, 'redirect');
    assert.match(card.segment, /echo synthetic-card> card.txt/);
    assert.ok(card.folder.length > 0);
    assert.equal(card.decision, undefined);
    const attention = await json(await api.get('/api/attention'));
    const item = attention.items.find((entry: Json) => entry.id === 'agent-command:' + asked.run.id);
    assert.equal(item?.kind, 'agent-command-request');
    assert.equal(item.group, 'approvals');

    // An answer must name a turn with a waiting card.
    assert.equal((await json(await first.post('Allowed', { grantCommand: randomUUID() }), 409)).errorDetail.code, 'terminal-request-missing');
    assert.equal((await json(await first.post('Allowed', { grantCommand: asked.run.id, denyCommand: asked.run.id }), 400)).errorDetail.code, 'invalid-message');
    // Allow once: the follow-up turn runs exactly that command once.
    const allowed = await first.send('Allowed once: ' + card.command + '. Run exactly this command now and continue.', { grantCommand: asked.run.id });
    const [ran, readAfter, askedAgain] = results.get('allowed')!;
    assert.equal(ran.exitCode, 0, JSON.stringify(ran));
    assert.match(readAfter.stdout, /synthetic-card/);
    assert.equal(askedAgain.status, 'waiting-for-owner');
    const decided = (await first.state()).runs.find((run: Json) => run.id === asked.run.id);
    assert.equal(decided.agentCommandRequest.decision, 'allowed');
    assert.ok(!(await json(await api.get('/api/attention'))).items.some((entry: Json) => entry.id === 'agent-command:' + asked.run.id));
    // A second answer to the same card is a conflict.
    assert.equal((await json(await first.post('again', { grantCommand: asked.run.id }), 409)).errorDetail.code, 'terminal-request-missing');
    assert.equal((await json(await first.post('again', { denyCommand: asked.run.id }), 409)).errorDetail.code, 'terminal-request-missing');

    // Deny: the command does not run, the model is told, and the conversation does not ask again.
    const second = await conversation();
    const asked2 = await second.send('[ASK] Write the card file');
    assert.equal(results.get('ask')![2].status, 'waiting-for-owner');
    await second.send('I refused running ' + card.command + '. Do not run it; continue with the rest.', { denyCommand: asked2.run.id });
    const [deniedAgain, notWritten] = results.get('denied')!;
    assert.equal(deniedAgain.error, 'terminal-command-denied');
    assert.match(deniedAgain.message, /refused/);
    assert.notEqual(notWritten.exitCode, 0, JSON.stringify(notWritten));
    const deniedRun = (await second.state()).runs.find((run: Json) => run.id === asked2.run.id);
    assert.equal(deniedRun.agentCommandRequest.decision, 'denied');
    assert.ok(allowed.run.id);
  } finally {
    try { await app.close(); await broker.close(); toolTickets.close(); }
    finally { rmSync(root, { recursive: true, force: true }); }
  }
});

test('on Telegram the command card is Allow once and Deny buttons under the reply, and Allow runs it', { timeout: 180_000 }, async () => {
  const root = mkdtempSync(join(process.env.OEP_DATA_DIR!, 'command-card-tg-'));
  const toolTickets = new ToolTickets();
  const broker = await startBrokerMcp(toolTickets, await discoverRemoteMcp([], text => text));
  const results: Json[] = [];
  const model = runtimeFor(root, 'synthetic-command-card-tg', toolTickets, async (text, _tools, invoke) => {
    if (text.includes('已允許執行一次')) {
      results.push(await invoke(terminalTool, outOfScope) as Json);
      const read = await invoke(terminalTool, readBack) as Json;
      return 'Read: ' + String(read.stdout ?? '').trim();
    }
    results.push(await invoke(terminalTool, outOfScope) as Json);
    return 'I am waiting for your answer.';
  });
  const owner = 43;
  const updates: Json[] = [];
  const sent: { text: string; keyboard: { text: string; callback_data: string }[][] }[] = [];
  class SyntheticTelegram extends TelegramApi {
    override async call<T>(method: string, payload: unknown): Promise<T> {
      if (method === 'getMe') return { id: 72, is_bot: true, username: 'SyntheticCommandBot' } as T;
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
    readCredentials: () => ({ OEP_TELEGRAM_ALLOWED_USER_ID: String(owner), OEP_TELEGRAM_MAIN_BOT_TOKEN: '72:synthetic-fixture' }),
    createApi: value => new SyntheticTelegram(value),
  });
  try {
    const privateMessage = { message_id: 1, date: Math.floor(Date.now() / 1000), chat: { id: owner, type: 'private' }, from: { id: owner } };
    updates.push({ update_id: 1, message: { ...privateMessage, text: 'Please write the synthetic card file.' } });
    const asked = await until(async () => sent.find(reply => reply.keyboard.length) ?? undefined, 60_000);
    assert.match(asked.text, /I am waiting for your answer\./);
    assert.ok(asked.text.includes('echo synthetic-card> card.txt'), asked.text);
    assert.ok(asked.text.includes('是否允許執行一次？'), asked.text);
    assert.deepEqual(asked.keyboard[0].map(button => button.text), ['允許一次', '拒絕']);
    assert.equal(results[0].status, 'waiting-for-owner');
    const allow = asked.keyboard[0][0].callback_data;
    assert.match(allow, /^oepcmd:[0-9a-f-]{36}:1$/);
    updates.push({ update_id: 2, callback_query: { id: 'synthetic-2', from: { id: owner }, message: privateMessage, data: allow } });
    const continued = await until(async () => sent.find(reply => reply.text.includes('Read: synthetic-card')) ?? undefined, 60_000);
    assert.equal(continued.keyboard.length, 0);
    assert.equal(results[1].exitCode, 0, JSON.stringify(results[1]));
    // The same button again is an answered request, not a second run.
    updates.push({ update_id: 3, callback_query: { id: 'synthetic-3', from: { id: owner }, message: privateMessage, data: allow } });
    await until(async () => sent.some(reply => reply.text.includes('這個要求已處理或不存在')) || undefined, 60_000);
    assert.equal(results.length, 2);
  } finally {
    try { await app.close(); await broker.close(); toolTickets.close(); }
    finally { rmSync(root, { recursive: true, force: true }); }
  }
});

test('a command longer than one tool call answers running, and the same call again waits for the same run', { timeout: 120_000 }, async () => {
  const root = mkdtempSync(join(process.env.OEP_DATA_DIR!, 'command-long-'));
  const toolTickets = new ToolTickets();
  const broker = await startBrokerMcp(toolTickets, await discoverRemoteMcp([], text => text));
  const results: Json[] = [];
  // Appends one mark per start, prints, and ends after 3.5 s: longer than the 1 s a tool call may wait here.
  const long = { program: 'node', cwd: 'folder', timeoutSeconds: 300,
    args: ['-e', 'require("fs").appendFileSync("starts.txt", "x"); console.log("started"); setTimeout(() => console.log("finished"), 3500)'] };
  // With a 3 s tool budget a call waits max(1 s, 3 s - elapsed - 5 s) = 1 s before it answers running.
  const model = runtimeFor(root, 'synthetic-command-long', toolTickets, async (_text, _tools, invoke) => {
    for (let call = 0; call < 20; call++) {
      const result = await invoke(terminalTool, long) as Json;
      results.push(result);
      if (result.status !== 'running') break;
    }
    results.push(await invoke(terminalTool, { program: 'cmd', cwd: 'folder', args: ['/d', '/c', 'type starts.txt'] }) as Json);
    return 'Long command finished.';
  }, 3_000);
  const app = await startAdapter(root, model, () => {}, true);
  try {
    const api = await webAPI(app.pairURL());
    const { id } = await (await api.post('/api/sessions', {})).json() as Json;
    const turn = randomUUID();
    assert.equal((await api.post('/api/sessions/' + id + '/turns', { id: turn, text: 'Run the long build', attachments: [], workbook: false })).status, 202);
    await until(async () => {
      const state = await (await api.get('/api/sessions/' + id + '/state')).json() as Json;
      const run = state.runs.find((item: Json) => item.id === turn);
      if (run?.state === 'failed') assert.fail(JSON.stringify(run));
      return run?.state === 'verified' || undefined;
    }, 60_000);
    const running = results.filter(result => result.status === 'running');
    assert.ok(running.length >= 1, JSON.stringify(results));
    assert.match(running[0].stdout, /started/);
    assert.match(running[0].note, /exactly the same arguments/);
    const done = results.at(-2)!;
    assert.equal(done.exitCode, 0, JSON.stringify(done));
    assert.match(done.stdout, /finished/);
    // It started once, however many calls waited for it.
    assert.equal(results.at(-1)!.stdout.trim(), 'x');
  } finally {
    try { await app.close(); await broker.close(); toolTickets.close(); }
    finally { rmSync(root, { recursive: true, force: true }); }
  }
});
