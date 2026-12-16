import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { createHash, randomUUID } from 'node:crypto';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, renameSync, rmdirSync, rmSync, symlinkSync, truncateSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { basename, join, resolve } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { startAdapter } from '../../apps/adapter/src/main.ts';
import { delegateTool, readFileTool, workflowTool, writeFileTool, writeWorkbookTool } from '../../apps/adapter/src/opencode/permissions.ts';
import { validateCustomRemoteMcp } from '../../apps/adapter/src/runs/custom-mcp.ts';
import { WebStore } from '../../apps/adapter/src/runs/web-store.ts';
import { ProjectGit } from '../../apps/adapter/src/runs/project-repository.ts';
import { atRepo } from '../../apps/launcher/src/paths.ts';
import { startRuntime } from '../../apps/launcher/src/runtime.ts';
import { until } from '../../scripts/phase0/probe-http.ts';
import { samplePlugin } from '../fixtures/plugins/package.ts';
import { syntheticDeck, syntheticWorkbook } from '../fixtures/office-preview.ts';
import { assertChoiceGeometry } from './choice-geometry.ts';
import { chromium } from './chromium.ts';
import { projectSessionTransport } from '../fixtures/project-session-runtime.ts';
import type { WireRequest } from './synthetic-completion.ts';
import { waitForFixtureBroker, webAPI } from './web-api.ts';

const root = process.env.OEP_DATA_DIR!;
mkdirSync(root, { recursive: true });
const scratch = resolve('.phase0/tmp');
mkdirSync(scratch, { recursive: true });
const fixture = mkdtempSync(join(scratch, 'oep-project-browser-'));
const project = join(fixture, 'coding');
const explorerFolder = join(fixture, 'explorer');
const projectsRoot = join(fixture, 'projects');
for (const folder of [project, explorerFolder, projectsRoot]) mkdirSync(folder);
const target = join(project, 'sample.txt');
writeFileSync(target, 'Synthetic before');
const branch = 'synthetic-development';
assert.equal(spawnSync('git', ['init', '-q', '-b', branch, project]).status, 0);
const moduleFile = join(project, 'atlas.py');
const measurement = (value: number) => 'def measure():\n    return ' + value + '\n';
writeFileSync(moduleFile, measurement(1));
mkdirSync(join(project, 'tests'));
writeFileSync(join(project, 'tests', 'test_atlas.py'), `import unittest
from atlas import measure

class AtlasTest(unittest.TestCase):
    def test_measurement_range(self):
        self.assertIn(measure(), [1, 2, 3, 4])
`);
const workflow = 'engineering/coding-change@1.1.0';
const requirements = { A: 'Synthetic Atlas: set the measurement to 2.', B: 'Synthetic Atlas: set the measurement to 3.' };
const parameters = (requirement: string) => ({
  repository: 'assistant-project', requirement, file: 'atlas.py', tests: ['tests/test_atlas.py'], max_repairs: 0,
});
const models = ['synthetic-main', 'synthetic-alt'];
let specialist = '';
// A bot bound read-only to the same folder: Main's read-only handoff goes to it, not to the project's orchestrator.
let reviewer = '';
const observations: { requirement: string; before: string }[] = [];
let handoffRead = false;
const testGateway: typeof fetch = async (_target, init) => {
  if (!init?.body) return Response.json({ data: models.map(id => ({ id })) });
  const request = JSON.parse(String(init.body)) as WireRequest;
  const answer = (content: string) => Response.json({ choices: [{ message: { content }, finish_reason: 'stop' }] });
  if (!String(request.messages[0]?.content).includes('Generate a staged Python change')) return answer('OEP-READY');
  const { requirement, sources, checks } = JSON.parse(String(request.messages.at(-1)?.content));
  assert.deepEqual(sources.map(({ path }: { path: string }) => path), ['atlas.py']);
  assert.deepEqual(checks.map(({ path }: { path: string }) => path), ['tests/test_atlas.py']);
  observations.push({ requirement, before: sources[0].content });
  const value = Number(requirement.match(/to (\d)/)?.[1]);
  assert.ok([2, 3].includes(value));
  return answer(JSON.stringify({ summary: requirement, files: [{ path: 'atlas.py', content: measurement(value) }] }));
};

const projectScript: Parameters<typeof projectSessionTransport>[2] = async (prompt, tools, invoke) => {
  const turn = /ATLAS-TURN-([AB])/.exec(prompt)?.[1] as keyof typeof requirements | undefined;
  if (turn) {
    assert.ok(tools.includes(workflowTool));
    const result = await invoke(workflowTool, { id: workflow, parameters: parameters(requirements[turn]) });
    assert.match(JSON.stringify(result), /succeeded/);
    return 'Verified Atlas change ' + turn;
  }
  if (prompt.includes('ATLAS-HANDOFF')) {
    assert.ok(tools.includes(delegateTool));
    // Main delegates to OEP bots only: the project's orchestrator is not a target (owner decision 2026-12-09).
    const refused = await invoke(delegateTool, { specialistId: specialist, task: 'ATLAS-REVIEW atlas.py', requestKey: 'atlas-orchestrator' });
    assert.match(JSON.stringify(refused), /DELEGATION_TARGET_UNAVAILABLE/);
    const result = await invoke(delegateTool, { specialistId: reviewer, task: 'ATLAS-REVIEW atlas.py', requestKey: 'atlas-read-only' });
    assert.match(JSON.stringify(result), /delegationId/);
    return 'Atlas review requested.';
  }
  if (prompt.includes('ATLAS-REVIEW')) {
    for (const forbidden of [writeFileTool, writeWorkbookTool, workflowTool, delegateTool]) assert.ok(!tools.includes(forbidden), forbidden);
    assert.ok(tools.includes(readFileTool));
    const result = await invoke(readFileTool, { projectPath: 'atlas.py' });
    assert.match(JSON.stringify(result), /return 2/);
    handoffRead = true;
    return 'Atlas read-only review found measurement 2.';
  }
  return 'Atlas resumed.';
};
const runtimeRoot = join(root, 'launch');
const profile = join(root, 'profile');
mkdirSync(runtimeRoot);
mkdirSync(profile);
const start = async () => projectSessionTransport(await startRuntime(runtimeRoot, { url: 'http://example.invalid/v1',
  key: randomUUID(), alias: models[0], aliases: models, isolatedJob: true, fetch: testGateway }, profile),
join(root, 'synthetic-upstream-sessions.json'), projectScript);
let runtime = await start();
let pickedFolder = projectsRoot;
const repoUrl = 'https://git.example.test/team/fixture%3F.git';
const bare = join(fixture, 'remote.git');
const gitEnv = { ...process.env, GIT_CONFIG_NOSYSTEM: '1', GIT_CONFIG_GLOBAL: join(fixture, 'no-git-config') };
assert.equal(spawnSync('git', ['init', '--bare', '--quiet', bare], { env: gitEnv }).status, 0);
const projectGit = new ProjectGit(join(root, 'project-git'));
projectGit.run = async (args, credential) => {
  const folder = args.at(-1)!;
  assert.deepEqual(args, projectGit.cloneArgs(repoUrl, folder, null));
  assert.equal(credential, undefined);
  // Substitute a local fixture for the remote transport while using the normal clone and binding flow.
  const result = spawnSync('git', [...args.slice(0, -2), bare, folder], { env: gitEnv, encoding: 'utf8' });
  assert.equal(result.status, 0, result.stderr);
};
const helperOrder = ['claude_code', 'codex_cli', 'gemini_cli', 'cursor_agent', 'antigravity_cli', 'copilot_cli'] as const;
const readyHelpers = new Set<string>();
let server = await startAdapter(root, runtime, () => {}, false, undefined, undefined, {
  intakeFixture: provider => ({ installation: 'detected',
    login: readyHelpers.has(provider) ? 'signedIn' : 'signedOut', version: '1.2.3' }),
}, undefined, async (kind, locale) => {
  assert.equal(kind, 'folder');
  assert.equal(locale, pickedFolder === projectsRoot ? 'zh-TW' : 'en');
  return [pickedFolder];
}, { projectGit });
const page = await chromium(join(root, 'chromium'));
const capture = process.env.OEP_CAPTURE_ASSISTANT_SETTINGS === '1';
const screenshotRoot = join('docs', 'validation', 'assistant-settings');
const click = (selector: string) => page.evaluate('document.querySelector(' + JSON.stringify(selector) + ').click()');
const wait = (selector: string, timeout = 12_000) => page.ready('document.querySelector(' + JSON.stringify(selector) + ')?.checkVisibility()', timeout);
const selected = (selector: string) => page.evaluate<string>('document.querySelector(' + JSON.stringify(selector) + ').value');
const fill = (selector: string, value: string) => page.evaluate(`(() => {
  const node = document.querySelector(${JSON.stringify(selector)});
  node.value = ${JSON.stringify(value)};
  for (const type of ['input', 'change']) node.dispatchEvent(new Event(type, { bubbles: true }));
})()`);
const assistant = (id: string) => '[data-agent="' + id + '"]';
async function screenshot(name: string) {
  if (!capture) return;
  mkdirSync(screenshotRoot, { recursive: true });
  const { data } = await page.command<{ data: string }>('Page.captureScreenshot', { format: 'png', fromSurface: true });
  writeFileSync(join(screenshotRoot, name + '.png'), Buffer.from(data, 'base64'));
}
const reload = async () => {
  await page.evaluate('document.documentElement.dataset.previousPage = "true"');
  await page.command('Page.reload');
  await page.ready("!document.documentElement.dataset.previousPage && document.querySelector('[data-agent=main]')");
};
const saved = (locale: string) => page.ready(`document.querySelector('#settings-status').textContent === ${JSON.stringify(locale === 'en' ? 'Saved' : '\u5df2\u5132\u5b58')}`, 24_000);
const details = () => wait('#chat-files #agent-view #save-assistant');

try {
  await page.command('Emulation.setDeviceMetricsOverride', { width: 1440, height: 940, deviceScaleFactor: 1, mobile: false });
  await verifyStartupControls();
  await wait(assistant('main') + ' .agent-row-settings');
  assert.equal(await page.evaluate("document.querySelector('#new-project').disabled"), false);
  await verifyDefaultProjects();
  await verifyHelperDefaults();
  await verifyChoiceGeometry();
  await verifySidebar();
  await click(assistant('main') + ' .agent-row-settings');
  await details();
  await fill('#assistant-name', '\u5408\u6210\u4e3b\u52a9\u7406');
  await fill('#assistant-introduction', '\u5408\u6210\u7c21\u4ecb');
  await fill('#assistant-instructions', '\u6a19\u793a\u5408\u6210\u8cc7\u6599\u7684\u4f86\u6e90');
  await fill('#agent-model', 'synthetic-alt');
  await fill('#agent-reply-locale', 'en');
  await click('#agent-tab-trigger');
  await click('#assistant-message-trigger');
  await click('#assistant-delegation');
  await click('#save-assistant');
  await saved('zh-TW');
  await reload();
  await click(assistant('main') + ' .agent-row-settings');
  await details();
  assert.equal(await selected('#assistant-name'), '\u5408\u6210\u4e3b\u52a9\u7406');
  assert.equal(await selected('#assistant-introduction'), '\u5408\u6210\u7c21\u4ecb');
  assert.equal(await selected('#assistant-instructions'), '\u6a19\u793a\u5408\u6210\u8cc7\u6599\u7684\u4f86\u6e90');
  assert.equal(await selected('#agent-model'), 'synthetic-alt');
  assert.equal(await selected('#agent-reply-locale'), 'en');
  for (const control of ['assistant-message-trigger', 'assistant-delegation']) {
    assert.equal(await page.evaluate("document.getElementById('" + control + "').checked"), false);
  }
  await screenshot('zh-TW-main-settings');
  await click('#close-agent');

  await wait('#new-agent:enabled');
  await click('#new-agent');
  await wait('#assistant-name');
  await fill('#assistant-name', '\u5408\u6210\u5c08\u6848\u52a9\u7406');
  await fill('#agent-project-path', project);
  await fill('#agent-project-default-branch', branch);
  // The folder needs no permission checkboxes (DECISIONS 2026-11-30, 1.0.23 gates): the list only explains how OEP uses
  // it, and 「下一步」 moves on at once.
  assert.equal(await page.evaluate("!!document.querySelector('#agent-project-confirm, #agent-project-direct-confirm')"), false);
  if (capture) {
    const selector = "document.querySelector('#agent-project-path')";
    await page.evaluate(selector + '.value = ' + JSON.stringify('C:\\Synthetic\\Sample Project'));
    await screenshot('zh-TW-project-permissions');
    await page.evaluate(selector + '.value = ' + JSON.stringify(project));
  }
  for (let index = 2; index <= 7; index++) {
    await click('#agent-next');
    await page.ready(`document.querySelector('.agent-steps li:nth-child(${index})').getAttribute('aria-current') === 'step'`);
  }
  await click('#agent-next');
  await details();
  await saved('zh-TW');
  // An assistant holding the folder's write binding is that project's orchestrator: it is listed once under Projects and
  // not with the bots (PROPOSAL_PROJECT_ORCHESTRATORS phase 1).
  await wait('#project-rail-list [data-project-agent]');
  specialist = await page.evaluate<string>(`[...document.querySelectorAll('#project-rail-list [data-project-agent]')]
    .find((row) => row.querySelector('.project-rail-open small').textContent === '\u5408\u6210\u5c08\u6848\u52a9\u7406').dataset.projectAgent`);
  assert.equal(await page.evaluate(`!!document.querySelector('#agent-list ${assistant(specialist)}')`), false);

  const db = new WebStore(join(root, 'web.sqlite'));
  try {
    const proposal = randomUUID();
    const before = createHash('sha256').update('Synthetic before').digest('hex');
    await db.assistantProjects!.stage(specialist, proposal, 'workflow', 'remote',
      [{ path: 'sample.txt', before, after: Buffer.from('Synthetic after') }]);
    await click('#agent-tab-project');
    await click('#agent-project-changes');
    await wait('[data-project-change]');
    await click('[data-project-change]');
    await wait('#project-change-apply');
    assert.equal(readFileSync(target, 'utf8'), 'Synthetic before');
    await screenshot('zh-TW-project-review');
    await click('#project-change-apply');
    await wait('#project-change-revert');
    assert.equal(readFileSync(target, 'utf8'), 'Synthetic after');
    await click('#project-change-revert');
    await page.ready("!document.querySelector('#project-change-revert')");
    assert.equal(readFileSync(target, 'utf8'), 'Synthetic before');

    await page.evaluate("localStorage.setItem('oep.locale', 'en')");
    await reload();
    const row = '#project-rail-list [data-project-agent="' + specialist + '"]';
    const openSettings = async () => {
      await click(row + ' summary');
      await wait(row + ' [data-agent-settings]');
      await click(row + ' [data-agent-settings]');
      await details();
    };
    await openSettings();
    await click('#agent-tab-project');
    assert.equal(await selected('#agent-project-path'), project);
    assert.equal(await page.evaluate("document.querySelector('#agent-project-test-command')"), null);
    assert.equal(await selected('#agent-project-host'), 'local');
    assert.equal(await page.evaluate("document.querySelector('#agent-project-host').selectedOptions[0].textContent"), 'This computer');
    assert.equal(await page.evaluate("document.querySelector('#agent-project-repository').textContent"), 'No Git remote recorded');
    assert.equal(await selected('#agent-project-default-branch'), branch);
    await click('#agent-tab-basic');
    await fill('#assistant-name', 'Synthetic project assistant');
    await fill('#assistant-instructions', 'Use only synthetic examples.');
    await click('#save-assistant');
    await saved('en');
    await reload();
    await openSettings();
    assert.equal(await selected('#assistant-name'), 'Synthetic project assistant');
    assert.equal(await selected('#assistant-instructions'), 'Use only synthetic examples.');

    const revision = db.agents().find(({ id }) => id === specialist)!.revision;
    db.updateAgent(specialist, revision, { introduction: 'Saved in another editor' }, 'available');
    await fill('#assistant-introduction', 'Stale introduction');
    await click('#save-assistant');
    await wait('#reload-assistant');
    await click('#reload-assistant');
    await page.ready("document.querySelector('#assistant-introduction')?.value === 'Saved in another editor'");
    await click('#close-agent');
    await verifyExplorer(db);
    await verifyDevelopment();
    await verifyHandover();
    await openSettings();
    await click('#agent-tab-project');
    await fill('#agent-project-path', '');
    await click('#save-assistant');
    await saved('en');
    assert.equal(db.assistantProjects!.view(specialist), null);
    // Without its folder it is a bot again and returns to the Assistant list.
    await wait('#agent-list ' + assistant(specialist));
    assert.equal(await page.evaluate(`!!document.querySelector(${JSON.stringify(row)})`), false);
  } finally { db.close(); }
  console.log('Assistant settings and project confirmation, review, apply and reload passed in Chromium (zh-TW and en).');
} finally {
  await page.close();
  await server.close();
  await runtime.stop();
  rmSync(fixture, { recursive: true, force: true, maxRetries: 3 });
}

async function verifySidebar() {
  const viewport = (width: number) => page.command('Emulation.setDeviceMetricsOverride', {
    width, height: 940, deviceScaleFactor: 1, mobile: false,
  });
  const locale = (value: string) => page.evaluate(`import('/i18n.js').then(({ setLocale }) => setLocale(${JSON.stringify(value)}))`);
  const shortcut = () => page.evaluate(`document.activeElement.dispatchEvent(new KeyboardEvent('keydown',
    { code: 'KeyB', key: 'b', ctrlKey: true, bubbles: true, cancelable: true }))`);
  const state = (open: boolean) => page.ready(`document.querySelector('#toggle-sidebar').getAttribute('aria-expanded') === '${open}'
    && document.querySelector('#session-sidebar').inert === ${!open}`);

  const api = await webAPI(server.pairURL());
  const persisted = (key: string, expected: boolean) => until(async () => {
    const { workbenchSettings } = await (await api.get('/api/bootstrap')).json();
    return workbenchSettings[key] === expected || undefined;
  }, 12_000);

  for (const { language, collapse, expand, tooltip } of [
    { language: 'zh-TW', collapse: '收合側邊欄', expand: '展開側邊欄', tooltip: '設定' },
    { language: 'en', collapse: 'Collapse sidebar', expand: 'Expand sidebar', tooltip: 'Settings' },
  ]) {
    await locale(language);
    await viewport(1440);
    await state(true);
    assert.equal(await page.evaluate("document.querySelector('#toggle-sidebar').title"), collapse);
    assert.match(await page.evaluate<string>("document.querySelector('#shortcuts').textContent"), /Ctrl\+B/);
    await page.evaluate("document.querySelector('#session-search').focus()");
    await shortcut();
    await state(false);
    await page.ready("document.querySelector('.navigation').getBoundingClientRect().width === 56");
    assert.equal(await page.evaluate("document.activeElement.id"), 'toggle-sidebar');
    assert.equal(await page.evaluate("document.querySelector('#sidebar-icons #open-settings').title"), tooltip);
    assert.equal(await page.evaluate("document.querySelector('#toggle-sidebar').getAttribute('aria-label')"), expand);
    await persisted('sidebarExpanded', false);
    await reload();
    await state(false);
    await click('#sidebar-icons #open-settings');
    await wait('#settings-title');
    await click('#close-settings');
    await click('#toggle-sidebar');
    await state(true);
    await page.ready("document.querySelector('.navigation').getBoundingClientRect().width === 230");

    await viewport(390);
    await state(false);
    assert.equal(await page.evaluate("document.querySelector('#sidebar-icons').hidden"), true);
    await click('#toggle-sidebar');
    await state(true);
    assert.equal(await page.evaluate("getComputedStyle(document.querySelector('#session-sidebar')).position"), 'fixed');
    await persisted('sidebarOverlayOpen', true);
    await reload();
    await state(true);
    await page.evaluate(`document.querySelector('#session-search').focus();
      document.activeElement.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }))`);
    await state(false);
    assert.equal(await page.evaluate("document.activeElement.id"), 'toggle-sidebar');
    await shortcut();
    await state(true);
    await click('#open-settings');
    await state(false);
    await wait('#settings-title');
    await click('#close-settings');
  }
  await viewport(1440);
  await locale('zh-TW');
  await state(true);
  console.log('Sidebar focus, overlay, icon rail, shortcuts and persistence passed at 390px and 1440px in both locales.');
}

async function verifyChoiceGeometry() {
  const database = new WebStore(join(root, 'web.sqlite'));
  const mcpId = randomUUID().replaceAll('-', '');
  database.saveCustomMcp(validateCustomRemoteMcp(mcpId, {
    name: 'Synthetic layout MCP', transport: 'remote', url: 'https://layout.example.invalid/mcp',
    localService: false, enabled: true, appliesToProjects: ['default'], headers: [], dataScope: '',
    timeouts: { startup: 1000, catalog: 1000, execution: 1000 },
  }, ['default']));
  try {
    await click('#new-project');
    await wait('#project-create-capabilities input[name=skills]');
    await assertChoiceGeometry(page, '#project-dialog', 8);
    await click('#project-create-cancel');

    await click(assistant('main') + ' .agent-row-settings');
    await details();
    for (const tab of ['trigger', 'ability']) {
      await click('#agent-tab-' + tab);
      await assertChoiceGeometry(page, '#agent-panel-' + tab, 2);
    }
    await click('#close-agent');

    await click('#open-settings');
    await click('[data-section="about"]');
    // Two preview choices remain since the external helper toggle was removed (a828e88).
    await assertChoiceGeometry(page, '#preview-features', 2);
    await click('[data-section="model"]');
    await assertChoiceGeometry(page, '#provider-list');
    await click('#close-settings');

    await click('#open-jobs');
    await wait('#jobs-content > .knowledge-pager > button');
    await click('#jobs-content > .knowledge-pager > button');
    await wait('#chat-files form select[name=recurrence]');
    await page.evaluate(`(() => {
      const weekly = document.querySelector('#chat-files form option[value=weekly]').parentElement;
      weekly.value = 'weekly';
      weekly.dispatchEvent(new Event('change', { bubbles: true }));
    })()`);
    await assertChoiceGeometry(page, '#chat-files form', 7);
    await click('#close-files');

    await click('#open-capabilities');
    await click('#capability-mcp');
    await wait(`details[data-server="${mcpId}"] summary`);
    await click(`details[data-server="${mcpId}"] summary`);
    await assertChoiceGeometry(page, `details[data-server="${mcpId}"]`);

    const file = join(fixture, 'layout.oepplugin');
    writeFileSync(file, samplePlugin({ range: '^2.0.0' }));
    const { root: documentRoot } = await page.command<{ root: { nodeId: number } }>('DOM.getDocument');
    const { nodeId } = await page.command<{ nodeId: number }>('DOM.querySelector', { nodeId: documentRoot.nodeId, selector: '#plugin-file' });
    await page.command('DOM.setFileInputFiles', { nodeId, files: [file] });
    await wait('#plugin-dialog[open] input');
    // Only the compatibility override remains; the consent checkbox is gone (DECISIONS 2026-11-30, 1.0.23 gates).
    await assertChoiceGeometry(page, '#plugin-dialog', 1);
    await click('#plugin-dialog .settings-actions button:first-child');

    await click('#capability-knowledge');
    await wait('#knowledge-overview .feature-more summary');
    await click('#knowledge-overview .feature-more summary');
    assert.equal(await page.evaluate("!!document.querySelector('#demo-model-consent')"), false);

    await page.evaluate(`import('/bi-builder.js').then(async ({ openBiBuilder }) => {
      const area = document.createElement('section');
      area.id = 'geometry-bi-builder';
      document.querySelector('#work-area').append(area);
      await openBiBuilder(area, { call: action => {
        if (action === 'bi.catalog') return { choices: [], aliases: [], runs: [] };
        if (action === 'bi.inbox') return {};
        throw new Error('Unexpected BI call: ' + action);
      } }, new AbortController().signal, () => {}, {});
    })`);
    try { await assertChoiceGeometry(page, '#geometry-bi-builder'); }
    finally { await page.evaluate("document.querySelector('#geometry-bi-builder').remove()"); }
    await click('#open-chat');
    const previousSession = await page.evaluate("document.querySelector('[aria-current=true]')?.dataset.session ?? null");
    await click('#new-session');
    await page.ready(`document.querySelector('[aria-current=true]')?.dataset.session &&
      document.querySelector('[aria-current=true]').dataset.session !== ${JSON.stringify(previousSession)} &&
      !document.querySelector('#pick').disabled`, 30_000);
    await page.evaluate(`(() => {
      const data = new DataTransfer();
      data.items.add(new File(['Synthetic attachment'], 'layout.txt', { type: 'text/plain' }));
      document.querySelector('#drop').dispatchEvent(new DragEvent('drop', { bubbles: true, dataTransfer: data }));
    })()`);
    await click('#toggle-files');
    await page.ready("document.querySelector('#attachments').textContent.includes('layout.txt')");
    await assertChoiceGeometry(page, '#attachments');
    await click('#close-files');
    console.log('Choice alignment passed at 390px and 1440px in both locales.');
  } finally {
    database.removeCustomMcp(mcpId);
    database.close();
  }
}

async function verifyStartupControls() {
  const handle = server.listener.handle!;
  const releaseSessions = Promise.withResolvers<void>();
  let loadingSessions = false;
  server.listener.handle = (request, response) => {
    if (request.method === 'GET' && request.url?.endsWith('/sessions')) {
      loadingSessions = true;
      void releaseSessions.promise.then(() => handle(request, response));
    } else handle(request, response);
  };
  try {
    await page.command('Page.navigate', { url: server.pairURL() });
    await until(async () => loadingSessions || undefined);
    assert.deepEqual(await page.evaluate(`({
      assistantReady: Boolean(document.querySelector('[data-agent=main] .agent-row-settings')),
      projectReady: !document.querySelector('#new-project').disabled,
    })`), { assistantReady: false, projectReady: false });
  } finally {
    server.listener.handle = handle;
    releaseSessions.resolve();
  }
}

async function verifyDefaultProjects() {
  const rootRoute = '/api/settings/projects/root';
  const previewRoute = '/api/agents/project-folder-preview';
  const api = await webAPI(server.pairURL());
  const result = async (response: Response, status = 200) => {
    const json = await response.json();
    assert.equal(response.status, status, JSON.stringify(json));
    return json;
  };
  assert.deepEqual(await result(await api.get(rootRoute)), { path: join(homedir(), 'Documents', 'OEP Projects') });
  for (const path of [root, atRepo('apps'), 'projects', '\\\\example.invalid\\projects']) {
    assert.equal((await result(await api.post(rootRoute, { path }), 400)).errorDetail.code, 'projects-root-invalid');
  }
  await click('#open-settings');
  await click('#settings-nav [data-section="projects"]');
  assert.equal(await page.evaluate("document.querySelector('[for=settings-projects-root]').textContent"), '專案根目錄');
  await click('#settings-pick-projects-root');
  await page.ready(`document.querySelector('#settings-projects-root').value === ${JSON.stringify(projectsRoot)}`);
  assert.deepEqual(await result(await api.get(rootRoute)), { path: projectsRoot });
  await click('#close-settings');

  const preview = async (path: string) => {
    try { await page.ready(`document.querySelector('#project-create-preview').textContent === ${JSON.stringify(path)}`); }
    catch (cause) {
      const displayed = await page.evaluate<string>("document.querySelector('#project-create-preview').textContent");
      throw new Error(`Expected project folder preview ${path}, got ${displayed}`, { cause });
    }
  };
  const open = async () => {
    await click('#new-project');
    await page.ready("document.querySelector('#project-dialog').open && !document.querySelector('#project-create-fields').disabled");
  };
  const projectName = 'Synthetic project';
  const finalPath = join(projectsRoot, projectName);
  await open();
  assert.equal(await page.evaluate("document.querySelector('#project-create-preview-label').textContent"), '專案資料夾路徑');
  assert.equal(await selected('#project-create-helper'), 'gateway');
  const defaultSkills = await page.evaluate<string[]>(`[...document.querySelectorAll('#project-create-capabilities input[name=skills]:checked')]
    .map(input => input.value).sort()`);
  for (const id of ['agent-browser', 'hermes-systematic-debugging', 'hermes-test-driven-development', 'web-test']) {
    assert.ok(defaultSkills.includes(id), id);
  }
  assert.ok(!defaultSkills.includes('hermes-docx'));
  await click('#project-create-capabilities input[value="agent-browser"]');
  await fill('#project-create-project-name', projectName);
  await preview(finalPath);
  assert.equal(await selected('#project-create-path'), '');
  assert.equal(existsSync(finalPath), false);
  // Creating the project is one click since 2026-11-30: there is no permission checkbox to tick first.
  await click('#project-create-submit');
  await page.ready("!document.querySelector('#project-dialog').open");
  const { agents } = await result(await api.get('/api/agents'));
  const created = agents.find((entry: { name: string }) => entry.name === `${projectName} Coding 智能體`);
  assert.ok(created);
  assert.equal(created.projectFolder.path, finalPath);
  assert.match(created.instructions, /審查與套用.*核准.*執行相關測試/u);
  assert.deepEqual([...created.skills].sort(), defaultSkills.filter(id => id !== 'agent-browser'));
  assert.equal(created.projectFolder.access, 'write');
  assert.equal(created.projectFolder.mode, 'review');
  const db = new WebStore(join(root, 'web.sqlite'));
  try {
    const filename = join(finalPath, 'output.txt');
    const proposal = randomUUID();
    await db.assistantProjects!.stage(created.id, proposal, 'workflow', 'local', [{ path: 'output.txt', before: null, after: Buffer.from('Synthetic output') }]);
    assert.equal(existsSync(filename), false);
    await db.assistantProjects!.apply(created.id, proposal, 'apply');
    assert.equal(readFileSync(filename, 'utf8'), 'Synthetic output');
  } finally { db.close(); }

  await page.evaluate("localStorage.setItem('oep.locale', 'en')");
  await reload();
  await open();
  assert.equal(await page.evaluate("document.querySelector('#project-create-preview-label').textContent"), 'Project folder path');
  await fill('#project-create-project-name', ' ..Synthetic? project*.. ');
  const second = finalPath + ' 2';
  await preview(second);
  mkdirSync(second);
  await click('#project-create-submit');
  await preview(finalPath + ' 3');
  await click('#project-create-submit');
  await page.ready("!document.querySelector('#project-dialog').open");
  assert.ok(existsSync(finalPath + ' 3'));

  assert.match((await result(await api.post(previewRoute, { name: 'CON.txt', locale: 'zh-TW' }))).path, /[\\/]新專案 \d{4}-\d{2}-\d{2}$/);
  assert.equal((await result(await api.post(previewRoute, { assistantName: 'Specialist', locale: 'en' }))).path, join(projectsRoot, 'Specialist'));
  const repoFolder = join(projectsRoot, 'fixture');
  assert.equal((await result(await api.post(previewRoute, { repositoryUrl: repoUrl, locale: 'en' }))).path, repoFolder);
  await open();
  await fill('#project-create-project-name', 'Clone specialist');
  await fill('#project-create-name', 'Picked coding agent');
  await fill('#project-create-instructions', 'Follow the synthetic repository conventions.');
  await click('#project-create-clone-mode');
  await fill('#project-create-repo-url', repoUrl);
  await preview(repoFolder);
  await click('#project-create-submit');
  await page.ready("!document.querySelector('#project-dialog').open");
  assert.ok(existsSync(join(repoFolder, '.git', 'config')));
  const cloned = (await result(await api.get('/api/agents'))).agents.find((entry: { name: string }) => entry.name === 'Picked coding agent');
  assert.deepEqual(cloned.projectFolder.repository, { url: repoUrl, origin: 'clone' });
  assert.equal(cloned.projectFolder.path, repoFolder);
  assert.equal(cloned.instructions, 'Follow the synthetic repository conventions.');

  pickedFolder = explorerFolder;
  await page.evaluate("localStorage.setItem('oep.locale', 'zh-TW')");
  await reload();
  console.log('Projects root setting, bilingual previews, collision confirmation, project review and offline Git clone passed in Chromium.');
}

async function verifyHelperDefaults() {
  const database = new WebStore(join(root, 'web.sqlite'));
  try {
    for (const provider of helperOrder) {
      database.external.saveSettings({ ...database.external.settings(provider), enabled: true });
      readyHelpers.add(provider);
    }
    for (const provider of [...helperOrder, 'gateway']) {
      await click('#new-project');
      await wait('#project-create-fields:enabled');
      assert.equal(await selected('#project-create-helper'), provider);
      if (provider === 'claude_code') {
        await fill('#project-create-helper', 'cursor_agent');
        // A project marked 機密專案 offers the Gateway only; clearing the box brings the chosen helper back (owner decision 2026-12-07).
        const confidential = (checked: boolean) => page.evaluate(`(() => {
          const box = document.querySelector('#project-create-confidential');
          if (box.checked !== ${checked}) box.click();
        })()`);
        assert.equal(await page.evaluate("document.querySelector('#project-create-confidential').checked"), false);
        await confidential(true);
        assert.equal(await selected('#project-create-helper'), 'gateway');
        assert.deepEqual(await page.evaluate("[...document.querySelectorAll('#project-create-helper option')].map(option => option.value)"), ['gateway']);
        await confidential(false);
        assert.equal(await selected('#project-create-helper'), 'cursor_agent');
      }
      await click('#project-create-cancel');
      readyHelpers.delete(provider);
    }
  } finally {
    for (const provider of helperOrder) database.external.saveSettings({ ...database.external.settings(provider), enabled: false });
    database.close();
  }
}

async function verifyExplorer(db: WebStore) {
  for (const directory of ['docs', '.git', '__pycache__', '.pytest_cache', 'node_modules']) mkdirSync(join(explorerFolder, directory));
  writeFileSync(join(explorerFolder, 'docs', 'Read me.md'), '# Synthetic Markdown\n\nRead-only content.\n');
  writeFileSync(join(explorerFolder, 'existing.txt'), 'Synthetic original');
  writeFileSync(join(explorerFolder, 'schema.py'), '# Synthetic schema\ndef measure():\n    return 42\n');
  const largeSource = ('# ' + 'a'.repeat(240) + '\n').repeat(300);
  writeFileSync(join(explorerFolder, 'large.py'), largeSource);
  writeFileSync(join(explorerFolder, 'docs', 'View page.html'), `<!doctype html>
    <h2>Project HTML</h2>
    <a href="https://example.invalid/page" target="_top">Inactive link</a>
    <form><input value="Blocked form"></form>
    <script>parent.postMessage('project-preview-script', '*')</script>
    <img alt="project image" src="../sample.png">
    <img alt="outside project" src="../../outside.png">
    <img alt="remote image" src="https://example.invalid/pixel.png">
    <img alt="inline image" src="data:image/png;base64,AAAA">
    <img alt="percent encoded separator" src="..%2Fsample.png">`);
  writeFileSync(join(explorerFolder, 'other.html'), '<h2>Preferred view</h2>');
  writeFileSync(join(explorerFolder, 'sample.png'), Buffer.from(
    'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jR1sAAAAASUVORK5CYII=', 'base64'));
  const pdfName = '合成 sample.pdf';
  const pdf = largePreviewPDF();
  writeFileSync(join(explorerFolder, pdfName), pdf);
  const oversized = join(explorerFolder, 'oversized.pdf');
  writeFileSync(oversized, '%PDF-1.4\n');
  truncateSync(oversized, 50 * 1024 * 1024 + 1);
  const textPrefix = 'a'.repeat(1024 - 1) + '\n';
  const cappedText = textPrefix.repeat(2047) + 'a'.repeat(1023);
  writeFileSync(join(explorerFolder, 'capped.txt'), cappedText + '語後續文字');
  writeFileSync(join(explorerFolder, 'sample.docx'), Buffer.from('504b0304000100020003', 'hex'));
  writeFileSync(join(explorerFolder, 'slides.pptx'), syntheticDeck([{ title: 'Synthetic project slide', bullets: ['Project point'] },
    { title: 'Synthetic second slide' }]));
  writeFileSync(join(explorerFolder, 'report.xlsx'), syntheticWorkbook([{ name: 'Synthetic sheet', rows: [['Item', 'Amount'],
    ['Alpha', { value: 1234.5, style: 2 }]] }, { name: 'Second', rows: [['Beta']] }]));
  writeFileSync(join(explorerFolder, 'table.csv'), 'Name,Value\nSynthetic,42\n');
  const oversizedDeck = join(explorerFolder, 'oversized.pptx');
  writeFileSync(oversizedDeck, 'PK');
  truncateSync(oversizedDeck, 50 * 1024 * 1024 + 1);
  await click('#new-project');
  await page.ready("document.querySelector('#project-dialog').open && !document.querySelector('#project-create-fields').disabled");
  assert.ok(await page.evaluate("![...document.querySelector('#project-create-assistant').options].some(option => option.value === 'main')"));
  await click('#project-pick-folder');
  await page.ready(`document.querySelector('#project-create-path').value === ${JSON.stringify(explorerFolder)}`);
  // The dedicated-agent name is optional; a blank name is derived from the project folder.
  assert.equal(await page.evaluate("document.querySelector('#project-create-name').required"), false);
  await fill('#project-create-branch', branch);
  // Owner order: Skills, MCP, knowledge bases, then the RAG placeholder. No Excel toggle or test command.
  assert.deepEqual((await page.evaluate<string[]>(`[...document.querySelectorAll('#project-create-capabilities > fieldset > legend')]
    .map(legend => legend.textContent)`)).slice(0, 4), ['Skills', 'MCP', 'Readable knowledge bases', 'RAG']);
  assert.equal(await page.evaluate("document.querySelector('#project-create-capabilities [data-group=rag]').disabled"), true);
  assert.match(await page.evaluate<string>("document.querySelector('#project-create-capabilities [data-group=rag]').textContent"), /Coming in 1\.0\.16/);
  assert.equal(await page.evaluate("document.querySelector('#project-create-capabilities input[name=workbookWrite], #project-create-test')"), null);
  assert.deepEqual(await page.evaluate("[...document.querySelector('#project-create-host').options].map(option => [option.value, option.textContent])"),
    [['local', 'This computer']]);
  assert.equal(await page.evaluate("document.querySelector('#project-create-clone').hidden"), true);
  await click('#project-create-clone-mode');
  assert.equal(await page.evaluate("!document.querySelector('#project-create-clone').hidden && document.querySelector('#project-create-repo-url').required"), true);
  await page.evaluate("document.querySelector('input[name=repositoryMode][value=existing]').click()");
  assert.equal(await page.evaluate("document.querySelector('#project-create-clone').hidden"), true);
  await click('#project-create-submit');
  const toggle = '#toggle-project-files';
  await wait(toggle);
  const entry = db.agents().find(agent => agent.name === basename(explorerFolder) + ' Coding Assistant')!;
  assert.ok(entry, 'a blank name is derived from the folder name');
  const binding = db.assistantProjects!.view(entry.id)!;
  await verifyProjectPreviewHTTP(entry.id, binding.revision, pdfName, pdf, cappedText);
  assert.equal(binding.path.toLowerCase(), explorerFolder.toLowerCase());
  assert.equal(Object.hasOwn(binding, 'testCommand'), false);
  assert.equal(binding.defaultBranch, branch);
  assert.equal(binding.hostId, 'local');
  assert.equal(binding.repository, null);
  assert.equal(db.workbookEnabled(entry.id), true);
  assert.equal(await page.evaluate("document.querySelector('#rail-assistants').nextElementSibling.id"), 'rail-projects');
  const projectRow = '[data-project-agent="' + entry.id + '"]';
  await wait(projectRow + ' .project-rail-open[aria-current=true]');
  assert.equal(await page.evaluate(`document.querySelector('${toggle}').title`), 'Show project files');
  const item = (path: string) => '[data-project-path="' + path + '"]';
  await page.evaluate(`(() => {
    const original = window.fetch;
    let resume;
    const gate = new Promise(resolve => { resume = resolve; });
    window.projectFileRequests = [];
    window.releaseProjectWatch = () => { window.fetch = original; resume(); };
    window.fetch = async (url, options) => {
      if (url === ${JSON.stringify('/api/agents/' + entry.id + '/project-files')}) {
        const { action } = JSON.parse(options.body);
        window.projectFileRequests.push(action);
        if (action === 'watch') await gate;
      }
      return original(url, options);
    };
  })()`);
  try {
    await click(toggle);
    await wait(toggle + '[aria-pressed=true]');
    await wait(item('docs') + '[aria-expanded=false]');
    assert.deepEqual(await page.evaluate('window.projectFileRequests.slice(0, 2)'), ['list', 'watch']);
  } finally { await page.evaluate('window.releaseProjectWatch()'); }
  assert.equal(await page.evaluate("document.querySelector('.project-tree > li').dataset.projectPath"), 'docs');
  assert.equal(await page.evaluate("document.querySelector('.project-tree [data-project-path=\"docs/Read me.md\"]')"), null);
  for (const noise of ['.git', '__pycache__', '.pytest_cache', 'node_modules']) {
    assert.equal(await page.evaluate('document.querySelector(' + JSON.stringify(item(noise)) + ')'), null);
  }
  await click('.project-explorer-toolbar input');
  await wait(item('.git'));
  await click('.project-explorer-toolbar input');
  await page.ready("!document.querySelector('[data-project-path=\".git\"]')");
  await wait(item('docs'));
  const key = (selector: string, value: string) => page.evaluate(`(() => {
    const item = document.querySelector(${JSON.stringify(selector)});
    item.focus();
    item.dispatchEvent(new KeyboardEvent('keydown', { key: ${JSON.stringify(value)}, bubbles: true, cancelable: true }));
  })()`);
  await key(item('docs'), 'ArrowRight');
  await wait(item('docs/Read me.md'));
  await key(item('docs'), 'ArrowRight');
  assert.equal(await page.evaluate('document.activeElement.dataset.projectPath'), 'docs/Read me.md');
  await key(item('docs/Read me.md'), 'Enter');
  await wait('.project-markdown h2');
  assert.equal(await page.evaluate("document.querySelector('#panel-tabs [aria-selected=true]').textContent"), 'Read me.md');
  assert.equal(await page.evaluate("document.querySelector('.project-markdown h2').textContent"), 'Synthetic Markdown');
  const active = '.feature-preview:not([hidden]) > .preview-body';
  const fillsPanel = async (selector: string) => {
    const dimensions = await page.evaluate<{ height: number; available: number; gap: number; panelOverflow: number; pageOverflow: string }>(`(() => {
      const panel = document.querySelector('#chat-files');
      const content = document.querySelector(${JSON.stringify(active + ' ' + selector)}).getBoundingClientRect();
      const body = document.querySelector('${active}').getBoundingClientRect();
      const root = document.documentElement;
      return { height: content.height, available: body.bottom - content.top, gap: panel.getBoundingClientRect().bottom - content.bottom,
        panelOverflow: panel.scrollHeight - panel.clientHeight, pageOverflow: getComputedStyle(root).overflow };
    })()`);
    assert.ok(dimensions.height > 0 && Math.abs(dimensions.height - dimensions.available) <= 1, JSON.stringify(dimensions));
    assert.ok(dimensions.gap <= 30, JSON.stringify(dimensions));
    assert.equal(dimensions.panelOverflow, 0);
    assert.equal(dimensions.pageOverflow, 'hidden');
  };
  await fillsPanel('.project-markdown');
  const sourceMode = active + ' .project-preview-controls button:first-child';
  const previewMode = active + ' .project-preview-controls button:nth-child(2)';
  await click(sourceMode);
  await wait(active + ' .project-code');
  assert.match(await page.evaluate<string>("document.querySelector('.project-code').textContent"), /1\n2\n3/);
  const openProjectFile = async (path: string) => {
    await page.evaluate("[...document.querySelectorAll('#panel-tabs [role=tab]')].find(tab => tab.textContent === 'Project files').click()");
    await wait(item(path));
    await click(item(path) + ' .project-tree-line');
  };
  await openProjectFile('schema.py');
  await wait(active + ' .project-source .hljs-keyword');
  const colors = await page.evaluate<string[]>(`(() => {
    const root = document.documentElement;
    const current = root.getAttribute('data-theme');
    const keyword = document.querySelector('${active} .hljs-keyword');
    const colors = ['light', 'dark'].map(theme => {
      root.setAttribute('data-theme', theme);
      return getComputedStyle(keyword).color;
    });
    if (current === null) root.removeAttribute('data-theme');
    else root.setAttribute('data-theme', current);
    return colors;
  })()`);
  assert.notEqual(...colors as [string, string]);
  assert.equal(await page.evaluate(`document.querySelector('${active} .project-source').textContent`),
    '# Synthetic schema\ndef measure():\n    return 42\n');
  assert.equal(await page.evaluate(`document.querySelector('${active} .project-line-numbers').textContent`), '1\n2\n3\n4');
  const viewport = (width: number) => page.command('Emulation.setDeviceMetricsOverride',
    { width, height: 840, deviceScaleFactor: 1, mobile: false });
  for (const language of ['zh-TW', 'en']) {
    await page.evaluate(`import('/i18n.js').then(({ setLocale }) => setLocale('${language}'))`);
    for (const width of [390, 1440]) {
      await viewport(width);
      await fillsPanel('.project-code');
    }
  }
  const panelWidth = () => page.evaluate<number>("document.querySelector('#chat-files').clientWidth");
  const beforeResize = await panelWidth();
  await key('#panel-splitter', 'ArrowLeft');
  assert.notEqual(await panelWidth(), beforeResize);
  await fillsPanel('.project-code');
  await openProjectFile('large.py');
  await wait(active + ' .project-code');
  assert.equal(await page.evaluate(`document.querySelector('${active} .project-source').children.length`), 0);
  assert.equal(await page.evaluate(`document.querySelector('${active} .project-source').textContent.length`), largeSource.length);
  for (const width of [390, 1440]) {
    await viewport(width);
    assert.deepEqual(await page.evaluate(`(() => {
      const code = document.querySelector('${active} .project-code');
      code.scrollTop = code.scrollLeft = 100;
      return [code.scrollTop, code.scrollLeft];
    })()`), [100, 100]);
    await fillsPanel('.project-code');
  }

  const original = active + ' .project-open-original';
  await openProjectFile('capped.txt');
  await wait(active + ' .project-code');
  assert.equal(await page.evaluate<number>(`document.querySelector('${active} .project-source').textContent.length`), cappedText.length);
  assert.match(await page.evaluate<string>(`document.querySelector('${active}').textContent`), /Showing the first 2 MiB/);
  await wait(original);
  // Office files get the slide, page or sheet view; a damaged Word file says why there is none (Word may or may not be installed).
  await openProjectFile('sample.docx');
  await wait(original);
  await page.ready(`document.querySelector('${active} .office-view')?.dataset.officeView === 'outline'`, 90_000);
  assert.match(await page.evaluate<string>(`document.querySelector('${active} .office-notice').textContent`),
    /could not read this file’s contents|password-protected or cannot be opened/);
  await openProjectFile('slides.pptx');
  await page.ready(`['layout', 'pdf'].includes(document.querySelector('${active} .office-view')?.dataset.officeView) &&
    document.querySelector('${active} .pdf-page-count')?.textContent === '/ 2'`, 120_000);
  await wait(original);
  if (await page.evaluate(`document.querySelector('${active} .office-view').dataset.officeView`) === 'layout') {
    assert.match(await page.evaluate<string>(`document.querySelector('${active} .slide-stage').textContent`), /Synthetic project slide[\s\S]*Project point/);
  }
  for (const width of [390, 1440]) {
    await viewport(width);
    await fillsPanel('.office-view');
  }
  await openProjectFile('report.xlsx');
  await wait(active + ' .sheet-table td');
  assert.deepEqual(await page.evaluate(`[...document.querySelectorAll('${active} .sheet-tab')].map(tab => tab.textContent)`), ['Synthetic sheet', 'Second']);
  assert.match(await page.evaluate<string>(`document.querySelector('${active} .sheet-table').textContent`), /Alpha.*1,234\.50/);
  await openProjectFile('table.csv');
  await wait(active + ' .sheet-table td');
  assert.match(await page.evaluate<string>(`document.querySelector('${active} .sheet-table').textContent`), /Synthetic.*42/);
  await openProjectFile(pdfName);
  const pdfFrame = active + ' iframe.project-pdf';
  await wait(pdfFrame);
  const streamURL = await page.evaluate<string>(`document.querySelector('${pdfFrame}').src`);
  assert.match(streamURL, /\/project-files\/content\//);
  const frameLoaded = async () => {
    const { frameTree } = await page.command<{ frameTree: { childFrames?: { frame: { url: string; mimeType: string } }[] } }>('Page.getFrameTree');
    return frameTree.childFrames?.some(({ frame }) => frame.url === streamURL && frame.mimeType === 'application/pdf') || undefined;
  };
  await until(frameLoaded);
  for (const [language, label] of [['zh-TW', '開啟原檔'], ['en', 'Open original']]) {
    await page.evaluate(`import('/i18n.js').then(({ setLocale }) => setLocale('${language}'))`);
    for (const width of [390, 1440]) {
      await viewport(width);
      assert.equal(await page.evaluate(`document.querySelector('${original}').textContent`), label);
      await fillsPanel('.project-pdf');
    }
  }
  await openProjectFile('oversized.pdf');
  await wait(original);
  assert.match(await page.evaluate<string>(`document.querySelector('${active}').textContent`), /52,428,801 bytes.*50 MiB/);
  await page.evaluate("import('/i18n.js').then(({ setLocale }) => setLocale('zh-TW'))");
  assert.match(await page.evaluate<string>(`document.querySelector('${active}').textContent`), /52,428,801 位元組.*50 MiB.*開啟原檔/);
  await page.evaluate("import('/i18n.js').then(({ setLocale }) => setLocale('en'))");

  await openProjectFile('docs/View page.html');
  await wait(active + ' .project-code');
  await wait(active + ' .project-source .hljs-tag');
  assert.match(await page.evaluate<string>(`document.querySelector('${active} .project-source').textContent`), /<script>/);
  assert.equal(await page.evaluate(`document.querySelector('${active} .project-source script')`), null);
  await click(previewMode);
  await wait(active + ' iframe[data-loaded=true]');
  await fillsPanel('iframe');
  const iframe = await page.evaluate<{ sandbox: string; source: string }>(`(() => {
    const frame = document.querySelector('${active} iframe');
    return { sandbox: frame.getAttribute('sandbox'), source: frame.srcdoc };
  })()`);
  assert.equal(iframe.sandbox, '');
  assert.match(iframe.source, /default-src 'none'; script-src 'none';.*img-src data:; base-uri 'none'; form-action 'none'/);
  assert.match(iframe.source, /<h2>Project HTML<\/h2>/);
  assert.match(iframe.source, /<img alt="project image" src="data:image\/png;base64,/);
  for (const alt of ['outside project', 'remote image', 'inline image', 'percent encoded separator']) {
    assert.ok(iframe.source.includes('<img alt="' + alt + '">'), alt);
  }
  assert.doesNotMatch(iframe.source, /<script|<form|<input|href=|target=/i);
  await openProjectFile('other.html');
  await wait(active + ' iframe[data-loaded=true]');
  assert.match(await page.evaluate<string>(`document.querySelector('${active} iframe').srcdoc`), /Preferred view/);
  await openProjectFile('docs/Read me.md');
  await wait(active + ' .project-code');
  await click(previewMode);
  await wait(active + ' .project-markdown h2');
  await click(toggle);
  await wait(toggle + '[aria-pressed=false]');
  assert.equal(await page.evaluate("document.querySelector('#chat-files').hidden"), true);

  const proposal = randomUUID();
  await db.assistantProjects!.stage(entry.id, proposal, 'workflow', 'local', [
    { path: 'existing.txt', before: createHash('sha256').update('Synthetic original').digest('hex'), after: Buffer.from('Synthetic approved') },
    { path: 'new.txt', before: null, after: Buffer.from('Synthetic new') },
    { path: 'empty.txt', before: null, after: Buffer.alloc(0) },
    { path: 'legacy.txt', before: null, after: Buffer.from('Café\n', 'latin1') },
  ]);
  await click(toggle);
  await wait(item('new.txt') + ' [data-marker=new]');
  assert.equal(await page.evaluate("document.querySelector('[data-marker=new]').textContent"), 'U');
  assert.equal(await page.evaluate("document.querySelector('[data-marker=new]').closest('.project-tree-line').hasAttribute('data-git')"), false);
  await click(projectRow + ' summary');
  await wait(projectRow + ' .project-rail-changes');
  await click(projectRow + ' .project-rail-changes');
  await wait('[data-project-change="' + proposal + '"]');
  await click('[data-project-change="' + proposal + '"]');
  await wait('#project-change-apply');
  assert.equal(await page.evaluate(`[...document.querySelectorAll('.project-unified-diff')].find(view =>
    view.querySelector('.project-diff-path').textContent === 'empty.txt')?.querySelector('.project-diff-note')?.textContent`),
    'Before · File absent');
  assert.equal(await page.evaluate(`[...document.querySelectorAll('h3')].find(heading =>
    heading.textContent === 'legacy.txt')?.nextElementSibling?.querySelector('section:last-child pre')?.textContent`),
    'This file is not UTF-8 text.');
  await click('#project-change-apply');
  await wait('#project-change-revert');
  await page.evaluate("[...document.querySelectorAll('#panel-tabs [role=tab]')].find(tab => tab.textContent === 'Project files').click()");
  await wait(item('existing.txt') + ' [data-marker=modified]');
  await wait(item('new.txt') + ' [data-marker=new]');
  assert.equal(readFileSync(join(explorerFolder, 'new.txt'), 'utf8'), 'Synthetic new');
  await click(item('sample.png') + ' .project-tree-line');
  await page.ready("document.querySelector('.project-preview-image')?.naturalWidth === 1");
  assert.match(await page.evaluate<string>("document.querySelector('.project-preview-image').src"), /\/project-files\/content\//);
  assert.equal(await page.evaluate(`(() => {
    const image = document.querySelector('${active} .project-preview-image').getBoundingClientRect();
    const body = document.querySelector('${active}').getBoundingClientRect();
    return image.width > 0 && image.height > 0 && image.right <= body.right && image.bottom <= body.bottom;
  })()`), true);
  assert.equal(await page.evaluate("document.querySelector('#panel-tabs [aria-selected=true]').textContent"), 'sample.png');
  // The narrow layout uses the shared full-width panel and retains its keyboard focus trap.
  await page.command('Emulation.setDeviceMetricsOverride', { width: 390, height: 840, deviceScaleFactor: 1, mobile: false });
  await page.ready("document.querySelector('#chat-files').getAttribute('aria-modal') === 'true'");
  assert.equal(await page.evaluate("Math.round(document.querySelector('#chat-files').getBoundingClientRect().width)"), 390);
  await click('#close-files');
  await wait(toggle + '[aria-pressed=false]');
  assert.equal(await page.evaluate('document.activeElement.id'), 'toggle-project-files');
  await page.command('Emulation.setDeviceMetricsOverride', { width: 1440, height: 940, deviceScaleFactor: 1, mobile: false });
  await click(projectRow + ' summary');
  await wait(projectRow + ' .project-rail-remove');
  await page.evaluate('window.confirm = () => true');
  await click(projectRow + ' .project-rail-remove');
  await page.ready(`!document.querySelector(${JSON.stringify(projectRow)})`);
  assert.equal(await page.evaluate("document.querySelector('#toggle-project-files').hidden"), true);
  assert.equal(db.assistantProjects!.view(entry.id), null);
  console.log('Project explorer and PDF iframe passed in Chromium (zh-TW/en at 390/1440 px). Text truncation, Office metadata, oversize message, URL images, and existing explorer flows passed.');
}

function largePreviewPDF() {
  const size = 20 * 1024 * 1024;
  const body = 'BT /F1 16 Tf 20 140 Td (Synthetic project PDF) Tj ET\n';
  const objects = [
    '<< /Type /Catalog /Pages 2 0 R >>',
    '<< /Type /Pages /Kids [3 0 R] /Count 1 >>',
    '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 300 180] /Contents 4 0 R /Resources << /Font << /F1 5 0 R >> >> >>',
    `<< /Length ${body.length} >>\nstream\n${body}endstream`,
    '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>',
  ];
  const build = (padding: number) => {
    let start = '%PDF-1.4\n';
    const offsets = ['0000000000 65535 f \n'];
    for (const [index, object] of objects.entries()) {
      offsets.push(String(start.length).padStart(10, '0') + ' 00000 n \n');
      start += `${index + 1} 0 obj\n${object}\nendobj\n`;
    }
    offsets.push(String(start.length).padStart(10, '0') + ' 00000 n \n');
    start += `6 0 obj\n<< /Length ${padding} >>\nstream\n`;
    const endStream = '\nendstream\nendobj\n';
    const end = `${endStream}xref\n0 7\n${offsets.join('')}trailer\n<< /Size 7 /Root 1 0 R >>\nstartxref\n${start.length + padding + endStream.length}\n%%EOF\n`;
    return Buffer.concat([Buffer.from(start), Buffer.alloc(padding, 0x20), Buffer.from(end)]);
  };
  const pdf = build(2 * size - build(size).length);
  assert.equal(pdf.length, size);
  return pdf;
}

async function verifyProjectPreviewHTTP(agent: string, revision: number, pdfName: string, pdf: Buffer, cappedText: string) {
  const api = await webAPI(server.pairURL());
  const endpoint = '/api/agents/' + agent + '/project-files';
  const post = (path: string, action = 'read') => api.post(endpoint, { action, path, revision });
  const read = async (path: string) => {
    const response = await post(path);
    const result = await response.json();
    assert.equal(response.status, 200, JSON.stringify(result).slice(0, 300));
    return result;
  };
  const media = await read(pdfName);
  assert.deepEqual(Object.keys(media).sort(), ['bytes', 'kind', 'mime', 'url']);
  assert.deepEqual([media.kind, media.bytes, media.mime], ['pdf', pdf.length, 'application/pdf']);
  const get = (url: string, range?: string) => fetch(api.origin + url, {
    headers: { cookie: api.cookie, ...(range && { range }) },
  });
  const full = await get(media.url);
  assert.equal(full.status, 200);
  assert.equal(full.headers.get('Content-Type'), 'application/pdf');
  assert.equal(full.headers.get('Content-Length'), String(pdf.length));
  assert.equal(full.headers.get('Accept-Ranges'), 'bytes');
  assert.equal(full.headers.get('X-Content-Type-Options'), 'nosniff');
  assert.equal(full.headers.get('Content-Disposition'), "inline; filename*=UTF-8''" + encodeURIComponent(pdfName));
  assert.match(full.headers.get('Content-Security-Policy') ?? '', /script-src 'none'; frame-ancestors 'self'/);
  assert.deepEqual(Buffer.from(await full.arrayBuffer()), pdf);
  for (const [range, first, last] of [['bytes=0-31', 0, 31], ['bytes=-256', pdf.length - 256, pdf.length - 1]] as const) {
    const partial = await get(media.url, range);
    assert.equal(partial.status, 206);
    assert.equal(partial.headers.get('Content-Range'), `bytes ${first}-${last}/${pdf.length}`);
    assert.deepEqual(Buffer.from(await partial.arrayBuffer()), pdf.subarray(first, last + 1));
  }
  const outsideRange = await get(media.url, `bytes=${pdf.length}-`);
  assert.equal(outsideRange.status, 416);
  assert.equal(outsideRange.headers.get('Content-Range'), `bytes */${pdf.length}`);
  assert.equal((await fetch(api.origin + media.url)).status, 401);
  assert.equal((await (await webAPI(server.pairURL())).get(media.url)).status, 403);
  const tampered = media.url.slice(0, -1) + (media.url.endsWith('0') ? '1' : '0');
  assert.equal((await get(tampered, 'bytes=0-31')).status, 403);
  assert.deepEqual(await read('capped.txt'), { kind: 'text', text: cappedText, truncated: true });
  assert.deepEqual(await read('oversized.pdf'), { kind: 'large', bytes: 50 * 1024 * 1024 + 1, limit: 50 * 1024 * 1024 });
  const sheets = await post('report.xlsx', 'render');
  const book = await sheets.json();
  assert.equal(sheets.status, 200, JSON.stringify(book).slice(0, 300));
  assert.equal(book.kind, 'sheets');
  const firstSheet = await get(book.workbook.sheets[0].url);
  assert.equal(firstSheet.headers.get('Content-Type'), 'application/json; charset=utf-8');
  assert.equal((await firstSheet.json()).rows[1].c[1][1], '1,234.50');
  assert.equal((await (await webAPI(server.pairURL())).get(book.workbook.sheets[0].url)).status, 403);
  const oversizedRender = await post('oversized.pptx', 'render');
  assert.equal(oversizedRender.status, 413);
  assert.equal((await oversizedRender.json()).errorDetail.code, 'project-preview-limit');
  const unsupportedRender = await post('capped.txt', 'render');
  assert.equal(unsupportedRender.status, 415);
  for (const action of ['read', 'open']) {
    const escape = await post('../outside.txt', action);
    assert.equal(escape.status, 400);
    assert.equal((await escape.json()).errorDetail.code, 'project-view-path');
  }
  const scope = join(explorerFolder, 'stream-scope');
  const outside = join(fixture, 'outside-stream');
  mkdirSync(scope);
  writeFileSync(join(scope, 'sample.pdf'), pdf);
  const scopedMedia = await read('stream-scope/sample.pdf');
  renameSync(scope, outside);
  symlinkSync(outside, scope, 'junction');
  try {
    assert.equal((await post('stream-scope/sample.pdf')).status, 404);
    assert.equal((await post('stream-scope/sample.pdf', 'open')).status, 404);
    assert.equal((await get(scopedMedia.url, 'bytes=0-31')).status, 404);
  } finally { rmdirSync(scope); }
  console.log('20 MiB PDF bytes, Range responses, pairing, text cap, oversize, traversal, and reparse rejection passed.');
}

async function verifyDevelopment() {
  let api = await webAPI(server.pairURL());
  const json = async (response: Response, expected = 200) => {
    const result = await response.json();
    assert.equal(response.status, expected, JSON.stringify(result));
    return result;
  };
  const main = (await json(await api.get('/api/agents/main'))).agent;
  const rejected = await json(await api.post('/api/agents/main', {
    action: 'edit', revision: main.revision, projectFolder: { path: project, confirm: true },
  }), 409);
  assert.equal(rejected.errorDetail.code, 'project-main-binding');
  await json(await api.post('/api/agents/main', { action: 'edit', revision: main.revision, delegationEnabled: true }));
  const route = '/api/agents/' + specialist;
  const { agent } = await json(await api.get(route));
  const workspace = agent.workspaces.find(({ isDefault }: { isDefault: boolean }) => isDefault).id;
  const sessions = route + '/workspaces/' + workspace + '/sessions';
  const workflowAction = async (operation: string, data: object = {}) =>
    json(await api.post('/api/capabilities/workflows/' + operation, { id: workflow, assistant: specialist, ...data }));
  const waitWorkflow = (id: string) => until(async () => {
    const run = await workflowAction('status', { run: id });
    if (run.status !== 'running') return run;
  }, 45_000);
  await workflowAction('import-aep-engineering');
  const preview = await waitWorkflow((await workflowAction('preview', { parameters: parameters(requirements.A) })).id);
  assert.equal(preview.status, 'succeeded', JSON.stringify(preview));
  await workflowAction('approve', { preview: preview.id });
  await workflowAction('enable', { enabled: true });

  const projectCard = '[data-project-agent="' + specialist + '"]';
  const openSession = async (selector: string) => {
    const previous = await page.evaluate<string | null>("localStorage.getItem('oep.activeSession')");
    await wait(selector);
    assert.equal(await page.evaluate(`document.querySelector(${JSON.stringify(selector)}).disabled`), false);
    await click(selector);
    await page.ready(`localStorage.getItem('oep.activeSession') && localStorage.getItem('oep.activeSession') !== ${JSON.stringify(previous)}`);
    return page.evaluate<string>("localStorage.getItem('oep.activeSession')");
  };
  const first = await openSession(projectCard + ' .project-rail-open');
  // A second conversation starts from the assistant's group in the conversation list.
  const second = await openSession('#sessions [data-agent-start][aria-label*="Synthetic project assistant"]');
  assert.notEqual(first, second);
  await click(projectCard + ' .project-rail-open');
  assert.equal(await page.evaluate("localStorage.getItem('oep.activeSession')"), second);
  const state = async (session: string) => json(await api.get(session + '/state'));
  const turn = async (session: string, text: string, expected: string) => {
    const id = randomUUID();
    await json(await api.post(session + '/turns', { id, text, attachments: [], workbook: false }), 202);
    using db = new DatabaseSync(join(root, 'web.sqlite'), { readOnly: true });
    const record = db.prepare('SELECT record FROM runs WHERE id=?');
    // Read the durable terminal state without polling upstream message history during admission.
    const terminal = await until(async () => {
      const stored = record.get(id)?.record;
      if (typeof stored !== 'string') return;
      const run = JSON.parse(stored);
      if (['verified', 'failed', 'cancelled', 'indeterminate'].includes(run.state)) return run;
    }, 41_000);
    assert.equal(terminal.state, 'verified', JSON.stringify(terminal));
    const latest = await state(session);
    assert.equal(latest.runs.find((run: { id: string }) => run.id === id)?.state, 'verified');
    assert.ok(latest.messages.some(({ text }: { text: string }) => text?.includes(expected)), JSON.stringify(latest.messages));
    return latest;
  };
  const proposal = async (id: string, tag: keyof typeof requirements) => {
    await waitForFixtureBroker(runtime.client, join(root, 'agents', specialist, 'model-work', id));
    const result = await turn(sessions + '/' + id, 'ATLAS-TURN-' + tag, 'Verified Atlas change ' + tag);
    const tools: { name: string; output: string }[] = result.messages.flatMap((item: { tools?: unknown[] }) => item.tools ?? []);
    const receipt = tools.find(item => item.name.endsWith(workflowTool));
    assert.ok(receipt, JSON.stringify(result.messages));
    const { run } = JSON.parse(receipt.output);
    const detail = await workflowAction('status', { run });
    assert.equal(detail.status, 'succeeded');
    assert.deepEqual(detail.outputs.commands.map(({ passed, count }: { passed: boolean; count: number }) => [passed, count]),
      [[true, 1], [true, 1]]);
    assert.match(detail.outputs.commands[0].report, /Ran 1 test/);
    assert.equal(detail.outputs.summary, requirements[tag]);
    const change = await json(await api.get(route + '/project-changes/' + run));
    assert.equal(change.files[0].before, measurement(1));
    assert.equal(change.files[0].after, measurement(tag === 'A' ? 2 : 3));
    return run as string;
  };
  const a = await proposal(first, 'A');
  const b = await proposal(second, 'B');
  assert.notEqual(a, b);
  assert.equal(readFileSync(moduleFile, 'utf8'), measurement(1));
  const changes = route + '/project-changes/';
  const applying = api.post(changes + a, { action: 'apply' });
  await until(async () => (await json(await api.get(changes + a))).state !== 'pending' || undefined, 5000);
  const overlap = await json(await api.post(changes + b, { action: 'apply' }), 409);
  assert.ok(['project-change-busy', 'project-file-conflict'].includes(overlap.errorDetail.code));
  assert.equal((await json(await applying)).state, 'applied');
  assert.equal(readFileSync(moduleFile, 'utf8'), measurement(2));
  await click(projectCard + ' summary');
  await wait(projectCard + ' .project-rail-changes');
  await click(projectCard + ' .project-rail-changes');
  await wait('[data-project-change="' + b + '"]');
  await click('[data-project-change="' + b + '"]');
  await wait('#project-change-apply');
  await click('#project-change-apply');
  await page.ready("document.querySelector('#chat-files').textContent.includes('Regenerate the proposal using the current file contents.')");
  await click('#project-change-regenerate');
  await page.ready(`[...document.querySelectorAll('.workflow-fields textarea, .workflow-fields input')].some(field => field.value === ${JSON.stringify(requirements.B)})`);
  await page.evaluate(`window.confirm = () => true;
    [...document.querySelectorAll('.workflow-preview button')].find(button => button.textContent === 'Run' && button.checkVisibility()).click();`);
  const regenerated = await until(async () => {
    const proposals = await json(await api.get(route + '/project-changes'));
    const latest = proposals.find(({ id, paths }: { id: string; paths: string[] }) => id !== a && id !== b && paths.includes('atlas.py'));
    return latest && waitWorkflow(latest.id);
  }, 45_000);
  assert.equal(regenerated.status, 'succeeded');
  assert.deepEqual(observations.at(-1), { requirement: requirements.B, before: measurement(2) });
  assert.equal((await json(await api.get(changes + regenerated.id))).files[0].before, measurement(2));

  {
    const { revision } = await json(await api.get('/api/agents'));
    const created = await json(await api.post('/api/agents', { revision, name: 'Synthetic reviewer' }), 201);
    reviewer = created.agent.id;
    const bound = await json(await api.post('/api/agents/' + reviewer, { action: 'edit', revision: created.agent.revision,
      projectFolder: { path: project, confirm: true } }));
    assert.equal(bound.agent.projectFolder.access, 'read');
    assert.equal(bound.agent.kind, 'bot');
  }
  const mainSession = await json(await api.post('/api/sessions', { agent: 'inspector' }), 201);
  await waitForFixtureBroker(runtime.client, join(root, 'model-work', mainSession.id));
  const mainRoute = '/api/sessions/' + mainSession.id;
  await turn(mainRoute, 'ATLAS-HANDOFF', 'Atlas review requested.');
  {
    using db = new DatabaseSync(join(root, 'web.sqlite'), { readOnly: true });
    const receipt = db.prepare("SELECT status FROM delegations WHERE target_agent_id=? AND status='succeeded'");
    await until(async () => receipt.get(reviewer), 35_000);
  }
  const handedOver = (await state(mainRoute)).delegations.find((item: { status: string }) => item.status === 'succeeded');
  assert.ok(handedOver);
  assert.equal(handedOver.targetAgentId, reviewer);
  assert.ok(handoffRead);
  {
    // The reviewer has done its part; release its read-only binding so the later handover steps see one assistant per folder.
    const { agent } = await json(await api.get('/api/agents/' + reviewer));
    await json(await api.post('/api/agents/' + reviewer, { action: 'edit', revision: agent.revision, projectFolder: null }));
  }
  assert.equal(readFileSync(moduleFile, 'utf8'), measurement(2));
  await page.evaluate('localStorage.setItem("oep.activeSession", ' + JSON.stringify(mainSession.id) + ')');
  await reload();
  await wait('[data-delegation]');
  await click('#toggle-sidebar');
  await until(async () => {
    const { workbenchSettings } = await json(await api.get('/api/bootstrap'));
    return !workbenchSettings.sidebarExpanded && workbenchSettings.htmlPreview || undefined;
  }, 12_000);

  await server.close();
  await runtime.stop();
  runtime = await start();
  server = await startAdapter(root, runtime, () => {});
  api = await webAPI(server.pairURL());
  await page.command('Page.navigate', { url: server.pairURL() });
  await wait('#sidebar-icons #open-settings');
  assert.equal(await page.evaluate("document.querySelector('#toggle-sidebar').getAttribute('aria-expanded')"), 'false');
  assert.equal((await json(await api.get('/api/bootstrap'))).workbenchSettings.htmlPreview, true);
  await click('#toggle-sidebar');
  await wait('[data-project-agent="' + specialist + '"] .project-rail-open');
  await page.evaluate("localStorage.setItem('oep.locale', 'en')");
  await reload();
  const reopenedA = await state(sessions + '/' + first);
  const reopenedB = await state(sessions + '/' + second);
  for (const [sessionState, tag, run] of [[reopenedA, 'A', a], [reopenedB, 'B', b]]) {
    assert.ok(sessionState.messages.some(({ text }: { text: string }) => text?.includes('Verified Atlas change ' + tag)));
    assert.ok(sessionState.messages.some(({ text }: { text: string }) => text?.includes('ATLAS-TURN-' + tag)));
    assert.ok(!JSON.stringify(sessionState.messages).includes('ATLAS-TURN-' + (tag === 'A' ? 'B' : 'A')));
    assert.match((await workflowAction('status', { run })).outputs.commands[1].report, /Ran 1 test/);
    assert.equal((await json(await api.get(changes + run))).files[0].before, measurement(1));
  }
  await turn(sessions + '/' + second, 'ATLAS-RESUME', 'Atlas resumed.');
  assert.equal(readFileSync(moduleFile, 'utf8'), measurement(2));
  console.log('Project entry, two Atlas sessions, unittest receipts, write conflict, regeneration, read-only handoff, and restart passed in Chromium.');
}

async function verifyHandover() {
  using db = new DatabaseSync(join(root, 'web.sqlite'));
  // Seed a legacy Main binding while retaining the ACL granted to the synthetic folder.
  const binding = db.prepare('SELECT identity FROM assistant_project_folders WHERE agent_id=?').get(specialist);
  assert.ok(binding);
  assert.equal(db.prepare("UPDATE assistant_project_folders SET agent_id='main' WHERE agent_id=?").run(specialist).changes, 1);
  await reload();
  const api = await webAPI(server.pairURL());
  const { revision } = await (await api.get('/api/agents')).json();
  const named = db.prepare("SELECT name FROM agents WHERE id='main'").get()!;
  db.exec("UPDATE agents SET name='' WHERE id='main'");
  let overlap: Response;
  try {
    overlap = await api.post('/api/agents', { revision, name: 'Synthetic Main overlap',
      projectFolder: { path: join(project, 'tests'), confirm: true } });
  } finally { db.prepare("UPDATE agents SET name=? WHERE id='main'").run(named.name); }
  assert.equal(overlap.status, 409);
  const { errorDetail } = await overlap.json();
  assert.equal(errorDetail.code, 'project-folder-owned-overlap');
  assert.equal(errorDetail.params.project, 'main');
  const labels = await page.evaluate<string[]>(`(async () => {
    const { serverText } = await import('/api.js');
    const { getLocale, setLocale } = await import('/i18n.js');
    const previous = getLocale();
    try {
      return ['en', 'zh-TW'].map(locale => {
        setLocale(locale);
        return serverText(${JSON.stringify(errorDetail)})();
      });
    } finally { setLocale(previous); }
  })()`);
  assert.match(labels[0], /“Main assistant”/);
  assert.match(labels[1], /「主智能體」/);
  await wait('#open-project-handover');
  await click('#open-project-handover');
  await wait('#project-handover-target');
  assert.equal(await selected('#project-handover-target'), specialist);
  await page.evaluate("window.confirm = () => true; document.getElementById('project-handover-submit').click()");
  await page.ready("!document.querySelector('#project-handover-submit') && document.querySelector('#settings-status').textContent.length > 0");
  const owners = db.prepare("SELECT agent_id FROM assistant_project_folders WHERE identity=? AND access='write'")
    .all(binding.identity).map(({ agent_id }) => agent_id);
  assert.deepEqual(owners, [specialist]);
  assert.equal(db.prepare("SELECT agent_id FROM assistant_project_folders WHERE agent_id='main'").get(), undefined);
  const record = db.prepare('SELECT source_agent_id, target_agent_id FROM assistant_project_handovers WHERE binding_identity=?')
    .get(binding.identity);
  assert.equal(record?.source_agent_id, 'main');
  assert.equal(record?.target_agent_id, specialist);
  console.log('Legacy Main binding handed over through the Project entry after restart.');
}
