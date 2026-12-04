// A Workflow built from chat end to end: the built-in agent drafts, checks, trials and submits through the builder tools,
// and the owner in Chromium can test it in the transcript, then approve it through the existing review panel.
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { mkdirSync, mkdtempSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';
import { startAdapter } from '../../apps/adapter/src/main.ts';
import { officeToolNames } from '../../apps/adapter/src/opencode/office-tools.ts';
import { builderToolNames, pythonTool } from '../../apps/adapter/src/opencode/permissions.ts';
import { proposalTools } from '../../apps/adapter/src/opencode/product-tools.ts';
import { terminalTool } from '../../apps/adapter/src/opencode/terminal-tools.ts';
import { targets } from '../../apps/adapter/src/runs/workflow-definition.ts';
import { startRuntime } from '../../apps/launcher/src/runtime.ts';
import { sse, until } from '../../scripts/phase0/probe-http.ts';
import { chromium } from './chromium.ts';
import { completion, toolCall, type WireRequest } from './synthetic-completion.ts';
import { dataDirectory } from './test-data.ts';
import { waitForFixtureBroker, webAPI } from './web-api.ts';

const common = { url: 'http://example.invalid/v1', alias: 'synthetic-builder', isolatedJob: true };
const json = async (response: Response, status = 200) => {
  const body = await response.json();
  assert.equal(response.status, status, JSON.stringify(body));
  return body;
};
const fixed = (value: unknown) => ({ source: 'fixed', value });
const prepareOnly = new Set(proposalTools.map(({ name }) => name).filter(name => /^oep_prepare_[a-z]+(?:_install)?$/.test(name)));

test('a Workflow built from chat goes through draft, check, trial and submit, and only the owner approves it in the UI', { timeout: 300_000 }, async () => {
  const root = mkdtempSync(join(dataDirectory(), 'builder-chat-'));
  const profile = join(root, 'profile');
  mkdirSync(profile);
  const seen: string[] = [];
  const synthetic: typeof fetch = async (target, init) => {
    if (String(target).endsWith('/models')) return Response.json({ data: [{ id: common.alias }] });
    const body = String(init?.body);
    if (body.includes('Reply with exactly OEP-READY.')) return Response.json({ choices: [{ message: { content: 'OEP-READY' }, finish_reason: 'stop' }] });
    const { model, messages, tools } = JSON.parse(body) as WireRequest & { stream: boolean };
    const names = (tools ?? []).map(({ function: fn }) => fn?.name ?? '');
    // Builder turns get the builder group and sandbox Python; the Office group waits until the owner mentions Office files.
    for (const name of [...builderToolNames, pythonTool, terminalTool]) assert.ok(names.includes(name), name);
    for (const name of officeToolNames) assert.ok(!names.includes(name), name);
    // No model tool approves, installs, enables or grants. The only names with such a word are the Doctor prepare tools,
    // which stage a card like the builder does (tests/contract/chat-proposals.test.ts: they cannot self-approve).
    assert.deepEqual(names.filter(name => name.startsWith('oep_') && /approve|install|enable|grant/.test(name) && !prepareOnly.has(name)), []);
    const lastUser = messages.findLastIndex(message => message.role === 'user');
    const results = messages.slice(lastUser + 1).filter(message => message.role === 'tool');
    const skillTurn = JSON.stringify(messages[lastUser]?.content).includes('reusable Skill');
    const text = JSON.stringify(results);
    const build = /\\"build\\":\\"([\da-f-]{36})\\"/.exec(text)?.[1];
    const workflowId = /\\"workflowId\\":\\"(oep\/[^"\\]+)\\"/.exec(text)?.[1];
    const step = results.length;
    const definition = () => JSON.stringify({ kind: 'workflow', metadata: { identity: workflowId, title: 'Chat record' },
      description: 'Record a synthetic inspection value.', parameters: [{ name: 'value', label: 'Inspection value', kind: 'text', required: true }],
      steps: [{ capability: targets.value, inputs: { value: { source: 'run', path: ['value'] } } },
        { capability: targets.write, inputs: { name: fixed('record.txt'), content: { source: 'step', step_index: 0 } } }],
      outputs: { value: { source: 'step', step_index: 0 } } });
    const skill = '---\nname: chat-notes\ndescription: Summarize synthetic inspection notes.\n---\nUse oep_python with oep_logkit to count PASS and FAIL lines.\n';
    const calls: [string, object][] = skillTurn ? [
      ['oep_build_write', { kind: 'skill', name: 'chat-notes', path: 'SKILL.md', content: skill }],
      ['oep_build_check', { build }],
      ['oep_build_trial', { build, case: 'format' }],
      ['oep_build_submit', { build, summary: 'Summarizes inspection notes.' }],
    ] : [
      ['oep_capability_catalog', {}],
      ['oep_build_write', { kind: 'workflow', name: 'chat-record', path: 'workflow.json', content: '{}' }],
      ['oep_build_write', { build, path: 'workflow.json', content: workflowId ? definition() : '{}' }],
      ['oep_build_check', { build }],
      ['oep_build_trial', { build, case: 'normal value', parameters: { value: 'ALDER-17' }, expect: 'ALDER-17' }],
      ['oep_build_submit', { build, summary: 'Records one inspection value in record.txt.', notCovered: ['real instrument data'] }],
    ];
    if (step < calls.length) {
      const [name, args] = calls[step];
      if (!skillTurn) seen.push(name);
      return completion(model, toolCall(0, 'builder-' + step, name, args), 'tool_calls');
    }
    assert.match(text, /review_required/);
    return completion(model, [{ role: 'assistant', content: 'Submitted the Workflow for your review.' }], 'stop');
  };
  const runtime = await startRuntime(root, { ...common, key: randomUUID(), fetch: synthetic }, profile);
  try {
    const app = await startAdapter(root, runtime, () => {});
    try {
      const api = await webAPI(app.pairURL());
      // Consent cards belong to the paired browser that sent the turn, so the owner's Chromium page joins this pairing.
      const ownerPage = async (profile: string) => {
        const page = await chromium(join(root, profile));
        const [name, ...value] = api.cookie.split('=');
        await page.command('Network.setCookie', { name, value: value.join('='), url: api.origin + '/', httpOnly: true });
        await page.command('Page.navigate', { url: api.origin + '/' });
        return page;
      };
      // Card buttons accept only trusted clicks, so press them with real mouse events.
      const press = async (page: Awaited<ReturnType<typeof chromium>>, selector: string) => {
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
      const { id: session } = await json(await api.post('/api/sessions', { agent: 'inspector' }), 201);
      await waitForFixtureBroker(runtime.client, join(runtime.root, 'model-work', session));
      const route = '/api/sessions/' + session;
      const events = new AbortController();
      type Card = { requestId: string; action: string; state: string };
      let state: { runs: { id: string; state: string }[]; messages: { tools?: { name: string; output: string }[] }[]; proposals: Card[] };
      try {
        const stream = await api.get(route + '/events', events.signal);
        const turn = randomUUID();
        await json(await api.post(route + '/turns', { id: turn, text: 'Build a Workflow that records an inspection value.', attachments: [], workbook: false }), 202);
        const deadline = AbortSignal.any([events.signal, AbortSignal.timeout(180_000)]);
        for await (const frame of sse(stream.body!, deadline)) {
          if (JSON.parse(frame).kind !== 'refresh') continue;
          state = await json(await api.get(route + '/state', deadline));
          const run = state.runs.at(-1);
          if (run?.id === turn && ['verified', 'failed', 'indeterminate', 'cancelled'].includes(run.state)) break;
        }
      } finally { events.abort(); }
      assert.equal(state!.runs.at(-1)?.state, 'verified', JSON.stringify(state!.messages.flatMap(message => message.tools ?? []).map(tool => tool.output)));
      assert.deepEqual(seen, ['oep_capability_catalog', 'oep_build_write', 'oep_build_write', 'oep_build_check', 'oep_build_trial', 'oep_build_submit']);
      const tools = state!.messages.flatMap(message => message.tools ?? []);
      assert.match(tools.find(tool => tool.name.endsWith('build_check'))!.output, /pass/);
      assert.match(tools.find(tool => tool.name.endsWith('build_trial'))!.output, /pass/);
      // The submission is a ChatProposals card of this conversation, found by the server, not by model text.
      const requestOf = (output: string) => /"requestId":"([\da-f-]{36})"/.exec(output)?.[1];
      const card = state!.proposals.find(item => item.requestId === requestOf(tools.find(tool => tool.name.endsWith('build_submit'))!.output));
      assert.equal(card?.action, 'builder-workflow');
      assert.equal(card?.state, 'review_required');

      // The agent's submission is an unapproved draft. Its own passing trial counts as the preview, so the owner can
      // install or run it without previewing again (owner decision 2026-12-02, no extra gates).
      const library = await json(await api.get('/api/capabilities/workflows'));
      const draft = library.find((entry: { id: string }) => /^oep\/chat-record-[\da-f]{8}@1\.0\.0$/.test(entry.id));
      assert.equal(draft?.state, 'needs-approval');
      const inspected = await json(await api.post('/api/capabilities/workflows/inspect', { id: draft.id }));
      assert.equal(inspected.approved, false);
      assert.match(inspected.latestPreview, /^[\da-f-]{36}$/);
      assert.equal(inspected.proof.trials[0].result, 'pass');
      assert.deepEqual(inspected.proof.notCovered, ['real instrument data']);
      // A consent card cannot be settled without the continuation that only the owner UI's review issues.
      assert.equal((await json(await api.post(`/api/chat-proposals/${card!.requestId}/decline`, {}), 409)).errorDetail.code,
        'proposal.consent_required');

      const page = await ownerPage('chromium');
      try {
        await page.ready("location.hash === '' && !document.querySelector('#new-session')?.disabled");
        await page.ready(`document.querySelector('[data-session="${session}"]') !== null`);
        await page.evaluate(`document.querySelector('[data-session="${session}"]').click()`);
        const testRun = '[data-build-plan-action=test-run]';
        const inlineForm = '.chat-workflow-offer form';
        const result = '.chat-workflow-result[data-workflow-result=succeeded]';
        await page.ready(`document.querySelector('${testRun}')`, 30_000);
        await press(page, testRun);
        await page.ready(`document.querySelector('${inlineForm} [data-workflow-field=value]')?.value === 'ALDER-17'`);
        await page.evaluate(`document.querySelector('${inlineForm} [data-workflow-field=value]').value = 'BIRCH-2'`);
        await press(page, `${inlineForm} button[type=submit]`);
        await page.ready(`document.querySelector('${result} pre')?.textContent.includes('BIRCH-2')`, 30_000);
        assert.equal(await page.evaluate(`document.querySelector('${result} [data-workflow-action=approve]')?.disabled`), false);
        assert.equal(await page.evaluate("document.querySelector('.workflow-preview')"), null, 'the preview ran in the chat');
        const beforeReload = await page.evaluate<number>('performance.timeOrigin');
        await page.command('Page.reload');
        await page.ready(`performance.timeOrigin !== ${beforeReload} && document.querySelector('${result} pre')?.textContent.includes('BIRCH-2')`, 30_000);
        await page.ready(`document.querySelector('[data-proposal-open="${card!.requestId}"]') !== null`, 30_000);
        await press(page, `[data-proposal-open="${card!.requestId}"]`);
        await page.ready("document.querySelector('.workflow-preview [data-builder-proof]') !== null", 30_000);
        assert.match(await page.evaluate<string>("document.querySelector('[data-builder-proof]').innerText"), /normal value[\s\S]*real instrument data/);
        // No 「預覽試跑」 first: Approve is available at once and Run is the main action.
        await page.ready("document.querySelector('.workflow-preview [data-workflow-field=value]') !== null && " +
          "!document.querySelector('.workflow-preview [data-workflow-action=approve]').disabled && " +
          "document.querySelector('.workflow-preview [data-workflow-action=run]').classList.contains('button-primary')", 30_000)
          .catch(async error => {
            const panel = await page.evaluate<string>("document.querySelector('.workflow-preview')?.innerText ?? 'no panel'");
            throw new Error('The trial did not count as the preview: ' + panel.slice(0, 1500), { cause: error });
          });
        await page.evaluate("window.confirm = () => true; document.querySelector('.workflow-preview [data-workflow-action=approve]').click()");
        // Run is shown on drafts too, so wait for the install (Approve hides) rather than for Run.
        await page.ready("document.querySelector('.workflow-preview [data-workflow-action=approve]').hidden && " +
          "!document.querySelector('.workflow-preview [data-workflow-action=run]').hidden", 30_000);
      } finally { await page.close(); }

      const approved = await json(await api.post('/api/capabilities/workflows/inspect', { id: draft.id }));
      assert.equal(approved.approved, true);
      const cards = await until(async () => {
        const list = (await json(await api.get(route + '/state'))).proposals as Card[];
        return list.find(item => item.requestId === card!.requestId && item.state === 'applied');
      }, 20_000);
      assert.equal(cards.state, 'applied');

      // A second turn submits a new Skill. The card opens the import review; only the owner's click installs it.
      const skillEvents = new AbortController();
      let skillState: typeof state;
      try {
        const stream = await api.get(route + '/events', skillEvents.signal);
        const turn = randomUUID();
        await json(await api.post(route + '/turns', { id: turn, text: 'Make a reusable Skill for inspection notes.', attachments: [], workbook: false }), 202);
        const deadline = AbortSignal.any([skillEvents.signal, AbortSignal.timeout(120_000)]);
        for await (const frame of sse(stream.body!, deadline)) {
          if (JSON.parse(frame).kind !== 'refresh') continue;
          skillState = await json(await api.get(route + '/state', deadline));
          const run = skillState.runs.at(-1);
          if (run?.id === turn && ['verified', 'failed', 'indeterminate', 'cancelled'].includes(run.state)) break;
        }
      } finally { skillEvents.abort(); }
      assert.equal(skillState!.runs.at(-1)?.state, 'verified');
      const skillSubmit = skillState!.messages.flatMap(message => message.tools ?? []).filter(tool => tool.name.endsWith('build_submit')).at(-1);
      const skillCard = skillState!.proposals.find(item => item.requestId === requestOf(skillSubmit!.output));
      assert.equal(skillCard?.action, 'builder-skill');
      assert.equal(skillCard?.state, 'review_required');
      const installedBefore = await json(await api.get('/api/capabilities/skills'));
      assert.equal(installedBefore.skills.some((item: { name: string }) => item.name === 'chat-notes'), false);
      const skillPage = await ownerPage('chromium-skill');
      try {
        await skillPage.ready(`document.querySelector('[data-session="${session}"]') !== null`);
        await skillPage.evaluate(`document.querySelector('[data-session="${session}"]').click()`);
        await skillPage.ready(`document.querySelector('[data-proposal-open="${skillCard!.requestId}"]') !== null`, 30_000);
        await press(skillPage, `[data-proposal-open="${skillCard!.requestId}"]`);
        await skillPage.ready("document.querySelector('[data-builder-review=skill-install] [data-builder-action=apply]') !== null", 30_000);
        assert.match(await skillPage.evaluate<string>("document.querySelector('[data-builder-review=skill-install]').innerText"), /chat-notes[\s\S]*oep_logkit/);
        await skillPage.evaluate("window.confirm = () => true; document.querySelector('[data-builder-action=apply]').click()");
        await skillPage.ready("document.querySelector('[data-builder-review=skill-install] [data-builder-action=apply]').closest('.plugin-actions').hidden", 30_000);
      } finally { await skillPage.close(); }
      const installed = await json(await api.get('/api/capabilities/skills'));
      const added = installed.skills.find((item: { name: string; enabledFor: string[] }) => item.name === 'chat-notes');
      assert.deepEqual(added?.enabledFor, [], 'installing grants the Skill to no assistant');
      const settled = (await json(await api.get(route + '/state'))).proposals as Card[];
      assert.equal(settled.find(item => item.requestId === skillCard!.requestId)?.state, 'applied');
    } finally { await app.close(); }
  } finally { await runtime.stop(); }
});
