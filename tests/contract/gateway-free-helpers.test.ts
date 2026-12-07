import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { test } from 'node:test';
import { startAdapter } from '../../apps/adapter/src/main.ts';
import { ExternalExecutor } from '../../apps/adapter/src/runs/external-executor.ts';
import { buildHelp } from '../../scripts/help/build-help.mjs';
import { until } from '../../scripts/phase0/probe-http.ts';
import { dataDirectory } from '../e2e/test-data.ts';
import { webAPI } from '../e2e/web-api.ts';
import { directCliFixture } from '../fixtures/external-helpers/direct-cli.ts';
import { helperAdapterRuntime } from '../fixtures/external-helpers/memory-cli.ts';

for (const configured of [false, true]) {
  test(`owner chat and help work with the Gateway ${configured ? 'unreachable' : 'unconfigured'}`, { timeout: 60_000 }, async () => {
    const root = dataDirectory();
    const cli = directCliFixture(root);
    cli.mode('oep-help');
    const executor = new ExternalExecutor(root, cli.launcher);
    const selectedAlias = 'synthetic-selected';
    const runtime = Object.assign(helperAdapterRuntime(root), {
      aliases: ['synthetic', selectedAlias],
      credentialsConfigured: configured, gatewayReachable: false,
      gatewayCursor: () => assert.fail('Helper chat must not start a Gateway turn'),
    });
    const adapter = await startAdapter(root, runtime, () => {}, true, undefined, undefined, { executor }, undefined, undefined,
      { help: buildHelp('1.0.51'), version: '1.0.51', builtinGateway: null,
        gatewayCredentials: { readCredentials: () => ({}), writeCredential: () => assert.fail('Unexpected credential write') },
        gatewayCurrent: { url: configured ? 'https://stopped.example.test/v1' : undefined, key: undefined } });
    try {
      const api = await webAPI(adapter.pairURL());
      const json = async (response: Response, status = 200) => {
        const text = await response.text();
        assert.equal(response.status, status, text);
        return JSON.parse(text);
      };
      const settingsPath = '/api/settings/external-helpers';
      const provider = 'codex_cli';
      assert.equal((await json(await api.get('/api/settings/model'))).gatewayAvailable, false);
      assert.equal(Boolean((await json(await api.get('/api/settings/model/gateway'))).url), configured);
      await json(await api.get('/api/settings/projects'));
      const gateway = await json(await api.post('/api/doctor/v1/status', { area: 'gateway' }));
      assert.ok(gateway.reasonCodes.includes(configured ? 'check-failed' : 'unconfigured'));
      await json(await api.post('/api/doctor/v1/status', { area: 'settings' }));
      const status = await json(await api.post(`${settingsPath}/recheck`, { provider }));
      assert.equal(status.login, 'signedIn', JSON.stringify(status));
      const { revision } = (await json(await api.get(settingsPath))).find((item: { provider: string }) => item.provider === provider);
      await json(await api.post(settingsPath, { provider, revision, enabled: true }));
      await until(async () => (await json(await api.get('/api/agents'))).externalModels
        .some((item: { provider: string; available: boolean }) => item.provider === provider && item.available), 20_000);
      const { agents, revision: catalogRevision } = await json(await api.get('/api/agents'));
      const main = agents.find((agent: { id: string }) => agent.id === 'main');
      const { agent: specialist } = await json(await api.post('/api/agents', {
        revision: catalogRevision, name: 'Synthetic project assistant', modelSource: provider,
      }), 201);
      await json(await api.post('/api/agents/main', { action: 'edit', revision: main.revision, modelSource: provider }));
      for (const assistant of [main, specialist]) {
        const { id: workspace } = assistant.workspaces.find((item: { isDefault: boolean }) => item.isDefault);
        const sessions = `/api/agents/${assistant.id}/workspaces/${workspace}/sessions`;
        assert.equal((await api.post(sessions, { alias: 'unknown-model' })).status, 400);
        const { id, alias } = await json(await api.post(sessions, { alias: selectedAlias }), 201);
        assert.equal(alias, selectedAlias);
        const path = `${sessions}/${id}`;
        const turn = { id: randomUUID(), text: 'Synthetic owner task: diagnose OEP Gateway settings', attachments: [], workbook: false };
        await json(await api.post(`${path}/turns`, turn), 202);
        await until(async () => {
          const { runs, messages } = await json(await api.get(`${path}/state`));
          const run = runs.find((item: { id: string }) => item.id === turn.id);
          if (!run || ['accepted', 'running'].includes(run.state)) return;
          assert.equal(run.state, 'verified', JSON.stringify(run));
          assert.equal(messages.find((item: { runId?: string; role: string }) => item.runId === turn.id && item.role === 'assistant')?.text,
            `Synthetic help read Gateway status: ${configured ? 'check-failed' : 'unconfigured'}`);
          return true;
        }, 20_000);
      }
      assert.equal(cli.launches(), 2);
    } finally { await adapter.close(); }
  });
}
