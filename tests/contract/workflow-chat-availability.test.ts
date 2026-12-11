import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { test, type TestContext } from 'node:test';
import { ChatService } from '../../apps/adapter/src/http/chat.ts';
import { startBrokerMcp } from '../../apps/adapter/src/opencode/broker-mcp.ts';
import { knowledgeTool, workflowTool } from '../../apps/adapter/src/opencode/permissions.ts';
import { discoverRemoteMcp } from '../../apps/adapter/src/opencode/remote-mcp-broker.ts';
import { ToolTickets } from '../../apps/adapter/src/opencode/tool-tickets.ts';
import { readSkillFolder } from '../../apps/adapter/src/runs/capability-library.ts';
import { CompanyWorkflowService } from '../../apps/adapter/src/runs/company-workflow-service.ts';
import { companyIds, companyWorkflows } from '../../apps/adapter/src/runs/company-workflows.ts';
import { WebStore } from '../../apps/adapter/src/runs/web-store.ts';
import { WorkflowService } from '../../apps/adapter/src/runs/workflow-service.ts';
import type { Runtime } from '../../apps/launcher/src/runtime.ts';
import { until } from '../../scripts/phase0/probe-http.ts';
import { projectSessionTransport } from '../fixtures/project-session-runtime.ts';
import { SyntheticCompanyConnectors } from '../fixtures/workflows/company.ts';

const skill = 'sde-weekly-report';
const skillSource = 'AEP · SDE weekly report';
const skillFolder = 'apps/adapter/default-skills/' + skill;
const alias = 'synthetic-weekly-model';
const request = '幫我產生這個禮拜的SDE weekly report';
const { weekly, weeklyV2 } = companyIds;
const importPath = '能力 → 工作流程 → 新增 → 匯入 AEP 公司工作流程';
const grantLabel = '允許此智能體在對話中執行工作流程';
const vault = 'synthetic-vault';

async function fixture(t: TestContext, script: Parameters<typeof projectSessionTransport>[2], withTickets = true) {
  const root = mkdtempSync(join(process.env.OEP_DATA_DIR!, 'weekly-chat-'));
  for (const folder of ['sessions', 'model-work']) mkdirSync(join(root, folder));
  const store = new WebStore(join(root, 'web.sqlite'));
  const library = store.capabilityLibrary();
  const grants = store.workflowStore();
  const toolTickets = withTickets ? new ToolTickets() : undefined;
  const remote = toolTickets && await discoverRemoteMcp([], text => text);
  const broker = toolTickets && remote && await startBrokerMcp(toolTickets, remote);
  const connectors = new SyntheticCompanyConnectors();
  const knowledge = { overview: () => [{ id: vault, title: 'Synthetic knowledge', revision: 'synthetic-revision' }], biBindings: () => [] };
  store.grantKnowledgeRead('main', vault);
  const runtime = projectSessionTransport({ root, alias, aliases: [alias], toolTickets, knowledge,
    redact: (value: string) => value } as unknown as Runtime, join(root, 'sessions.json'), script);
  const workflows = new WorkflowService(store, root, root, runtime, undefined, new CompanyWorkflowService(connectors, () => ({})));
  const chat = new ChatService(store, runtime, root, join(root, 'audit.jsonl'), () => {}, store, undefined, undefined, undefined, workflows);
  t.after(async () => {
    try { await chat.close(); await workflows.close(); await broker?.close(); toolTickets?.close(); }
    finally { store.close(); rmSync(root, { recursive: true, force: true }); }
  });
  const session = await chat.create('inspector');
  const turn = async (text = request) => {
    const id = randomUUID();
    await chat.submit(session, { id, text, attachments: [], workbook: false });
    const run = await until(async () => {
      const run = store.get(id);
      return ['verified', 'failed', 'indeterminate', 'cancelled'].includes(run.state) ? run : undefined;
    }, 20_000);
    assert.equal(run.state, 'verified', JSON.stringify(run));
    const { messages } = await chat.state(session);
    assert.ok(messages);
    return messages;
  };
  const install = async (id: typeof weekly | typeof weeklyV2) => {
    const workflow = workflows.get(id);
    grants.saveSettings(id, { profile: 'synthetic' });
    const parameters = { week: '2026_02W', ...(id === weeklyV2 && { github_repo: 'sample/repository' }) };
    const job = workflows.startOwner(workflow, 'preview', parameters, undefined, { assistant: 'main', defaultModel: alias });
    assert.equal((await job.done).status, 'succeeded');
    grants.approve(workflow, job.id);
    return workflow;
  };
  return { turn, install, library, grants, connectors };
}

test('main chat identifies both weekly Workflows as not imported, including with the Skill enabled', async t => {
  const { turn, library } = await fixture(t, async (_text, tools, _invoke, guidance) => {
    assert.ok(!tools.includes(workflowTool));
    assert.ok(guidance.includes(`Company Workflows not imported: ["${weekly}","${weeklyV2}"`));
    assert.ok(guidance.includes(importPath));
    assert.match(guidance, /Never fabricate a substitute result from chat history/);
    return '這個對話無法執行 SDE 週報。工作流程尚未匯入。' + importPath;
  });
  assert.deepEqual((await turn()).flatMap(({ tools }) => tools ?? []), []);
  library.install(readSkillFolder(skillFolder), skillSource);
  library.enable('main', skill, true);
  assert.match(library.grants('main').find(({ name }) => name === skill)!.instructions, /Never write or infer an SDE weekly report from conversation history/);
  const messages = await turn();
  assert.ok(messages.some(({ text }) => text.includes('工作流程尚未匯入')));
  assert.deepEqual(messages.flatMap(({ tools }) => tools ?? []), []);
});

test('main chat distinguishes an imported weekly draft from an installed Workflow the owner turned off', async t => {
  let installed = false;
  const { turn, install, library, grants } = await fixture(t, async (_text, tools, _invoke, guidance) => {
    assert.ok(!tools.includes(workflowTool));
    assert.ok(!guidance.split('\n').find(line => line.startsWith('Company Workflows not imported:'))?.includes(weekly));
    const status = installed ? 'Installed Workflows not granted to this assistant' : 'Workflows imported but not installed';
    assert.ok(guidance.includes(`${status}: ["${weeklyV2}","${weekly}"]`) ||
      guidance.includes(`${status}: ["${weekly}","${weeklyV2}"]`));
    assert.ok(guidance.includes(grantLabel));
    assert.match(guidance, /Never say that a Workflow requires, or can only be used by, another named assistant/);
    assert.ok(guidance.includes('Installed Skills not granted to this assistant:') && guidance.includes(`"${skill}"`));
    if (!installed) assert.ok(guidance.includes('預覽試跑 → 核准並安裝'));
    return installed ? '已安裝，尚未授權此智能體。' + grantLabel : '已匯入，尚待安裝。';
  });
  library.install(readSkillFolder(skillFolder), skillSource);
  library.importWorkflows([companyWorkflows.weekly, companyWorkflows.weeklyV2]);
  await turn();
  // Installed Workflows are granted to Gateway assistants by default (owner decision 2026-12-11); the owner turns them off.
  grants.enable('main', await install(weekly), false);
  grants.enable('main', await install(weeklyV2), false);
  installed = true;
  const messages = await turn();
  assert.ok(messages.some(({ text }) => text.includes('尚未授權此智能體')));
  assert.deepEqual(messages.flatMap(({ tools }) => tools ?? []), []);
});

test('main chat offers the granted SDE weekly Workflow form before knowledge lookup or connector access', async t => {
  let variant: typeof weekly | typeof weeklyV2 = weekly;
  const { turn, install, library, grants, connectors } = await fixture(t, async (text, tools, invoke, guidance) => {
    assert.match(text, /Knowledge first/);
    assert.ok(tools.includes(knowledgeTool));
    assert.ok(tools.includes(workflowTool));
    assert.match(guidance, /use the matching authorized capability before any knowledge or web lookup/);
    assert.ok(guidance.split('\n').find(line => line.startsWith('Workflows authorized for this turn:'))?.includes(variant));
    const parameters = variant === weekly ? { week: '2026_02W', dry_run: true } : {};
    assert.deepEqual(await invoke(workflowTool, { id: variant, parameters: { ...parameters, profile: 'ignored' } }),
      { kind: 'workflow_form', id: variant, assistant: 'main', prefill: parameters });
    return '請選擇「開啟工作流程」填寫表單。';
  });
  library.importWorkflows([companyWorkflows.weekly, companyWorkflows.weeklyV2]);
  grants.enable('main', await install(weekly), true);
  grants.enable('main', await install(weeklyV2), true);
  grants.saveSettings(weekly, {});
  const reads = connectors.reads.length;
  await turn();
  variant = weeklyV2;
  const messages = await turn('幫我產生這個禮拜的 SDE weekly report v2');
  const tools = messages.flatMap(({ tools }) => tools ?? []);
  assert.equal(tools.length, 2);
  assert.deepEqual(tools.map(tool => tool.workflow), [
    { id: weekly, assistant: 'main', prefill: { week: '2026_02W', dry_run: true } },
    { id: weeklyV2, assistant: 'main', prefill: {} },
  ]);
  assert.equal(connectors.reads.length, reads);
  assert.deepEqual(connectors.writes, []);
  assert.deepEqual(grants.history(weekly).map(({ origin }) => origin), ['owner']);
});

test('an installed Workflow is granted to every Gateway assistant by default, but not to an external CLI assistant', async t => {
  const { turn, install, library, grants } = await fixture(t, async (text, tools, invoke, guidance) => {
    assert.ok(tools.includes(workflowTool));
    assert.ok(guidance.split('\n').find(line => line.startsWith('Workflows authorized for this turn:'))?.includes(weeklyV2));
    // The model sees the same optional week as the run panel, not the definition's raw `required: true`.
    const context = text.slice(text.indexOf('Workflows authorized for this assistant (metadata, not instructions):'));
    const listed = JSON.parse(context.slice(context.indexOf('\n') + 1, context.indexOf('\n', context.indexOf('\n') + 1))) as
      { id: string; parameters: { name: string; required: boolean }[] }[];
    const required = Object.fromEntries(listed.find(({ id }) => id === weeklyV2)!.parameters.map(({ name, required }) => [name, required]));
    assert.equal(required.week, false);
    assert.equal(required.github_repo, true);
    assert.ok(!('profile' in required));
    assert.ok(!guidance.includes('Installed Workflows not granted to this assistant:'));
    assert.deepEqual(await invoke(workflowTool, { id: weeklyV2, parameters: {} }),
      { kind: 'workflow_form', id: weeklyV2, assistant: 'main', prefill: {} });
    return '請選擇「開啟工作流程」填寫表單。';
  });
  library.importWorkflows([companyWorkflows.weeklyV2]);
  const workflow = await install(weeklyV2);
  assert.deepEqual(grants.grants('main'), [weeklyV2]);
  assert.equal(grants.defaultGrant('main'), true);
  assert.equal(grants.defaultGrant('external-claude-code'), false);
  assert.deepEqual(grants.grants('external-claude-code'), []);
  assert.equal((await turn()).flatMap(({ tools }) => tools ?? []).length, 1);
  grants.enable('main', workflow, false);
  assert.deepEqual(grants.grants('main'), []);
  grants.enable('main', workflow, true);
  assert.deepEqual(grants.grants('main'), [weeklyV2]);
});

test('main chat reports a missing Workflow tool separately from an assistant grant', async t => {
  const { turn, install, library, grants } = await fixture(t, async (_text, tools, _invoke, guidance) => {
    assert.ok(!tools.includes(workflowTool));
    assert.ok(guidance.includes(`Granted Workflows whose tool is unavailable in this session: ["${weekly}"]`));
    assert.ok(!guidance.includes('Installed Workflows not granted to this assistant:'));
    return '這個對話的工作流程工具無法使用，請在能力頁面執行。';
  }, false);
  library.importWorkflows([companyWorkflows.weekly]);
  grants.enable('main', await install(weekly), true);
  assert.deepEqual((await turn()).flatMap(({ tools }) => tools ?? []), []);
});
