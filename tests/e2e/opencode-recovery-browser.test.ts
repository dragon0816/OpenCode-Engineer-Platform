import assert from 'node:assert/strict';
import { join } from 'node:path';
import { test } from 'node:test';
import { startAdapter } from '../../apps/adapter/src/main.ts';
import type { Runtime } from '../../apps/launcher/src/runtime.ts';
import { chromium } from './chromium.ts';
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
