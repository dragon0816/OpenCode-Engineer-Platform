// A Teams question in a conversation that runs on an external helper (owner decision 2026-12-12): the helper has no Teams
// tools, so OEP shows its own note under the reply, in zh-TW and en, that Teams needs a Gateway model and where to switch;
// an ordinary message gets none; with 「讀取 Teams」 off the note is the existing "Read Teams is off" text. The owner's
// Telegram chat with a helper assistant gets the same note as a line under the reply. Synthetic helper, Teams driver and
// Telegram bot only; no real account, Teams page or helper CLI is used. Screenshots (1440 px) of the note in zh-TW and en
// are written when OEP_TEAMS_SCREENSHOTS names a folder.
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';
import { setTimeout as delay } from 'node:timers/promises';
import { startAdapter } from '../../apps/adapter/src/main.ts';
import type { Update } from '../../apps/adapter/src/telegram/inbox.ts';
import { TelegramApi } from '../../apps/adapter/src/telegram/poller.ts';
import { until } from '../../scripts/phase0/probe-http.ts';
import { helperAdapterRuntime, memoryHelper } from '../fixtures/external-helpers/memory-cli.ts';
import { FakeTeamsDriver } from '../fixtures/teams/fake-driver.ts';
import { chromium } from './chromium.ts';
import { selectLocale } from './gui-locales.ts';
import { dataDirectory } from './test-data.ts';
import { webAPI } from './web-api.ts';

type Json = Record<string, any>;

const zhGateway = 'Teams 工具只在使用 Gateway 模型的對話中提供，這個對話目前使用 Claude Code。要查 Teams，請按訊息框下方的「模型」，' +
  '在「公司 Gateway」選一個模型後再問一次。';
const enGateway = 'Teams tools are offered only in conversations that use a Gateway model; this conversation uses Claude Code. ' +
  'To ask about Teams, press Model under the message box, choose a model under Company Gateway, and ask again.';
const zhOff = '「讀取 Teams」已在「設定 → 本機工作台」關閉。';
const enOff = 'Reading Teams is turned off in Settings → Local workbench.';

/** A synthetic Telegram bot for the owner's private chat. */
const owner = 7171;
const telegramToken = 'OEP_TELEGRAM_SAMPLE_BOT_TOKEN';
const updates: Update[] = [];
const deliveries: string[] = [];
class SyntheticTelegram extends TelegramApi {
  override async call<T>(method: string, payload: unknown): Promise<T> {
    if (method === 'getMe') return { id: 86, is_bot: true, username: 'SyntheticHintBot' } as T;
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

test('a Teams question on a helper shows OEP\'s Gateway note in zh-TW and en, none for other messages, the off text when Teams is off, and a Telegram line',
  { timeout: 240_000 }, async () => {
    const root = mkdtempSync(join(dataDirectory(), 'teams-hint-'));
    let replies = 0;
    // The helper answers every message with a numbered synthetic reply (as Claude Code would refuse a Teams question).
    const helper = memoryHelper(root, undefined, undefined, (_work, task) =>
      `SYNTHETIC-REPLY-${++replies} ${/TG-HINT/.test(task) ? 'TG-HINT ' : ''}no access here`);
    const adapter = await startAdapter(root, helperAdapterRuntime(root), () => {}, true, undefined, telegram, {
      executor: helper.executor, intakeFixture: () => ({ installation: 'detected', login: 'signedIn', version: '1.2.3' }),
    }, undefined, undefined, { teams: { driver: new FakeTeamsDriver() } });
    let page: Awaited<ReturnType<typeof chromium>> | undefined;
    try {
      const api = await webAPI(adapter.pairURL());
      const json = async (response: Response, status = 200) => {
        const body = await response.json() as Json;
        assert.equal(response.status, status, JSON.stringify(body));
        return body;
      };
      // The main assistant runs on Claude Code, as on the company test PC.
      const settingsRoute = '/api/settings/external-helpers';
      const { revision } = (await json(await api.get(settingsRoute))).find(({ provider }: Json) => provider === 'claude_code');
      await json(await api.post(settingsRoute, { provider: 'claude_code', revision, enabled: true }));
      const main = (await json(await api.get('/api/agents/main'))).agent;
      await json(await api.post('/api/agents/main', { action: 'edit', revision: main.revision, modelSource: 'claude_code' }));

      page = await chromium(join(root, 'c'));
      const element = (selector: string) => `document.querySelector(${JSON.stringify(selector)})`;
      const notes = (code: string) => page!.evaluate<string[]>(
        `[...document.querySelectorAll('#messages [data-teams-hint="${code}"]')].map(note => note.textContent)`);
      const send = async (text: string, reply: number) => {
        await page!.ready(`${element('#prompt')} && !${element('#send')}.disabled`, 25_000);
        await page!.evaluate(`(() => { const prompt = ${element('#prompt')}; prompt.value = ${JSON.stringify(text)};
          prompt.dispatchEvent(new Event('input', { bubbles: true })); ${element('#send')}.click(); })()`);
        await page!.ready(`document.querySelector('#messages').textContent.includes('SYNTHETIC-REPLY-${reply} ')`, 60_000);
      };
      const shots = process.env.OEP_TEAMS_SCREENSHOTS;
      const shoot = async (name: string) => {
        if (!shots) return;
        await page!.evaluate(`${element('#messages [data-teams-hint]:last-of-type')}?.scrollIntoView({ block: 'center' })`);
        mkdirSync(shots, { recursive: true });
        const { data } = await page!.command<{ data: string }>('Page.captureScreenshot', { format: 'png', fromSurface: true });
        writeFileSync(join(shots, name), Buffer.from(data, 'base64'));
      };
      await page.command('Emulation.setDeviceMetricsOverride', { width: 1440, height: 1000, deviceScaleFactor: 1, mobile: false });
      await page.command('Page.navigate', { url: adapter.pairURL() });
      await page.ready(`${element('#composer-model-name')}?.textContent === 'Claude Code'`, 25_000);
      await selectLocale(page, 'zh-TW');

      // The owner's question from the company test PC: one note, OEP's own text, under the helper's reply.
      await send('Teams 最近有誰找我', 1);
      await page.ready(`document.querySelectorAll('#messages [data-teams-hint]').length === 1`);
      assert.deepEqual(await notes('gateway'), [zhGateway]);
      assert.equal(await page.evaluate(`${element('#messages [data-teams-hint]')}.getAttribute('role')`), 'status');
      await shoot('teams-helper-hint-zh-TW-1440.png');

      // An ordinary message gets no note.
      await send('幫我整理這週的重點', 2);
      await delay(300);
      assert.deepEqual(await notes('gateway'), [zhGateway]);
      assert.deepEqual(await notes('disabled'), []);

      // English: the same note in English.
      await selectLocale(page, 'en');
      await page.ready(`${element('#messages [data-teams-hint="gateway"]')}?.textContent === ${JSON.stringify(enGateway)}`);
      await shoot('teams-helper-hint-en-1440.png');

      // 「讀取 Teams」 off: the existing text instead of the Gateway note.
      await json(await api.post('/api/settings/teams', { mode: 'read', enabled: false }));
      await send('今天teams有那些新的訊息', 3);
      await page.ready(`document.querySelectorAll('#messages [data-teams-hint]').length === 2`);
      assert.deepEqual(await notes('disabled'), [enOff]);
      assert.deepEqual(await notes('gateway'), [enGateway]);
      await selectLocale(page, 'zh-TW');
      await page.ready(`${element('#messages [data-teams-hint="disabled"]')}?.textContent === ${JSON.stringify(zhOff)}`);
      assert.deepEqual(await notes('gateway'), [zhGateway]);
      await json(await api.post('/api/settings/teams', { mode: 'read', enabled: true }));

      // The owner's Telegram private chat with the helper assistant: the reply ends with the note for Telegram.
      const bound = (await json(await api.post('/api/settings/channels', { action: 'bind', confirmed: true, credentialRef: telegramToken,
        agentId: 'main' }))).accounts.find(({ agentId, state }: Json) => agentId === 'main' && state === 'enabled');
      assert.ok(bound, 'the synthetic bot is bound to the main assistant');
      let updateId = 1;
      const telegramTurn = async (text: string, marker: string) => {
        const start = deliveries.length;
        updates.push({ update_id: updateId, message: { message_id: updateId, date: Math.floor(Date.now() / 1000),
          chat: { id: owner, type: 'private' }, from: { id: owner }, text } } as Update);
        updateId += 1;
        try { return await until(async () => deliveries.slice(start).find(reply => reply.includes(marker)), 90_000); }
        catch (error) { throw new Error(`no Telegram reply with ${marker}: ${JSON.stringify(deliveries.slice(start))}`, { cause: error }); }
      };
      const line = await telegramTurn('TG-HINT Teams 最近有誰找我', 'TG-HINT');
      assert.match(line, /^SYNTHETIC-REPLY-\d+ TG-HINT no access here\n\nTeams 工具只在使用 Gateway 模型的對話中提供，這個智能體目前使用 Claude Code。/);
      assert.match(line, /請在 OEP 的智能體設定 →「模型」分頁 →「預設模型」選一個「公司 Gateway」模型。$/);
      const plain = await telegramTurn('TG-PLAIN 你好', 'SYNTHETIC-REPLY-');
      assert.doesNotMatch(plain, /Teams/);
    } finally {
      await page?.close();
      await adapter.close();
    }
  });
