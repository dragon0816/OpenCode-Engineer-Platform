import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { existsSync, mkdirSync, mkdtempSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { test } from 'node:test';
import { startAdapter } from '../../apps/adapter/src/main.ts';
import { delegateTool, delegationResultTool, listSpecialistsTool, readFileTool } from '../../apps/adapter/src/opencode/permissions.ts';
import { terminalTool } from '../../apps/adapter/src/opencode/terminal-tools.ts';
import { ExternalExecutor } from '../../apps/adapter/src/runs/external-executor.ts';
import { helpers } from '../../apps/adapter/src/runs/external-ledger.ts';
import { startRuntime } from '../../apps/launcher/src/runtime.ts';
import { until } from '../../scripts/phase0/probe-http.ts';
import { directCliFixture } from '../fixtures/external-helpers/direct-cli.ts';
import { guardedFixtureDirectory } from '../project-test-directory.ts';
import { completion, toolCall, type WireRequest } from './synthetic-completion.ts';
import { dataDirectory } from './test-data.ts';
import { webAPI } from './web-api.ts';

const alias = 'synthetic-orchestrator';
const specialist = 'synthetic-programmer';
const provider = 'claude_code';
const helperId = helpers[provider].id;
const ownerPrompt = 'Build a small program with two unittest tests, delegate and report the result.';
const implement = 'Implement the synthetic temperature converter.';
const testTask = 'Write unittest coverage for the temperature converter in convert.py.';
const quotaTask = 'Synthetic helper quota case';
const draftTask = 'Draft a synthetic project note.';
const gatewayHold = 'Synthetic gateway hold';
const code = 'def fahrenheit(celsius):\n    return celsius * 9 / 5 + 32\n';

test('a gateway project orchestrator builds and tests a Python program with a gateway specialist and Claude Code', {
  skip: process.platform !== 'win32', timeout: 450_000,
}, async () => {
  const root = mkdtempSync(join(dataDirectory(), 'orch-'));
  const project = guardedFixtureDirectory('oep-orch-');
  execFileSync('git', ['init', '--quiet', project], { stdio: 'pipe' });
  const profile = join(root, 'profile');
  mkdirSync(profile);
  const fixture = directCliFixture(root);
  fixture.mode('orchestration');
  const executor = new ExternalExecutor(root, fixture.launcher);
  await executor.refresh(provider, AbortSignal.timeout(30_000));
  let writer = '';
  let adapter: Awaited<ReturnType<typeof startAdapter>> | undefined;
  let db: DatabaseSync | undefined;
  let modelFailure: unknown;
  let parentHeld = false;
  const untilAborted = async (signal: AbortSignal | null | undefined) => {
    assert.ok(signal);
    if (!signal.aborted) await new Promise<void>(resolve => signal.addEventListener('abort', () => resolve(), { once: true }));
  };
  const readDelegation = async (wire: string) => {
    const id = /"delegationId"\s*:\s*"([a-f\d-]{36})"/.exec(wire)?.[1];
    assert.ok(id, wire);
    await until(async () => db!.prepare('SELECT finished_at FROM delegations WHERE id=?').get(id)?.finished_at || undefined, 90_000);
    return id;
  };
  const simulateGateway: typeof fetch = async (_url, init) => {
      if (!init?.body) return Response.json({ data: [{ id: alias }, { id: specialist }] });
      const request = JSON.parse(String(init.body)) as WireRequest & { stream?: boolean };
      if (!request.stream) return Response.json({ choices: [{ finish_reason: 'stop', message: { content: 'Synthetic health reply' } }] });
      const index = request.messages.findLastIndex(({ role }) => role === 'user');
      const input = JSON.stringify(request.messages[index]?.content);
      const outputs = request.messages.slice(index + 1).filter(({ role }) => role === 'tool')
        .map(({ content }) => typeof content === 'string' ? content : JSON.stringify(content));
      const step = outputs.length;
      const reply = (content: string) => completion(request.model, [{ role: 'assistant', content }], 'stop');
      const call = (name: string, args: object = {}) => {
        assert.ok(request.tools?.some(tool => tool.function?.name === name), name);
        return completion(request.model, toolCall(0, `call_orchestration_${step}`, name, args), 'tool_calls');
      };
      const delegate = (specialistId: string, task: string, requestKey: string) => call(delegateTool, { specialistId, task, requestKey });
      if (input.includes(implement)) {
        assert.equal(request.model, specialist);
        const args = ['-c', `from pathlib import Path\nPath('convert.py').write_text(${JSON.stringify(code)}, encoding='utf-8')`];
        // Delegated work runs its commands only in the sandbox copy, also when the folder applies edits directly.
        if (step === 0) return call(terminalTool, { program: 'python', cwd: 'folder', args });
        assert.match(outputs[0], /terminal-command-unavailable/);
        if (step === 1) return call(terminalTool, { program: 'python', args });
        assert.match(outputs[1], /"exitCode"\s*:\s*0/);
        return reply('Implemented the temperature converter.');
      }
      if (input.includes(gatewayHold)) {
        assert.equal(request.model, specialist);
        await untilAborted(init.signal);
        return reply('Stopped.');
      }
      if (input.includes(draftTask)) {
        assert.equal(request.model, specialist);
        const args = ['-c', 'from pathlib import Path\nPath("draft.txt").write_text("Review this draft.")'];
        if (step === 0) return call(terminalTool, { program: 'python', cwd: 'folder', args });
        assert.match(outputs[0], /terminal-command-unavailable/);
        if (step === 1) return call(terminalTool, { program: 'python', args });
        assert.match(outputs[1], /"exitCode"\s*:\s*0/);
        return reply('Staged the draft for review.');
      }
      assert.equal(request.model, alias);
      if (input.includes('Delegate and hold the turn')) {
        // The owner's Stop of this turn must end everything it delegated (Tech Lead decision 2026-12-04).
        if (step === 0) return delegate(helperId, 'Synthetic hold helper running', 'hold-running');
        if (step === 1) return delegate(writer, gatewayHold, 'hold-gateway');
        if (step === 2) return delegate(helperId, 'Synthetic hold helper queued', 'hold-queued');
        parentHeld = true;
        await untilAborted(init.signal);
        return reply('Stopped.');
      }
      if (input.includes('Start a helper we can stop')) {
        if (step === 0) return delegate(helperId, 'Synthetic hold helper', 'stop');
        return reply('The synthetic helper is queued.');
      }
      if (input.includes('Delegate a draft for review')) {
        if (step === 0) return delegate(writer, draftTask, 'draft');
        if (step === 1) return call(delegationResultTool, { delegationId: await readDelegation(outputs[0]) });
        assert.match(outputs[1], /projectReviews/);
        assert.doesNotMatch(outputs[1], /projectFiles/);
        return reply('The draft is ready for review.');
      }
      if (input.includes('Check the reported helper failure')) {
        if (step === 0) return delegate(helperId, quotaTask, 'quota');
        if (step === 1) return call(delegationResultTool, { delegationId: await readDelegation(outputs[0]) });
        assert.match(outputs[1], /external-cli-quota/);
        assert.match(outputs[1], /usage limit reached/);
        return reply('The synthetic helper exhausted its quota.');
      }
      assert.ok(input.includes(ownerPrompt), input);
      switch (step) {
        case 0: return call(listSpecialistsTool);
        case 1:
          assert.ok(outputs[0].includes(writer) && outputs[0].includes(helperId), outputs[0]);
          return delegate(writer, implement, 'implementation');
        case 2: return call(delegationResultTool, { delegationId: await readDelegation(outputs[1]) });
        case 3:
          assert.match(outputs[2], /"projectFiles"\s*:\s*\[\s*"convert.py"/);
          return delegate(helperId, testTask, 'tests');
        case 4: return call(delegationResultTool, { delegationId: await readDelegation(outputs[3]) });
        case 5:
          assert.match(outputs[4], /"projectFiles"\s*:\s*\[\s*"test_convert.py"/);
          assert.match(outputs[4], /END OF HELPER REPLY/);
          return call(readFileTool, { projectPath: 'test_convert.py' });
        case 6:
          assert.match(outputs[5], /class TemperatureTest/);
          // Helper-written tests run in the sandbox copy, never on the host (Tech Lead decision 2026-12-04).
          return call(terminalTool, { program: 'python', cwd: 'project', args: ['-m', 'unittest', '-v'],
            files: ['convert.py', 'test_convert.py'] });
        default:
          assert.match(outputs[6], /"exitCode"\s*:\s*0/);
          assert.match(outputs[6], /Ran 2 tests/);
          assert.match(outputs[6], /OK/);
          return reply('The temperature converter is complete. Both unittest tests passed.');
      }
  };
  const runtime = await startRuntime(root, { url: 'http://example.invalid', key: randomUUID(), alias, aliases: [alias, specialist],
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
    const settings = await json(await api.get('/api/settings/external-helpers'));
    const { revision } = settings.find((value: { provider: string }) => value.provider === provider);
    await json(await api.post('/api/settings/external-helpers', { provider, revision, enabled: true }));
    const create = async (name: string, defaultModel: string, orchestrationEnabled = false) => {
      const { revision } = await json(await api.get('/api/agents'));
      const { agent } = await json(await api.post('/api/agents', { name, revision, defaultModel, orchestrationEnabled,
        projectFolder: { path: project, mode: 'direct', classification: 'unclassified', confirm: true } }), 201);
      return agent;
    };
    const programmer = await create('Synthetic gateway programmer', specialist);
    writer = programmer.id;
    assert.equal(programmer.projectFolder.access, 'write');
    // The owner designates the orchestrator; a folder-bound assistant does not orchestrate by default (F7).
    const orchestrator = await create('Synthetic project orchestrator', alias, true);
    assert.equal(orchestrator.orchestrationEnabled, true);
    assert.equal(programmer.orchestrationEnabled, false);
    assert.equal(orchestrator.projectFolder.access, 'read');
    const workspace = orchestrator.workspaces.find((value: { isDefault: boolean }) => value.isDefault).id;
    const sessions = `/api/agents/${orchestrator.id}/workspaces/${workspace}/sessions`;
    const session = await json(await api.post(sessions, { agent: 'inspector' }), 201);
    const route = `${sessions}/${session.id}`;
    const turn = async (text: string) => {
      const id = randomUUID();
      await json(await api.post(`${route}/turns`, { id, text, attachments: [], workbook: false }), 202);
      const run = await until(async () => {
        if (modelFailure) throw modelFailure;
        const row = db!.prepare('SELECT state,record FROM runs WHERE id=?').get(id);
        return row && !['accepted', 'running'].includes(String(row.state)) ? row : undefined;
      }, 210_000);
      assert.equal(run.state, 'verified', String(run.record));
      return json(await api.get(`${route}/state`));
    };
    const state = await turn(ownerPrompt);
    assert.ok(state.messages.some((value: { text?: string }) => value.text?.includes('Both unittest tests passed.')));
    assert.deepEqual(state.delegations.map((value: { status: string }) => value.status), ['succeeded', 'succeeded']);
    assert.equal(readFileSync(join(project, 'convert.py'), 'utf8'), code.replaceAll('\n', '\r\n'));
    const helper = state.delegations.find((value: { targetAgentId: string }) => value.targetAgentId === helperId);
    assert.ok(helper.summary.length <= 2000 && !helper.summary.includes('END OF HELPER REPLY'));
    const detail = await json(await api.get(`/api/delegations/${helper.delegationId}`));
    assert.equal(detail.run.task, testTask);
    assert.equal(detail.run.model, helpers[provider].name);
    assert.equal(fixture.launches(), 1);
    const waiting = await turn('Start a helper we can stop');
    const stopped = waiting.delegations.at(-1).delegationId;
    await until(async () => fixture.launches() === 2 ? true : undefined, 60_000);
    const cancelled = await json(await api.post(`/api/delegations/${stopped}/cancel`, {}));
    assert.equal(cancelled.result.status, 'cancelled');
    assert.equal(cancelled.result.reasonCode, 'cancelled-by-owner');
    // Stop of the parent turn cascades to its queued, running and helper delegations.
    const held = randomUUID();
    await json(await api.post(`${route}/turns`, { id: held, text: 'Delegate and hold the turn', attachments: [], workbook: false }), 202);
    await until(async () => parentHeld && fixture.launches() === 3 ? true : undefined, 120_000);
    const stoppedTurn = await json(await api.post(`${route}/cancel-turn`, { id: held }));
    assert.equal(stoppedTurn.state, 'cancelled');
    const cascaded = await until(async () => {
      const rows = db!.prepare('SELECT status,result FROM delegations WHERE parent_run_id=? ORDER BY rowid').all(held);
      return rows.length === 3 && rows.every(row => row.status === 'cancelled') ? rows : undefined;
    }, 60_000);
    // The first helper was running; the others were queued or waiting for the folder, depending on the dispatcher.
    const reasons = cascaded.map(row => JSON.parse(String(row.result)).reasonCode);
    assert.equal(reasons[0], 'cancelled-by-owner');
    assert.ok(reasons.every(reason => ['cancelled-before-dispatch', 'cancelled-by-owner'].includes(reason)), reasons.join());
    // A helper that has not started yet is never launched after the Stop.
    assert.equal(fixture.launches(), 3);
    const afterQuota = await turn('Check the reported helper failure');
    const failed = afterQuota.delegations.at(-1);
    assert.equal(failed.status, 'failed');
    assert.equal(failed.reasonCode, 'external-cli-quota');
    assert.equal(fixture.launches(), 4);
    await json(await api.post(`/api/agents/${writer}`, { action: 'edit', revision: programmer.revision,
      projectFolder: { path: project, mode: 'review', classification: 'unclassified', confirm: true } }));
    const reviewed = await turn('Delegate a draft for review');
    const review = reviewed.delegations.at(-1);
    assert.equal(review.status, 'succeeded');
    assert.equal(review.projectReviews.assistantId, writer);
    const [id] = review.projectReviews.ids;
    const change = await json(await api.get(`/api/agents/${writer}/project-changes/${id}`));
    assert.equal(change.state, 'pending');
    assert.equal(change.files[0].path, 'draft.txt');
    assert.equal(existsSync(join(project, 'draft.txt')), false);
    // Archiving the orchestrator ends the helper delegation its conversation still runs under the writer.
    const lingering = await turn('Start a helper we can stop');
    const running = lingering.delegations.at(-1).delegationId;
    await until(async () => fixture.launches() === 5 ? true : undefined, 60_000);
    const { agents } = await json(await api.get('/api/agents'));
    const current = agents.find((value: { id: string }) => value.id === orchestrator.id);
    await json(await api.post(`/api/agents/${orchestrator.id}`, { action: 'archive', revision: current.revision }));
    const archived = db.prepare('SELECT status,result FROM delegations WHERE id=?').get(running)!;
    assert.equal(archived.status, 'cancelled');
    assert.equal(JSON.parse(String(archived.result)).reasonCode, 'cancelled-by-owner');
  } finally {
    db?.close();
    try { await adapter?.close(); } finally { assert.equal((await runtime.stop()).orphans, 0); }
  }
});
