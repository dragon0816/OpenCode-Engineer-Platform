// A Workflow built from chat end to end: the built-in agent drafts, checks, trials and submits through the builder tools,
// and the test then acts as the owner in Chromium: it opens the consent card, previews and approves in the existing panel.
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { mkdirSync, mkdtempSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';
import { startAdapter } from '../../apps/adapter/src/main.ts';
import { builderToolNames } from '../../apps/adapter/src/opencode/permissions.ts';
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
    for (const name of builderToolNames) assert.ok(names.includes(name), name);
    assert.deepEqual(names.filter(name => name.startsWith('oep_') && /approve|install|enable|grant/.test(name)), []);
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
      const { id: session } = await json(await api.post('/api/sessions', { agent: 'inspector' }), 201);
      await waitForFixtureBroker(runtime.client, join(runtime.root, 'model-work', session));
      const route = '/api/sessions/' + session;
      const events = new AbortController();
      let state: { runs: { id: string; state: string }[]; messages: { tools?: { name: string; output: string; proposal?: { requestId: string; state: string } }[] }[] };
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
      const card = tools.find(tool => tool.name.endsWith('build_submit'))?.proposal;
      assert.equal(card?.state, 'review_required');

      // The agent's submission is an unapproved draft. Its own trial is not an owner preview.
      const library = await json(await api.get('/api/capabilities/workflows'));
      const draft = library.find((entry: { id: string }) => /^oep\/chat-record-[\da-f]{8}@1\.0\.0$/.test(entry.id));
      assert.equal(draft?.state, 'draft');
      const inspected = await json(await api.post('/api/capabilities/workflows/inspect', { id: draft.id }));
      assert.equal(inspected.approved, false);
      assert.equal(inspected.latestPreview, undefined);
      assert.equal(inspected.proof.trials[0].result, 'pass');
      assert.deepEqual(inspected.proof.notCovered, ['real instrument data']);
      // A consent card cannot be applied without the owner UI's continuation.
      assert.equal((await json(await api.post(`/api/proposals/${card!.requestId}/apply`, {}), 409)).errorDetail.code, 'proposal-consent-required');

      const page = await chromium(join(root, 'chromium'));
      try {
        await page.command('Page.navigate', { url: app.pairURL() });
        await page.ready("location.hash === '' && !document.querySelector('#new-session')?.disabled");
        await page.ready(`document.querySelector('[data-session="${session}"]') !== null`);
        await page.evaluate(`document.querySelector('[data-session="${session}"]').click()`);
        await page.ready(`document.querySelector('[data-proposal-open="${card!.requestId}"]') !== null`, 30_000);
        await page.evaluate(`document.querySelector('[data-proposal-open="${card!.requestId}"]').click()`);
        await page.ready("document.querySelector('.workflow-preview [data-builder-proof]') !== null", 30_000);
        assert.match(await page.evaluate<string>("document.querySelector('[data-builder-proof]').innerText"), /normal value[\s\S]*real instrument data/);
        await page.evaluate("document.querySelector('[data-workflow-action=check]').click()");
        // Wait until the checked panel has settled before filling the run form, like the workbench test.
        await page.ready("document.querySelector('[data-workflow-field=value]') !== null && " +
          "document.querySelector('[data-workflow-action=preview]').classList.contains('button-primary') && " +
          "!document.querySelector('[data-workflow-action=preview]').disabled", 30_000);
        await page.evaluate(`{
          const field = document.querySelector('[data-workflow-field=value]');
          field.value = 'OWNER-PREVIEW-9';
          field.dispatchEvent(new Event('input', { bubbles: true }));
        }`);
        await page.ready("document.querySelector('[data-workflow-field=value]').value === 'OWNER-PREVIEW-9'");
        await page.evaluate("document.querySelector('[data-workflow-action=preview]').click()");
        await page.ready("document.querySelector('[data-workflow-result=succeeded]') && !document.querySelector('[data-workflow-action=approve]').disabled", 60_000)
          .catch(async error => {
            const panel = await page.evaluate<string>("document.querySelector('.workflow-preview')?.innerText ?? 'no panel'");
            throw new Error('Owner preview did not finish: ' + panel.slice(0, 1500), { cause: error });
          });
        await page.evaluate("window.confirm = () => true; document.querySelector('[data-workflow-action=approve]').click()");
        await page.ready("!document.querySelector('[data-workflow-action=run]').hidden", 30_000);
      } finally { await page.close(); }

      const approved = await json(await api.post('/api/capabilities/workflows/inspect', { id: draft.id }));
      assert.equal(approved.approved, true);
      const cards = await until(async () => {
        const list = await json(await api.get('/api/proposals/session/' + session));
        return list.find((item: { requestId: string; state: string }) => item.requestId === card!.requestId && item.state === 'applied');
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
      const skillCard = skillState!.messages.flatMap(message => message.tools ?? []).filter(tool => tool.name.endsWith('build_submit')).at(-1)?.proposal;
      assert.equal(skillCard?.state, 'review_required');
      const installedBefore = await json(await api.get('/api/capabilities/skills'));
      assert.equal(installedBefore.skills.some((item: { name: string }) => item.name === 'chat-notes'), false);
      const skillPage = await chromium(join(root, 'chromium-skill'));
      try {
        await skillPage.command('Page.navigate', { url: app.pairURL() });
        await skillPage.ready(`document.querySelector('[data-session="${session}"]') !== null`);
        await skillPage.evaluate(`document.querySelector('[data-session="${session}"]').click()`);
        await skillPage.ready(`document.querySelector('[data-proposal-open="${skillCard!.requestId}"]') !== null`, 30_000);
        await skillPage.evaluate(`document.querySelector('[data-proposal-open="${skillCard!.requestId}"]').click()`);
        await skillPage.ready("document.querySelector('[data-builder-review=skill-install] [data-builder-action=apply]') !== null", 30_000);
        assert.match(await skillPage.evaluate<string>("document.querySelector('[data-builder-review=skill-install]').innerText"), /chat-notes[\s\S]*oep_logkit/);
        await skillPage.evaluate("window.confirm = () => true; document.querySelector('[data-builder-action=apply]').click()");
        await skillPage.ready("document.querySelector('[data-builder-review=skill-install] [data-builder-action=apply]').closest('.plugin-actions').hidden", 30_000);
      } finally { await skillPage.close(); }
      const installed = await json(await api.get('/api/capabilities/skills'));
      const added = installed.skills.find((item: { name: string; enabledFor: string[] }) => item.name === 'chat-notes');
      assert.deepEqual(added?.enabledFor, [], 'installing grants the Skill to no assistant');
    } finally { await app.close(); }
  } finally { await runtime.stop(); }
});
