// 「在這台 OEP 使用」 and imported offline files grant the knowledge base to Main and to the assistant that asked for the
// build (field report on 1.0.35). Synthetic data only.
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { test } from 'node:test';
import { grantKnowledgeUse, reviewBuilder } from '../../apps/adapter/src/http/knowledge-local.ts';
import { WebStore } from '../../apps/adapter/src/runs/web-store.ts';

function directory(t: { after: (callback: () => void) => void }) {
  const root = mkdtempSync(join(tmpdir(), 'oep-knowledge-use-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  return root;
}

test('grants a used knowledge base to Main and the assistant whose conversation asked BI to build it', (t) => {
  const file = join(directory(t), 'web.sqlite');
  const store = new WebStore(file);
  try {
    for (const id of ['agent-builder', 'agent-other', 'agent-archived']) store.createAgent(store.agentCreation(id, { name: id }, () => {}));
    const archived = store.agents().find(({ id }) => id === 'agent-archived')!;
    store.updateAgent('agent-archived', archived.revision, null, 'available', false);
    store.createSession({ id: 'builder-chat', upstreamID: 'builder-upstream', agent: 'inspector', alias: 'synthetic', createdAt: 1 },
      undefined, { agentId: 'agent-builder', workspaceID: 'agent-builder' });
    {
      // A finished BI delegation of that conversation, as the delegation ledger records it.
      using db = new DatabaseSync(file);
      db.exec('PRAGMA foreign_keys=OFF');
      db.prepare(`INSERT INTO agent_work_items (id,agent_id,source,source_key,effect_class,state,enqueued_at,ready_at,payload)
        VALUES ('synthetic-work','bi','delegation','synthetic-delegation','write','succeeded',1,1,'{}')`).run();
      db.prepare(`INSERT INTO delegations (id,work_id,parent_store,parent_session_id,parent_run_id,target_agent_id,child_session_id,
        child_run_id,request_key,request_hash,status,reserved_requests,reserved_tools,reserved_ms,created_at,finished_at,result,destination)
        VALUES ('synthetic-delegation','synthetic-work','web','builder-chat','parent-run','bi','child-session','child-run','build',
        printf('%064d',0),'succeeded',1,1,1000,1,2,?,'{}')`)
        .run(JSON.stringify({ delegationId: 'synthetic-delegation', status: 'succeeded', reviewRef: { reviewId: 'delegation-child-run' } }));
    }
    assert.equal(reviewBuilder(store, 'delegation-child-run'), 'agent-builder');
    assert.equal(reviewBuilder(store, 'delegation-other-run'), undefined);
    assert.equal(reviewBuilder(store, 'owner-review'), undefined);

    const before = new Map(store.agents().map(({ id, revision }) => [id, revision]));
    const granted = grantKnowledgeUse(store, 'synthetic-vault', reviewBuilder(store, 'delegation-child-run'));
    assert.deepEqual(granted.map(({ id }) => id), ['main', 'agent-builder']);
    assert.deepEqual(store.agentBindings('main').knowledgeReads, ['synthetic-vault']);
    assert.deepEqual(store.agentBindings('agent-builder').knowledgeReads, ['synthetic-vault']);
    assert.deepEqual(store.agentBindings('agent-other').knowledgeReads, []);
    // A grant bumps the assistant's settings revision so running conversations pick it up.
    const after = new Map(store.agents().map(({ id, revision }) => [id, revision]));
    assert.equal(after.get('main'), before.get('main')! + 1);
    assert.equal(after.get('agent-other'), before.get('agent-other'));

    // Pressing it again changes nothing; an owner's choice for another assistant stays.
    store.grantKnowledgeRead('agent-other', 'synthetic-vault');
    const again = grantKnowledgeUse(store, 'synthetic-vault');
    assert.deepEqual(again.map(({ id }) => id), ['main', 'agent-builder', 'agent-other']);
    assert.equal(store.agents().find(({ id }) => id === 'main')!.revision, after.get('main'));
    // An archived assistant is never granted and never listed.
    assert.equal(store.grantKnowledgeRead('agent-archived', 'synthetic-vault'), false);
    assert.equal(grantKnowledgeUse(store, 'other-vault', 'agent-archived').map(({ id }) => id).join(), 'main');
  } finally { store.close(); }
});
