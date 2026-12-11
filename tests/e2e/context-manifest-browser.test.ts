// The context manifest in a turn's 「進階」 details (owner decision 2026-12-10), in Chromium and in both languages: a short
// summary of the history the model received and the appended blocks, and 「複製診斷資訊」, which copies the manifest JSON
// without any conversation text. Set OEP_CAPTURE_CONTEXT_MANIFEST=1 to save screenshots to docs/validation/context-manifest.
// Synthetic fixtures only. The synthetic transport stands in for OpenCode and the relay: each model call reports the
// history counts the relay would (the counting itself is covered by tests/contract/context-manifest.test.ts).
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';
import type { ModelCall } from '../../packages/contracts/src/run.ts';
import { startAdapter } from '../../apps/adapter/src/main.ts';
import { startBrokerMcp } from '../../apps/adapter/src/opencode/broker-mcp.ts';
import { discoverRemoteMcp } from '../../apps/adapter/src/opencode/remote-mcp-broker.ts';
import { ToolTickets } from '../../apps/adapter/src/opencode/tool-tickets.ts';
import type { Runtime } from '../../apps/launcher/src/runtime.ts';
import { until } from '../../scripts/phase0/probe-http.ts';
import { projectSessionTransport } from '../fixtures/project-session-runtime.ts';
import { chromium } from './chromium.ts';
import { assertUiText } from './forbidden-shell-text.ts';
import { webAPI } from './web-api.ts';

type Json = Record<string, any>;

test('the advanced details show the context manifest and copy it without content', { timeout: 300_000, skip: process.platform !== 'win32' }, async () => {
  const root = mkdtempSync(join(process.env.OEP_DATA_DIR!, 'context-manifest-'));
  const alias = 'synthetic-context';
  const toolTickets = new ToolTickets();
  const broker = await startBrokerMcp(toolTickets, await discoverRemoteMcp([], text => text));
  const base = projectSessionTransport({ root, version: '2.3.2', alias, aliases: [alias], builtInAliases: [alias], credentialsConfigured: true,
    toolTickets, redact: (text: string) => text,
    endpoint: { prewarm: async () => {}, request: async () => new Response(null, { status: 503 }) },
  } as unknown as Runtime, join(root, 'transcript.json'), async text => /[a-z]/.test(text.slice(0, 4))
    ? 'Synthetic answer about the quarterly plan.' : '這是關於季度計畫的合成回覆。');
  // What the relay reports for a long conversation: 12 history messages (turns 8–14) kept, 9 left out by the message
  // limit, 6 of them tool messages, one external helper turn.
  const context: ModelCall['context'] = { history: 12, turns: 7, firstTurn: 8, lastTurn: 14, currentTurn: 15, firstRun: randomUUID(),
    lastRun: randomUUID(), droppedTurns: 7, droppedMessages: 9, cap: 'messages', toolMessages: 6, merged: 0, helperTurns: 1, helperChars: 840 };
  const model = { ...base, gatewaySince: (cursor: number, run?: string) => base.gatewaySince(cursor, run).map(call => ({ ...call, context,
    prompt: { system: 3100, tools: 2400, toolCount: 12, history: 5200, turn: 900, attachments: 0, total: 11_600 } })) } as Runtime;
  const app = await startAdapter(root, model, () => {});
  const capture = process.env.OEP_CAPTURE_CONTEXT_MANIFEST === '1';
  const shots = join('docs', 'validation', 'context-manifest');
  const page = await chromium(join(root, 'chromium'));
  try {
    const api = await webAPI(app.pairURL());
    const json = async (response: Response, status = 200) => {
      const body = await response.json() as Json;
      assert.equal(response.status, status, JSON.stringify(body));
      return body;
    };
    const [name, ...cookie] = api.cookie.split('=');
    await page.command('Network.setCookie', { name, value: cookie.join('='), url: api.origin + '/', httpOnly: true });
    await page.command('Emulation.setDeviceMetricsOverride', { width: 1280, height: 860, deviceScaleFactor: 1, mobile: false });
    await page.command('Page.navigate', { url: api.origin + '/' });
    await page.ready("!document.querySelector('#new-session')?.disabled");

    for (const locale of ['zh-TW', 'en'] as const) {
      const en = locale === 'en';
      const { id: session } = await json(await api.post('/api/sessions', {}), 201);
      const route = '/api/sessions/' + session;
      const ownerText = en ? 'Synthetic question about the quarterly plan in C:\\OEP-Synthetic\\plan.xlsx' : '請整理 C:\\OEP-Synthetic\\plan.xlsx 的季度計畫';
      const id = randomUUID();
      await json(await api.post(route + '/turns', { id, text: ownerText, attachments: [], workbook: false }), 202);
      const run = await until(async () => {
        const found = (await json(await api.get(route + '/state'))).runs.find((item: Json) => item.id === id);
        if (found?.state === 'failed') assert.fail(JSON.stringify(found));
        return found?.state === 'verified' && found.contextManifest ? found : undefined;
      }, 30_000);
      // The page's run carries the manifest: sizes and counts, never the owner's text or the path.
      assert.equal(run.contextManifest.run, id);
      assert.equal(run.contextManifest.session, run.contextManifest.session.replace(/[^0-9a-f-]/g, ''));
      assert.ok(!JSON.stringify(run.contextManifest).includes('OEP-Synthetic'));
      assert.ok(!JSON.stringify(run.contextManifest).includes('plan.xlsx'));

      await page.evaluate(`localStorage.setItem('oep.locale', ${JSON.stringify(locale)}); location.reload()`);
      await page.ready(`document.documentElement.lang === ${JSON.stringify(locale)} && !document.querySelector('#new-session')?.disabled`);
      await page.ready(`document.querySelector('[data-session="${session}"]') !== null`);
      await page.evaluate(`document.querySelector('[data-session="${session}"]').click()`);
      const card = `[data-timing="${id}"]`;
      await page.ready(`document.querySelector('${card} [data-context-copy]') !== null`, 30_000);
      await page.evaluate(`(() => { const card = document.querySelector('${card}'); card.open = true; card.scrollIntoView({ block: 'center' }); })()`);
      const text = await page.evaluate<string>(`document.querySelector('${card}').innerText`);
      const expected = en
        ? ['History: 12 messages (turns 8–14)', 'left out by the message limit: 9', 'tool messages: 6', 'merged messages: 0',
          'external helper turns: 1', 'Standing context ≈', 'delegation results: 0', 'no project memory', 'Copy diagnostics']
        : ['歷史：12 則（第 8–14 輪）', '因則數上限捨棄 9 則', '工具訊息 6 則', '併入訊息 0', '外部幫手 1 輪', '固定脈絡約',
          '委派結果 0 筆', '專案記憶未附加', '複製診斷資訊'];
      for (const part of expected) assert.ok(text.includes(part), `${locale}: missing ${part} in ${text}`);
      assertUiText(text, 'context manifest ' + locale);

      // 「複製診斷資訊」 copies the manifest JSON; the clipboard is captured in the page.
      await page.evaluate(`(() => { window.__copied = []; Object.defineProperty(navigator, 'clipboard', { configurable: true,
        value: { writeText: async value => { window.__copied.push(value); } } }); })()`);
      await page.evaluate(`document.querySelector('${card} [data-context-copy]').click()`);
      await page.ready(`window.__copied.length === 1`, 10_000);
      const copied = JSON.parse(await page.evaluate<string>('window.__copied[0]'));
      assert.deepEqual(copied, run.contextManifest);
      assert.equal(copied.calls[0].droppedMessages, 9);
      for (const piece of [ownerText, 'OEP-Synthetic', 'plan.xlsx', '季度', 'quarterly']) assert.ok(!JSON.stringify(copied).includes(piece), piece);
      await page.ready(`document.querySelector('${card} .context-status').textContent === ${JSON.stringify(en
        ? 'Diagnostics copied (no conversation content).' : '已複製診斷資訊（不含對話內容）。')}`, 10_000);
      if (capture) {
        await new Promise(resolve => setTimeout(resolve, 300));
        mkdirSync(shots, { recursive: true });
        const { data } = await page.command<{ data: string }>('Page.captureScreenshot', { format: 'png', fromSurface: true });
        writeFileSync(join(shots, `${locale}-advanced.png`), Buffer.from(data, 'base64'));
      }
    }
  } finally {
    try { await page.close(); await app.close(); await broker.close(); toolTickets.close(); }
    finally { rmSync(root, { recursive: true, force: true }); }
  }
});
