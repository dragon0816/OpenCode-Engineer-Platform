// The main assistant's full agent terminal (owner decision 2026-12-10): a paired desktop turn of Main without a project and
// the owner's Telegram turn run folder commands as the owner in Main's own work folder for the conversation. The work
// folder carries the no-send Outlook helper; the existing refusals (elevation, download-and-run, encoded PowerShell)
// still apply; Telegram has folder commands only. Synthetic model, synthetic Telegram bot, nothing real is touched.
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, renameSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';
import { setTimeout as delay } from 'node:timers/promises';
import { startAdapter } from '../../apps/adapter/src/main.ts';
import { terminalTool } from '../../apps/adapter/src/opencode/terminal-tools.ts';
import { outlookDraftHelper } from '../../apps/adapter/src/runs/terminal-work-folder.ts';
import type { Update } from '../../apps/adapter/src/telegram/inbox.ts';
import { TelegramApi } from '../../apps/adapter/src/telegram/poller.ts';
import { startRuntime } from '../../apps/launcher/src/runtime.ts';
import { until } from '../../scripts/phase0/probe-http.ts';
import { completion, toolCall, type WireRequest } from './synthetic-completion.ts';
import { guardedFixtureDirectory } from '../project-test-directory.ts';
import { dataDirectory } from './test-data.ts';
import { waitForFixtureBroker, webAPI } from './web-api.ts';

type Json = Record<string, any>;
const alias = 'synthetic-main-terminal';
const owner = 4343;
const telegramToken = 'OEP_TELEGRAM_SAMPLE_BOT_TOKEN';
const updates: Update[] = [];
const deliveries: string[] = [];
class SyntheticTelegram extends TelegramApi {
  override async call<T>(method: string, payload: unknown): Promise<T> {
    if (method === 'getMe') return { id: 84, is_bot: true, username: 'SyntheticTerminalBot' } as T;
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
const json = async (response: Response, status = 200) => {
  const body = await response.json() as Json;
  assert.equal(response.status, status, JSON.stringify(body));
  return body;
};
const finalStates = ['verified', 'failed', 'indeterminate', 'cancelled'];
/** A tool result as the model receives it: JSON text, sometimes quoted once more. */
const parsed = (value: unknown): Json => {
  let current = value;
  for (let round = 0; typeof current === 'string' && round < 3; round++) {
    try { current = JSON.parse(current); } catch { break; }
  }
  // An error result comes wrapped as a tool execution error whose message is the result.
  const error = (current as Json | null)?.error;
  if (error?.type === 'tool.execution' && typeof error.message === 'string') return parsed(error.message);
  return typeof current === 'object' && current ? current as Json : { text: String(current) };
};

/** The commands the synthetic model runs, in order, and what it saw after each. */
const desktopCommands = [
  // Inside the cmd scope (owner decision 2026-12-16): a redirection into a file would ask the owner, so node writes it.
  { program: 'cmd', cwd: 'folder', args: ['/d', '/c', 'cd & node -e "require(`fs`).writeFileSync(`made.txt`, `synthetic-work`)"'] },
  { program: 'powershell', cwd: 'folder', args: ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', outlookDraftHelper, '-LoadOnly'] },
  { program: 'powershell', cwd: 'folder', args: ['-NoProfile', '-EncodedCommand', 'SQBFAFgA'] },
  { program: 'cmd', cwd: 'folder', args: ['/c', 'runas /user:Administrator cmd'] },
  { program: 'powershell', cwd: 'folder', args: ['-NoProfile', '-Command', 'iex "Get-Date"'] },
];
const telegramCommands = [
  { program: 'cmd', cwd: 'folder', args: ['/d', '/c', 'cd & type made.txt 2>nul & node -e "require(`fs`).writeFileSync(`telegram.txt`, `telegram-work`)"'] },
  { program: 'python', args: ['-c', 'print("sandbox")'] },
  { program: 'powershell', cwd: 'folder', args: ['-NoProfile', '-enc', 'SQBFAFgA'] },
];

test('Main runs folder commands as the owner in its own conversation folder, on the desktop and over Telegram', { timeout: 300_000 }, async () => {
  const root = mkdtempSync(join(dataDirectory(), 'main-terminal-'));
  // A folder outside OEP's data that a second conversation's workspace is turned into a junction to (review fixes
  // 2026-12-11): deleting that conversation and the next start's cleanup must leave it alone.
  const victim = guardedFixtureDirectory('oep-main-terminal-victim-');
  mkdirSync(join(victim, 'terminal'));
  writeFileSync(join(victim, 'terminal', 'keep.txt'), 'synthetic outside file');
  const results: Record<'desktop' | 'telegram', Json[]> = { desktop: [], telegram: [] };
  const toolLists: Record<'desktop' | 'telegram', string[][]> = { desktop: [], telegram: [] };
  const synthetic: typeof fetch = async (target, init) => {
    if (String(target).endsWith('/models') || init?.method === 'GET') return Response.json({ object: 'list', data: [{ id: alias }] });
    const text = String(init?.body);
    if (text.includes('Reply with exactly OEP-READY.')) return Response.json({ choices: [{ message: { content: 'OEP-READY' }, finish_reason: 'stop' }] });
    const { model, messages, tools } = JSON.parse(text) as WireRequest;
    const lastUser = messages.findLastIndex(message => message.role === 'user');
    const prompt = JSON.stringify(messages[lastUser]?.content);
    const kind = prompt.includes('MAIN TERMINAL DESKTOP') ? 'desktop' : prompt.includes('MAIN TERMINAL TELEGRAM') ? 'telegram' : undefined;
    if (!kind) return completion(model, [{ role: 'assistant', content: 'OK' }], 'stop');
    toolLists[kind].push((tools ?? []).map(({ function: fn }) => fn?.name ?? ''));
    const done = messages.slice(lastUser + 1).filter(message => message.role === 'tool');
    results[kind] = done.map(message => parsed(message.content));
    const commands = kind === 'desktop' ? desktopCommands : telegramCommands;
    if (done.length < commands.length) {
      return completion(model, toolCall(0, kind + '-' + done.length, terminalTool, commands[done.length]), 'tool_calls');
    }
    return completion(model, [{ role: 'assistant', content: kind === 'desktop' ? 'Desktop terminal finished.' : 'Telegram terminal finished.' }], 'stop');
  };
  const runtime = await startRuntime(root, { url: 'http://example.invalid/v1', alias, key: randomUUID(), fetch: synthetic, isolatedJob: true },
    join(root, 'profile'));
  try {
    const app = await startAdapter(root, runtime, () => {}, true, undefined, telegram);
    let session = '';
    let folder = '';
    try {
      const api = await webAPI(app.pairURL());
      // Desktop: a paired turn of Main without a project.
      session = (await json(await api.post('/api/sessions', {}), 201)).id;
      await waitForFixtureBroker(runtime.client, join(runtime.root, 'model-work', session));
      const route = '/api/sessions/' + session;
      const turn = randomUUID();
      await json(await api.post(route + '/turns', { id: turn, text: 'MAIN TERMINAL DESKTOP', attachments: [], workbook: false }), 202);
      const state = await until(async signal => {
        const current = await json(await api.get(route + '/state', signal));
        return finalStates.includes(current.runs.at(-1)?.state) ? current : undefined;
      }, 120_000);
      assert.equal(state.runs.at(-1).state, 'verified', JSON.stringify(results.desktop));
      assert.ok(toolLists.desktop.every(names => names.includes(terminalTool)), 'the desktop turn is offered the terminal');
      folder = join(runtime.root, 'sessions', session, 'terminal');
      const [cwd, helper, encoded, elevated, invoke] = results.desktop;
      // The first command ran in the per-conversation folder, as a folder command, and left its file there.
      assert.equal(cwd.folder, true, JSON.stringify(cwd));
      assert.equal(String(cwd.stdout).trim().toLowerCase(), folder.toLowerCase());
      assert.equal(readFileSync(join(folder, 'made.txt'), 'utf8').trim(), 'synthetic-work');
      // The Outlook helper is in the folder and runs with -File.
      assert.ok(existsSync(join(folder, outlookDraftHelper)));
      assert.equal(helper.exitCode, 0, JSON.stringify(helper));
      // The existing refusals still hold in Main's folder.
      for (const refused of [encoded, elevated, invoke]) assert.equal(refused.error, 'terminal-command-refused', JSON.stringify(refused));

      // Telegram: the owner's message to Main's bot.
      const bound = (await json(await api.post('/api/settings/channels', { action: 'bind', confirmed: true, credentialRef: telegramToken,
        agentId: 'main' }))).accounts.find(({ agentId }: Json) => agentId === 'main');
      assert.ok(bound, 'the synthetic bot is bound to Main');
      updates.push({ update_id: 1, message: { message_id: 1, date: Math.floor(Date.now() / 1000), chat: { id: owner, type: 'private' },
        from: { id: owner }, text: 'MAIN TERMINAL TELEGRAM' } });
      await until(async () => deliveries.some(reply => reply.includes('Telegram terminal finished')) || undefined, 120_000);
      assert.ok(toolLists.telegram.length && toolLists.telegram.every(names => names.includes(terminalTool)), 'the Telegram turn is offered the terminal');
      const [telegramCwd, sandbox, telegramEncoded] = results.telegram;
      assert.equal(telegramCwd.folder, true, JSON.stringify(telegramCwd));
      // A Telegram conversation has its own work folder: the desktop file is not there, its own file is.
      const own = String(telegramCwd.stdout).split(/\r?\n/)[0].trim();
      assert.match(own, /\\sessions\\[0-9a-f-]{36}\\terminal$/i);
      assert.notEqual(own.toLowerCase(), folder.toLowerCase());
      assert.equal(readFileSync(join(own, 'telegram.txt'), 'utf8').trim(), 'telegram-work');
      assert.doesNotMatch(String(telegramCwd.stdout), /synthetic-work/);
      assert.deepEqual(sandbox, { isError: true, error: 'terminal-command-unavailable', reason: 'Over Telegram use cwd "folder".' });
      assert.equal(telegramEncoded.error, 'terminal-command-refused', JSON.stringify(telegramEncoded));

      // Deleting the desktop conversation removes its work folder; the Telegram conversation keeps its own.
      await json(await api.post(route + '/remove', { decision: 'accept' }));
      assert.equal(existsSync(folder), false);
      assert.equal(existsSync(join(runtime.root, 'sessions', session)), true, 'the rest of the conversation workspace stays');
      assert.equal(existsSync(join(own, 'telegram.txt')), true);
      // A folder left behind (a program kept a file open at delete time) is removed at the next start.
      mkdirSync(folder, { recursive: true });
      writeFileSync(join(folder, 'left.txt'), 'synthetic');

      // The agent runs as the owner, so it can turn a conversation workspace into a junction to a folder outside OEP's
      // data. Deleting that conversation removes nothing there.
      const linked = (await json(await api.post('/api/sessions', {}), 201)).id;
      const linkedWorkspace = join(runtime.root, 'sessions', linked);
      if (existsSync(linkedWorkspace)) renameSync(linkedWorkspace, linkedWorkspace + '-moved');
      symlinkSync(victim, linkedWorkspace, 'junction');
      await json(await api.post('/api/sessions/' + linked + '/remove', { decision: 'accept' }));
      assert.equal(readFileSync(join(victim, 'terminal', 'keep.txt'), 'utf8'), 'synthetic outside file');
    } finally { await app.close(); }
    const again = await startAdapter(root, runtime, () => {});
    try {
      assert.equal(existsSync(folder), false);
      assert.equal(existsSync(join(runtime.root, 'sessions', session)), true);
      // Startup cleanup of the deleted conversation behind the junction leaves the outside folder alone too.
      assert.equal(readFileSync(join(victim, 'terminal', 'keep.txt'), 'utf8'), 'synthetic outside file');
    } finally { await again.close(); }
  } finally {
    await runtime.stop();
    rmSync(victim, { recursive: true, force: true });
  }
});
