// The running bar above the composer (owner request 2026-12-11), in Chromium and in both languages: with two plugin
// sub-agents running it shows the count and their names, Details scrolls to and marks their cards, Stop asks first and then
// stops both, the bar hides once they finish, and with only the conversation's own turn running it says 「主智能體執行中…」
// and Stop ends that turn (in another agent's conversation it names that agent instead). Also: a cancel accepted while
// the item still runs keeps Stop disabled, a partly refused Stop shows the error and keeps the refused item listed, queued
// and path-permission waits are labelled (a permission wait is never stopped here and Details leads to its question), the
// short list stands in when no card is on the page, a double click on the main turn's Stop stops it once without an error,
// and the bar and its Stop follow the conversation shown.
// Set OEP_CAPTURE_RUNNING_BAR=1 to save the screenshots to docs/validation/running-bar.
//
// The conversation, its turns and the held main turn are real (OEP with OpenCode and a synthetic model). The sub-agent
// rows are synthetic: the page's own state responses get two extra rows in the shape of `store.subagents.cards`, and the
// cards' cancel route answers for those rows only; the server's event stream is replayed with a `delegation` activity, as
// the adapter sends when a row changes. The cancel route itself is covered by the delegation and sub-agent suites.
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';
import { startAdapter } from '../../apps/adapter/src/main.ts';
import { startRuntime } from '../../apps/launcher/src/runtime.ts';
import { chromium } from './chromium.ts';
import { assertUiText, inThemes } from './forbidden-shell-text.ts';
import { completion, type WireRequest } from './synthetic-completion.ts';
import { dataDirectory } from './test-data.ts';

const text = (content: unknown) => typeof content === 'string' ? content :
  Array.isArray(content) ? content.map(part => (part as { text?: string }).text ?? '').join('') : '';

// Installed before the page's own scripts: synthetic rows join the conversation state, their cancel is answered here, and
// each EventSource the page opens is kept so a test can replay the adapter's `delegation` activity.
const fixtureScript = `(() => {
  const Native = window.EventSource;
  window.__sources = [];
  window.EventSource = class extends Native { constructor(...args) { super(...args); window.__sources.push(this); } };
  // fail: ids whose cancel is refused; keepRunning: a cancel is accepted but the row still runs (the ledger's
  // "cancellation-requested"); hold: a promise every cancel waits for; session: only that conversation gets the rows;
  // states: how many state responses got the rows.
  window.__fixture = { delegations: [], cancelled: [], fail: [], keepRunning: false, hold: null, session: null, states: 0 };
  const realFetch = window.fetch.bind(window);
  window.fetch = async (input, init) => {
    const url = String(input);
    const cancel = /\\/api\\/delegations\\/([^/]+)\\/cancel$/.exec(url);
    if (cancel && window.__fixture.delegations.some(item => item.delegationId === cancel[1])) {
      await window.__fixture.hold?.promise;
      if (window.__fixture.fail.includes(cancel[1])) return Response.json({ error: 'SYNTHETIC_CANCEL_REFUSED' }, { status: 500 });
      window.__fixture.cancelled.push(cancel[1]);
      if (window.__fixture.keepRunning) return Response.json({ delegationId: cancel[1], status: 'running' });
      window.__fixture.delegations = window.__fixture.delegations.map(item => item.delegationId === cancel[1]
        ? { ...item, status: 'cancelled', reasonCode: 'subagent-cancelled' } : item);
      return Response.json({ delegationId: cancel[1], status: 'cancelled' });
    }
    const response = await realFetch(input, init);
    if (!/\\/sessions\\/[^/]+\\/state$/.test(url) || !response.ok || !window.__fixture.delegations.length) return response;
    if (window.__fixture.session && !url.includes('/sessions/' + window.__fixture.session + '/')) return response;
    window.__fixture.states++;
    const state = await response.json();
    const parentRunId = state.runs[0]?.id;
    state.delegations = [...state.delegations, ...window.__fixture.delegations.map(item => ({ parentRunId, ...item }))];
    return Response.json(state);
  };
  window.__replay = () => { for (const source of window.__sources) source.dispatchEvent(new MessageEvent('activity', { data: '{"kind":"delegation"}' })); };
})()`;

const subagent = (agent: string) => ({ delegationId: randomUUID(), status: 'running', targetAgentId: 'main',
  specialistName: 'synthetic-review:' + agent, subagent: { kind: 'plugin', plugin: 'synthetic-review', agent },
  unread: false, completedDuringCancellation: false, createdAt: Date.now() });

test('Chromium shows the running bar above the composer in both languages', { timeout: 300_000 }, async () => {
  const root = join(dataDirectory(), 'running-bar');
  mkdirSync(join(root, 'run'), { recursive: true });
  const alias = 'synthetic-running-bar';
  const url = 'http://example.invalid/v1';
  let release = Promise.withResolvers<void>();
  let reachedModel = Promise.withResolvers<void>();
  const fakeModel: typeof fetch = async (target, init) => {
    if (String(target) === url + '/models') return Response.json({ data: [{ id: alias }] });
    const { model, messages } = JSON.parse(String(init?.body)) as WireRequest;
    const last = text(messages.findLast(({ role }) => role === 'user')?.content);
    if (last.includes('SYNTHETIC_HOLD')) {
      reachedModel.resolve();
      await release.promise;
    }
    const content = last.includes('SYNTHETIC_LONG')
      ? Array.from({ length: 40 }, (_, index) => `Synthetic reply line ${index + 1}.`).join('\n\n') : 'SYNTHETIC_REPLY';
    return completion(model, [{ role: 'assistant', content }], 'stop');
  };
  const runtime = await startRuntime(join(root, 'run'), { url, key: randomUUID(), alias, fetch: fakeModel, isolatedJob: true },
    join(root, 'profile'));
  const capture = process.env.OEP_CAPTURE_RUNNING_BAR === '1';
  const shots = join('docs', 'validation', 'running-bar');
  try {
    const web = await startAdapter(root, runtime, () => {}, true);
    try {
      const page = await chromium(join(root, 'br'));
      try {
        const bar = "document.querySelector('#running-bar')";
        const mouse = async (selector: string) => {
          const point = await page.evaluate<{ x: number; y: number } | null>(`(() => {
            const element = document.querySelector(${JSON.stringify(selector)});
            if (!element) return null;
            const box = element.getBoundingClientRect();
            return box.width && box.height ? { x: box.x + box.width / 2, y: box.y + box.height / 2 } : null;
          })()`);
          assert.ok(point, 'visible element: ' + selector);
          for (const type of ['mousePressed', 'mouseReleased']) {
            await page.command('Input.dispatchMouseEvent', { type, x: point.x, y: point.y, button: 'left', clickCount: 1 });
          }
        };
        const screenshot = async (file: string, themes = false) => {
          if (!capture) return;
          mkdirSync(shots, { recursive: true });
          const save = async (name: string) => {
            await new Promise(resolve => setTimeout(resolve, 300));
            const { data } = await page.command<{ data: string }>('Page.captureScreenshot', { format: 'png' });
            writeFileSync(join(shots, name + '.png'), Buffer.from(data, 'base64'));
          };
          if (themes) await inThemes(page, theme => save(`${file}-${theme}`));
          else await save(file);
        };
        // The look before this change: the same page without the bar, the keyboard hint back under the composer's buttons
        // where it was. (The page's content policy refuses an added style sheet; the element's own style is allowed.)
        const before = (hidden: boolean) => page.evaluate(`(() => {
          const element = document.querySelector('#running-bar');
          const hint = document.querySelector('#composer-running-hint');
          if (${hidden}) {
            element.style.setProperty('display', 'none', 'important');
            document.querySelector('#composer .composer-toolbar').after(hint);
          } else {
            element.style.removeProperty('display');
            element.append(hint);
          }
        })()`);
        const wide = () => page.command('Emulation.setDeviceMetricsOverride', { width: 1280, height: 860, deviceScaleFactor: 1, mobile: false });
        await page.command('Page.enable');
        await page.command('Page.addScriptToEvaluateOnNewDocument', { source: fixtureScript });
        await page.command('Page.navigate', { url: web.pairURL() });
        await page.ready("document.querySelector('#new-session')?.disabled === false && location.hash === ''", 30_000);
        // A second agent with its own conversations (company test PC, 1.0.60: a 業務訪談 reply read 「主智能體執行中…」).
        const interviewer = '合成訪談';
        const agentId = await page.evaluate<string>(`(async () => {
          const { csrf } = await (await fetch('/api/bootstrap')).json();
          const headers = { 'content-type': 'application/json', 'x-oep-csrf': csrf };
          const { revision } = await (await fetch('/api/agents', { headers })).json();
          const response = await fetch('/api/agents', { method: 'POST', headers,
            body: JSON.stringify({ revision, name: ${JSON.stringify(interviewer)} }) });
          if (response.status !== 201) throw new Error('agent not created: ' + response.status);
          return (await response.json()).agent.id;
        })()`);

        for (const locale of ['zh-TW', 'en'] as const) {
          const en = locale === 'en';
          await wide();
          await page.evaluate(`localStorage.setItem('oep.locale', ${JSON.stringify(locale)}); location.reload()`);
          await page.ready(`document.documentElement.lang === ${JSON.stringify(locale)} && document.querySelector('#new-session')?.disabled === false`, 30_000);
          const sessions = await page.evaluate<number>("document.querySelectorAll('#sessions [data-session]').length");
          await mouse('#new-session');
          await page.ready(`document.querySelectorAll('#sessions [data-session]').length > ${sessions} && !document.querySelector('#prompt').disabled`, 30_000);
          const send = async (prompt: string) => {
            await page.evaluate(`document.querySelector('#prompt').value = ${JSON.stringify(prompt)}; document.querySelector('#composer').requestSubmit();`);
          };
          const idle = () => page.ready("document.querySelector('#cancel-turn').hidden && !document.querySelector('#send').disabled", 60_000);
          // Two long replies: the sub-agent cards sit under the first, well above the end of the transcript.
          for (let turn = 0; turn < 2; turn++) {
            await send('SYNTHETIC_LONG ' + turn);
            await page.ready(`document.querySelectorAll('#messages .message.assistant').length > ${turn}`, 60_000);
            await idle();
          }
          assert.equal(await page.evaluate(`${bar}.hidden`), true, 'no bar while nothing runs');

          // 1. Two sub-agents running: count, names, and a polite live region.
          const [checker, summarizer] = [subagent('checker'), subagent('summarizer')];
          await page.evaluate(`window.__fixture.delegations = ${JSON.stringify([checker, summarizer])}; window.__replay()`);
          await page.ready(`!${bar}.hidden && document.querySelectorAll('#messages .delegation-card[data-status="running"]').length === 2`, 15_000);
          const view = await page.evaluate<{ count: string; names: string; title: string; live: string | null; buttons: string[];
            labels: (string | null)[]; mode: string }>(`(() => {
            const element = ${bar};
            return { count: element.querySelector('.running-bar-count').textContent,
              names: element.querySelector('.running-bar-names').textContent,
              title: element.querySelector('.running-bar-names').title,
              live: element.querySelector('.running-bar-count').getAttribute('aria-live'),
              buttons: [...element.querySelectorAll('.running-bar-row button')].map(button => button.textContent),
              labels: [...element.querySelectorAll('.running-bar-row button')].map(button => button.getAttribute('aria-label')),
              mode: element.dataset.mode };
          })()`);
          assert.equal(view.count, en ? 'Running: 2 subagents' : '正在執行：2 個子智能體');
          assert.equal(view.names, en ? 'synthetic-review:checker, synthetic-review:summarizer' : 'synthetic-review:checker、synthetic-review:summarizer');
          assert.equal(view.title, view.names);
          assert.equal(view.live, 'polite');
          assert.equal(view.mode, 'subagents');
          assert.deepEqual(view.buttons, en ? ['Details', 'Stop'] : ['詳細', '停止']);
          assert.deepEqual(view.labels, en ? ['Details: show the running subagents in the conversation', 'Stop all 2 running subagents']
            : ['詳細：在對話中顯示執行中的子智能體', '停止全部 2 個執行中的子智能體']);
          assertUiText(view.count + ' ' + view.buttons.join(' '), 'running bar ' + locale);
          // The bar sits directly above the composer's message box.
          assert.equal(await page.evaluate(`${bar}.getBoundingClientRect().bottom <= document.querySelector('#prompt').getBoundingClientRect().top`), true);
          await page.evaluate("document.querySelector('#messages').scrollTop = document.querySelector('#messages').scrollHeight");
          await before(true);
          await screenshot(`before-${locale}-subagents`);
          await before(false);
          await screenshot(`after-${locale}-subagents`, true);

          // 2. Details scrolls the cards into view and marks them.
          const visible = (id: string) => `(() => {
            const card = document.querySelector('[data-delegation="${id}"]').getBoundingClientRect();
            const list = document.querySelector('#messages').getBoundingClientRect();
            return card.top >= list.top - 1 && card.top < list.bottom;
          })()`;
          assert.equal(await page.evaluate(visible(checker.delegationId)), false, 'the first card starts out of view');
          await mouse('#running-bar .running-bar-details');
          await page.ready(`${visible(checker.delegationId)} && document.querySelectorAll('.delegation-card[data-running-highlight]').length === 2`, 10_000);
          assert.equal(await page.evaluate(`document.activeElement === document.querySelector('[data-delegation="${checker.delegationId}"]')`), true);
          await screenshot(`after-${locale}-details`);

          // 3. Stop asks first; declining keeps both, confirming stops both through the cancel route.
          await page.evaluate("window.__asked = []; window.__answer = false; window.confirm = (text) => { window.__asked.push(text); return window.__answer; }");
          await mouse('#running-bar .running-bar-stop');
          await page.ready('window.__asked.length === 1');
          assert.deepEqual(await page.evaluate('window.__fixture.cancelled'), []);
          const asked = await page.evaluate<string>('window.__asked[0]');
          assert.equal(asked, en ? 'Stop all 2 subagents?\nsynthetic-review:checker, synthetic-review:summarizer'
            : '確定停止全部 2 個子智能體？\nsynthetic-review:checker、synthetic-review:summarizer');
          // The cancel is accepted but both still run for a moment, as the ledger records "cancellation-requested": the
          // refreshed state still lists them, and Stop stays disabled instead of offering to stop them again.
          await page.evaluate('window.__answer = true; window.__fixture.keepRunning = true');
          await mouse('#running-bar .running-bar-stop');
          await page.ready('window.__fixture.cancelled.length === 2', 15_000);
          assert.deepEqual((await page.evaluate<string[]>('window.__fixture.cancelled')).sort(), [checker.delegationId, summarizer.delegationId].sort());
          const states = await page.evaluate<number>('window.__fixture.states');
          await page.evaluate('window.__replay()');
          await page.ready(`window.__fixture.states > ${states}`, 15_000);
          await new Promise(resolve => setTimeout(resolve, 500));
          const cancellingStop = { disabled: true, text: en ? 'Cancelling…' : '正在取消…' };
          const stopView = `(() => { const button = ${bar}.querySelector('.running-bar-stop');
            return { disabled: button.disabled, text: button.textContent }; })()`;
          assert.equal(await page.evaluate(`${bar}.hidden`), false);
          assert.deepEqual(await page.evaluate(stopView), cancellingStop, 'Stop stays disabled while the cancelled items are still listed');
          await page.evaluate("window.__fixture.keepRunning = false; window.__fixture.delegations = window.__fixture.delegations.map(item => ({ ...item, status: 'cancelled', reasonCode: 'subagent-cancelled' })); window.__replay()");
          await page.ready(`${bar}.hidden`, 15_000);
          await page.ready("document.querySelectorAll('#messages .delegation-card[data-status=\"cancelled\"]').length === 2");

          // 3b. One of two cancels is refused: the error shows, the refused item stays listed and Stop is offered again.
          const [kept, gone] = [subagent('kept'), subagent('gone')];
          await page.evaluate(`window.__fixture.delegations = ${JSON.stringify([kept, gone])}; window.__fixture.fail = [${JSON.stringify(kept.delegationId)}];
            window.__fixture.cancelled = []; window.__replay()`);
          await page.ready(`!${bar}.hidden && ${bar}.querySelector('.running-bar-count').textContent.includes('2')`, 15_000);
          await mouse('#running-bar .running-bar-stop');
          await page.ready(`!document.querySelector('#error').hidden && ${bar}.querySelector('.running-bar-count').textContent === ${JSON.stringify(en ? 'Running: 1 subagent' : '正在執行：1 個子智能體')}`, 15_000);
          assert.deepEqual(await page.evaluate('window.__fixture.cancelled'), [gone.delegationId]);
          assert.ok((await page.evaluate<string>("document.querySelector('#error').textContent")).trim());
          assert.equal(await page.evaluate<string>(`${bar}.querySelector('.running-bar-names').textContent`), 'synthetic-review:kept');
          await page.ready(`(() => { const button = ${bar}.querySelector('.running-bar-stop');
            return !button.disabled && !button.hidden && button.textContent === ${JSON.stringify(en ? 'Stop' : '停止')}; })()`, 15_000);
          await page.evaluate("window.__fixture.fail = []; window.__fixture.delegations = window.__fixture.delegations.map(item => ({ ...item, status: 'succeeded' })); window.__replay(); document.querySelector('#error').hidden = true");
          await page.ready(`${bar}.hidden`, 15_000);

          // 4. A running sub-agent and a delegation awaiting confirmation; the bar hides once both finish.
          const helper = { ...subagent('helper'), subagent: undefined, specialistName: en ? 'Synthetic checker' : '合成核對',
            targetAgentId: randomUUID(), status: 'awaiting_confirmation' };
          const runner = subagent('runner');
          await page.evaluate(`window.__fixture.delegations = ${JSON.stringify([runner, helper])}; window.__replay()`);
          await page.ready(`!${bar}.hidden && ${bar}.querySelector('.running-bar-count').textContent === ${JSON.stringify(en ? 'Running: 2 subagents' : '正在執行：2 個子智能體')}`, 15_000);
          assert.equal(await page.evaluate<string>(`${bar}.querySelector('.running-bar-names').textContent`),
            en ? 'synthetic-review:runner, Synthetic checker (awaiting confirmation)' : 'synthetic-review:runner、合成核對（等待確認）');
          // One left: the singular.
          await page.evaluate(`window.__fixture.delegations = window.__fixture.delegations.map(item => item.delegationId === ${JSON.stringify(runner.delegationId)}
            ? { ...item, status: 'succeeded', summary: 'Synthetic summary' } : item); window.__replay()`);
          await page.ready(`${bar}.querySelector('.running-bar-count').textContent === ${JSON.stringify(en ? 'Running: 1 subagent' : '正在執行：1 個子智能體')}`, 15_000);
          // Narrow window: the names give way first, the count and both buttons stay whole.
          await page.command('Emulation.setDeviceMetricsOverride', { width: 390, height: 844, deviceScaleFactor: 1, mobile: false });
          await page.evaluate(`window.__fixture.delegations = [...window.__fixture.delegations, ${JSON.stringify(subagent('a-sub-agent-with-a-long-synthetic-name'))}]; window.__replay()`);
          await page.ready(`${bar}.querySelector('.running-bar-count').textContent.includes('2')`, 15_000);
          const narrow = await page.evaluate<{ truncated: boolean; whole: boolean; fits: boolean }>(`(() => {
            const element = ${bar};
            const names = element.querySelector('.running-bar-names');
            const row = element.querySelector('.running-bar-row');
            const whole = [element.querySelector('.running-bar-count'), ...row.querySelectorAll('button')]
              .every(item => item.scrollWidth <= item.clientWidth + 1 && item.getBoundingClientRect().right <= row.getBoundingClientRect().right + 1);
            return { truncated: names.scrollWidth > names.clientWidth, whole, fits: document.documentElement.scrollWidth <= innerWidth };
          })()`);
          assert.deepEqual(narrow, { truncated: true, whole: true, fits: true });
          await screenshot(`after-${locale}-narrow`);
          await wide();
          await page.evaluate("window.__fixture.delegations = window.__fixture.delegations.map(item => ({ ...item, status: 'succeeded' })); window.__replay()");
          await page.ready(`${bar}.hidden`, 15_000);

          // 4b. A queued sub-agent and a helper waiting for a path permission (`needs_input` with an unanswered
          // `pathRequest`): both listed with their state; Stop names only the queued one, notes the permission wait and
          // leaves it to its card.
          const queuedOne = { ...subagent('queued'), status: 'queued' };
          const asking = { ...subagent('asking'), subagent: undefined, specialistName: en ? 'Synthetic helper' : '合成幫手',
            targetAgentId: randomUUID(), status: 'needs_input', reasonCode: 'external-path-request',
            pathRequest: { path: 'C:\\synthetic\\outside\\notes.txt' } };
          await page.evaluate(`window.__fixture.cancelled = []; window.__fixture.delegations = ${JSON.stringify([queuedOne, asking])}; window.__replay()`);
          await page.ready(`!${bar}.hidden && ${bar}.querySelector('.running-bar-names').textContent.includes(${JSON.stringify(asking.specialistName)})`, 15_000);
          const waits = await page.evaluate<{ count: string; names: string; stop: string | null; stopHidden: boolean }>(`(() => ({
            count: ${bar}.querySelector('.running-bar-count').textContent,
            names: ${bar}.querySelector('.running-bar-names').textContent,
            stop: ${bar}.querySelector('.running-bar-stop').getAttribute('aria-label'),
            stopHidden: ${bar}.querySelector('.running-bar-stop').hidden }))()`);
          assert.deepEqual(waits, { count: en ? 'Running: 2 subagents' : '正在執行：2 個子智能體',
            names: en ? 'synthetic-review:queued (queued), Synthetic helper (awaiting permission)' : 'synthetic-review:queued（排隊中）、合成幫手（等待許可）',
            stop: en ? 'Stop 1 running subagent' : '停止 1 個執行中的子智能體', stopHidden: false });
          await page.evaluate('window.__asked = []');
          await mouse('#running-bar .running-bar-stop');
          await page.ready('window.__fixture.cancelled.length === 1', 15_000);
          assert.deepEqual(await page.evaluate('window.__fixture.cancelled'), [queuedOne.delegationId]);
          assert.equal(await page.evaluate<string>('window.__asked[0]'), en
            ? 'Stop 1 subagent?\nsynthetic-review:queued\nAnswer the 1 item awaiting permission on its card.'
            : '確定停止 1 個子智能體？\nsynthetic-review:queued\n1 個等待許可的項目請在卡片上回答');
          // Only the permission wait remains: Stop goes away, Details stays and leads to the card's question.
          await page.ready(`${bar}.querySelector('.running-bar-count').textContent === ${JSON.stringify(en ? 'Running: 1 subagent' : '正在執行：1 個子智能體')}
            && ${bar}.querySelector('.running-bar-stop').hidden`, 15_000);
          assert.equal(await page.evaluate<string>(`${bar}.querySelector('.running-bar-names').textContent`),
            en ? 'Synthetic helper (awaiting permission)' : '合成幫手（等待許可）');
          assert.equal(await page.evaluate(`${bar}.querySelector('.running-bar-details').hidden`), false);
          await page.evaluate("document.querySelector('#messages').scrollTop = document.querySelector('#messages').scrollHeight");
          const question = (id: string) => `(() => {
            const box = document.querySelector('[data-delegation-path-request="${id}"]')?.getBoundingClientRect();
            const list = document.querySelector('#messages').getBoundingClientRect();
            return Boolean(box) && box.top >= list.top - 1 && box.bottom <= list.bottom + 1;
          })()`;
          assert.equal(await page.evaluate(question(asking.delegationId)), false, 'the permission question starts out of view');
          await mouse('#running-bar .running-bar-details');
          await page.ready(`${question(asking.delegationId)} && document.querySelector('[data-delegation="${asking.delegationId}"]').hasAttribute('data-running-highlight')`, 10_000);
          await screenshot(`after-${locale}-permission`);
          // No card on the page (the transcript not loaded yet): Details opens the short list under the bar instead.
          await page.evaluate("document.querySelectorAll('#messages .delegation-card').forEach(card => card.remove())");
          await mouse('#running-bar .running-bar-details');
          await page.ready(`!document.querySelector('#running-bar-list').hidden`, 10_000);
          const fallback = await page.evaluate<{ expanded: string | null; rows: string[] }>(`(() => ({
            expanded: ${bar}.querySelector('.running-bar-details').getAttribute('aria-expanded'),
            rows: [...document.querySelectorAll('#running-bar-list li')].map(row => [...row.children].map(part => part.textContent).join(' | ')) }))()`);
          assert.deepEqual(fallback, { expanded: 'true', rows: [en ? 'Synthetic helper | Awaiting permission' : '合成幫手 | 等待許可'] });
          await mouse('#running-bar .running-bar-details');
          await page.ready(`document.querySelector('#running-bar-list').hidden && ${bar}.querySelector('.running-bar-details').getAttribute('aria-expanded') === 'false'`, 10_000);
          await page.evaluate(`window.__fixture.delegations = window.__fixture.delegations.map(item => item.delegationId === ${JSON.stringify(asking.delegationId)}
            ? { ...item, status: 'succeeded', reasonCode: undefined, pathRequest: { ...item.pathRequest, decision: 'allowed' } } : item); window.__replay()`);
          await page.ready(`${bar}.hidden`, 15_000);

          // Reduced motion: the spinner stands still.
          await page.evaluate("window.__fixture.delegations = []");
          const spin = "getComputedStyle(document.querySelector('.running-bar-spinner')).animationName";
          await page.command('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-reduced-motion', value: 'no-preference' }] });
          assert.equal(await page.evaluate(spin), 'running-bar-spin');
          await page.command('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-reduced-motion', value: 'reduce' }] });
          assert.equal(await page.evaluate(spin), 'none');
          await page.command('Emulation.setEmulatedMedia', { features: [] });

          // 5. Only the conversation's own turn runs: 「主智能體執行中…」, the keyboard hint inside the bar, Stop ends the turn.
          await send('SYNTHETIC_HOLD');
          await reachedModel.promise;
          await page.ready(`!${bar}.hidden && ${bar}.dataset.mode === 'main' && !document.querySelector('#composer-running-hint').hidden`, 15_000);
          const main = await page.evaluate<{ count: string; namesHidden: boolean; hintInside: boolean; stop: string | null }>(`(() => ({
            count: ${bar}.querySelector('.running-bar-count').textContent,
            namesHidden: ${bar}.querySelector('.running-bar-names').hidden,
            hintInside: ${bar}.contains(document.querySelector('#composer-running-hint')),
            stop: ${bar}.querySelector('.running-bar-stop').getAttribute('aria-label') }))()`);
          assert.deepEqual(main, { count: en ? 'Main agent running…' : '主智能體執行中…', namesHidden: true, hintInside: true,
            stop: en ? "Stop the main agent's current work" : '停止主智能體目前的工作' });
          await before(true);
          await screenshot(`before-${locale}-main`);
          await before(false);
          await screenshot(`after-${locale}-main`, true);
          // A double click stops the turn once: the second click finds Stop disabled, with no 「沒有可停止的處理」 error.
          // The next refresh clears the notice again, so every moment it shows is recorded.
          assert.equal(await page.evaluate("document.querySelector('#error').hidden"), true);
          await page.evaluate(`(() => {
            const notice = document.querySelector('#error');
            window.__errors = [];
            window.__errorWatch = new MutationObserver(() => { if (!notice.hidden) window.__errors.push(notice.textContent); });
            window.__errorWatch.observe(notice, { attributes: true, childList: true, characterData: true, subtree: true });
            const button = ${bar}.querySelector('.running-bar-stop');
            button.click();
            button.click();
          })()`);
          await page.ready(`${bar}.hidden && document.querySelector('#cancel-turn').hidden`, 30_000);
          await new Promise(resolve => setTimeout(resolve, 300));
          assert.deepEqual(await page.evaluate('window.__errorWatch.disconnect(), window.__errors'), [], 'no error from the second click');
          const state = await page.evaluate<{ runs: { state: string }[] }>(
            "fetch(`/api/sessions/${document.querySelector('[aria-current=true][data-session]').dataset.session}/state`).then(response => response.json())");
          assert.equal(state.runs.at(-1)?.state, 'cancelled');
          release.resolve();
          release = Promise.withResolvers<void>();
          reachedModel = Promise.withResolvers<void>();
          await idle();

          // 6. Switching conversations: the bar follows the conversation shown, and a Stop still in flight in one
          // conversation does not disable the other's.
          const currentSession = "document.querySelector('[aria-current=true][data-session]')?.dataset.session";
          const first = await page.evaluate<string>(currentSession);
          const count = await page.evaluate<number>("document.querySelectorAll('#sessions [data-session]').length");
          await mouse('#new-session');
          await page.ready(`document.querySelectorAll('#sessions [data-session]').length > ${count} && !document.querySelector('#prompt').disabled`, 30_000);
          const second = await page.evaluate<string>(currentSession);
          assert.notEqual(second, first);
          const open = async (session: string) => {
            await mouse(`#sessions [data-session="${session}"]`);
            await page.ready(`${currentSession} === ${JSON.stringify(session)} && !document.querySelector('#prompt').disabled`, 30_000);
          };
          const own = subagent('own');
          await page.evaluate(`window.__fixture.session = ${JSON.stringify(first)}; window.__fixture.delegations = ${JSON.stringify([own])}`);
          await open(first);
          await page.ready(`!${bar}.hidden && ${bar}.querySelector('.running-bar-names').textContent === 'synthetic-review:own'`, 15_000);
          await open(second);
          await page.ready(`${bar}.hidden`, 15_000);
          await open(first);
          await page.ready(`!${bar}.hidden`, 15_000);
          // The same rows in both conversations; the Stop in the first waits on its cancel while the owner switches.
          await page.evaluate('window.__fixture.session = null; window.__fixture.hold = Promise.withResolvers(); window.__fixture.cancelled = []');
          await mouse('#running-bar .running-bar-stop');
          await page.ready(`${bar}.querySelector('.running-bar-stop').disabled`, 15_000);
          await open(second);
          await page.ready(`!${bar}.hidden && ${bar}.querySelector('.running-bar-names').textContent === 'synthetic-review:own'`, 15_000);
          assert.deepEqual(await page.evaluate(stopView), { disabled: false, text: en ? 'Stop' : '停止' },
            "the other conversation's Stop is not the first one's");
          await page.evaluate('window.__fixture.hold.resolve(); window.__fixture.hold = null');
          await page.ready('window.__fixture.cancelled.length === 1', 15_000);
          await page.evaluate("window.__fixture.delegations = []; window.__replay()");
          await page.ready(`${bar}.hidden`, 15_000);

          // 7. Another agent's conversation: the bar names that agent, not Main.
          const before7 = await page.evaluate<string>(currentSession);
          const start = `document.querySelector('[data-agent="${agentId}"] .agent-row-start')`;
          await page.ready(`Boolean(${start}) && !${start}.disabled`, 15_000);
          await page.evaluate(`${start}.click()`);
          await page.ready(`${currentSession} && ${currentSession} !== ${JSON.stringify(before7)} && !document.querySelector('#prompt').disabled`, 30_000);
          await send('SYNTHETIC_HOLD');
          await reachedModel.promise;
          await page.ready(`!${bar}.hidden && ${bar}.dataset.mode === 'main'`, 15_000);
          const named = await page.evaluate<{ count: string; details: string | null; stop: string | null }>(`(() => ({
            count: ${bar}.querySelector('.running-bar-count').textContent,
            details: ${bar}.querySelector('.running-bar-details').getAttribute('aria-label'),
            stop: ${bar}.querySelector('.running-bar-stop').getAttribute('aria-label') }))()`);
          assert.deepEqual(named, en
            ? { count: interviewer + ' running…', details: `Details: scroll to ${interviewer}'s latest reply`, stop: `Stop ${interviewer}'s current work` }
            : { count: interviewer + '執行中…', details: `詳細：捲到${interviewer}最新的回覆`, stop: `停止${interviewer}目前的工作` });
          await screenshot(`after-${locale}-agent`);
          await mouse('#running-bar .running-bar-stop');
          await page.ready(`${bar}.hidden && document.querySelector('#cancel-turn').hidden`, 30_000);
          release.resolve();
          release = Promise.withResolvers<void>();
          reachedModel = Promise.withResolvers<void>();
          await idle();
          // Back in a Main conversation the owner-confirmed Main text returns.
          await open(first);
          await send('SYNTHETIC_HOLD');
          await reachedModel.promise;
          await page.ready(`!${bar}.hidden && ${bar}.querySelector('.running-bar-count').textContent === ${JSON.stringify(en ? 'Main agent running…' : '主智能體執行中…')}`, 15_000);
          await mouse('#running-bar .running-bar-stop');
          await page.ready(`${bar}.hidden && document.querySelector('#cancel-turn').hidden`, 30_000);
          release.resolve();
          release = Promise.withResolvers<void>();
          reachedModel = Promise.withResolvers<void>();
          await idle();
        }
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
