import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { join } from 'node:path';
import { test } from 'node:test';
import { startAdapter } from '../../apps/adapter/src/main.ts';
import type { Runtime } from '../../apps/launcher/src/runtime.ts';
import { chromium } from './chromium.ts';
import { selectLocale } from './gui-locales.ts';
import { dataDirectory } from './test-data.ts';
import { webAPI } from './web-api.ts';

function turn(index: number, question: string = `Synthetic question ${index}\nFollow-up detail`) {
  const created = index * 1000;
  return [
    { id: 'question-' + index, type: 'user' as const, time: { created }, text: question },
    { id: 'answer-' + index, type: 'assistant' as const, time: { created: created + 1 },
      content: [{ type: 'text' as const, text: `Synthetic answer ${index}\n` + 'Additional context. '.repeat(index % 5 * 8) }] },
  ] as const;
}

test('navigates a paginated synthetic conversation in Chromium', async () => {
  const root = dataDirectory();
  const questionCount = 520;
  const history = Array.from({ length: questionCount }, (_, index) => turn(index + 1)).flat();
  const longID = randomUUID();
  const emptyID = randomUUID();
  const encoder = new TextEncoder();
  let upstream: ReadableStreamDefaultController<Uint8Array>;
  let fullReads = 0;
  let created = 0;
  const emit = (type: string) => upstream.enqueue(encoder.encode(
    'data: ' + JSON.stringify({ type, data: { sessionID: longID } }) + '\n\n'));
  const runtime = {
    root, version: '2.3.2', alias: 'synthetic-main', aliases: ['synthetic-main'], builtInAliases: ['synthetic-main'],
    redact: (value: string) => value,
    endpoint: { request: async (path: string) => path === '/api/event' ? new Response(new ReadableStream({
      start(controller) {
        upstream = controller;
        emit('server.connected');
      },
    })) : new Response(null, { status: 503 }) },
    client: {
      session: { create: async (profile: object) => ({ ...profile, id: created++ === 0 ? longID : emptyID }) },
      message: { list: async ({ sessionID, cursor, limit, order }: { sessionID: string; cursor?: string; limit: number; order?: string }) => {
        if (sessionID !== longID) return { data: [] };
        const start = cursor ? Number(cursor) : 0;
        if (!cursor) assert.equal(order, 'desc');
        assert.equal(limit, 100);
        const next = start + limit;
        if (next >= history.length) fullReads++;
        return { data: history.toReversed().slice(start, next), cursor: next < history.length ? { next: String(next) } : {} };
      } },
    },
  } as unknown as Runtime;
  const server = await startAdapter(root, runtime, () => {});
  try {
    const api = await webAPI(server.pairURL());
    const create = async () => {
      const response = await api.post('/api/projects/default/sessions', { agent: 'inspector' });
      assert.equal(response.status, 201);
      return (await response.json()).id as string;
    };
    const longSession = await create();
    const emptySession = await create();
    const page = await chromium(join(root, 'chromium'));
    try {
      const viewport = (width: number, height = 1100) => page.command('Emulation.setDeviceMetricsOverride',
        { width, height, deviceScaleFactor: 1, mobile: false });
      const focusRail = () => page.evaluate("document.querySelector('#transcript-navigation').focus()");
      const value = (index: number) => page.ready(`document.querySelector('#transcript-navigation').getAttribute('aria-valuenow') === '${index}'`);
      const press = async (key: string, windowsVirtualKeyCode: number) => {
        for (const type of ['keyDown', 'keyUp']) await page.command('Input.dispatchKeyEvent', {
          type, key, code: key, windowsVirtualKeyCode, ...(type === 'keyDown' && key === 'Enter' && { text: '\r' }),
        });
      };
      const tickPoint = (index: number) => page.evaluate<{ x: number; y: number }>(`(() => {
        const tick = document.querySelector('[data-message="question-${index}"]');
        const rail = tick.parentElement.getBoundingClientRect();
        const position = parseFloat(tick.style.getPropertyValue('--tick-position')) / 100;
        return { x: rail.left + rail.width / 2, y: rail.top + position * rail.height };
      })()`);
      const onScreen = (index: number) => `(() => {
        const message = document.querySelector('#messages [data-id="question-${index}"]');
        const area = document.querySelector('#messages').getBoundingClientRect();
        const y = message?.getBoundingClientRect().top;
        return message === document.activeElement && y >= area.top && y < area.bottom;
      })()`;
      await viewport(1440);
      await page.command('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-reduced-motion', value: 'no-preference' }] });
      await page.command('Page.navigate', { url: server.pairURL() });
      const selectSession = async (id: string) => {
        const selector = JSON.stringify(`[data-session="${id}"]`);
        await page.ready(`document.querySelector(${selector})`);
        await page.evaluate(`document.querySelector(${selector}).click()`);
      };
      await selectSession(longSession);
      await value(questionCount);
      assert.ok(fullReads > 0);
      assert.equal(await page.evaluate("document.querySelectorAll('.transcript-tick').length"), questionCount);
      assert.equal(await page.evaluate("document.querySelector('#transcript-navigation').tabIndex"), 0);
      assert.equal(await page.evaluate("document.querySelectorAll('#transcript-navigation [tabindex]').length"), 0);
      assert.equal(await page.evaluate("document.querySelector('.transcript-tick[data-active]').dataset.message"), 'question-520');
      const dimensions = "JSON.stringify(document.querySelector('#messages').getBoundingClientRect())";
      const beforeHover = await page.evaluate(dimensions);
      const point = await tickPoint(270);
      await page.command('Input.dispatchMouseEvent', { type: 'mouseMoved', ...point });
      await page.ready("!document.querySelector('#transcript-preview').hidden && document.querySelector('#transcript-preview strong').textContent.startsWith('Synthetic question 270')");
      assert.match(await page.evaluate("document.querySelector('#transcript-preview p').textContent"), /^Synthetic answer 270/);
      assert.equal(await page.evaluate(dimensions), beforeHover);
      await page.evaluate(`(() => {
        const area = document.querySelector('#messages');
        const scrollTo = area.scrollTo.bind(area);
        // Headless Chromium may reduce native animations independently of the emulated media preference.
        area.scrollTo = (options) => {
          window.transcriptJumpBehavior = options.behavior;
          scrollTo(options);
        };
      })()`);
      for (const type of ['mousePressed', 'mouseReleased']) await page.command('Input.dispatchMouseEvent', {
        type, ...point, button: 'left', clickCount: 1,
      });
      await page.ready(onScreen(270));
      assert.equal(await page.evaluate('window.transcriptJumpBehavior'), 'smooth');
      await page.ready("document.querySelector('.transcript-tick[data-active]').dataset.message === 'question-270'");
      await page.ready("!document.querySelector('#jump-latest').hidden");
      assert.equal(await page.evaluate(dimensions), beforeHover);

      await focusRail();
      await press('Home', 36);
      await value(1);
      await press('ArrowDown', 40);
      await value(2);
      await press('ArrowUp', 38);
      await value(1);
      await page.ready("!document.querySelector('#transcript-preview').hidden");
      assert.match(await page.evaluate("document.querySelector('#transcript-navigation').getAttribute('aria-valuetext')"), /^第 1 則，共 520 則：Synthetic question 1\b/);
      await selectLocale(page, 'en', '#menu-locale');
      assert.match(await page.evaluate("document.querySelector('#transcript-navigation').getAttribute('aria-valuetext')"), /^Message 1 of 520: Synthetic question 1\b/);
      await press('Enter', 13);
      await page.ready(onScreen(1));

      await focusRail();
      await press('End', 35);
      await value(questionCount);
      await page.command('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-reduced-motion', value: 'reduce' }] });
      await press('Enter', 13);
      assert.equal(await page.evaluate('window.transcriptJumpBehavior'), 'instant');
      assert.equal(await page.evaluate(onScreen(questionCount)), true);
      await page.evaluate("document.querySelector('#jump-latest').click()");
      await page.ready("document.querySelector('#jump-latest').hidden");

      const [newQuestion, newAnswer] = turn(questionCount + 1);
      history.push(newQuestion);
      emit('session.message.content.updated');
      await value(questionCount + 1);
      assert.equal(await page.evaluate("document.querySelectorAll('.transcript-tick').length"), questionCount + 1);
      assert.equal(await page.evaluate('document.activeElement.dataset.id'), 'question-520');
      await focusRail();
      await page.ready("document.querySelector('#transcript-preview strong').textContent.startsWith('Synthetic question 521')");
      assert.equal(await page.evaluate("document.querySelector('#transcript-preview p').hidden"), true);
      history.push(newAnswer);
      emit('session.text.delta');
      await page.ready("document.querySelector('#transcript-preview p').textContent.startsWith('Synthetic answer 521')");
      history[history.length - 2] = { ...newQuestion, text: 'Edited synthetic question 521' };
      emit('session.message.content.updated');
      await page.ready("document.querySelector('#transcript-preview strong').textContent === 'Edited synthetic question 521'");
      assert.equal(await page.evaluate("document.querySelector('#transcript-navigation') === document.activeElement"), true);

      await viewport(520);
      assert.equal(await page.evaluate("document.querySelector('#transcript-navigation').checkVisibility()"), true);
      await viewport(519);
      assert.equal(await page.evaluate("document.querySelector('#transcript-navigation').checkVisibility()"), false);
      assert.equal(await page.evaluate("document.querySelector('#transcript-preview').checkVisibility()"), false);
      await viewport(390, 420);
      await page.evaluate("document.querySelector('#messages').scrollTop = 0; document.querySelector('#prompt').focus()");
      await page.ready("!document.querySelector('#jump-latest').hidden");
      assert.equal(await page.evaluate("document.querySelector('#send').getBoundingClientRect().bottom <= innerHeight"), true);
      await viewport(1440);

      await selectSession(emptySession);
      await page.ready("document.querySelector('#transcript-navigation').hidden && document.querySelector('#messages .empty').textContent.includes('Attach files')");
      assert.equal(await page.evaluate("document.querySelectorAll('.transcript-tick').length"), 0);
      await selectSession(longSession);
      await value(questionCount + 1);
    } finally {
      await page.close();
    }
  } finally {
    await server.close();
  }
});
