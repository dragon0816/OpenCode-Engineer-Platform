import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';
import { startAdapter } from '../../apps/adapter/src/main.ts';
import { statusTool } from '../../apps/adapter/src/opencode/permissions.ts';
import { startRuntime } from '../../apps/launcher/src/runtime.ts';
import { chromium } from './chromium.ts';
import { inThemes } from './forbidden-shell-text.ts';
import { selectLocale } from './gui-locales.ts';
import { completion, toolCall, type WireRequest } from './synthetic-completion.ts';
import { dataDirectory } from './test-data.ts';
import { waitForFixtureBroker } from './web-api.ts';

const text = (content: unknown) => typeof content === 'string' ? content :
  Array.isArray(content) ? content.map(part => (part as { text?: string }).text ?? '').join('') : '';

test('Chromium routes messages sent during a turn: markers, send menu, waiting messages, corrections, timeline and Esc in both locales at 390 px', { timeout: 420_000 }, async () => {
  const root = join(dataDirectory(), 'routing');
  const audit = join(root, 'run');
  mkdirSync(audit, { recursive: true });
  const alias = 'synthetic-routing';
  const url = 'http://example.invalid/v1';
  let release = Promise.withResolvers<void>();
  let reachedModel = Promise.withResolvers<void>();
  let calls = 0;
  const delivered: string[] = [];
  // A synthetic model. The long task's first step waits until the test releases it and then calls a status tool, so
  // the turn makes a second model step that receives the steered messages. Other turns answer at once.
  const fakeModel: typeof fetch = async (target, init) => {
    if (String(target) === url + '/models') return Response.json({ data: [{ id: alias }] });
    const { model, messages } = JSON.parse(String(init?.body)) as WireRequest;
    const system = text(messages.find(({ role }) => role === 'system')?.content);
    assert.ok(!system.startsWith('You route chat messages'), 'default steer uses no classifier');
    // The turn's own message is the last owner message OEP did not merge in (merged ones may arrive with any request).
    const own = text(messages.findLast(({ role, content }) => role === 'user' && !text(content).startsWith('[The owner sent'))?.content);
    const current = messages.findLastIndex(({ role, content }) => role === 'user' && !text(content).startsWith('[The owner sent'));
    if (own.startsWith('SYNTHETIC_LAST_STEP')) {
      reachedModel.resolve();
      await release.promise;
    }
    if (own.startsWith('SYNTHETIC_LONG_TASK') && !messages.slice(current).some(({ role }) => role === 'tool')) {
      reachedModel.resolve();
      await release.promise;
      return completion(model, toolCall(0, 'status-' + ++calls, statusTool, {}), 'tool_calls');
    }
    delivered.push(...messages.filter(({ role, content }) => role === 'user' && text(content).startsWith('[The owner sent'))
      .map(({ content }) => text(content)));
    return completion(model, [{ role: 'assistant', content: 'SYNTHETIC_REPLY' }], 'stop');
  };
  const runtime = await startRuntime(audit, { url, key: randomUUID(), alias, fetch: fakeModel, isolatedJob: true }, join(root, 'profile'));
  try {
    const web = await startAdapter(root, runtime, () => {}, true);
    try {
      const page = await chromium(join(root, 'br'));
      try {
        await page.command('Page.navigate', { url: web.pairURL() });
        await page.ready("document.querySelector('#new-session')?.disabled === false && location.hash === ''");
        await page.command('Emulation.setDeviceMetricsOverride', { width: 390, height: 844, deviceScaleFactor: 1, mobile: false });
        const labels = {
          'zh-TW': { merged: '已併入目前工作', forked: '已另開對話處理：', toFork: '改成另開', copy: '複製到草稿', send: '送出新訊息',
            followUp: '目前工作已結束，改為下一輪執行',
            queued: '排在目前工作之後', mode: '送出方式', stopped: '已停止這次處理' },
          en: { merged: 'Merged into the current work', forked: 'Handled in a new conversation:', toFork: 'Open separately',
            followUp: 'The current turn ended. This message was moved to the next turn.',
            copy: 'Copy to draft', send: 'Send message', queued: 'Runs after the current work', mode: 'How to send',
            stopped: 'This turn was stopped' },
        } as const;
        const active = "document.querySelector('[aria-current=true][data-session]')?.dataset.session";
        const routedEntry = (id: string) => `document.querySelector('[data-routed="${id}"]')`;
        const waitingRow = (id: string) => `document.querySelector('#pending-message-list [data-pending="${id}"]')`;
        for (const locale of ['zh-TW', 'en'] as const) {
          const label = labels[locale];
          await selectLocale(page, locale);
          release = Promise.withResolvers<void>();
          reachedModel = Promise.withResolvers<void>();
          const previous = await page.evaluate(active);
          await page.evaluate("document.querySelector('#new-session').click()");
          await page.ready(`${active} && ${active} !== ${JSON.stringify(previous)} && !document.querySelector('#pick').disabled`);
          const session = await page.evaluate<string>(active);
          await waitForFixtureBroker(runtime.client, join(root, 'model-work', session));
          // Waits until the composer finished the previous message (cleared and a send button enabled), then sends.
          const send = async (value: string, mode?: 'merge' | 'queue' | 'fork' | 'interrupt') => {
            await page.ready(`document.querySelector('#prompt').value === '' &&
              (!document.querySelector('#send').disabled || !document.querySelector('#send-while-running').hidden &&
                !document.querySelector('#send-while-running').disabled)`, 30_000);
            await page.evaluate(`(() => {
              if (${JSON.stringify(mode ?? '')}) document.querySelector('#send-mode').value = ${JSON.stringify(mode ?? '')};
              const prompt = document.querySelector('#prompt');
              prompt.value = ${JSON.stringify(value)};
              const running = document.querySelector('#send-while-running');
              document.querySelector('#composer').requestSubmit(running.hidden ? document.querySelector('#send') : running);
            })()`);
          };
          const routedId = (match: string) => page.ready(`[...document.querySelectorAll('[data-routed]')]
            .find(entry => entry.textContent.includes(${JSON.stringify(match)}))?.dataset.routed`, 60_000) as Promise<unknown> as Promise<string>;
          await send('SYNTHETIC_LONG_TASK OEP status ' + locale);
          // While the turn runs, the composer offers a send button and the send menu next to Stop, and a hint.
          await page.ready("!document.querySelector('#send-while-running').hidden && !document.querySelector('#send-while-running').disabled && !document.querySelector('#cancel-turn').hidden", 60_000);
          assert.equal(await page.evaluate("document.querySelector('#send-while-running').textContent"), label.send);
          assert.equal(await page.evaluate("document.querySelector('#send-mode').getAttribute('aria-label')"), label.mode);
          assert.equal(await page.evaluate("document.querySelector('#send-mode').value"), '');
          assert.equal(await page.evaluate("document.querySelector('#composer-running-hint').hidden"), false);

          await reachedModel.promise;
          // Steer is the default, including for an unrelated message; only the explicit fork opens a new chat.
          await send('SYNTHETIC DEFAULT STEER ' + locale);
          const merged = "document.querySelector('[data-routed][data-decision=merge]')";
          await page.ready(`${merged}?.querySelector('.routed-label')?.textContent === ${JSON.stringify(label.merged)}`, 30_000);
          const mergedId = await page.evaluate<string>(`${merged}.dataset.routed`);
          assert.equal(await page.evaluate(`${merged}.querySelector('[data-routed-action=fork]').textContent`), label.toFork);
          await send('SYNTHETIC SEPARATE QUESTION ' + locale, 'fork');
          const forked = "document.querySelector('[data-routed][data-decision=fork]')";
          await page.ready(`${forked}?.querySelector('[data-routed-open]') && ${forked}.querySelector('.routed-label').textContent === ${JSON.stringify(label.forked)}`, 60_000);
          await page.ready(`${forked}?.querySelector('[data-routed-action=copy]')`, 60_000);
          assert.equal(await page.evaluate(`${forked}.querySelector('[data-routed-action=copy]').textContent`), label.copy);
          assert.equal(await page.evaluate(`!!${forked}.querySelector('[data-routed-action=merge]')`), false);
          const forkedId = await page.evaluate<string>(`${forked}.dataset.routed`);
          const fork = await page.evaluate<string>(`${forked}.querySelector('[data-routed-open]').dataset.routedOpen`);
          // The new conversation is in the session list at once, while the original turn still runs.
          await page.ready(`document.querySelector('[data-session="${fork}"]')`, 30_000);
          assert.equal(await page.evaluate("!document.querySelector('#cancel-turn').hidden"), true);

          // The send menu returns to steer after each message.
          await send('SYNTHETIC QUEUED FIRST ' + locale, 'queue');
          const queuedId = await routedId('SYNTHETIC QUEUED FIRST');
          assert.equal(await page.evaluate("document.querySelector('#send-mode').value"), '');
          await send('SYNTHETIC QUEUED REMOVE ' + locale, 'queue');
          const removeId = await routedId('SYNTHETIC QUEUED REMOVE');
          await page.ready(`${routedEntry(queuedId)}?.querySelector('.routed-label')?.textContent === ${JSON.stringify(label.queued)}`, 30_000);
          // Waiting messages above the composer: edit one, remove the other.
          await page.ready(`${waitingRow(queuedId)} && ${waitingRow(removeId)}`, 30_000);
          await page.evaluate(`${waitingRow(removeId)}.querySelector('[data-pending-action=up]').click()`);
          await page.ready(`document.querySelector('#pending-message-list [data-decision=queue]').dataset.pending === "${removeId}"`);
          await page.evaluate(`${waitingRow(queuedId)}.querySelector('[data-pending-action=edit]').click()`);
          // Reviewer probe (round 6): the list is refreshed while the owner types in the editor with an IME. The refresh
          // used to rebuild every row, which detached the editor: it lost the focus and the composition was cut off.
          const editor = `${waitingRow(queuedId)}?.querySelector('textarea')`;
          assert.equal(await page.evaluate(`document.activeElement === ${editor}`), true);
          await page.evaluate(`(() => {
            const editor = ${editor};
            window.editorEvents = [];
            for (const type of ['compositionstart', 'compositionend', 'blur']) editor.addEventListener(type, () => window.editorEvents.push(type));
            editor.dataset.probe = 'same-editor';
            editor.setSelectionRange(editor.value.length, editor.value.length);
          })()`);
          await page.command('Input.imeSetComposition', { text: 'ㄓㄨㄥ', selectionStart: 3, selectionEnd: 3 });
          await page.ready("window.editorEvents.includes('compositionstart')");
          // Another waiting message is removed, so the server's update redraws the list around the open editor.
          await page.evaluate(`${waitingRow(removeId)}.querySelector('[data-pending-action=remove]').click()`);
          await page.ready(`!${waitingRow(removeId)} && !${routedEntry(removeId)}`, 30_000);
          assert.deepEqual(await page.evaluate<string[]>('window.editorEvents'), ['compositionstart'],
            'the refresh neither ended the composition nor took the focus');
          assert.equal(await page.evaluate(`document.activeElement === ${editor} && ${editor}.dataset.probe === 'same-editor'`), true,
            'the same editor is still attached and focused');
          // The composition can still be finished, and the text arrives in the editor.
          await page.command('Input.insertText', { text: '中' });
          assert.equal(await page.evaluate(`${editor}.value`), 'SYNTHETIC QUEUED FIRST ' + locale + '中');
          assert.equal(await page.evaluate<string[]>('window.editorEvents').then(events => events.includes('blur')), false);
          await page.evaluate(`(() => {
            const editor = ${editor};
            editor.value = 'SYNTHETIC QUEUED EDITED ${locale}';
            ${waitingRow(queuedId)}.querySelector('[data-pending-action=save]').click();
          })()`);
          await page.ready(`${waitingRow(queuedId)}?.querySelector('.pending-text')?.textContent === 'SYNTHETIC QUEUED EDITED ${locale}'`, 30_000);
          // Keys as in Codex: Tab sends the typed message after this turn; Alt+Up takes the latest waiting one back.
          const key = async (name: string, code: number, modifiers = 0) => {
            for (const type of ['keyDown', 'keyUp']) await page.command('Input.dispatchKeyEvent', { type, key: name, code: name, windowsVirtualKeyCode: code, modifiers });
          };
          await page.ready("document.querySelector('.message.user [data-message-action=reply]')");
          await page.evaluate(`(() => {
            document.querySelector('.message.user [data-message-action=reply]').click();
            const canvas = document.createElement('canvas');
            canvas.width = canvas.height = 2;
            const png = Uint8Array.from(atob(canvas.toDataURL().split(',')[1]), char => char.charCodeAt(0));
            const clipboardData = new DataTransfer();
            clipboardData.items.add(new File([png], 'queued.png', { type: 'image/png' }));
            const prompt = document.querySelector('#prompt');
            prompt.value = 'SYNTHETIC TAB QUEUED ${locale}';
            prompt.focus();
            prompt.dispatchEvent(new ClipboardEvent('paste', { bubbles: true, cancelable: true, clipboardData }));
          })()`);
          const chip = "document.querySelector('#composer-attachment-chips li')";
          await page.ready(`${chip} && !document.querySelector('#send-while-running').disabled`);
          await key('Tab', 9);
          const tabId = await routedId('SYNTHETIC TAB QUEUED');
          await page.ready(`${routedEntry(tabId)}?.dataset.decision === 'queue' && ${waitingRow(tabId)} &&
            document.querySelector('#prompt').value === '' && !${chip}`, 30_000);
          await page.evaluate(`(() => {
            const original = window.fetch;
            window.fetch = async (url, options) => {
              if (String(url).endsWith('/routed-messages') && JSON.parse(options.body).action === 'recall') {
                await new Promise(resolve => window.resumeSyntheticRecall = resolve);
                const response = await original(url, options);
                window.syntheticRecallCommitted = response.ok;
                return new Promise(() => {});
              }
              return original(url, options);
            };
            document.querySelector('#prompt').focus();
          })()`);
          await key('ArrowUp', 38, 1);
          await page.ready(`window.resumeSyntheticRecall && ${waitingRow(tabId)} && !${chip} &&
            document.querySelector('#prompt').value === ''`, 30_000);
          await page.command('Input.insertText', { text: 'more owner text' });
          await page.evaluate("window.resumeSyntheticRecall()");
          await page.ready("window.syntheticRecallCommitted", 30_000);
          // Reload after the server commit but before the browser receives the response.
          await page.command('Page.reload');
          await page.ready(`document.querySelector('#prompt').value === ${JSON.stringify('SYNTHETIC TAB QUEUED ' + locale + '\n\nmore owner text')} &&
            !${waitingRow(tabId)} && ${chip} && !document.querySelector('#reply-chip').hidden &&
            document.querySelector('#send-mode').value === 'queue'`, 45_000);
          await page.command('Page.reload');
          await page.ready(`document.querySelector('#prompt').value === ${JSON.stringify('SYNTHETIC TAB QUEUED ' + locale + '\n\nmore owner text')} &&
            ${chip} && !document.querySelector('#reply-chip').hidden`, 45_000);
          // The page redraws the attachment chips while it loads the conversation after the reload, so the chip seen a
          // moment ago can be gone for an instant. The draft is cleared in one step, once the chip is there.
          await page.ready(`(() => {
            const remove = ${chip}?.querySelector('button:last-child');
            if (!remove) return false;
            document.querySelector('#prompt').value = '';
            document.querySelector('#send-mode').value = 'merge';
            document.querySelector('#clear-reply').click();
            remove.click();
            return true;
          })()`, 45_000);

          assert.equal(await page.evaluate('document.documentElement.scrollWidth <= innerWidth'), true, 'no horizontal scroll at 390 px: ' +
            await page.evaluate<string>(`JSON.stringify([...document.querySelectorAll('body *')].filter(element => element.getBoundingClientRect().right > innerWidth + 1 &&
              element.getClientRects().length).slice(0, 6).map(element => (element.id || element.className || element.tagName) + ':' + Math.round(element.getBoundingClientRect().right)))`));
          const sizes = await page.evaluate<number[]>(`[...document.querySelectorAll('[data-routed-action], [data-pending-action]')]
            .map(button => button.getBoundingClientRect().height)`);
          assert.ok(sizes.length && sizes.every(height => height >= 40), 'correction buttons are touch-sized');

          await page.evaluate(`${routedEntry(mergedId)}.querySelector('[data-routed-action=fork]').click()`);
          await page.ready(`${routedEntry(mergedId)}?.dataset.decision === 'fork' && ${routedEntry(mergedId)}.querySelector('[data-routed-open]')`, 60_000);
          await page.evaluate(`${routedEntry(forkedId)}.querySelector('[data-routed-action=copy]').click()`);
          await page.ready(`document.querySelector('#prompt').value === 'SYNTHETIC SEPARATE QUESTION ${locale}'`);
          assert.equal(await page.evaluate(`[...document.querySelectorAll('[data-routed][data-decision=merge]')]
            .some(entry => entry.textContent.includes('SYNTHETIC SEPARATE QUESTION'))`), false);
          assert.ok(!delivered.some(part => part.includes('SYNTHETIC SEPARATE QUESTION ' + locale)));
          await page.evaluate("document.querySelector('#composer').requestSubmit(document.querySelector('#send-while-running'))");
          const copied = `[...document.querySelectorAll('[data-routed][data-decision=merge]')]
            .find(entry => entry.textContent.includes('SYNTHETIC SEPARATE QUESTION'))?.dataset.routed`;
          await page.ready(copied, 60_000);
          const copiedId = await page.evaluate<string>(copied);
          assert.ok(copiedId && copiedId !== forkedId);
          await page.ready(`${routedEntry(forkedId)}?.dataset.decision === 'fork'`, 30_000);

          // The turn's next step reads the merged message: a marker shows where it entered the running work. The queued
          // message then runs as the conversation's next turn.
          release.resolve();
          await page.ready(`document.querySelector('#messages [data-routed-entered="${copiedId}"]')`, 90_000);
          assert.ok(delivered.some(part => part.includes('SYNTHETIC SEPARATE QUESTION ' + locale)));
          // OpenCode records a tool call under the ID the model gave it. The record of a delivery attempt relies on that
          // to find a completion in the transcript (see deliveryProven).
          await page.ready(`[...document.querySelectorAll('#messages .tool-card')].some(card => /^status-\\d+$/.test(card.dataset.tool))`, 60_000);
          await page.ready(`[...document.querySelectorAll('#messages .message.user')].some(entry => entry.textContent.includes('SYNTHETIC QUEUED EDITED ${locale}')) &&
            !${routedEntry(queuedId)} && document.querySelector('#pending-messages').hidden && !document.querySelector('#send').disabled`, 90_000);
          assert.ok(await page.evaluate<number>("[...document.querySelectorAll('#messages .message.assistant')].filter(entry => entry.textContent.includes('SYNTHETIC_REPLY')).length") >= 2);
          assert.equal(await page.evaluate("document.querySelector('#error').innerText"), '');
          // A completed turn shows its timing under 「進階」 (field report on 1.0.41: the line was never drawn).
          await page.ready("document.querySelector('#messages .message.assistant .turn-timing p')", 30_000);
          assert.equal(await page.evaluate("document.querySelector('#messages .turn-timing summary').textContent"), locale === 'en' ? 'Advanced' : '進階');
          assert.match(await page.evaluate<string>("document.querySelector('#messages .turn-timing p').textContent"),
            locale === 'en' ? /^\d+\.\d s total · / : /^耗時 \d+\.\d 秒 · /);
          // The top bar's link button (it stops or opens a writer that blocks the project) is readable in both themes.
          // It was white on white in the light theme.
          await inThemes(page, async theme => {
            const ratio = await page.evaluate<number>(`(() => {
              const probe = document.querySelector('#progress-writer').cloneNode();
              probe.removeAttribute('id');
              probe.hidden = false;
              probe.textContent = 'Stop';
              document.querySelector('.top-model').append(probe);
              const context = document.createElement('canvas').getContext('2d', { willReadFrequently: true });
              const channels = color => {
                context.clearRect(0, 0, 1, 1);
                context.fillStyle = color;
                context.fillRect(0, 0, 1, 1);
                return [...context.getImageData(0, 0, 1, 1).data];
              };
              const luminance = ([red, green, blue]) => [red, green, blue].map(value => value / 255)
                .map(channel => channel <= 0.04045 ? channel / 12.92 : ((channel + 0.055) / 1.055) ** 2.4)
                .reduce((sum, channel, index) => sum + channel * [0.2126, 0.7152, 0.0722][index], 0);
              let background = [0, 0, 0, 0];
              for (let parent = probe; parent && !background[3]; parent = parent.parentElement) background = channels(getComputedStyle(parent).backgroundColor);
              const levels = [luminance(channels(getComputedStyle(probe).color)), luminance(background)].sort((a, b) => b - a);
              probe.remove();
              return (levels[0] + 0.05) / (levels[1] + 0.05);
            })()`);
            assert.ok(ratio >= 4.5, 'top bar link button contrast in the ' + theme + ' theme: ' + ratio.toFixed(2));
          });

          // A steer sent during the final step becomes a follow-up and keeps its label when the transcript takes over.
          release = Promise.withResolvers<void>();
          reachedModel = Promise.withResolvers<void>();
          await send('SYNTHETIC_LAST_STEP ' + locale);
          await reachedModel.promise;
          const followUp = 'SYNTHETIC FOLLOW-UP ' + locale;
          await send(followUp);
          const followUpId = await routedId(followUp);
          assert.equal(await page.evaluate(`${routedEntry(followUpId)}.querySelector('.routed-label').textContent`), label.merged);
          release.resolve();
          await page.ready(`[...document.querySelectorAll('#messages .message.user:not([data-routed])')].some(entry =>
            entry.textContent.includes(${JSON.stringify(followUp)}) &&
            entry.querySelector('.routed-label')?.textContent === ${JSON.stringify(label.followUp)})`, 90_000);
          assert.equal(await page.evaluate(`!!document.querySelector('[data-routed-entered="${followUpId}"]')`), false);

          // Esc in the composer stops a running turn.
          release = Promise.withResolvers<void>();
          await send('SYNTHETIC_LONG_TASK again OEP status ' + locale);
          await page.ready("!document.querySelector('#cancel-turn').hidden && !document.querySelector('#cancel-turn').disabled", 60_000);
          await page.evaluate("document.querySelector('#prompt').focus()");
          for (const type of ['keyDown', 'keyUp']) await page.command('Input.dispatchKeyEvent', { type, key: 'Escape', code: 'Escape', windowsVirtualKeyCode: 27 });
          await page.ready(`document.querySelector('#progress').textContent.startsWith(${JSON.stringify(label.stopped)}) && !document.querySelector('#send').disabled`, 60_000);
          release.resolve();

          // The forked conversation links back to this one; the link in this conversation opens it.
          const moved = await page.evaluate<string>(`${routedEntry(mergedId)}.querySelector('[data-routed-open]').dataset.routedOpen`);
          await page.evaluate(`${routedEntry(mergedId)}.querySelector('[data-routed-open]').click()`);
          await page.ready(`${active} === ${JSON.stringify(moved)}`, 30_000);
          await page.ready(`document.querySelector('[data-forked-from="${session}"]') && document.querySelector('#messages').textContent.includes('SYNTHETIC_REPLY')`, 60_000);
          if (locale === 'en') {
            await page.ready("document.querySelector('#limit-busyInputMode')?.value === 'merge'");
            await page.evaluate(`document.querySelector('#limit-busyInputMode').value = 'queue';
              document.querySelector('#limits-settings').requestSubmit();`);
            await page.ready("document.querySelector('#send-mode').value === ''");
            await page.command('Page.reload');
            await page.ready("document.querySelector('#send-mode')?.value === '' && document.querySelector('#limit-busyInputMode')?.value === 'queue'");
          }
        }

        // Field report on 1.0.41: Enter 418 ms after 「新對話」 went to the previous conversation, because the new one
        // was selected only when its request returned 3.3 s later. The server creates it at once; only the answer is slow.
        await page.ready(`${active} && !document.querySelector('#new-session').disabled`, 30_000);
        const left = await page.evaluate<string>(active);
        await page.evaluate(`(() => {
          const original = window.fetch;
          window.syntheticTurnRoutes = [];
          window.fetch = async (url, options) => {
            if (options?.method === 'POST' && String(url).endsWith('/sessions')) {
              const response = await original(url, options);
              await new Promise(resolve => window.releaseSyntheticCreate = resolve);
              return response;
            }
            if (String(url).endsWith('/turns')) window.syntheticTurnRoutes.push(String(url));
            return original(url, options);
          };
          document.querySelector('#new-session').click();
        })()`);
        await page.ready("document.querySelector('#progress').textContent.startsWith('Creating a new conversation') && window.releaseSyntheticCreate");
        assert.equal(await page.evaluate("document.querySelector('#send').disabled"), false);
        await page.evaluate("document.querySelector('#prompt').focus()");
        await page.command('Input.insertText', { text: 'SYNTHETIC SENT DURING CREATION' });
        for (const type of ['keyDown', 'keyUp']) await page.command('Input.dispatchKeyEvent', { type, key: 'Enter', code: 'Enter', windowsVirtualKeyCode: 13 });
        await page.ready("document.querySelector('#progress').textContent.includes('Your message will be sent when the conversation is ready')");
        assert.deepEqual(await page.evaluate('window.syntheticTurnRoutes'), [], 'nothing is sent to the conversation being left');
        assert.equal(await page.evaluate(active), left);
        assert.equal(await page.evaluate("document.querySelector('#prompt').value"), 'SYNTHETIC SENT DURING CREATION');
        await page.evaluate('window.releaseSyntheticCreate()');
        await page.ready(`${active} && ${active} !== ${JSON.stringify(left)} && window.syntheticTurnRoutes.length === 1`, 30_000);
        const arrived = await page.evaluate<string>(active);
        assert.ok((await page.evaluate<string[]>('window.syntheticTurnRoutes'))[0].endsWith('/' + arrived + '/turns'));
        await page.ready(`[...document.querySelectorAll('#messages .message.user')].some(entry => entry.textContent.includes('SYNTHETIC SENT DURING CREATION')) &&
          [...document.querySelectorAll('#messages .message.assistant')].some(entry => entry.textContent.includes('SYNTHETIC_REPLY'))`, 90_000);
        assert.equal(await page.evaluate("document.querySelector('#prompt').value"), '');

        // Review F10: a slash command typed while a conversation is created waits for it, like a message.
        const create = () => page.evaluate("window.releaseSyntheticCreate = undefined; document.querySelector('#new-session').click()");
        const creating = "document.querySelector('#progress').textContent.startsWith('Creating a new conversation') && window.releaseSyntheticCreate";
        const type = async (text: string) => {
          await page.evaluate("document.querySelector('#prompt').focus()");
          await page.command('Input.insertText', { text });
        };
        await page.ready("!document.querySelector('#new-session').disabled", 30_000);
        await create();
        await page.ready(creating);
        await type('/stop');
        for (const type of ['keyDown', 'keyUp']) await page.command('Input.dispatchKeyEvent', { type, key: 'Enter', code: 'Enter', windowsVirtualKeyCode: 13 });
        await page.ready("document.querySelector('#progress').textContent.includes('Your command will run when the conversation is ready')");
        assert.equal(await page.evaluate("document.querySelector('#prompt').value"), '/stop');
        assert.equal(await page.evaluate(active), arrived, 'the command has not run in the conversation being left');
        await page.evaluate('window.releaseSyntheticCreate()');
        // It runs in the new conversation, which has no turn to stop.
        await page.ready(`${active} && ${active} !== ${JSON.stringify(arrived)} && document.querySelector('#error').innerText.includes('no active turn to stop')`, 30_000);
        const commanded = await page.evaluate<string>(active);
        await page.evaluate("document.querySelector('#prompt').value = ''");

        // Review F2: opening another conversation while a new one is created. The conversation being left keeps its own
        // draft, the page stays where the owner went, and the text typed for the new conversation waits there as a draft.
        await page.ready("!document.querySelector('#new-session').disabled", 30_000);
        await type('SYNTHETIC OLD DRAFT');
        await create();
        await page.ready(creating);
        assert.equal(await page.evaluate("document.querySelector('#prompt').value"), '');
        await type('SYNTHETIC TYPED BEFORE THE SWITCH');
        for (const type of ['keyDown', 'keyUp']) await page.command('Input.dispatchKeyEvent', { type, key: 'Enter', code: 'Enter', windowsVirtualKeyCode: 13 });
        await page.ready("document.querySelector('#prompt').readOnly");
        const known = await page.evaluate<string[]>("[...document.querySelectorAll('[data-session]')].map(entry => entry.dataset.session)");
        const other = `document.querySelector('[data-session="${arrived}"]')`;
        assert.equal(await page.evaluate(other + '.disabled'), false, 'another conversation can be opened during the creation');
        await page.evaluate(other + '.click()');
        await page.ready(`${active} === ${JSON.stringify(arrived)} && !document.querySelector('#prompt').readOnly`);
        assert.equal(await page.evaluate("document.querySelector('#prompt').value"), '');
        const routesAtSwitch = await page.evaluate<number>('window.syntheticTurnRoutes.length');
        await page.evaluate('window.releaseSyntheticCreate()');
        await page.ready("document.querySelector('#command-toast').textContent.includes('kept as a draft')", 30_000);
        assert.match(await page.evaluate<string>("document.querySelector('#command-toast').textContent"), /wasn’t sent/);
        assert.equal(await page.evaluate(active), arrived, 'the page does not jump to the new conversation');
        assert.equal(await page.evaluate('window.syntheticTurnRoutes.length'), routesAtSwitch, 'the held message is sent nowhere');
        await page.evaluate(`document.querySelector('[data-session="${commanded}"]').click()`);
        await page.ready(`${active} === ${JSON.stringify(commanded)}`);
        // Field report on 1.0.42: the note stayed above the composer after the owner had opened other conversations.
        assert.equal(await page.evaluate("document.querySelector('#command-toast').textContent"), '',
          'the note is taken away when another conversation is opened');
        assert.equal(await page.evaluate("document.querySelector('#prompt').value"), 'SYNTHETIC OLD DRAFT', 'the left conversation keeps its draft');
        await page.evaluate("document.querySelector('#prompt').value = ''");
        const fresh = await page.evaluate<string>(`[...document.querySelectorAll('[data-session]')].map(entry => entry.dataset.session)
          .find(id => !${JSON.stringify(known)}.includes(id))`);
        assert.ok(fresh, 'the new conversation is listed');
        await page.evaluate(`document.querySelector('[data-session="${fresh}"]').click()`);
        await page.ready(`${active} === ${JSON.stringify(fresh)}`);
        assert.equal(await page.evaluate("document.querySelector('#prompt').value"), 'SYNTHETIC TYPED BEFORE THE SWITCH');
        await page.evaluate("document.querySelector('#prompt').value = ''");

        // The page's part of two server states that cannot be produced from a browser (their server side is covered in
        // tests/contract/chat-turn-routing.test.ts): a turn OEP is still checking, and a message OpenCode never received.
        await page.evaluate(`(() => {
          const original = window.fetch;
          const json = value => new Response(JSON.stringify(value), { status: 200, headers: { 'content-type': 'application/json' } });
          window.fetch = async (url, options) => {
            const target = String(url);
            if (target.endsWith('/unsent-turn')) {
              // As the server does: the message is restored once, for the request that names itself with a token.
              window.syntheticRestore = JSON.parse(options.body);
              window.syntheticRun.restored = true;
              return json({ draft: { text: 'SYNTHETIC UNSENT TEXT', attachments: [] } });
            }
            const response = await original(url, options);
            if (!window.syntheticRun || !target.endsWith('/state') || !response.ok) return response;
            const state = await response.json();
            const run = { id: '00000000-0000-4000-8000-000000000001', createdAt: Date.now(), ...window.syntheticRun };
            state.runs.push(run);
            if (run.unsent) state.messages.push({ id: 'msg_synthetic_unsent', role: 'user', runId: run.id, unsent: true,
              ...(run.restored && { restored: true }), text: 'SYNTHETIC UNSENT TEXT', createdAt: Date.now() });
            return json(state);
          };
        })()`);
        const reselect = () => page.evaluate("document.querySelector('[aria-current=true][data-session]').click()");
        // A turn being checked can be stopped: the Stop button is shown, as for a running turn.
        await page.evaluate(`window.syntheticRun = { state: 'indeterminate', error: 'x', errorDetail: { code: 'turn-submission-unconfirmed', text: 'x' } }`);
        await reselect();
        await page.ready("!document.querySelector('#cancel-turn').hidden && !document.querySelector('#cancel-turn').disabled && document.querySelector('#send').hidden", 30_000);
        assert.equal(await page.evaluate("document.querySelector('#progress').textContent.startsWith('Checking the outcome')"), true);
        // A message that was not sent is marked and can be restored to the draft; nothing is sent by that.
        await page.evaluate(`window.syntheticRun = { state: 'failed', finishedAt: Date.now(), unsent: true, error: 'x', errorDetail: { code: 'turn-not-sent', text: 'x' } }`);
        await reselect();
        const unsent = "document.querySelector('#messages [data-unsent] .message-unsent')";
        await page.ready(`${unsent}?.querySelector('button')`, 30_000);
        assert.equal(await page.evaluate(`${unsent}.querySelector('span').textContent`), 'Not sent');
        assert.equal(await page.evaluate(`${unsent}.querySelector('button').textContent`), 'Restore to draft');
        assert.match(await page.evaluate<string>("document.querySelector('#error').innerText"), /didn’t receive this message/);
        assert.equal(await page.evaluate("document.querySelector('#cancel-turn').hidden"), true);
        const routesBefore = await page.evaluate<number>('window.syntheticTurnRoutes.length');
        await page.evaluate(`${unsent}.querySelector('button').click()`);
        await page.ready("document.querySelector('#prompt').value === 'SYNTHETIC UNSENT TEXT'");
        assert.equal(await page.evaluate('window.syntheticTurnRoutes.length'), routesBefore);
        // Review F7: the request names itself, and a restored message offers no second restore.
        assert.match(await page.evaluate<string>('window.syntheticRestore.token'), /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/);
        await page.ready(`${unsent} && !${unsent}.querySelector('button') && ${unsent}.textContent.includes('Restored to draft')`, 30_000);
        await page.evaluate("window.syntheticRun = undefined; document.querySelector('#prompt').value = ''");
      } finally { await page.close(); }
    } finally { await web.close(); }
  } finally {
    release.resolve();
    assert.equal((await runtime.stop()).orphans, 0);
  }
});
