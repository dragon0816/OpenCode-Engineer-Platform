import assert from 'node:assert/strict';
import { join } from 'node:path';
import { test } from 'node:test';
import { startAdapter } from '../../apps/adapter/src/main.ts';
import type { Runtime } from '../../apps/launcher/src/runtime.ts';
import { chromium } from './chromium.ts';
import { selectLocale } from './gui-locales.ts';
import { dataDirectory } from './test-data.ts';
import { webAPI } from './web-api.ts';

// After an OEP restart OpenCode can answer later than OEP. The conversation then shows "OpenCode temporarily
// unavailable"; once OpenCode answers again the notice must clear without any new conversation event.
test('the OpenCode unavailable notice clears once OpenCode answers again', { timeout: 120_000 }, async () => {
  const root = dataDirectory();
  let available = false;
  let reads = 0;
  const runtime = {
    root, version: '2.3.2', alias: 'synthetic-main', aliases: ['synthetic-main'], builtInAliases: ['synthetic-main'],
    redact: (value: string) => value,
    endpoint: { request: async (path: string) => path === '/api/event' ? new Response(new ReadableStream({
      start(controller) {
        controller.enqueue(new TextEncoder().encode('data: ' + JSON.stringify({ type: 'server.connected' }) + '\n\n'));
      },
    })) : new Response(null, { status: 503 }) },
    client: {
      session: { create: async (profile: object) => ({ ...profile, id: 'synthetic-recovery' }) },
      message: { list: async () => {
        reads++;
        if (!available) throw new Error('Synthetic OpenCode still starting');
        return { data: [
          { id: 'answer', type: 'assistant', time: { created: 2 }, content: [{ type: 'text', text: 'Synthetic answer after restart' }] },
          { id: 'question', type: 'user', time: { created: 1 }, text: 'Synthetic question' },
        ], cursor: {} };
      } },
    },
  } as unknown as Runtime;
  const server = await startAdapter(root, runtime, () => {});
  try {
    const api = await webAPI(server.pairURL());
    const created = await api.post('/api/projects/default/sessions', { agent: 'inspector' });
    assert.equal(created.status, 201);
    const { id } = await created.json();
    const page = await chromium(join(root, 'chromium'));
    try {
      await page.command('Page.navigate', { url: server.pairURL() });
      const selector = JSON.stringify(`[data-session="${id}"]`);
      await page.ready(`document.querySelector(${selector})`);
      await page.evaluate(`document.querySelector(${selector}).click()`);
      await page.ready("!document.querySelector('#error').hidden && document.querySelector('#error').textContent.includes('OpenCode')");
      const before = reads;
      available = true;
      // No event arrives from OpenCode; the page checks again by itself.
      await page.ready("document.querySelector('#error').hidden && document.querySelector('#messages').textContent.includes('Synthetic answer after restart')", 20_000);
      assert.ok(reads > before);
    } finally {
      await page.close();
    }
  } finally {
    await server.close();
  }
});

// Owner decision 2026-12-09: "OpenCode is busy" is a calm status, not an error. The page shows it in the warning style of
// pending badges, as a status for screen readers, in both languages; a real error keeps the error style.
test('the OpenCode busy notice uses the warning style, not the error style, in both languages', { timeout: 120_000 }, async () => {
  const root = dataDirectory();
  const runtime = {
    root, version: '2.3.2', alias: 'synthetic-main', aliases: ['synthetic-main'], builtInAliases: ['synthetic-main'],
    redact: (value: string) => value,
    endpoint: { request: async (path: string) => path === '/api/event' ? new Response(new ReadableStream({
      start(controller) {
        controller.enqueue(new TextEncoder().encode('data: ' + JSON.stringify({ type: 'server.connected' }) + '\n\n'));
      },
    })) : new Response(null, { status: 503 }) },
    client: {
      session: { create: async (profile: object) => ({ ...profile, id: 'synthetic-busy' }) },
      message: { list: async () => ({ data: [
        { id: 'question', type: 'user', time: { created: 1 }, text: 'Synthetic question while OpenCode is busy' },
      ], cursor: {} }) },
    },
  } as unknown as Runtime;
  const server = await startAdapter(root, runtime, () => {});
  try {
    const api = await webAPI(server.pairURL());
    const created = await api.post('/api/projects/default/sessions', { agent: 'inspector' });
    assert.equal(created.status, 201);
    const { id } = await created.json();
    const page = await chromium(join(root, 'chromium'));
    try {
      // The adapter's own payload for an unconfirmed turn whose check has had no answer for a minute (see the contract
      // test in chat-turn-routing): the usual checking detail plus the separate busy notice.
      // Scripts added for new documents run only once the Page domain is enabled.
      await page.command('Page.enable');
      await page.command('Page.addScriptToEvaluateOnNewDocument', { source: `(() => {
        const original = window.fetch;
        window.fetch = async (...args) => {
          const response = await original(...args);
          const mode = sessionStorage.getItem('syntheticTurn');
          if (!mode || !String(args[0]).endsWith('/state') || !response.ok) return response;
          const state = await response.clone().json();
          state.runs = [...state.runs, { id: 'synthetic-turn', createdAt: Date.now(), mode: 'web-chat', alias: 'synthetic-main',
            ...(mode === 'busy' ? { state: 'indeterminate', error: 'OEP 正在核對原訊息是否已儲存在 OpenCode。',
              errorDetail: { code: 'turn-submission-unconfirmed', text: 'OEP 正在核對原訊息是否已儲存在 OpenCode。' },
              noticeDetail: { code: 'turn-opencode-busy', text: 'OpenCode 忙碌中，正在等待回應。' } }
              : { state: 'failed', error: 'OEP 在這次處理完成前停止。', errorDetail: { code: 'turn-service-stopped', text: 'OEP 在這次處理完成前停止。' } }) }];
          return new Response(JSON.stringify(state), { status: response.status, headers: response.headers });
        };
      })()` });
      await page.command('Page.navigate', { url: server.pairURL() });
      const selector = JSON.stringify(`[data-session="${id}"]`);
      await page.ready(`document.querySelector(${selector})`);
      // The page reads the conversation's state again when it opens it after a reload.
      const reopen = async (mode: 'busy' | 'failed') => {
        // The old document also matches the ready condition until the reload replaces it, so it is marked first.
        await page.evaluate(`sessionStorage.setItem('syntheticTurn', ${JSON.stringify(mode)});
          document.documentElement.dataset.stale = 'true'`);
        await page.command('Page.reload');
        await page.ready(`!document.documentElement.dataset.stale && document.readyState === 'complete' && document.querySelector(${selector})`);
        await page.evaluate(`document.querySelector(${selector}).click()`);
      };
      const tone = () => page.evaluate<{ role: string | null; tone?: string; background: string; color: string; warning: string; error: string }>(`(() => {
        const notice = document.querySelector('#error');
        const probe = (variable) => {
          const element = document.createElement('span');
          element.style.background = 'var(' + variable + ')';
          document.body.append(element);
          const value = getComputedStyle(element).backgroundColor;
          element.remove();
          return value;
        };
        const style = getComputedStyle(notice);
        return { role: notice.getAttribute('role'), tone: notice.dataset.tone, background: style.backgroundColor, color: style.color,
          warning: probe('--highlight-surface'), error: probe('--error-surface') };
      })()`);
      const texts = {
        'zh-TW': 'OpenCode 忙碌中，正在等待回應。完成後會自動繼續；也可以按「停止處理」結束這次處理。',
        en: 'OpenCode is busy, so OEP is waiting for its answer. This continues by itself once OpenCode answers, and Stop ends this turn.',
      } as const;
      for (const locale of ['zh-TW', 'en'] as const) {
        await selectLocale(page, locale);
        await reopen('busy');
        await page.ready(`!document.querySelector('#error').hidden && document.querySelector('#error').textContent === ${JSON.stringify(texts[locale])}`);
        const busy = await tone();
        assert.equal(busy.role, 'status', locale);
        assert.equal(busy.tone, 'warning', locale);
        assert.equal(busy.background, busy.warning, locale + ': the busy notice uses the warning surface');
        assert.notEqual(busy.background, busy.error, locale + ': the busy notice is not shown as an error');
        // Stop stays available while OpenCode is busy.
        assert.equal(await page.evaluate("document.querySelector('#cancel-turn')?.hidden === false"), true, locale);
        // A real error after it keeps the error style.
        await reopen('failed');
        await page.ready("!document.querySelector('#error').hidden && !document.querySelector('#error').dataset.tone");
        const failed = await tone();
        assert.equal(failed.role, 'alert', locale);
        assert.equal(failed.background, failed.error, locale + ': a real error keeps the error surface');
      }
    } finally {
      await page.close();
    }
  } finally {
    await server.close();
  }
});
