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
  const shortHistory = [turn(1), turn(2, 'Synthetic question 2\n' + 'Long follow-up. '.repeat(240)), turn(3), turn(4), turn(5)].flat();
  const longID = randomUUID();
  const shortID = randomUUID();
  const emptyID = randomUUID();
  const sessionIDs = [longID, shortID, emptyID];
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
      session: { create: async (profile: object) => ({ ...profile, id: sessionIDs[created++] }) },
      message: { list: async ({ sessionID, cursor, limit, order }: { sessionID: string; cursor?: string; limit: number; order?: string }) => {
        const items = sessionID === longID ? history : sessionID === shortID ? shortHistory : [];
        const start = cursor ? Number(cursor) : 0;
        if (!cursor) assert.equal(order, 'desc');
        assert.equal(limit, 100);
        const next = start + limit;
        if (sessionID === longID && next >= items.length) fullReads++;
        return { data: items.toReversed().slice(start, next), cursor: next < items.length ? { next: String(next) } : {} };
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
    const shortSession = await create();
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
        const tick = document.querySelector('[data-message="question-${index}"]').getBoundingClientRect();
        return { x: tick.left + tick.width / 2, y: tick.top + tick.height / 2 };
      })()`);
      const tickStyle = (index: number) => page.evaluate<{ width: number; height: number; color: string; opacity: number }>(`(() => {
        const style = getComputedStyle(document.querySelector('[data-message="question-${index}"]'), '::before');
        return { width: parseFloat(style.width), height: parseFloat(style.height), color: style.backgroundColor, opacity: Number(style.opacity) };
      })()`);
      const visibleIDs = () => page.evaluate<string[]>("Array.from(document.querySelectorAll('.transcript-tick'), (tick) => tick.dataset.message)");
      const totalTicks = () => page.evaluate<number>("Number(document.querySelector('#transcript-navigation').getAttribute('aria-valuemax'))");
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
      await selectSession(shortSession);
      await value(5);
      assert.deepEqual(await visibleIDs(), ['question-1', 'question-2', 'question-3', 'question-4', 'question-5']);
      const centers = await Promise.all([1, 2, 3, 4, 5].map(async (index) => (await tickPoint(index)).y));
      assert.deepEqual(centers.slice(1).map((center, index) => center - centers[index]), [8, 8, 8, 8]);
      const transcriptCenter = await page.evaluate<number>(`(() => {
        const area = document.querySelector('#messages').getBoundingClientRect();
        return area.top + area.height / 2;
      })()`);
      assert.ok(Math.abs(centers[2] - transcriptCenter) <= 1);
      const checkTickContrast = async (theme: 'light' | 'dark') => {
        await page.evaluate(`document.documentElement.dataset.theme = '${theme}'`);
        const idle = await tickStyle(3);
        const active = await tickStyle(5);
        assert.ok(idle.width >= 10 && idle.width <= 14);
        assert.equal(idle.height, 1);
        assert.equal(idle.opacity, 1);
        assert.ok(active.width >= 20 && active.width <= 24);
        assert.ok(active.width > idle.width);
        assert.notEqual(active.color, idle.color);
        return { idle: idle.color, active: active.color };
      };
      const light = await checkTickContrast('light');
      const dark = await checkTickContrast('dark');
      assert.notEqual(dark.idle, light.idle);
      assert.notEqual(dark.active, light.active);
      await page.evaluate("document.documentElement.dataset.theme = 'system'");

      await selectSession(longSession);
      await value(questionCount);
      assert.ok(fullReads > 0);
      assert.equal(await totalTicks(), questionCount);
      assert.deepEqual(await visibleIDs(), Array.from({ length: 25 }, (_, slot) => 'question-' + (questionCount - 24 + slot)));
      assert.ok((await tickStyle(496)).opacity < 1);
      assert.equal((await tickStyle(520)).opacity, 1);
      assert.equal(await page.evaluate("document.querySelector('#transcript-navigation').tabIndex"), 0);
      assert.equal(await page.evaluate("document.querySelectorAll('#transcript-navigation [tabindex]').length"), 0);
      assert.equal(await page.evaluate("document.querySelector('.transcript-tick[data-active]').dataset.message"), 'question-520');
      const scrollTop = "document.querySelector('#messages').scrollTop";
      const atBottom = await page.evaluate(scrollTop);
      const wheelPoint = await tickPoint(510);
      await page.command('Input.dispatchMouseEvent', { type: 'mouseMoved', ...wheelPoint });
      await page.ready("document.querySelector('#transcript-preview strong').textContent === 'Synthetic question 510'");
      await page.command('Input.dispatchMouseEvent', { type: 'mouseWheel', ...wheelPoint, deltaX: 0, deltaY: -40 });
      await page.ready("document.querySelector('.transcript-tick').dataset.message === 'question-491'");
      await page.ready("document.querySelector('#transcript-preview strong').textContent === 'Synthetic question 505'");
      assert.equal(await page.evaluate(scrollTop), atBottom);
      await page.command('Input.dispatchMouseEvent', { type: 'mouseMoved', x: wheelPoint.x + 450, y: wheelPoint.y });
      await page.ready("document.querySelector('.transcript-tick[data-active]')?.dataset.message === 'question-520'");
      await page.evaluate(`(() => {
        const area = document.querySelector('#messages');
        area.scrollTop = area.querySelector('[data-id="question-262"]').offsetTop - parseFloat(getComputedStyle(area).paddingTop);
      })()`);
      await value(262);
      assert.deepEqual(await visibleIDs(), Array.from({ length: 25 }, (_, slot) => 'question-' + (250 + slot)));
      assert.ok((await tickStyle(250)).opacity < 1);
      assert.ok((await tickStyle(274)).opacity < 1);
      const dimensions = "JSON.stringify(document.querySelector('#messages').getBoundingClientRect())";
      const beforeHover = await page.evaluate(dimensions);
      const point = await tickPoint(270);
      const idleWidth = (await tickStyle(270)).width;
      await page.command('Input.dispatchMouseEvent', { type: 'mouseMoved', ...point });
      await page.ready("!document.querySelector('#transcript-preview').hidden && document.querySelector('#transcript-preview strong').textContent === 'Synthetic question 270'");
      assert.match(await page.evaluate("document.querySelector('#transcript-preview p').textContent"), /^Synthetic answer 270/);
      assert.ok((await tickStyle(270)).width > idleWidth);
      await page.ready(`(() => {
        const preview = document.querySelector('#transcript-preview').getBoundingClientRect();
        const rail = document.querySelector('#transcript-navigation').getBoundingClientRect();
        return preview.left === rail.right && Math.abs(preview.top + preview.height / 2 - ${point.y}) <= 1;
      })()`);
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
      assert.equal((await visibleIDs())[0], 'question-1');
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
      assert.equal((await visibleIDs()).at(-1), 'question-520');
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
      assert.equal(await totalTicks(), questionCount + 1);
      assert.equal((await visibleIDs()).at(-1), 'question-521');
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
