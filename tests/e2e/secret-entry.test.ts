// Secure secret entry end to end in Chromium, in both languages: a synthetic model calls oep_request_secret for a project
// secret, the owner enters a synthetic value in the masked dialog (or cancels), and the agent learns only the outcome. The
// value must land in the fake Credential Manager under the project's target and nowhere else.
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { existsSync, mkdirSync, readdirSync, readFileSync, rmSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';
import { startAdapter } from '../../apps/adapter/src/main.ts';
import { projectSecretTarget, secretRequestTool, type SecretStore } from '../../apps/adapter/src/runs/secret-entry.ts';
import { startRuntime } from '../../apps/launcher/src/runtime.ts';
import { until } from '../../scripts/phase0/probe-http.ts';
import { guardedFixtureDirectory } from '../project-test-directory.ts';
import { chromium } from './chromium.ts';
import { assertUiText } from './forbidden-shell-text.ts';
import { completion, toolCall, type WireRequest } from './synthetic-completion.ts';
import { dataDirectory } from './test-data.ts';
import { waitForFixtureBroker, webAPI } from './web-api.ts';

const alias = 'synthetic-secret';
const label = 'Synthetic deploy token';
const reason = 'The synthetic deploy step signs in with it.';
type Card = { requestId: string; action: string; state: string; sourceType: string };
type State = { runs: { id: string; state: string }[]; messages: { tools?: { name: string; output: string }[] }[]; proposals: Card[] };

function filesUnder(root: string, skip: (path: string) => boolean): string[] {
  return readdirSync(root, { recursive: true, encoding: 'utf8' }).map(name => join(root, name))
    .filter(path => !skip(path) && existsSync(path) && statSync(path).isFile());
}

test('the owner enters or cancels a project secret in the masked dialog, in both languages, and the value stays out of OEP', {
  timeout: 420_000, skip: process.platform !== 'win32',
}, async t => {
  const root = join(dataDirectory(), 'secret-entry');
  mkdirSync(root, { recursive: true });
  const fixtures = guardedFixtureDirectory('oep-secret-entry-e2e-');
  t.after(() => rmSync(fixtures, { recursive: true, force: true }));
  const folder = join(fixtures, 'project');
  mkdirSync(folder);
  const values = new Map<string, string>();
  const store: SecretStore = {
    read: target => values.get(target),
    write: (target, value) => { values.set(target, value); },
    remove: target => { values.delete(target); },
    list: prefix => [...values.keys()].filter(target => target.startsWith(prefix)),
  };
  const bodies: string[] = [];
  let project = '';
  // Each turn names its plan in the user text: save or cancel a named secret. The synthetic model first names an unknown
  // tool server, which must be refused without a card, then requests the project secret.
  const synthetic: typeof fetch = async (target, init) => {
    if (String(target).endsWith('/models')) return Response.json({ data: [{ id: alias }] });
    const body = String(init?.body);
    bodies.push(body);
    if (body.includes('Reply with exactly OEP-READY.')) return Response.json({ choices: [{ message: { content: 'OEP-READY' }, finish_reason: 'stop' }] });
    const { model, messages, tools } = JSON.parse(body) as WireRequest;
    assert.ok((tools ?? []).some(entry => entry.function?.name?.endsWith(secretRequestTool)), 'paired web turns get the tool');
    const lastUser = messages.findLastIndex(message => message.role === 'user');
    const plan = /SECRET-PLAN (save|cancel) ([A-Z_]+)/.exec(JSON.stringify(messages[lastUser]?.content));
    assert.ok(plan, 'turn plan');
    const results = messages.slice(lastUser + 1).filter(message => message.role === 'tool').map(message => JSON.stringify(message.content));
    if (results.length === 0) {
      return completion(model, toolCall(0, 'secret-unknown', secretRequestTool,
        { label, reason, destination: { kind: 'mcp', serverId: 'f'.repeat(32), field: 'TOKEN' } }), 'tool_calls');
    }
    if (results.length === 1) {
      assert.match(results[0], /unknown_destination/);
      return completion(model, toolCall(0, 'secret-project', secretRequestTool,
        { label, reason, destination: { kind: 'project-env', projectId: project, name: plan[2] } }), 'tool_calls');
    }
    return completion(model, [{ role: 'assistant', content: 'Secret request finished.' }], 'stop');
  };
  const runtime = await startRuntime(root, { url: 'http://example.invalid/v1', alias, key: randomUUID(), fetch: synthetic, isolatedJob: true },
    join(root, 'profile'));
  try {
    const app = await startAdapter(root, runtime, () => {}, false, undefined, undefined, undefined, undefined, undefined,
      { projectSecretStore: store });
    try {
      const api = await webAPI(app.pairURL());
      const json = async (response: Response, status = 200) => {
        const result = await response.json();
        assert.equal(response.status, status, JSON.stringify(result));
        return result;
      };
      const agents = await json(await api.get('/api/agents'));
      const created = await json(await api.post('/api/agents', { revision: agents.revision, name: 'Synthetic secret project',
        projectFolder: { path: folder, classification: 'unclassified', confirm: true } }), 201);
      project = created.agent.id;
      const { id: session } = await json(await api.post('/api/sessions', { agent: 'inspector' }), 201);
      await waitForFixtureBroker(runtime.client, join(runtime.root, 'model-work', session));
      const route = '/api/sessions/' + session;

      // The owner's Chromium page joins the pairing that sends the turns, because only that pairing sees the card.
      const page = await chromium(join(root, 'chromium'));
      try {
        const [name, ...cookie] = api.cookie.split('=');
        await page.command('Network.setCookie', { name, value: cookie.join('='), url: api.origin + '/', httpOnly: true });
        await page.command('Page.navigate', { url: api.origin + '/' });
        await page.ready("!document.querySelector('#new-session')?.disabled");
        const press = async (selector: string) => {
          const point = await page.evaluate<{ x: number; y: number }>(`(() => {
            const target = document.querySelector(${JSON.stringify(selector)});
            target.scrollIntoView({ block: 'center' });
            const { left, top, width, height } = target.getBoundingClientRect();
            return { x: left + width / 2, y: top + height / 2 };
          })()`);
          for (const type of ['mousePressed', 'mouseReleased']) {
            await page.command('Input.dispatchMouseEvent', { ...point, type, button: 'left', clickCount: 1 });
          }
        };
        const turn = async (plan: 'save' | 'cancel', secretName: string, owner: (card: Card) => Promise<void>) => {
          const id = randomUUID();
          await json(await api.post(route + '/turns', { id, text: `SECRET-PLAN ${plan} ${secretName}`, attachments: [], workbook: false }), 202);
          // The tool call waits for the owner while the card is open.
          const card = await until(async () => {
            const state = await json(await api.get(route + '/state')) as State;
            return state.proposals.find(item => item.action === 'secret' && item.state === 'review_required');
          }, 60_000);
          assert.equal(card.sourceType, 'project-env');
          await owner(card);
          const finished = await until(async () => {
            const state = await json(await api.get(route + '/state')) as State;
            const run = state.runs.find(item => item.id === id);
            return run && ['verified', 'failed', 'indeterminate', 'cancelled'].includes(run.state) ? state : undefined;
          }, 120_000);
          assert.equal(finished.runs.find(item => item.id === id)?.state, 'verified');
          const outputs = finished.messages.flatMap(message => message.tools ?? []).filter(tool => tool.name.endsWith(secretRequestTool))
            .map(tool => tool.output);
          return { card, outputs: outputs.slice(-1), state: finished };
        };

        for (const locale of ['zh-TW', 'en'] as const) {
          await page.evaluate(`localStorage.setItem('oep.locale', ${JSON.stringify(locale)}); location.reload()`);
          await page.ready(`document.documentElement.lang === ${JSON.stringify(locale)} && !document.querySelector('#new-session')?.disabled`);
          await page.ready(`document.querySelector('[data-session="${session}"]') !== null`);
          await page.evaluate(`document.querySelector('[data-session="${session}"]').click()`);
          const marker = 'SYNTHETIC-SECRET-' + randomUUID();
          const saveName = locale === 'en' ? 'SAVE_EN' : 'SAVE_ZH';
          const cancelName = locale === 'en' ? 'CANCEL_EN' : 'CANCEL_ZH';
          const text = locale === 'en'
            ? { title: 'Secret needed', enter: 'Enter', destination: `Project secret ${saveName} of Synthetic secret project`,
              saved: 'Saved.', cancelled: 'Cancelled', show: 'Show', hide: 'Hide' }
            : { title: '需要輸入密鑰', enter: '輸入', destination: `專案「Synthetic secret project」的密鑰 ${saveName}`,
              saved: '已儲存。', cancelled: '已取消', show: '顯示', hide: '隱藏' };

          // Save.
          const saved = await turn('save', saveName, async card => {
            const opener = `[data-proposal-open="${card.requestId}"]`;
            await page.ready(`document.querySelector('${opener}') !== null`, 30_000);
            const cardText = await page.evaluate<string>(`document.querySelector('[data-proposal="${card.requestId}"]').innerText`);
            for (const part of [text.title, label, reason, text.destination]) assert.ok(cardText.includes(part), `${locale}: ${part} in ${cardText}`);
            assert.equal(await page.evaluate<string>(`document.querySelector('${opener}').textContent`), text.enter);
            assertUiText(cardText.replace(label, '').replace(reason, ''), 'secret card ' + locale);
            await press(opener);
            await page.ready("document.querySelector('#secret-entry').open && document.activeElement?.id === 'secret-entry-value'", 30_000);
            const dialogText = await page.evaluate<string>("document.querySelector('#secret-entry').innerText");
            assertUiText(dialogText.replace(label, '').replace(reason, ''), 'secret dialog ' + locale);
            assert.equal(await page.evaluate("document.querySelector('#secret-entry-value').type"), 'password');
            await page.command('Input.insertText', { text: marker });
            // Show and hide the value; it is masked again before saving.
            await press('#secret-entry-toggle');
            assert.equal(await page.evaluate("document.querySelector('#secret-entry-value').type"), 'text');
            assert.equal(await page.evaluate("document.querySelector('#secret-entry-toggle').textContent"), text.hide);
            await press('#secret-entry-toggle');
            assert.equal(await page.evaluate("document.querySelector('#secret-entry-value').type"), 'password');
            assert.equal(await page.evaluate("document.querySelector('#secret-entry-toggle').textContent"), text.show);
            await press('#secret-entry-save');
            await page.ready("!document.querySelector('#secret-entry').open", 30_000);
          });
          assert.equal(saved.outputs.length, 1);
          assert.deepEqual(JSON.parse(saved.outputs[0]), { state: 'saved' }, 'the agent learns only that it was saved');
          await page.ready(`document.querySelector('[data-proposal="${saved.card.requestId}"]')?.dataset.state === 'applied'`, 30_000);
          assert.match(await page.evaluate<string>(`document.querySelector('[data-proposal="${saved.card.requestId}"]').innerText`),
            new RegExp(text.saved));
          // The fake Credential Manager holds the value under the project's OEP-scoped target.
          assert.equal(values.get(projectSecretTarget(project, saveName)), marker);
          assert.equal(values.get(`OEP/PROJECT/${project}/${saveName}`), marker);
          assert.equal(app.projectSecretEnvironment(project)[saveName], marker);
          // The value is gone from the page once the dialog closes, and from the transcript.
          assert.equal(await page.evaluate<boolean>(`document.documentElement.outerHTML.includes(${JSON.stringify(marker)}) || ` +
            `document.querySelector('#secret-entry-value').value !== ''`), false, 'DOM');
          assert.equal(JSON.stringify(saved.state).includes(marker), false, 'session transcript');

          // Cancel.
          const cancelled = await turn('cancel', cancelName, async card => {
            const opener = `[data-proposal-open="${card.requestId}"]`;
            await page.ready(`document.querySelector('${opener}') !== null`, 30_000);
            await press(opener);
            await page.ready("document.querySelector('#secret-entry').open", 30_000);
            await page.command('Input.insertText', { text: marker + '-unsaved' });
            await press('#secret-entry-cancel');
            await page.ready("!document.querySelector('#secret-entry').open && document.querySelector('#secret-entry-value').value === ''", 30_000);
          });
          assert.deepEqual(JSON.parse(cancelled.outputs[0]), { state: 'cancelled' });
          await page.ready(`document.querySelector('[data-proposal="${cancelled.card.requestId}"]')?.dataset.state === 'owner_cancelled'`, 30_000);
          assert.match(await page.evaluate<string>(`document.querySelector('[data-proposal="${cancelled.card.requestId}"]').innerText`),
            new RegExp(text.cancelled));
          assert.equal(values.has(projectSecretTarget(project, cancelName)), false);

          // The project's settings list names only.
          const listed = await json(await api.post('/api/project-secrets', { project, action: 'list' }));
          assert.ok(listed.names.includes(saveName));
          assert.equal(JSON.stringify(listed).includes(marker), false);

          // Nothing the model received, no audit, log, report or stored file holds the value.
          assert.equal(bodies.some(body => body.includes(marker)), false, 'model requests and agent context');
          const report = await api.post('/api/doctor/v1/report', { areas: ['gateway', 'versions', 'mcp', 'settings'] });
          assert.equal(report.status, 200);
          assert.equal((await report.text()).includes(marker), false, 'Doctor report');
          for (const log of [join(root, 'chat-proposals.jsonl'), join(runtime.root, 'gateway.jsonl'), join(runtime.root, 'web-turns.jsonl')]) {
            assert.ok(existsSync(log), log);
            assert.equal(readFileSync(log, 'utf8').includes(marker), false, log);
          }
          const browserProfile = join(root, 'chromium');
          for (const file of filesUnder(root, path => path.startsWith(browserProfile))) {
            assert.equal(readFileSync(file).includes(marker), false, file);
          }
        }
      } finally { await page.close(); }
    } finally { await app.close(); }
  } finally { await runtime.stop(); }
});
