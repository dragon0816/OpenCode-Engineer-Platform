import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { setTimeout as delay } from 'node:timers/promises';
import { test } from 'node:test';
import { startAdapter } from '../../apps/adapter/src/main.ts';
import { delegateTool } from '../../apps/adapter/src/opencode/permissions.ts';
import { continuationText } from '../../apps/adapter/src/http/chat.ts';
import { ExternalExecutor } from '../../apps/adapter/src/runs/external-executor.ts';
import { helpers, type Provider } from '../../apps/adapter/src/runs/external-ledger.ts';
import { startRuntime } from '../../apps/launcher/src/runtime.ts';
import { until } from '../../scripts/phase0/probe-http.ts';
import { directCliFixture } from '../fixtures/external-helpers/direct-cli.ts';
import { guardedFixtureDirectory } from '../project-test-directory.ts';
import { completion, toolCall, type WireRequest } from './synthetic-completion.ts';
import { dataDirectory } from './test-data.ts';
import { webAPI } from './web-api.ts';

// Owner report on 1.0.55 (2026-12-09): a project orchestrator that delegated to helper sub-agents sat idle until the
// owner typed 「請繼續」, and a helper's permission request was only visible in the helper's own hidden conversation.
const alias = 'synthetic-orchestrator';
const claude = helpers.claude_code.id;
const codex = helpers.codex_cli.id;
const marker = continuationText.slice(0, 40);

test('a project orchestrator resumes by itself when its helper sub-agents finish, and helper path requests are answered on its card', {
  skip: process.platform !== 'win32', timeout: 450_000,
}, async () => {
  const root = mkdtempSync(join(dataDirectory(), 'cont-'));
  const project = guardedFixtureDirectory('oep-cont-');
  execFileSync('git', ['init', '--quiet', project], { stdio: 'pipe' });
  const profile = join(root, 'profile');
  mkdirSync(profile);
  // A synthetic file outside the project and outside OEP's data folder (a path there is never offered).
  const outside = guardedFixtureDirectory('oep-cont-spec-');
  const spec = join(outside, 'synthetic-spec.txt');
  writeFileSync(spec, 'Synthetic specification\n');
  const fixture = directCliFixture(root);
  fixture.mode('orchestration');
  const executor = new ExternalExecutor(root, fixture.launcher);
  for (const provider of ['claude_code', 'codex_cli'] as Provider[]) await executor.refresh(provider, AbortSignal.timeout(30_000));
  let adapter: Awaited<ReturnType<typeof startAdapter>> | undefined;
  let db: DatabaseSync | undefined;
  let modelFailure: unknown;
  let parentHeld = false;
  let continuationHeld = false;
  // What each continuation turn was given, and whether every delegation of its turn had settled when it started.
  const continuations: { text: string; open: number }[] = [];
  const untilAborted = async (signal: AbortSignal | null | undefined) => {
    assert.ok(signal);
    if (!signal.aborted) await new Promise<void>(resolve => signal.addEventListener('abort', () => resolve(), { once: true }));
  };
  const simulateGateway: typeof fetch = async (_url, init) => {
    if (!init?.body) return Response.json({ data: [{ id: alias }] });
    const request = JSON.parse(String(init.body)) as WireRequest & { stream?: boolean };
    if (!request.stream) return Response.json({ choices: [{ finish_reason: 'stop', message: { content: 'Synthetic health reply' } }] });
    const index = request.messages.findLastIndex(({ role }) => role === 'user');
    const input = JSON.stringify(request.messages[index]?.content);
    const outputs = request.messages.slice(index + 1).filter(({ role }) => role === 'tool')
      .map(({ content }) => typeof content === 'string' ? content : JSON.stringify(content));
    const step = outputs.length;
    const reply = (content: string) => completion(request.model, [{ role: 'assistant', content }], 'stop');
    const delegate = (specialistId: string, task: string, requestKey: string) => {
      assert.ok(request.tools?.some(tool => tool.function?.name === delegateTool));
      return completion(request.model, toolCall(0, `call_continuation_${step}`, delegateTool, { specialistId, task, requestKey }), 'tool_calls');
    };
    if (input.includes(marker)) {
      // Only the results this turn has not had yet; earlier ones are listed again after the standing-context marker.
      const arrived = input.split('[OEP standing context]')[0];
      if (step === 0) {
        const open = Number(db!.prepare("SELECT COUNT(*) AS n FROM delegations WHERE status IN ('queued','running')").get()!.n);
        continuations.push({ text: arrived, open });
      }
      if (arrived.includes('Finished gamma')) {
        continuationHeld = true;
        await untilAborted(init.signal);
        return reply('Stopped.');
      }
      if (arrived.includes('Finished alpha') && arrived.includes('Finished beta')) {
        // A continuation may start the next step; when that settles, the orchestrator is resumed once more.
        if (step === 0) return delegate(claude, 'Synthetic parallel helper epsilon', 'next-step');
        assert.match(outputs[0], /OEP starts your next turn with the results/);
        return reply('Both helpers finished; the next step is running.');
      }
      if (arrived.includes('Finished epsilon')) return reply('All steps are done.');
      if (arrived.includes('wrote spec-notes.txt')) return reply('The helper read the specification and wrote its notes.');
      return reply('Nothing else to do.');
    }
    if (input.includes('Run two helpers in parallel')) {
      if (step === 0) return delegate(claude, 'Synthetic parallel helper alpha', 'alpha');
      if (step === 1) return delegate(codex, 'Synthetic parallel helper beta', 'beta');
      assert.match(outputs[0], /OEP starts your next turn with the results/);
      return reply('Both helpers are running.');
    }
    if (input.includes('Ask the path helper')) {
      if (step === 0) return delegate(claude, `Synthetic path helper ${spec}`, 'path');
      return reply('The path helper is running.');
    }
    if (input.includes('Run a helper whose follow-up we stop')) {
      if (step === 0) return delegate(claude, 'Synthetic parallel helper gamma', 'gamma');
      return reply('The helper is running.');
    }
    if (input.includes('Delegate and hold the turn')) {
      if (step === 0) return delegate(claude, 'Synthetic parallel helper delta', 'delta');
      parentHeld = true;
      await untilAborted(init.signal);
      return reply('Stopped.');
    }
    throw new Error('Unexpected synthetic request: ' + input.slice(0, 300));
  };
  const runtime = await startRuntime(root, { url: 'http://example.invalid', key: randomUUID(), alias, aliases: [alias],
    isolatedJob: true, fetch: (...args) => simulateGateway(...args).catch(error => {
      modelFailure ??= error;
      throw error;
    }),
  }, profile);
  try {
    adapter = await startAdapter(root, runtime, () => {}, false, undefined, undefined, { executor });
    db = new DatabaseSync(join(root, 'web.sqlite'));
    const api = await webAPI(adapter.pairURL());
    const json = async (response: Response, status = 200) => {
      const value = await response.json();
      assert.equal(response.status, status, JSON.stringify(value));
      return value;
    };
    for (const provider of ['claude_code', 'codex_cli']) {
      const settings = await json(await api.get('/api/settings/external-helpers'));
      const { revision } = settings.find((value: { provider: string }) => value.provider === provider);
      await json(await api.post('/api/settings/external-helpers', { provider, revision, enabled: true }));
    }
    // The colleague's setup: one folder-bound assistant that holds the folder and orchestrates it (default on).
    const { revision } = await json(await api.get('/api/agents'));
    const { agent: orchestrator } = await json(await api.post('/api/agents', { name: 'Synthetic project assistant', revision,
      defaultModel: alias, projectFolder: { path: project, mode: 'direct', classification: 'unclassified', confirm: true } }), 201);
    assert.equal(orchestrator.orchestrationEnabled, true);
    assert.equal(orchestrator.projectFolder.access, 'write');
    const workspace = orchestrator.workspaces.find((value: { isDefault: boolean }) => value.isDefault).id;
    const sessions = `/api/agents/${orchestrator.id}/workspaces/${workspace}/sessions`;
    const session = await json(await api.post(sessions, { agent: 'inspector' }), 201);
    const route = `${sessions}/${session.id}`;
    const settled = async (id: string) => until(async () => {
      if (modelFailure) throw modelFailure;
      const row = db!.prepare('SELECT state,record FROM runs WHERE id=?').get(id);
      return row && !['accepted', 'running'].includes(String(row.state)) ? row : undefined;
    }, 210_000);
    const turn = async (text: string) => {
      const id = randomUUID();
      await json(await api.post(`${route}/turns`, { id, text, attachments: [], workbook: false }), 202);
      const run = await settled(id);
      assert.equal(run.state, 'verified', String(run.record));
      return id;
    };
    // The continuation turns OEP started in this conversation, oldest first.
    const continued = () => (db!.prepare(`SELECT r.id,r.state FROM runs r JOIN web_turns t ON t.run_id=r.id
      WHERE t.session_id=? AND json_extract(r.record,'$.continuation')=1 ORDER BY json_extract(r.record,'$.createdAt')`).all(session.id) as
      { id: string; state: string }[]);
    const continuedCount = (count: number) => until(async () => {
      if (modelFailure) throw modelFailure;
      const rows = continued();
      return rows.length >= count && rows.slice(0, count).every(row => !['accepted', 'running'].includes(row.state)) ? rows : undefined;
    }, 210_000);
    const quiet = async (count: number) => {
      // No further continuation follows a continuation that started no new work.
      await delay(4_000);
      if (modelFailure) throw modelFailure;
      if (continued().length !== count) {
        console.log('continuations given', JSON.stringify(continuations.map(item => ({ open: item.open, text: item.text.slice(0, 200), tail: item.text.slice(-1500) })), null, 1));
        console.log('turns', JSON.stringify(db!.prepare("SELECT r.id,r.state,json_extract(r.record,'$.createdAt') c,json_extract(r.record,'$.continuation') k FROM runs r JOIN web_turns t ON t.run_id=r.id ORDER BY c").all()));
        console.log('delegations', JSON.stringify(db!.prepare("SELECT d.id,d.parent_run_id p,d.status,d.finished_at f,d.target_agent_id t,(SELECT group_concat(reason_code) FROM delegation_events e WHERE e.delegation_id=d.id) ev FROM delegations d ORDER BY rowid").all(), null, 1));
      }
      assert.equal(continued().length, count);
    };

    // 1. Two helpers in parallel. The orchestrator's turn ends while both run; when both have finished, OEP resumes it
    //    without any owner message, once, with both results. Its next step resumes it once more, and then it stops.
    const parallel = await turn('Run two helpers in parallel');
    const first = await continuedCount(2);
    assert.equal(first[0].state, 'verified');
    assert.equal(first[1].state, 'verified');
    assert.equal(continuations[0].open, 0, 'the continuation started after every delegation of the turn had settled');
    assert.match(continuations[0].text, /Finished alpha on claude_code/);
    assert.match(continuations[0].text, /Finished beta on codex_cli/);
    assert.match(continuations[1].text, /Finished epsilon/);
    assert.equal(existsSync(join(project, 'alpha.txt')) && existsSync(join(project, 'beta.txt')), true);
    await quiet(2);
    const state = await json(await api.get(`${route}/state`));
    const ofParallel = state.delegations.filter((card: { parentRunId: string }) => card.parentRunId === parallel);
    assert.deepEqual(ofParallel.map((card: { status: string }) => card.status), ['succeeded', 'succeeded']);
    const labelled = state.runs.filter((run: { continuation?: boolean }) => run.continuation).map((run: { id: string }) => run.id);
    assert.deepEqual(labelled, first.map(row => row.id));
    assert.ok(state.messages.some((value: { text?: string }) => value.text?.includes('All steps are done.')));
    const events = db.prepare(`SELECT COUNT(*) AS n FROM delegation_events e JOIN delegations d ON d.id=e.delegation_id
      WHERE d.parent_run_id=? AND e.reason_code='continuation-started'`).get(parallel)!;
    assert.equal(Number(events.n), 2);

    // 2. A helper asks to read a path outside the project. The request waits on the delegation card in the orchestrator's
    //    chat (and in the attention list); the orchestrator is not resumed until the owner answers there.
    await turn('Ask the path helper');
    const asking = await until(async () => {
      if (modelFailure) throw modelFailure;
      const current = await json(await api.get(`${route}/state`));
      return current.delegations.find((card: { status: string; pathRequest?: unknown }) => card.status === 'needs_input' && card.pathRequest);
    }, 120_000);
    assert.equal(asking.pathRequest.path, spec);
    assert.equal(asking.pathRequest.decision, undefined);
    const attention = await json(await api.get('/api/attention'));
    assert.ok(attention.items.some((item: { kind: string; target: { session?: string } }) =>
      item.kind === 'helper-path-request' && item.target.session === session.id), JSON.stringify(attention.items));
    await quiet(2);
    const answered = await json(await api.post(`${route}/delegation-path-requests/${asking.delegationId}`, { decision: 'allow' }));
    assert.equal(answered.pathRequest.decision, 'allowed');
    // Answering again with the same answer is harmless; the other answer is refused.
    await json(await api.post(`${route}/delegation-path-requests/${asking.delegationId}`, { decision: 'allow' }));
    await json(await api.post(`${route}/delegation-path-requests/${asking.delegationId}`, { decision: 'deny' }), 409);
    const afterPath = await continuedCount(3);
    assert.equal(afterPath[2].state, 'verified');
    assert.match(continuations[2].text, /wrote spec-notes\.txt/);
    assert.equal(readFileSync(join(project, 'spec-notes.txt'), 'utf8').trim(), 'Synthetic notes from the allowed specification');
    const helperRuns = db.prepare("SELECT child_session_id AS child FROM delegations WHERE target_agent_id=? AND parent_run_id=(SELECT parent_run_id FROM delegations WHERE id=?)")
      .all(claude, asking.delegationId) as { child: string }[];
    assert.equal(helperRuns.length, 2);
    assert.equal(helperRuns[0].child, helperRuns[1].child, 'the follow-up continues in the helper conversation that asked');
    const cleared = await json(await api.get('/api/attention'));
    assert.ok(!cleared.items.some((item: { kind: string }) => item.kind === 'helper-path-request'));
    await quiet(3);

    // 3. Stop during a pending continuation: the owner stops the continuation turn; nothing starts it again.
    await turn('Run a helper whose follow-up we stop');
    await until(async () => {
      if (modelFailure) throw modelFailure;
      return continuationHeld ? true : undefined;
    }, 120_000);
    const pending = continued().at(-1)!;
    assert.equal(continued().length, 4);
    const stopped = await json(await api.post(`${route}/cancel-turn`, { id: pending.id }));
    assert.equal(stopped.state, 'cancelled');
    await quiet(4);

    // 4. The owner's Stop of a turn whose helper is still running cancels the helper and starts no continuation.
    const held = randomUUID();
    await json(await api.post(`${route}/turns`, { id: held, text: 'Delegate and hold the turn', attachments: [], workbook: false }), 202);
    await until(async () => parentHeld && db!.prepare('SELECT 1 FROM delegations WHERE parent_run_id=?').get(held) ? true : undefined, 120_000);
    const stoppedTurn = await json(await api.post(`${route}/cancel-turn`, { id: held }));
    assert.equal(stoppedTurn.state, 'cancelled');
    await until(async () => db!.prepare("SELECT 1 FROM delegations WHERE parent_run_id=? AND status='cancelled'").get(held) ? true : undefined, 60_000);
    await quiet(4);
  } finally {
    db?.close();
    try { await adapter?.close(); } finally { assert.equal((await runtime.stop()).orphans, 0); }
  }
});
