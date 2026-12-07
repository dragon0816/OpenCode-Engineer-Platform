import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { mkdirSync, mkdtempSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import type { TestContext } from 'node:test';
import { startAdapter } from '../../apps/adapter/src/main.ts';
import type { Provider } from '../../apps/adapter/src/runs/external-ledger.ts';
import { WebStore } from '../../apps/adapter/src/runs/web-store.ts';
import type { Runtime } from '../../apps/launcher/src/runtime.ts';
import { dataDirectory } from '../e2e/test-data.ts';
import { webAPI } from '../e2e/web-api.ts';

export async function panelJSON(response: Response, expected = 200) {
  const result = await response.json();
  assert.equal(response.status, expected, JSON.stringify(result));
  return result;
}

export async function panelFixture(t: TestContext) {
  const data = dataDirectory();
  const temp = resolve('.phase0/tmp');
  mkdirSync(temp, { recursive: true });
  const scratch = mkdtempSync(join(temp, 'oep-panel-'));
  const alias = 'synthetic-project-panel';
  const runtime = {
    root: data, version: '2.3.2', alias, aliases: [alias], builtInAliases: [alias], credentialsConfigured: true,
    gatewayCursor: () => 0, gatewaySince: () => [], aliasHealth: () => [{ alias, healthy: true }], checkAliases: async () => true,
    redact: (value: string) => value.replaceAll('synthetic-redaction-marker', '[redacted]'),
    endpoint: { request: async () => new Response(null, { status: 503 }) },
    client: { session: { create: async (profile: object) => ({ ...profile, id: randomUUID() }) },
      message: { list: async () => ({ data: [] }) } },
  } as unknown as Runtime;
  const projectSecretStore = { read: () => undefined, list: () => [], write() {}, remove() {} };
  const adapter = await startAdapter(data, runtime, () => {}, false, undefined, undefined, undefined, undefined, undefined,
    { projectSecretStore });
  t.after(() => adapter.close());
  const api = await webAPI(adapter.pairURL());
  const database = join(data, 'web.sqlite');
  const db = new WebStore(database);
  t.after(() => db.close());

  async function project(name: string, path: string, config = {}) {
    const { revision } = await panelJSON(await api.get('/api/agents'));
    const { agent } = await panelJSON(await api.post('/api/agents', { revision, name,
      projectFolder: { path, classification: 'public', confirm: true, ...config } }), 201);
    const workspace = agent.workspaces.find((item: { isDefault: boolean }) => item.isDefault);
    const scope = `/api/agents/${agent.id}`;
    await panelJSON(await api.post(`${scope}/workspaces/${workspace.id}/sessions`, {}), 201);
    const session = db.sessions().find(session => db.sessionOwner(session)?.agentID === agent.id)!;
    return { id: agent.id as string, revision: agent.projectFolder.revision as number, scope, session: session.id };
  }

  type Project = Awaited<ReturnType<typeof project>>;
  function seed(parent: Project, child: Project, task: string, status: 'queued' | 'running' | 'succeeded', provider?: Provider,
    legacy = false) {
    const id = randomUUID();
    db.delegations.atomic(() => {
      db.delegations.admit(id, randomUUID(), { store: 'web', sessionId: parent.session, runId: randomUUID() },
        { specialistId: child.id, requestKey: id, task }, 'a'.repeat(64), [], undefined, legacy ? undefined : child.revision,
        legacy ? undefined : { agentId: child.id, revision: child.revision, parentAgentId: parent.id, parentRevision: parent.revision,
          writable: true, provider });
    });
    if (status === 'queued') {
      const sql = new DatabaseSync(database);
      try { sql.prepare('UPDATE agent_work_items SET ready_at=? WHERE id=?').run(Date.now() + 600_000, db.delegations.get(id)!.workId); }
      finally { sql.close(); }
    } else {
      const lease = db.workItems.claim(work => work.sourceKey === id)!;
      assert.ok(lease);
      db.delegations.claim(lease);
      if (status === 'succeeded') db.delegations.finish(lease, 'succeeded', undefined, { status: 'succeeded', summary: 'Synthetic result' });
    }
    return id;
  }
  return { data, scratch, adapter, api, project, seed };
}
