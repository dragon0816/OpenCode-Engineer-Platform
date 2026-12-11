// Prompt budget of a plain turn, measured on the request OEP sends to the model (pinned OpenCode, synthetic model).
// 1.0.44 field report: a 「請只回覆OK」 turn was slower than in 1.0.43 and its first prompt about 2,500 tokens larger.
// The code of the two versions sends the same prompt for a plain conversation (5,139 and 5,129 estimated tokens); the
// growth came from what a conversation had accumulated, which every later turn sent again. This test fails when a plain
// turn's prompt grows past the budget, and when earlier turns start adding their standing context to the history again.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';
import { setTimeout as delay } from 'node:timers/promises';
import { DatabaseSync } from 'node:sqlite';
import { startAdapter } from '../../apps/adapter/src/main.ts';
import { startRuntime } from '../../apps/launcher/src/runtime.ts';
import { delegateTool, listSpecialistsTool } from '../../apps/adapter/src/opencode/permissions.ts';
import { orchestrationOffNote } from '../../apps/adapter/src/opencode/delegation-guidance.ts';
import { promptParts } from '../../apps/adapter/src/opencode/prompt-size.ts';
import { standingMarker } from '../../apps/adapter/src/opencode/turn-limits.ts';
import { guardedFixtureDirectory } from '../project-test-directory.ts';
import { completion, type WireRequest } from './synthetic-completion.ts';
import { dataDirectory } from './test-data.ts';
import { waitForFixtureBroker, webAPI } from './web-api.ts';
import { buildHelp } from '../../scripts/help/build-help.mjs';

/**
 * Estimated tokens of the first request of a plain Main turn in a new conversation, by part, as measured on 1.0.43
 * (`ebefe1e`) with `npm run benchmark:turn`, whose plain turn is the message "OK". The budget allows 5 % on top, so a change that adds a tool definition or a
 * paragraph of guidance to every turn has to be a decision, with this number changed in the same commit.
 *
 * 2026-12-11 (owner decision): system, tools and total re-measured on main `3fd7981` with this test. The growth since
 * 1.0.43 is mostly the Workflow/Skill availability list and guidance sent with every turn (`6967108`, owner decision
 * 2026-12-04), whose commit did not update this baseline. See docs/DECISIONS.md, "Prompt budget baseline re-measured".
 */
const baseline = { system: 3491, tools: 2087, toolCount: 12, turn: 172, total: 5714 };
const allowance = 1.05;

test('a plain turn stays within the prompt budget, and earlier turns do not repeat their standing context', { timeout: 180_000 }, async () => {
  const alias = 'synthetic-budget';
  const root = join(dataDirectory(), 'prompt-budget');
  mkdirSync(root, { recursive: true });
  const requests: WireRequest[] = [];
  const synthetic: typeof fetch = async (target, init) => {
    if (String(target).endsWith('/models') || init?.method === 'GET') return Response.json({ object: 'list', data: [{ id: alias }] });
    const text = String(init?.body);
    if (text.includes('Reply with exactly OEP-READY.')) return Response.json({ choices: [{ message: { content: 'OEP-READY' }, finish_reason: 'stop' }] });
    const body = JSON.parse(text) as WireRequest;
    requests.push(body);
    return completion(body.model, [{ role: 'assistant', content: 'OK' }], 'stop');
  };
  const runtime = await startRuntime(root, { url: 'http://example.invalid/v1', alias, key: randomUUID(), fetch: synthetic, isolatedJob: true },
    join(root, 'profile'));
  try {
    const app = await startAdapter(root, runtime, () => {}, false, undefined, undefined, undefined, undefined, undefined,
      { help: buildHelp('1.0.45'), builtinGateway: null });
    try {
      const api = await webAPI(app.pairURL());
      using ledger = new DatabaseSync(join(root, 'web.sqlite'), { readOnly: true });
      const runState = ledger.prepare('SELECT state FROM runs WHERE id=?');
      const created = await api.post('/api/sessions', {});
      assert.equal(created.status, 201);
      const { id: session } = await created.json() as { id: string };
      await waitForFixtureBroker(runtime.client, join(root, 'model-work', session));
      const turn = async (route = `/api/sessions/${session}`, text = 'OK') => {
        const id = randomUUID();
        const before = requests.length;
        assert.equal((await api.post(`${route}/turns`, { id, text, attachments: [], workbook: false })).status, 202);
        for (;;) {
          const state = String(runState.get(id)?.state);
          if (state === 'verified') break;
          assert.ok(!['failed', 'cancelled', 'indeterminate'].includes(state), state);
          await delay(10);
        }
        assert.equal(requests.length, before + 1, 'a plain turn is one model request');
        return requests[before];
      };

      const first = promptParts(await turn() as Parameters<typeof promptParts>[0]);
      const within = (value: number, base: number) => value <= Math.ceil(base * allowance);
      assert.ok(first.toolCount <= baseline.toolCount, `tool definitions: ${first.toolCount}`);
      for (const part of ['system', 'tools', 'turn', 'total'] as const) {
        assert.ok(within(first[part], baseline[part]), `${part}: ${first[part]} estimated tokens, budget ${Math.ceil(baseline[part] * allowance)}`);
      }
      assert.equal(first.history, 0);

      // Five more plain turns: each earlier turn adds its own words and reply to the history, and nothing else.
      let last = await turn();
      for (let index = 0; index < 4; index++) last = await turn();
      const sixth = promptParts(last as Parameters<typeof promptParts>[0]);
      const current = last.messages.findLastIndex(message => message.role === 'user');
      const marker = standingMarker.trim();
      const text = (content: unknown) => typeof content === 'string' ? content : JSON.stringify(content);
      assert.ok(text(last.messages[current].content).includes(marker), 'the current turn carries the standing context');
      for (const message of last.messages.slice(0, current)) {
        if (message.role === 'user') assert.ok(!text(message.content).includes(marker), 'an earlier turn repeats its standing context');
      }
      // Before this was trimmed, each earlier turn added about 170 estimated tokens (850 for five).
      assert.ok(sixth.history <= 5 * 60, `history after five plain turns: ${sixth.history} estimated tokens`);
      assert.ok(within(sixth.turn, baseline.turn), `the sixth turn's own message: ${sixth.turn}`);
      assert.ok(sixth.total <= Math.ceil(baseline.total * allowance) + 5 * 60, `sixth request: ${sixth.total}`);
      // A folder-bound assistant orchestrates by default (owner decision 2026-12-07), but does not carry the tools that
      // list specialists and delegate on a plain turn (about 300 tokens); a message about delegation brings them (F7).
      const project = guardedFixtureDirectory('oep-budget-');
      execFileSync('git', ['init', '--quiet', project], { stdio: 'pipe' });
      const { revision } = await (await api.get('/api/agents')).json() as { revision: number };
      const lead = await api.post('/api/agents', { name: 'Synthetic project lead', revision, defaultModel: alias,
        projectFolder: { path: project, mode: 'direct', classification: 'unclassified', confirm: true } });
      assert.equal(lead.status, 201);
      const { agent } = await lead.json() as { agent: { id: string; revision: number; orchestrationEnabled: boolean;
        workspaces: { id: string; isDefault: boolean }[] } };
      assert.equal(agent.orchestrationEnabled, true);
      const sessions = `/api/agents/${agent.id}/workspaces/${agent.workspaces.find(({ isDefault }) => isDefault)!.id}/sessions`;
      const opened = await api.post(sessions, { agent: 'inspector' });
      assert.equal(opened.status, 201);
      const route = `${sessions}/${(await opened.json() as { id: string }).id}`;
      const names = (request: WireRequest) => (request.tools ?? []).map(tool => tool.function?.name);
      const plainProject = await turn(route);
      const specialist = promptParts(plainProject as Parameters<typeof promptParts>[0]);
      for (const name of [listSpecialistsTool, delegateTool]) assert.ok(!names(plainProject).includes(name), name);
      for (const part of ['tools', 'total'] as const) {
        assert.ok(within(specialist[part], baseline[part]), `specialist ${part}: ${specialist[part]} estimated tokens`);
      }
      const asked = await turn(route, 'Delegate the tests to a specialist.');
      for (const name of [listSpecialistsTool, delegateTool]) assert.ok(names(asked).includes(name), name);
      // The colleague's request of 2026-12-07 brings the tools too.
      const colleague = await turn(route, '你可以開一個codex sub agent把目前的程式轉成OEP可以用的plugin');
      for (const name of [listSpecialistsTool, delegateTool]) assert.ok(names(colleague).includes(name), name);
      // With orchestration turned off by the owner, a delegation request gets a plain explanation instead of the tools;
      // a plain turn carries neither.
      const off = await api.post('/api/agents/' + agent.id, { action: 'edit', revision: agent.revision, orchestrationEnabled: false });
      assert.equal(off.status, 200);
      const ownText = (request: WireRequest) => JSON.stringify(request.messages.findLast(message => message.role === 'user')?.content);
      const refused = await turn(route, '請委派給子智能體寫測試');
      for (const name of [listSpecialistsTool, delegateTool]) assert.ok(!names(refused).includes(name), name);
      assert.ok(ownText(refused).includes(JSON.stringify(orchestrationOffNote).slice(1, 60)), 'the explanation of the turned-off setting');
      const plainOff = await turn(route);
      assert.ok(!ownText(plainOff).includes('OEP note'), 'a plain turn carries no delegation note');
      console.log(JSON.stringify({ first, sixth, specialist }));
    } finally { await app.close(); }
  } finally {
    const stopped = await runtime.stop();
    assert.equal(stopped.orphans, 0);
  }
});
