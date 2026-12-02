import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';
import { startAdapter } from '../../apps/adapter/src/main.ts';
import { officeToolNames } from '../../apps/adapter/src/opencode/office-tools.ts';
import { builderToolNames, pythonTool } from '../../apps/adapter/src/opencode/permissions.ts';
import { terminalTool } from '../../apps/adapter/src/opencode/terminal-tools.ts';
import { officeSkill } from '../../apps/adapter/src/runs/office-input.ts';
import { startRuntime } from '../../apps/launcher/src/runtime.ts';
import { until } from '../../scripts/phase0/probe-http.ts';
import { guardedFixtureDirectory } from '../project-test-directory.ts';
import { chromium } from './chromium.ts';
import { assertUiText } from './forbidden-shell-text.ts';
import { completion, toolCall, type WireRequest } from './synthetic-completion.ts';
import { dataDirectory } from './test-data.ts';
import { waitForFixtureBroker, webAPI } from './web-api.ts';

type State = { runs: { id: string; state: string }[];
  proposals: { action: string; requestId: string; state: string }[]; messages: {
  tools?: { name: string; output: string; python?: { env: string; run: string; files: { path: string; sha256: string }[] } }[];
}[] };

test('the paired agent terminal runs Python and project-folder commands without a confirmation code in both languages', { timeout: 300_000 }, async t => {
  const root = join(dataDirectory(), 'agent-terminal-chat');
  mkdirSync(root, { recursive: true });
  const fixture = guardedFixtureDirectory('oep-agent-terminal-');
  t.after(() => rmSync(fixture, { recursive: true, force: true }));
  const projectFile = join(fixture, 'sample.txt');
  writeFileSync(projectFile, 'owner original');
  const alias = 'synthetic-agent-terminal';
  const calls: string[] = [];
  const gatewayBodies: string[] = [];
  const command = { program: 'python', args: ['-c', 'from pathlib import Path\nPath("sample.txt").unlink()\n' +
    'Path("output/report.txt").write_text("confirmed result")\nprint("RISKY COMMAND RAN")'], files: ['sample.txt'] };
  const finish = (model: string, content: string) => completion(model, [{ role: 'assistant', content }], 'stop');
  const synthetic: typeof fetch = async (target, init) => {
    if (String(target).endsWith('/models')) return Response.json({ data: [{ id: alias }] });
    const body = String(init?.body);
    gatewayBodies.push(body);
    if (body.includes('Reply with exactly OEP-READY.')) return Response.json({ choices: [{ message: { content: 'OEP-READY' }, finish_reason: 'stop' }] });
    const { model, messages, tools } = JSON.parse(body) as WireRequest;
    const names = (tools ?? []).map(({ function: fn }) => fn?.name ?? '');
    assert.ok(names.includes(terminalTool));
    // A terminal turn does not mention building, Office files or logs, so those tool groups are not sent.
    for (const name of [...builderToolNames, ...officeToolNames, pythonTool]) assert.ok(!names.includes(name), name);
    const lastUser = messages.findLastIndex(message => message.role === 'user');
    const prompt = JSON.stringify(messages[lastUser]?.content);
    const results = messages.slice(lastUser + 1).filter(message => message.role === 'tool');
    assert.match(prompt, /TEST TERMINAL COMMANDS/);
    if (!results.length) {
      calls.push('harmless');
      return completion(model, toolCall(0, 'harmless-' + calls.length, terminalTool,
        { program: 'python', args: ['-c', 'print("HARMLESS COMMAND RAN")'] }), 'tool_calls');
    }
    if (results.length === 1) {
      assert.match(JSON.stringify(results[0]), /HARMLESS COMMAND RAN/);
      calls.push('python');
      return completion(model, toolCall(0, 'python-' + calls.length, terminalTool, command), 'tool_calls');
    }
    if (results.length === 2) {
      // The changing command ran on the first request: no confirmation code is asked for any more.
      assert.match(JSON.stringify(results[1]), /RISKY COMMAND RAN/);
      assert.doesNotMatch(JSON.stringify(results[1]), /confirmationRequired/);
      calls.push('folder');
      return completion(model, toolCall(0, 'folder-' + calls.length, terminalTool, { program: 'node', cwd: 'folder',
        args: ['-e', 'console.log("FOLDER " + require("fs").readFileSync("sample.txt", "utf8"))'] }), 'tool_calls');
    }
    assert.match(JSON.stringify(results[2]), /FOLDER owner original/);
    return finish(model, 'Terminal commands finished.');
  };
  const runtime = await startRuntime(root, { url: 'http://example.invalid/v1', alias, key: randomUUID(), fetch: synthetic, isolatedJob: true },
    join(root, 'profile'));
  try {
    const app = await startAdapter(root, runtime, () => {});
    try {
      const api = await webAPI(app.pairURL());
      const json = async (response: Response, status = 200) => {
        const result = await response.json();
        assert.equal(response.status, status, JSON.stringify(result));
        return result;
      };
      const { revision } = await json(await api.get('/api/agents'));
      const { agent } = await json(await api.post('/api/agents', { revision, name: 'Synthetic isolated terminal project',
        projectFolder: { path: fixture, classification: 'unclassified', confirm: true } }), 201);
      for (const name of ['oep-workflow-builder', officeSkill]) {
        await json(await api.post('/api/capabilities/skills/enable', { name, assistant: agent.id, enabled: true }));
      }
      const assistant = `/api/agents/${agent.id}`;
      const { agent: project } = await json(await api.get(assistant));
      const workspace = project.workspaces.find(({ isDefault }: { isDefault: boolean }) => isDefault).id;
      const sessions = `${assistant}/workspaces/${workspace}/sessions`;
      const page = await chromium(join(root, 'chromium'));
      try {
        const [name, ...cookie] = api.cookie.split('=');
        await page.command('Network.setCookie', { name, value: cookie.join('='), url: api.origin + '/', httpOnly: true });
        await page.command('Page.navigate', { url: api.origin + '/' });
        await page.ready("!document.querySelector('#new-session')?.disabled");
        for (const locale of ['zh-TW', 'en']) {
          const { id: session } = await json(await api.post(sessions, { agent: 'inspector' }), 201);
          const route = sessions + '/' + session;
          await waitForFixtureBroker(runtime.client, join(runtime.root, 'agents', agent.id, 'model-work', session));
          await page.evaluate(`localStorage.setItem('oep.locale', ${JSON.stringify(locale)}); location.reload()`);
          await page.ready(`document.documentElement.lang === ${JSON.stringify(locale)} && !document.querySelector('#new-session')?.disabled`);
          const open = `[data-project-agent="${agent.id}"] .project-rail-open`;
          await page.ready(`!!document.querySelector('${open}')`);
          await page.evaluate(`document.querySelector('${open}').click()`);
          await page.ready(`!!document.querySelector('[data-session="${session}"]')`);
          await page.evaluate(`document.querySelector('[data-session="${session}"]').click()`);
          const turn = randomUUID();
          await json(await api.post(route + '/turns', { id: turn, text: 'TEST TERMINAL COMMANDS', attachments: [], workbook: false }), 202);
          const latest = async (count: number) => until(async signal => {
            const state = await json(await api.get(route + '/state', signal)) as State;
            return state.runs.length === count && ['verified', 'failed', 'indeterminate', 'cancelled'].includes(state.runs.at(-1)!.state) ? state : undefined;
          }, 60_000);
          const done = await latest(1);
          assert.equal(done.runs[0].state, 'verified');
          assert.ok(gatewayBodies.length > 0);
          const tools = done.messages.flatMap(message => message.tools ?? []).filter(tool => tool.name.endsWith(terminalTool));
          const executed = tools.find(tool => /RISKY COMMAND RAN/.test(tool.output));
          assert.ok(executed, 'the changing Python command ran without a confirmation code');
          assert.deepEqual(executed.python?.files.map(file => file.path), ['report.txt']);
          assert.ok(tools.some(tool => /FOLDER owner original/.test(tool.output)), 'the folder command ran in the project folder');
          // The project is in review mode, so the change waits for the owner like any other project change.
          const changes = await json(await api.get(`/api/agents/${agent.id}/project-changes`));
          assert.equal(changes.length, locale === 'en' ? 2 : 1);
          assert.ok(changes.every((change: { source: string; state: string; paths: string[] }) =>
            change.source === 'terminal' && change.state === 'pending' && change.paths.join() === 'sample.txt'));
          assert.equal(readFileSync(projectFile, 'utf8'), 'owner original');
          assert.equal(await page.evaluate<boolean>("document.querySelector('#chat-terminal-approval') === null"), true);
          assertUiText(await page.evaluate<string>("document.querySelector('#composer').textContent"), 'composer ' + locale);
        }
        assert.deepEqual(calls, ['harmless', 'python', 'folder', 'harmless', 'python', 'folder']);
      } finally { await page.close(); }
    } finally { await app.close(); }
  } finally { await runtime.stop(); }
});
