import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';
import { startAdapter } from '../../apps/adapter/src/main.ts';
import { antigravityProfile } from '../../apps/adapter/src/runs/external-antigravity.ts';
import { cliArgs } from '../../apps/adapter/src/runs/external-cli.ts';
import { ExternalExecutor } from '../../apps/adapter/src/runs/external-executor.ts';
import type { Provider } from '../../apps/adapter/src/runs/external-ledger.ts';
import { WebStore } from '../../apps/adapter/src/runs/web-store.ts';
import { until } from '../../scripts/phase0/probe-http.ts';
import { dataDirectory } from '../e2e/test-data.ts';
import { webAPI } from '../e2e/web-api.ts';
import { directCliFixture } from '../fixtures/external-helpers/direct-cli.ts';
import { helperAdapterRuntime } from '../fixtures/external-helpers/memory-cli.ts';

test('the helper catalog probes without prompting and conversation selections reach each CLI', { timeout: 180_000 }, async () => {
  const codex = { provider: 'codex_cli', model: 'synthetic-codex', effort: 'high' } as const;
  const resume = randomUUID();
  const followUp = cliArgs(codex.provider, 'run', undefined, { resume }, undefined, undefined, undefined, codex);
  assert.deepEqual(followUp.slice(-5), ['--model', codex.model, 'resume', resume, '-']);
  const root = dataDirectory();
  const cli = directCliFixture(root);
  cli.mode('model-picker');
  const native = antigravityProfile(root, cli.environment);
  writeFileSync(join(native.environment.GEMINI_HOME, 'fixture-ready'), 'Synthetic sign-in');
  const executor = new ExternalExecutor(root, cli.launcher);
  const adapter = await startAdapter(root, helperAdapterRuntime(root), () => {}, true, undefined, undefined, { executor });
  const choices = [codex, { provider: 'claude_code', model: 'opus', effort: 'high' }, { provider: 'cursor_agent', model: 'synthetic-cursor' },
    { provider: 'gemini_cli', model: 'synthetic-gemini' }, { provider: 'antigravity_cli', model: 'synthetic-agy', effort: 'high' }] as const;
  let sessions: string | undefined;
  let firstSession: string | undefined;
  try {
    const api = await webAPI(adapter.pairURL());
    const json = async (response: Response, status = 200) => {
      const text = await response.text();
      assert.equal(response.status, status, text);
      return JSON.parse(text);
    };
    const settings = '/api/settings/external-helpers';
    for (const { provider, model, ...options } of choices) {
      const status = await json(await api.post(settings + '/recheck', { provider }));
      assert.equal(status.login, 'signedIn', JSON.stringify(status));
      const catalog = executor.models(provider);
      const modelData = catalog.find(item => item.id === model);
      assert.ok(modelData, JSON.stringify({ provider, catalog }));
      if ('effort' in options) assert.ok(modelData.efforts?.includes(options.effort));
      const { revision } = (await json(await api.get(settings))).find((item: { provider: Provider }) => item.provider === provider);
      await json(await api.post(settings, { provider, revision, enabled: true }));
    }
    assert.equal(cli.launches(), 0, 'model discovery never launched a prompt');
    const second = executor.models('antigravity_cli').find(item => item.id === 'synthetic-agy-b');
    assert.deepEqual(second?.efforts, ['medium', 'max']);
    assert.equal(second?.defaultEffort, 'medium');
    const { agents } = await json(await api.get('/api/agents'));
    const main = agents.find((item: { id: string }) => item.id === 'main');
    sessions = `/api/agents/main/workspaces/${main.workspaces[0].id}/sessions`;
    await json(await api.post('/api/agents/main', { action: 'edit', revision: main.revision, modelSource: codex.provider, helperModel: codex }));
    const first = await json(await api.post(sessions, { freezeModel: true }), 201);
    firstSession = first.id;
    assert.deepEqual(first.modelSelection, codex);
    assert.equal((await api.post(`${sessions}/${first.id}/model`, { selection: { ...codex, effort: 'max' } })).status, 400);
    for (const selection of choices) {
      const session = await json(await api.post(sessions, { freezeModel: true }), 201);
      const path = `${sessions}/${session.id}`;
      const updated = await json(await api.post(path + '/model', { selection }));
      assert.deepEqual(updated.modelSelection, selection);
      const turn = { id: randomUUID(), text: 'Synthetic owner task using the selected model', attachments: [], workbook: false };
      await json(await api.post(path + '/turns', turn), 202);
      await until(async () => {
        const { runs, messages } = await json(await api.get(path + '/state'));
        const run = runs.find((item: { id: string }) => item.id === turn.id);
        if (!run || ['accepted', 'running'].includes(run.state)) return;
        assert.equal(run.state, 'verified', JSON.stringify(run));
        assert.ok(messages.some((item: { text: string }) => item.text === `Synthetic selected ${selection.model}`), JSON.stringify(messages));
        return true;
      }, 20_000);
    }
    await json(await api.post('/api/model-favorites', { provider: codex.provider, model: codex.model, favorite: true }));
    const original = `${sessions}/${firstSession}`;
    for (const [mode, known] of [['model-picker-empty', false], ['model-picker-timeout', false], ['model-picker-automatic', true]] as const) {
      cli.mode(mode);
      await json(await api.post(settings + '/recheck', { provider: codex.provider }));
      assert.deepEqual(executor.models(codex.provider).map(item => item.id), known ? ['synthetic-replacement'] : []);
      const turn = { id: randomUUID(), text: `Synthetic owner task (${mode})`, attachments: [], workbook: false };
      await json(await api.post(original + '/turns', turn), 202);
      await until(async () => {
        const { runs, messages, session } = await json(await api.get(original + '/state'));
        const run = runs.find((item: { id: string }) => item.id === turn.id);
        if (!run || ['accepted', 'running'].includes(run.state)) return;
        assert.equal(run.state, 'verified', JSON.stringify(run));
        assert.equal(run.externalModelFallback, known ? codex.model : undefined);
        assert.deepEqual(session.modelSelection, codex);
        assert.ok(messages.some((item: { text: string }) => item.text === `Synthetic selected ${known ? 'Automatic' : codex.model}`));
        return true;
      }, 20_000);
    }
  } finally { await adapter.close(); }
  const reloaded = new WebStore(join(root, 'web.sqlite'));
  try {
    assert.ok(sessions && firstSession);
    assert.deepEqual(reloaded.sessions(false, firstSession)[0].modelSelection, codex);
    assert.deepEqual(reloaded.assistantHelperModel('main'), codex);
    assert.equal(reloaded.modelFavorites()[0].model, codex.model);
  } finally { reloaded.close(); }
});
