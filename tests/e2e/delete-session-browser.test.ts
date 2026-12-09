import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';
import { startAdapter } from '../../apps/adapter/src/main.ts';
import { startRuntime } from '../../apps/launcher/src/runtime.ts';
import { chromium } from './chromium.ts';
import { completion, type WireRequest } from './synthetic-completion.ts';
import { dataDirectory } from './test-data.ts';

const text = (content: unknown) => typeof content === 'string' ? content :
  Array.isArray(content) ? content.map(part => (part as { text?: string }).text ?? '').join('') : '';

// The owner deleted a conversation from the sidebar while another page (settings, an assistant's page, schedules) was
// open. The confirmation dialog lived inside the hidden chat page, so it opened as an invisible modal dialog and the
// window stopped taking clicks until it was closed. Every step here uses real mouse input, which a modal dialog
// blocks, rather than element.click(), which it does not.
test('Chromium deletes conversations from the sidebar on every page without an invisible dialog blocking the window', { timeout: 300_000 }, async () => {
  const root = join(dataDirectory(), 'delete-session');
  mkdirSync(join(root, 'run'), { recursive: true });
  const alias = 'synthetic-delete';
  const url = 'http://example.invalid/v1';
  let release = Promise.withResolvers<void>();
  const reachedModel = Promise.withResolvers<void>();
  const fakeModel: typeof fetch = async (target, init) => {
    if (String(target) === url + '/models') return Response.json({ data: [{ id: alias }] });
    const { model, messages } = JSON.parse(String(init?.body)) as WireRequest;
    if (text(messages.findLast(({ role }) => role === 'user')?.content).includes('SYNTHETIC_HOLD')) {
      reachedModel.resolve();
      await release.promise;
    }
    return completion(model, [{ role: 'assistant', content: 'SYNTHETIC_REPLY' }], 'stop');
  };
  const runtime = await startRuntime(join(root, 'run'), { url, key: randomUUID(), alias, fetch: fakeModel, isolatedJob: true },
    join(root, 'profile'));
  try {
    const web = await startAdapter(root, runtime, () => {}, true);
    try {
      const page = await chromium(join(root, 'br'));
      try {
        const count = "document.querySelectorAll('#sessions [data-session]').length";
        const active = "document.querySelector('[aria-current=true][data-session]')?.dataset.session";
        const card = "document.querySelector('#remove-session-card')";
        // Clicks the middle of an element with the mouse; a modal dialog makes everything else ignore it.
        const mouse = async (selector: string) => {
          const point = await page.evaluate<{ x: number; y: number } | null>(`(() => {
            const element = document.querySelector(${JSON.stringify(selector)});
            if (!element) return null;
            element.scrollIntoView({ block: 'center' });
            const box = element.getBoundingClientRect();
            return box.width && box.height ? { x: box.x + box.width / 2, y: box.y + box.height / 2 } : null;
          })()`);
          assert.ok(point, 'visible element: ' + selector);
          for (const type of ['mousePressed', 'mouseReleased']) {
            await page.command('Input.dispatchMouseEvent', { type, x: point.x, y: point.y, button: 'left', clickCount: 1 });
          }
        };
        const row = (id: string) => `[data-session="${id}"]`;
        const openDelete = async (id: string) => {
          await mouse(`${row(id)} + details summary`);
          await page.ready(`document.querySelector(${JSON.stringify(row(id) + ' + details')}).open`);
          await mouse(`${row(id)} + details [data-action=remove]`);
          await page.ready(`${card}.open`);
          // The dialog is on screen and on top: the middle of the window is the dialog, not the page behind it.
          assert.equal(await page.evaluate(`(() => {
            const box = ${card}.getBoundingClientRect();
            const hit = document.elementFromPoint(box.x + box.width / 2, box.y + box.height / 2);
            return box.width > 0 && box.height > 0 && ${card}.contains(hit);
          })()`), true);
        };
        const newSession = async () => {
          const before = await page.evaluate<number>(count);
          const previous = await page.evaluate<string | undefined>(active);
          await mouse('#new-session');
          await page.ready(`${count} > ${before} && ${active} && ${active} !== ${JSON.stringify(previous ?? null)}`, 30_000);
          return page.evaluate<string>(active);
        };

        await page.command('Page.navigate', { url: web.pairURL() });
        await page.ready("document.querySelector('#new-session')?.disabled === false && location.hash === ''", 30_000);
        // Many conversations, as in the owner's list.
        const created: string[] = [];
        for (let index = 0; index < 24; index++) created.push(await newSession());
        let remaining = await page.evaluate<number>(count);

        // On each page opened from the navigation (settings and schedules hide the chat), the dialog shows, Cancel keeps the conversation and the page stays usable;
        // then Delete removes a conversation that is not the open one.
        const pages = [
          { name: 'settings', open: '#open-settings', shown: "!document.querySelector('#settings-view').hidden" },
          { name: 'schedules', open: '#open-jobs', shown: "!document.querySelector('#jobs-view').hidden" },
          { name: 'assistant', open: '#agent-list [data-agent=main] .agent-row-open', shown: "!document.querySelector('#agent-view').hidden" },
        ];
        for (const { name, open, shown } of pages) {
          await mouse(open);
          await page.ready(name === 'assistant' ? shown : `${shown} && document.querySelector('#chat-view').hidden`);
          const target = created.shift()!;
          await openDelete(target);
          await mouse('#remove-session-card [value=reject]');
          await page.ready(`!${card}.open && document.querySelector(${JSON.stringify(row(target))})`);
          await openDelete(target);
          await mouse('#remove-session-card [value=accept]');
          await page.ready(`!${card}.open && ${count} === ${remaining - 1} && !document.querySelector(${JSON.stringify(row(target))})`);
          remaining--;
          assert.equal(await page.evaluate(shown), true, name + ' page stays open');
          assert.equal(await page.evaluate(`fetch('/api/sessions/${target}/state').then(response => response.status)`), 404);
          // The window still takes clicks: the chat button opens the chat.
          await mouse('#open-chat');
          await page.ready("!document.querySelector('#chat-view').hidden");
        }

        // A brand-new conversation that was never sent, open in the chat, is deleted; the previous one opens.
        const fresh = await newSession();
        remaining++;
        await openDelete(fresh);
        await mouse('#remove-session-card [value=accept]');
        await page.ready(`!${card}.open && ${count} === ${remaining - 1} && ${active} && ${active} !== ${JSON.stringify(fresh)}`);
        remaining--;
        assert.equal(await page.evaluate("document.querySelector('#command-toast').textContent"), '已刪除會話。');

        // A conversation with a turn still running cannot be deleted; OEP says so and the window stays usable.
        const busy = await page.evaluate<string>(active);
        await page.evaluate(`(() => {
          document.querySelector('#prompt').value = 'SYNTHETIC_HOLD';
          document.querySelector('#composer').requestSubmit();
        })()`);
        await reachedModel.promise;
        await openDelete(busy);
        await mouse('#remove-session-card [value=accept]');
        await page.ready(`!${card}.open && !document.querySelector('#error').hidden`);
        assert.equal(await page.evaluate(count), remaining);
        // The note of the earlier delete is gone: it is not about this refused one (1.0.56 field report).
        assert.equal(await page.evaluate("document.querySelector('#command-toast').textContent"), '');
        release.resolve();
        await page.ready("!document.querySelector('#send').disabled || document.querySelector('#cancel-turn').hidden", 30_000);
        release = Promise.withResolvers<void>();

        // Deleting every conversation, the open one last, leaves the chat empty and the window usable.
        while (created.length) {
          const target = created.pop()!;
          await openDelete(target);
          await mouse('#remove-session-card [value=accept]');
          await page.ready(`!${card}.open && !document.querySelector(${JSON.stringify(row(target))})`, 15_000);
        }
        for (let id = await page.evaluate<string | undefined>(active); id; id = await page.evaluate<string | undefined>(active)) {
          await page.ready("document.querySelector('#cancel-turn').hidden", 30_000);
          await openDelete(id);
          await mouse('#remove-session-card [value=accept]');
          await page.ready(`!${card}.open && !document.querySelector(${JSON.stringify(row(id))})`, 15_000);
        }
        assert.equal(await page.evaluate(count), 0);
        await newSession();
        assert.equal(await page.evaluate(count), 1);
      } finally {
        await page.close();
      }
    } finally {
      await web.close();
    }
  } finally {
    release.resolve();
    assert.equal((await runtime.stop()).orphans, 0);
  }
});
