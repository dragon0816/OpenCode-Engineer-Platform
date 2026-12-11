import assert from 'node:assert/strict';
import { createHash, randomUUID } from 'node:crypto';
import { appendFileSync, copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmdirSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { DatabaseSync } from 'node:sqlite';
import { dirname, join, resolve } from 'node:path';
import { startAdapter } from '../../apps/adapter/src/main.ts';
import { convertWorkbook } from '../../apps/adapter/src/runs/attachments.ts';
import { canonicalWorkspaceDirectory } from '../../apps/adapter/src/runs/workspace.ts';
import { gatewayAliases } from '../../apps/adapter/src/opencode/gateway.ts';
import { call } from '../../apps/adapter/src/opencode/client.ts';
import { TelegramApi } from '../../apps/adapter/src/telegram/poller.ts';
import type { Update } from '../../apps/adapter/src/telegram/inbox.ts';
import { verifyAgentWorkbench } from './agent-browser.ts';
import { verifyCapabilityWorkbench } from './capabilities-browser.ts';
import { verifyBenchmarkUploads, verifyComposerAttachments, verifyGitAttachments, verifyLocalReferences } from './composer-attachments-browser.ts';
import { verifyDictation } from './dictation-browser.ts';
import { verifyGatewayDictation } from './gateway-dictation-browser.ts';
import { startVoiceGateway, voiceAlias } from '../fixtures/voice-gateway.ts';
import { htmlReady, previewPDF, readerFixture, verifyDocumentPreviews } from './document-previews-browser.ts';
import { delegationExport, verifyDelegationWorkbench } from './delegation-browser.ts';
import { verifyExternalHelpersInBrowser } from './external-helpers-browser.ts';
import { dataDirectory } from './test-data.ts';
import { startRuntime } from '../../apps/launcher/src/runtime.ts';
import { until } from '../../scripts/phase0/probe-http.ts';
import { chromium } from './chromium.ts';
import { verifyGatewayModelsInBrowser } from './gateway-models-browser.ts';
import { verifyGatewaySettingsInBrowser } from './gateway-settings-browser.ts';
import { assertNativeDialogTextInThemes, assertUiTextInThemes } from './forbidden-shell-text.ts';
import { assertContrastInThemes } from './gui-contrast.ts';
import { assertWorkbenchFits, inLocales, selectLocale } from './gui-locales.ts';
import { mappingChecks } from './gui-mapping.ts';
import { completion, toolCall } from './synthetic-completion.ts';
import type { WireRequest } from './synthetic-completion.ts';
import { waitForFixtureBroker, webAPI } from './web-api.ts';
import { delegateTool, writeFileTool, writeWorkbookTool } from '../../apps/adapter/src/opencode/permissions.ts';
import { memoryHelper } from '../fixtures/external-helpers/memory-cli.ts';
import { subscriptionHelper } from '../fixtures/external-helpers/subscription.ts';
import { guardedFixtureDirectory } from '../project-test-directory.ts';
import { attachmentGitFixture } from '../fixtures/attachment-git.ts';

const real = process.argv.includes('--real');
const referencesRoot = !real && process.platform === 'win32'
  ? canonicalWorkspaceDirectory(guardedFixtureDirectory('oep-browser-reference-')) : undefined;
const referenceFixtures = referencesRoot && { picked: join(referencesRoot, 'picker-reference.csv'),
  pasted: join(referencesRoot, 'pasted-reference.json'), folder: join(referencesRoot, 'synthetic folder'),
  pdf: join(referencesRoot, 'reference-pdf.pdf'), html: join(referencesRoot, 'reference-report.html'),
  large: join(referencesRoot, 'oversized.csv'), unsupported: join(referencesRoot, 'unsupported.bin') };
let nativeSelection: string[] = [];
const captureGallery = process.env.OEP_CAPTURE_GUI_POLISH === '1';
const captureEnglish = process.env.OEP_CAPTURE_GUI_EN === '1';
const captureAgentManagement = process.env.OEP_CAPTURE_AGENT_MANAGEMENT === '1';
const captureOwnerRound2 = process.env.OEP_CAPTURE_OWNER_ROUND2 === '1';
assert.ok(!(real && (captureGallery || captureEnglish || captureAgentManagement || captureOwnerRound2)), 'The GUI gallery requires synthetic data');
const screenshotViewports = [[1440, 900, 'wide'], [390, 844, 'narrow']] as const;
const capturePanels = captureGallery || captureEnglish || process.env.OEP_CAPTURE_RIGHT_PANEL === '1';
const root = join(dataDirectory(), 'OEP 瀏覽器驗收');
mkdirSync(root);
const audit = mkdtempSync(join(root, 'launch-'));
mkdirSync(resolve('.phase0/tmp'), { recursive: true });
const gitFixtureRoot = referencesRoot ? mkdtempSync(join(resolve('.phase0/tmp'), 'git-')) : undefined;
const gitFixture = gitFixtureRoot ? attachmentGitFixture(join(gitFixtureRoot, 'source')) : undefined;
const profile = join(root, 'profile');
const downloads = join(audit, 'downloads');
const previewPdfPath = join(root, 'preview-report.pdf');
mkdirSync(profile);
mkdirSync(downloads);
if (!real) writeFileSync(previewPdfPath, previewPDF());
const sha256 = (bytes: Buffer) => createHash('sha256').update(bytes).digest('hex');
const asset = (name: string) => resolve('tests/fixtures/attachments', name);
const cases = [
  { name: 'marker.png', agent: 'inspector', expected: 'ORBIT-7349',
    prompt: 'Read the exact identifier printed in the attached synthetic screenshot. Reply with only the identifier.' },
  { name: 'marker.pdf', agent: 'inspector', expected: 'PRINT-2746',
    prompt: 'Read the exact identifier printed in the attached synthetic PDF. Reply with only the identifier.' },
  { name: 'table.xlsx', agent: 'workbook', expected: 'SYN-48B',
    prompt: 'Create an Excel file by copying the two tables in the attached synthetic workbook with their exact sheet names, cell values and types. The first row of each sheet is a table header. In the final reply identify the first Item from the first table.' },
] as const;
const sheets = [
  { name: '量測', rows: [['Item', 'Limit', 'Enabled'], ['SYN-48B', 12.5, true], ['SYN-61A', 0, false]] },
  { name: 'Notes', rows: [['Code', 'Comment'], ['R1', '合成資料'], ['R2', 'a,b']] },
];
let slowStarted = false;
let syntheticReadOnlyFile: string | undefined;
const pinged: string[] = [];
const aliases = ['synthetic-browser', gatewayAliases[1]] as const;
const settingsPages = [
  ['assistant', '智能體', ['#open-main-agent']],
  ['channels', '智能體與通道', ['#channel-accounts', '[data-channel-action=add]', '#channel-accounts button', '#delegation-budget-presets', '#delegation-budget-advanced']],
  ['appearance', '外觀', ['#theme', '#density', '#save-appearance', '#appearance-status']],
  ['model', '模型提供者', ['#default-alias', '#save-model', '#recheck-model', '#model-settings-status', '#model-credentials', '#model-health li',
    '#provider-list', '#recheck-providers', '#external-helper-settings fieldset button', '#external-helper-settings-status']],
  ['limits', '對話歷史', ['#limit-recentMessages', '#limit-historyBytes', '#limit-fields small', '#save-limits', '#limits-status']],
  ['projects', '專案與資料夾', ['#folder-project option', '#project-working-root', '#project-folder-list', '#project-folder', '#project-folder-form button[type=submit]', '#project-folder-status']],
  ['integrations', '整合', ['#knowledge-toolbox', '#atlas-url', '#knowledge-settings button[type=submit]', '#open-atlas', '#knowledge-settings-status', '#knowledge-configured', '#telegram-main-status', '#telegram-bi-status', '#telegram-configured', '.settings-advanced li']],
  ['host-grants', '本機工作台', ['#host-grant-list', '#settings-python-envs']],
  ['input', '輸入', ['#enable-microphone', '#microphone-settings-status']],
  ['mcp', '外部工具', ['#mcp-knowledge-status', '#mcp-knowledge-tools', '#mcp-open-knowledge-settings', '#settings-open-mcp']],
  ['runtime', '執行環境', ['#runtime-status', '#runtime-details dd:nth-of-type(2)', '#runtime-agent', '#runtime-fingerprints dd:nth-of-type(4)']],
  ['about', '關於', ['#about-details dd:nth-of-type(4)', '#about-details dd:nth-of-type(5) a', '#about-details dd:nth-of-type(6) a', '#about-status']],
] as const;
const settingsRows: Record<string, Record<string, string[]>> = {
  assistant: { 'assistant-link': ['#open-main-agent'] },
  channels: {
    channels: ['#channel-accounts', '[data-channel-action=add]', '#channel-accounts button'],
    'delegation-limit': ['#delegation-budget-presets', '#delegation-preset-standard', '#delegation-budget-advanced', '#budget-queueMs', '#save-delegation-budgets'],
  },
  appearance: {
    'appearance-theme': ['#settings-locale','#theme [value=system]', '#theme [value=light]', '#theme [value=dark]', '#density [value=comfortable]', '#density [value=compact]'],
    'appearance-save': ['#save-appearance', '#appearance-status'],
  },
  model: {
    'model-controls': ['#default-alias option', '#save-model', '#recheck-model', '#model-settings-status', '#model-filter', '#disable-models',
      '#model-count', '.model-favorite', '.model-up', '.model-down', '#model-health [role=switch]'],
    'model-status': ['#model-credentials', '#model-health li'],
    'model-gateway': ['#model-gateway-title', '#open-gateway-settings'],
    'model-providers': ['#provider-gateway', '#provider-codex_cli', '#provider-claude_code', '#provider-cursor_agent', '#provider-gemini_cli', '#provider-antigravity_cli',
      '#recheck-providers', '#providers-checked', '#provider-codex_cli-recheck', '#provider-claude_code-login',
      '#provider-cursor_agent-login', '#provider-gemini_cli-login'],
    'model-search': ['#gateway-search-default', '#exa-search-key', '#search-source-status', '#test-search', '#web-lookup-audit'],
  },
  limits: { limits: ['#limit-recentMessages', '#limit-historyBytes', '#limit-fields small', '#save-limits', '#limits-status'] },
  projects: { projects: ['#folder-project option', '#project-working-root', '#project-folder-list'] },
  integrations: {
    integration: ['#knowledge-toolbox', '#atlas-url', '#knowledge-settings button[type=submit]', '#open-atlas', '#knowledge-settings-status'],
    'integration-advanced': ['details summary', 'details li:nth-of-type(4)'],
    'integration-status': ['#knowledge-configured', '#telegram-main-status', '#telegram-bi-status', 'details #telegram-configured'],
  },
  'host-grants': {},
  input: { input: ['#enable-microphone', '#microphone-settings-status'] },
  mcp: { 'mcp-knowledge': ['#mcp-knowledge-status', '#mcp-knowledge-tools', '#mcp-open-knowledge-settings'], 'mcp-link': ['#settings-open-mcp'] },
  runtime: {
    runtime: ['#runtime-status', '#runtime-details dd:nth-of-type(2)', '#runtime-agent'],
    'runtime-advanced': ['details #runtime-fingerprints dd:nth-of-type(4)'],
  },
  about: { about: ['#about-details dd:nth-of-type(4)', '#about-details dd:nth-of-type(5) a', '#about-details dd:nth-of-type(6) a'] },
};
const syntheticKey = randomUUID();
const syntheticURL = 'http://example.invalid/v1';
const voiceGateway = real ? undefined : await startVoiceGateway();
voiceGateway?.available(false);
const delegationTargets: string[] = [];
let biAttachment: string;
const synthetic: typeof fetch = async (target, init) => {
  if (String(target) === `${syntheticURL}/models` && init?.method === 'GET') {
    return Response.json({ object: 'list', data: aliases.map((id) => ({ object: 'model', id })) });
  }
  const path = new URL(String(target)).pathname;
  if (voiceGateway && (path === '/v1/audio/transcriptions' || /^(?:\/v1)?\/model\/info$/.test(path))) {
    return fetch(voiceGateway.url + path, init);
  }
  const { model, messages, tools } = JSON.parse(String(init?.body)) as WireRequest;
  const user = JSON.stringify(messages.findLast((message) => message.role === 'user')?.content);
  assert.ok(!user.includes('Synthetic direct external chat'), 'Direct external turns bypass the Gateway');
  if (user.includes('Reply with exactly OEP-READY.')) {
    assert.equal(messages.length, 1);
    pinged.push(model);
    return Response.json({ choices: [{ message: { role: 'assistant', content: 'OEP-READY' }, finish_reason: 'stop' }] });
  }
  if (user.includes('SYNTHETIC_FOLDER_WRITE')) {
    const path = syntheticReadOnlyFile;
    assert.ok(path);
    if (messages.at(-1)?.role !== 'tool') {
      return completion(model, toolCall(0, 'call_folder_write', 'write', { path, content: 'SYNTHETIC_SHOULD_NOT_WRITE' }), 'tool_calls');
    }
    return completion(model, [{ role: 'assistant', content: '合成寫入檢查結束' }], 'stop');
  }
  if (user.includes('SYNTHETIC_REPLY_CONTEXT')) {
    assert.match(user, /BEGIN QUOTED MESSAGE/);
    assert.match(user, /合成量測摘要/);
    assert.match(user, /END QUOTED MESSAGE/);
    return completion(model, [{ role: 'assistant', content: '已核對合成引用' }], 'stop');
  }
  if (user.includes('SYNTHETIC_SPECIALIST_CHAT')) {
    assert.match(user, /資料查核/);
    assert.match(user, /保留來源引用/);
    return completion(model, [{ role: 'assistant', content: '已核對合成資料' }], 'stop');
  }
  const external = /Synthetic public coding task (?:zh-TW|en) (?:390|1440)/.exec(user);
  if (external) {
    assert.ok(!user.includes('publicInputId='));
    const attached = /Session attachment IDs in submission order: ([a-f\d-]{36})/.exec(user);
    assert.ok(attached);
    const reference = /Reference ([a-f\d-]{36}) · picker-reference\.csv/.exec(user);
    if (messages.at(-1)?.role !== 'tool') return completion(model, toolCall(0, 'call_external_helper', delegateTool,
      { specialistId: 'external-codex-cli', task: external[0], attachmentIds: reference ? [attached[1], reference[1]] : [attached[1]],
        requestKey: external[0] }), 'tool_calls');
    return completion(model, [{ role: 'assistant', content: '已接單。' }], 'stop');
  }
  if (user.includes('SYNTHETIC_DELEGATION_RESULTS') || user.includes('做成 BI 卡片')) {
    const count = messages.slice(messages.findLastIndex(({ role }) => role === 'user') + 1).filter(({ role }) => role === 'tool').length;
    const bi = user.includes('做成 BI 卡片');
    const target = bi ? (count === 0 && 'bi') : delegationTargets[count];
    if (target) {
      const task = bi ? '請將來源做成 BI 知識卡' : count ? 'SYNTHETIC_CHILD_WAIT' : 'SYNTHETIC_CHILD_EXPORT';
      return completion(model, toolCall(0, 'call_delegate_' + count, delegateTool,
        { specialistId: target, task, requestKey: 'task-' + count, ...(bi && { attachmentIds: [biAttachment] }) }), 'tool_calls');
    }
    return completion(model, [{ role: 'assistant', content: '已交辦' }], 'stop');
  }
  if (user.includes('SYNTHETIC_CHILD_EXPORT')) {
    if (messages.at(-1)?.role !== 'tool') {
      return completion(model, toolCall(0, 'call_report', writeFileTool, { name: 'measurement-summary.txt', content: delegationExport }), 'tool_calls');
    }
    return completion(model, [{ role: 'assistant', content: '量測項目已核對，摘要已整理。' }], 'stop');
  }
  if (user.includes('SYNTHETIC_CHILD_WAIT')) {
    const signal = init?.signal;
    if (!signal?.aborted) await new Promise<void>((resolve) => signal?.addEventListener('abort', () => resolve(), { once: true }));
    return completion(model, [{ role: 'assistant', content: '資料已整理。' }], 'stop');
  }
  if (user.includes('SYNTHETIC_DELEGATION_FOLLOWUP')) {
    assert.match(user, /Completed delegations from this conversation/);
    assert.match(user, /量測項目已核對/);
    assert.match(user, /fileIds/);
    return completion(model, [{ role: 'assistant', content: '已核對交辦結果' }], 'stop');
  }
  if (user.includes('SYNTHETIC_SLOW_WORKBOOK') && messages.at(-1)?.role !== 'tool') {
    assert.ok(tools?.some(tool => tool.function?.name === writeWorkbookTool));
    return completion(model, toolCall(0, 'call_cancelled_workbook', writeWorkbookTool, { content: JSON.stringify(sheets) }), 'tool_calls');
  }
  if (user.includes('SYNTHETIC_SLOW_TURN') || user.includes('SYNTHETIC_SLOW_WORKBOOK')) {
    slowStarted = true;
    const signal = init?.signal;
    assert.ok(signal);
    if (!signal.aborted) await new Promise<void>((resolve) => signal.addEventListener('abort', () => resolve(), { once: true }));
    return completion(model, [{ role: 'assistant', content: '合成慢速回覆' }], 'stop');
  }
  const item = cases.find((item) => user.includes(item.prompt));
  assert.ok(item);
  if (item.agent === 'workbook') {
    assert.match(user, /Row 2,SYN-48B,12.5,TRUE/);
    assert.ok(tools?.some(tool => tool.function?.name === writeWorkbookTool));
    if (!messages.slice(messages.findLastIndex((message) => message.role === 'user') + 1).some((message) => message.role === 'tool')) {
      const output = structuredClone(sheets);
      if (user.includes('SYNTHETIC_REVISION')) output[0].rows[1][1] = 13.5;
      return completion(model, toolCall(0, 'call_browser_xlsx', writeWorkbookTool, { content: JSON.stringify(output) }), 'tool_calls');
    }
  } else assert.ok(user.includes(readFileSync(asset(item.name)).toString('base64')));
  return completion(model, [{ role: 'assistant', content: item.agent === 'workbook'
    ? ['# 合成量測摘要', '- **回答問題**：讀取工作表', '  1. **建立 *合成結果***，使用 `**SYN-48B**`',
      '     - [**參考資料**](https://docs.invalid/reference)', '- _核對格式_，保留 \\* 字元', '',
      '| 項目 | 數值 |', '| --- | --- |', '| SYN-48B | 12.5 |', '', '```text', 'SYN-48B', '```',
      '<script>window.injected=1</script><img src=x onerror=window.injected=1> [測試](javascript:alert(1))'].join('\n')
    : item.expected }], 'stop');
};

console.log(JSON.stringify({ browser: real ? 'real' : 'synthetic', audit }));
const runtime = await startRuntime(audit, real ? undefined : {
  url: syntheticURL, key: syntheticKey, alias: aliases[0], aliases, fetch: synthetic, isolatedJob: true,
}, profile).catch(async error => { await voiceGateway?.close(); throw error; });
const fixtureBrokerReady = (sessionId: string) => waitForFixtureBroker(runtime.client, join(root, 'model-work', sessionId));
try {
  const stopping = Promise.withResolvers<void>();
  let stopRequests = 0;
  const syntheticBotToken = '83:' + randomUUID();
  const secondBotToken = '84:' + randomUUID();
  const inbox = new Map<number, Update[]>();
  const credentials = new Map<string, string>();
  const startTelegramSetup = (chat: string) => {
    const updates = inbox.get(83) ?? [];
    const id = updates.length + 1;
    updates.push({ update_id: id, message: { date: Math.floor(Date.now() / 1000) + 1,
      chat: { id: 17, type: chat }, from: { id: 17, is_bot: false, first_name: 'Sample Owner', username: 'SampleOwner' }, text: '/start' } });
    inbox.set(83, updates);
  };
  class SyntheticTelegram extends TelegramApi {
    private readonly id: number;
    constructor(value: string, id: number) { super(value); this.id = id; }
    override async call<T>(method: string, input: { offset?: number }): Promise<T> {
      if (method === 'getMe') return { id: this.id, is_bot: true, username: this.id === 83 ? 'SampleDataBot' : 'SampleAlertsBot' } as T;
      if (method === 'getUpdates') return (inbox.get(this.id) ?? []).filter(({ update_id }) => update_id >= (input.offset ?? 0)) as T;
      throw new Error('Unexpected synthetic Telegram request');
    }
  }
  if (referenceFixtures) {
    mkdirSync(referenceFixtures.folder);
    writeFileSync(referenceFixtures.picked, 'heading,column\nSynthetic,CSV\n');
    writeFileSync(referenceFixtures.pasted, '{"name":"Synthetic JSON preview"}');
    writeFileSync(referenceFixtures.pdf, previewPDF());
    copyFileSync(asset('preview-report.html'), referenceFixtures.html);
    writeFileSync(referenceFixtures.large, Buffer.alloc(20 * 1024 * 1024 + 1, 0x61));
    writeFileSync(referenceFixtures.unsupported, 'Synthetic file with an unsupported extension');
  }
  let helperSignedIn = true;
  const previewLaunches: string[] = [];
  const previewReads: string[] = [];
  if (!real) runtime.readPreviewPage = async (url) => {
    assert.equal(url, readerFixture);
    previewReads.push(url);
    return { url, title: 'Synthetic measurement procedure', fetchedAt: new Date(0).toISOString(), truncated: false,
      text: '# Synthetic measurement procedure\n\nUse the reference sample and record readings from points A and B.\n\n' +
        'Reference setup diagram\n\n## Acceptance criteria\n\nConfirm both readings fall between 12 and 13 dB.' };
  };
  let subscriptionLogin = false;
  const subscription = real ? undefined : subscriptionHelper(root, join(dirname(root), 'synthetic-subscription-profile'), undefined, { geminiKeys: true });
  const helper = real ? undefined : memoryHelper(root, undefined, () => subscriptionLogin ? subscription?.launcher : undefined);
  const web = await startAdapter(root, runtime, () => {
    stopRequests++;
    stopping.resolve();
  }, !real, undefined, real ? undefined : {
    readCredentials: (names) => Object.fromEntries(names.map((name) => [name, credentials.get(name)])),
    writeCredential(name, value) {
      if (value === null) credentials.delete(name);
      else credentials.set(name, value);
    },
    createApi: (value) => new SyntheticTelegram(value, Number(value.split(':', 1)[0])),
  }, real ? undefined : { executor: helper!.executor, intakeFixture: (provider) => subscriptionLogin ? undefined : provider === 'codex_cli'
    ? { installation: 'detected', login: helperSignedIn ? 'signedIn' : 'signedOut', version: '1.2.3' }
    : { installation: 'unknown', login: 'unknown' } }, undefined,
  referenceFixtures ? async () => nativeSelection : undefined,
  real ? undefined : {
    openPreviewBrowser: async (url) => { previewLaunches.push(url); },
    attachmentGit: gitFixture?.git,
  });
  try {
    const page = await chromium(join(root, 'chromium'));
    try {
      async function key(key: string, code: string, windowsVirtualKeyCode: number) {
        const text = key === 'Enter' ? '\r' : undefined;
        await page.command('Input.dispatchKeyEvent', { type: 'keyDown', key, code, windowsVirtualKeyCode, text });
        await page.command('Input.dispatchKeyEvent', { type: 'keyUp', key, code, windowsVirtualKeyCode });
      }
      const tab = () => key('Tab', 'Tab', 9);
      const enter = () => key('Enter', 'Enter', 13);
      const escape = () => key('Escape', 'Escape', 27);
      const reload = async (connection = '已連線') => {
        await page.evaluate('window.__beforeReload = true');
        await page.command('Page.reload');
        await page.ready(`window.__beforeReload !== true && document.querySelector('#connection').textContent === ${JSON.stringify(connection)} &&
          document.querySelector('#new-agent').disabled === false`);
      };
      const mousePoint = (selector: string) => page.evaluate<{ x: number; y: number }>(`(() => {
        const element = document.querySelector(${JSON.stringify(selector)});
        element.scrollIntoView({ block: 'nearest' });
        const { left, top, width, height } = element.getBoundingClientRect();
        return { x: left + width / 2, y: top + height / 2 };
      })()`);
      const click = async (selector: string, clickCount = 1) => {
        const point = await mousePoint(selector);
        for (const type of ['mousePressed', 'mouseReleased']) {
          await page.command('Input.dispatchMouseEvent', { type, ...point, button: 'left', clickCount });
        }
      };
      const selectSetting = (section: string) => page.evaluate(`(() => {
        const picker = document.querySelector('#settings-section');
        if (picker.checkVisibility()) {
          picker.value = ${JSON.stringify(section)};
          picker.dispatchEvent(new Event('change', { bubbles: true }));
          picker.focus();
        } else {
          const button = document.querySelector('#settings-nav [data-section="${section}"]');
          button.click();
          button.focus();
        }
        window.scrollTo(0, 0);
      })()`);
      const openMainAgent = async () => {
        await page.evaluate("document.querySelector('#agent-list [data-agent=main] .agent-row-open').click()");
        await page.ready("!document.querySelector('#agent-view').hidden && document.querySelector('#agent-panel-basic input')");
      };
      const openPanel = (id: string) => page.evaluate(`(() => {
        const menu = document.querySelector('#top-menu');
        if (!menu.open) document.querySelector('#top-menu-trigger').click();
        document.querySelector(${JSON.stringify('#' + id)}).click();
      })()`);
      const capture = async (name: string) => {
        const englishShot = captureEnglish && /^(conversation(?:-artifact)?|settings-appearance)-(?:light|dark)-(?:wide|narrow)$/.test(name);
        const attachmentTabs = name.startsWith('attachment-tabs-');
        if (attachmentTabs) await page.evaluate('document.activeElement.blur()');
        if (captureGallery || englishShot || attachmentTabs) await page.evaluate(`document.querySelectorAll('#messages .message :is(p, .message-quote)').forEach(paragraph => {
          if (!paragraph.hidden && paragraph.textContent.includes('window.injected=1')) {
            paragraph.dataset.galleryText = paragraph.textContent;
            paragraph.textContent = paragraph.textContent.split('\\n').filter(line => !line.includes('window.injected=1')).join('\\n');
            paragraph.hidden = !paragraph.textContent.trim();
          }
        })`);
        try {
          await page.evaluate('new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)))');
          const image = await page.command<{ data: string }>('Page.captureScreenshot', { format: 'png', captureBeyondViewport: false });
          const png = Buffer.from(image.data, 'base64');
          writeFileSync(join(audit, name + '.png'), png);
          if (captureGallery) writeFileSync(join('docs', 'validation', 'gui', name + '.png'), png);
          if (englishShot) {
            await selectLocale(page, 'en');
            const scroll = await page.evaluate<number>(`(() => {
              const messages = document.querySelector('#messages');
              const lastReply = [...messages.querySelectorAll('.message.assistant')].at(-1);
              const original = messages.scrollTop;
              if (${name.startsWith('conversation-') && name.endsWith('-narrow') && !name.includes('-artifact-')} && lastReply) {
                messages.scrollTop += lastReply.getBoundingClientRect().top - messages.getBoundingClientRect().top;
              }
              return original;
            })()`);
            try {
              await page.evaluate('new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)))');
              const { data } = await page.command<{ data: string }>('Page.captureScreenshot', { format: 'png', captureBeyondViewport: false });
              writeFileSync(join('docs', 'validation', 'gui', name + '-en.png'), Buffer.from(data, 'base64'));
            } finally {
              await page.evaluate(`document.querySelector('#messages').scrollTop = ${scroll}`);
            }
          }
        } finally {
          if (englishShot) await selectLocale(page, 'zh-TW');
          if (captureGallery || englishShot || attachmentTabs) await page.evaluate(`document.querySelectorAll('[data-gallery-text]').forEach(paragraph => {
            paragraph.textContent = paragraph.dataset.galleryText;
            paragraph.hidden = false;
            delete paragraph.dataset.galleryText;
          })`);
        }
      };
      await page.command('Page.addScriptToEvaluateOnNewDocument', {
        source: "Object.defineProperty(navigator, 'language', { get: () => 'en-US' });",
      });
      await page.command('Page.navigate', { url: web.pairURL() });
      await page.ready("!document.querySelector('#new-session')?.disabled && location.hash === ''");
      assert.equal(await page.evaluate("document.cookie.includes('oep_session')"), false);
      await page.ready("document.querySelector('#connection').textContent === '已連線'");
      // The OEP version is visible in the top-right identity block.
      await page.ready("/^v\\d+\\.\\d+\\.\\d+$/.test(document.querySelector('#top-version').textContent) && !document.querySelector('#top-version').hidden");
      assert.equal(await page.evaluate("document.documentElement.lang"), 'zh-TW');
      assert.equal(await page.evaluate("localStorage.getItem('oep.locale')"), null);
      await assertUiTextInThemes(page);
      if (!real) {
        const sections = ['rail-functions', 'rail-sessions', 'rail-assistants'];
        const collapsed = `[${sections.map((id) => JSON.stringify(id)).join(',')}].every(id => !document.getElementById(id).open)`;
        await tab();
        await page.ready("document.activeElement.id === 'toggle-sidebar'");
        for (const id of sections) {
          await tab();
          await page.ready(`document.activeElement === document.querySelector('#${id} > summary')`);
          await enter();
          await page.ready(`!document.getElementById('${id}').open`);
          if (id === 'rail-functions') assert.equal(await page.evaluate("document.querySelector('#open-capabilities').checkVisibility({ contentVisibilityAuto: true })"), false);
        }
        await page.ready(sections.map((id) => `localStorage.getItem('oep.${id}.open') === 'false'`).join(' && '));
        await reload();
        await page.ready("window.__beforeReload !== true && document.querySelector('#connection').textContent === '已連線'");
        assert.equal(await page.evaluate(collapsed), true);
        assert.equal(await page.evaluate("document.querySelector('#open-capabilities').checkVisibility({ contentVisibilityAuto: true })"), false);
        await tab();
        await page.ready("document.activeElement.id === 'toggle-sidebar'");
        await tab();
        await page.ready("document.activeElement === document.querySelector('#rail-functions > summary')");
        await enter();
        await tab();
        await page.ready("document.activeElement.id === 'open-chat'");
        await tab();
        await page.ready("document.activeElement.id === 'open-capabilities' && !document.activeElement.disabled");
        const reached = new Set<string>(['open-capabilities']);
        for (let index = 0; index < 32 && !reached.has('new-agent'); index++) {
          await tab();
          const focus = await page.evaluate<string>("document.activeElement.id || document.activeElement.parentElement.id");
          reached.add(focus);
          if (focus === 'rail-sessions' || focus === 'rail-assistants') await enter();
        }
        for (const id of ['open-jobs', 'open-settings', 'open-capabilities', 'session-search', 'new-session', 'new-agent']) assert.ok(reached.has(id), id);
        if (await page.evaluate("!document.querySelector('#open-review').hidden")) {
          assert.ok(reached.has('rail-plugins') && reached.has('open-review'));
          assert.equal(await page.evaluate("document.querySelector('#open-knowledge') === null"), true);
        }
        await verifyCapabilityWorkbench(page, root);
        const splitter = '#panel-splitter';
        const setViewport = async (width: number, height: number) => {
          await page.command('Emulation.setDeviceMetricsOverride', { width, height, deviceScaleFactor: 1, mobile: false });
          await page.ready(`innerWidth === ${width}`);
        };
        const panelWidth = () => page.evaluate<number>("document.querySelector('#chat-files').getBoundingClientRect().width");
        const splitterLimit = (end: 'min' | 'max') => page.evaluate<number>(
          `Number(document.querySelector('${splitter}').getAttribute('aria-value${end}'))`);
        const assertPanelWidth = async (width: number) => {
          assert.equal(await panelWidth(), width);
          assert.equal(await page.evaluate<number>(`Number(document.querySelector('${splitter}').getAttribute('aria-valuenow'))`), width);
        };
        const dragSplitter = async (endX: (startX: number) => number, width: number) => {
          const point = await mousePoint(splitter);
          const end = { ...point, x: endX(point.x) };
          assert.equal(await page.evaluate(`document.elementFromPoint(${point.x}, ${point.y})?.id`), 'panel-splitter');
          await page.command('Input.dispatchMouseEvent', { type: 'mousePressed', ...point, button: 'left', buttons: 1, clickCount: 1 });
          // Chromium can release pointer capture during a move with the default button.
          await page.command('Input.dispatchMouseEvent', { type: 'mouseMoved', ...end, button: 'left', buttons: 1 });
          await page.ready(`Number(document.querySelector('${splitter}').getAttribute('aria-valuenow')) === ${width}`);
          await assertPanelWidth(width);
          await page.command('Input.dispatchMouseEvent', { type: 'mouseReleased', ...end, button: 'left', clickCount: 1 });
        };
        await setViewport(1440, 900);
        assert.equal(await page.evaluate(`document.querySelector('${splitter}').checkVisibility()`), false);
        await openPanel('toggle-files');
        await page.ready(`document.querySelector('${splitter}').checkVisibility()`);
        assert.deepEqual(await page.evaluate(`(() => {
          const splitter = document.querySelector('${splitter}');
          return [splitter.getAttribute('role'), splitter.getAttribute('aria-orientation'),
            splitter.getAttribute('aria-label'), splitter.tabIndex, getComputedStyle(splitter).cursor];
        })()`), ['separator', 'vertical', '調整附加資料寬度', 0, 'col-resize']);
        const defaultWidth = await panelWidth();
        const minimumWidth = await splitterLimit('min');
        const maximumWidth = await splitterLimit('max');
        await dragSplitter((x) => x - 96, defaultWidth + 96);
        await dragSplitter(() => 1, maximumWidth);
        await dragSplitter(() => 1439, minimumWidth);
        assert.equal(await page.evaluate('document.activeElement.id'), 'panel-splitter');
        await key('ArrowLeft', 'ArrowLeft', 37);
        const steppedWidth = await panelWidth();
        assert.ok(steppedWidth > minimumWidth);
        await assertPanelWidth(steppedWidth);
        await key('ArrowRight', 'ArrowRight', 39);
        await assertPanelWidth(minimumWidth);
        await key('End', 'End', 35);
        await assertPanelWidth(maximumWidth);
        await key('Home', 'Home', 36);
        await assertPanelWidth(minimumWidth);
        await key('End', 'End', 35);
        await setViewport(901, 900);
        await page.ready(`Number(document.querySelector('${splitter}').getAttribute('aria-valuemax')) < ${maximumWidth}`);
        await assertPanelWidth(await splitterLimit('max'));
        assert.ok(await page.evaluate<number>("document.querySelector('#work-area').getBoundingClientRect().width") >= 360);
        await assertWorkbenchFits(page, '901px clamped side panel');
        await setViewport(1440, 900);
        await page.ready(`Number(document.querySelector('${splitter}').getAttribute('aria-valuemax')) === ${maximumWidth}`);
        await assertPanelWidth(maximumWidth);
        await click(splitter);
        await click(splitter, 2);
        await assertPanelWidth(defaultWidth);
        const savedPanelWidth = defaultWidth + 96;
        await dragSplitter((x) => x - 96, savedPanelWidth);
        for (const [width, height] of [[390, 844], [768, 1024], [1440, 900]]) {
          await setViewport(width, height);
          await page.ready(`document.querySelector('${splitter}').hidden === ${width <= 900}`);
          assert.equal(await page.evaluate(`document.querySelector('${splitter}').checkVisibility()`), width > 900);
          if (width > 900) await assertPanelWidth(savedPanelWidth);
          await assertWorkbenchFits(page, `${width}px with side panel open`);
        }
        await escape();
        await reload();
        await openPanel('toggle-files');
        await page.ready(`document.querySelector('${splitter}').checkVisibility()`);
        await assertPanelWidth(savedPanelWidth);
        await inLocales(page, async (locale) => {
          assert.equal(await page.evaluate(`document.querySelector('${splitter}').getAttribute('aria-label')`),
            locale === 'en' ? 'Resize side panel' : '調整附加資料寬度');
        });
        await click(splitter);
        await click(splitter, 2);
        await assertPanelWidth(defaultWidth);
        await escape();
        await page.command('Emulation.clearDeviceMetricsOverride');
        console.log('Verified side panel resizing, viewport limits, keyboard controls and reload persistence.');
        const audit = async (selector: string, scope = 'body') => {
          await page.evaluate(`document.querySelector(${JSON.stringify(selector)}).click()`);
          await assertUiTextInThemes(page, scope);
        };
        await assertContrastInThemes(page, [
          { selector: '#connection' }, { selector: '#session-title' }, { selector: '#messages .empty' },
          { selector: '#prompt' }, { selector: '#prompt', property: 'borderTopColor', against: '#drop' },
          { selector: '#top-menu-trigger', property: 'borderTopColor', against: '.top' },
        ]);
        await audit('#top-menu-trigger', '#top-menu');
        assert.equal(await page.evaluate("document.querySelector('#top-menu #stop') === null"), true);
        await assertContrastInThemes(page, [{ selector: '#toggle-files' }]);
        await page.evaluate("document.querySelector('#toggle-files').focus()");
        await escape();
        await page.ready("!document.querySelector('#top-menu').open && document.activeElement.id === 'top-menu-trigger'");
        await assertContrastInThemes(page, [{ selector: '#top-menu-trigger', property: 'outlineColor', against: '.top' }]);
        await audit('#open-settings', '#settings-view');
        await selectSetting('mcp');
        await audit('#settings-open-mcp', '#capability-mcp-panel');
        await page.ready("document.querySelector('#mcp-servers').children.length > 0");
        await audit('#mcp-add', '#mcp-editor');
        await assertContrastInThemes(page, [
          { selector: '#mcp-editor-title' }, { selector: '#mcp-editor [name=name]' },
          { selector: '#mcp-editor [name=name]', property: 'borderTopColor', against: '#mcp-editor' },
        ]);
        await audit('#mcp-add-credential', '#mcp-editor');
        await audit('#mcp-editor details > summary', '#mcp-editor');
        await audit('#mcp-cancel', '#capability-mcp-panel');
        await audit('#mcp-add', '#mcp-editor');
        await escape();
        await page.ready("!document.querySelector('#mcp-editor').open && document.activeElement.id === 'mcp-add'");
        await audit('#capability-share', '#capability-share-panel');
        await page.ready("!document.querySelector('#share-workspace').hasAttribute('aria-busy')");
        await click('#share-open-catalog');
        await page.ready("document.querySelector('#share-catalog-empty').textContent.includes('連結本機')");
        await assertUiTextInThemes(page, '#share-catalog-pane');
        await assertContrastInThemes(page, [{ selector: '#share-catalog-empty' }, { selector: '.share-availability' }]);
        // Restore the first settings section for the later navigation and reload checks.
        await audit('#open-settings', '#settings-view');
        await selectSetting('assistant');
        await audit('#close-settings', '#chat-view');
        await audit('#shortcuts summary', '#shortcuts');
        await page.evaluate("document.querySelector('#shortcuts').open = false");
        const noOverflow = (label: string) => assertWorkbenchFits(page, label);
        for (const [width, height] of [[390, 844], [768, 1024], [1440, 900]]) {
          const narrow = width < 800;
          await page.command('Emulation.setDeviceMetricsOverride', { width, height, deviceScaleFactor: 1, mobile: false });
          await page.ready(`innerWidth === ${width} && document.querySelector('#session-sidebar').hidden === ${narrow}`);
          for (const view of ['chat', 'settings', 'knowledge', 'jobs', 'review']) {
            await page.evaluate(`(() => {
              if (document.querySelector('#session-sidebar').hidden) document.querySelector('#toggle-sidebar').click();
              document.querySelector('#open-${view === 'knowledge' ? 'capabilities' : view}').click();
              if (${view === 'knowledge'}) document.querySelector('#capability-knowledge').click();
            })()`);
            await page.ready(`document.querySelector('#${view}-view').checkVisibility()`);
            assert.equal(await page.evaluate("document.querySelector('#session-sidebar').hidden"), narrow);
            await noOverflow(`${width} ${view}`);
            await assertUiTextInThemes(page, `#${view}-view`);
            if (view === 'settings') {
              assert.equal(await page.evaluate("document.querySelector('#settings-section').checkVisibility()"), narrow);
              for (const [section] of settingsPages) {
                await selectSetting(section);
                await noOverflow(`${width} ${section}`);
              }
              await selectSetting('assistant');
            }
            if (view === 'knowledge') {
              for (const name of ['overview', 'ask', 'quality', 'build']) {
                await page.evaluate(`document.querySelector('#knowledge-tab-${name}').click()`);
                await noOverflow(`${width} knowledge ${name}`);
              }
              await page.evaluate("document.querySelector('#knowledge-tab-overview').click()");
            }
          }
          await page.evaluate("document.querySelector('#open-chat').click(); document.querySelector('#top-menu').open = true");
          await noOverflow(`${width} workbench menu`);
          await page.evaluate("document.querySelector('#top-menu').open = false");
          if (narrow) {
            const targets = ['#toggle-sidebar', '#top-menu-trigger', '#pick', '#open-model-picker', '#send', '#shortcuts summary'];
            assert.deepEqual(await page.evaluate(`${JSON.stringify(targets)}.filter(selector => {
              const box = document.querySelector(selector).getBoundingClientRect();
              return box.width < 40 || box.height < 40 || box.left < 0 || box.right > innerWidth;
            })`), [], `${width} touch targets`);
            await openPanel('toggle-files');
            await page.ready(`document.querySelector('#chat-files').offsetWidth === ${width} &&
              document.querySelector('#chat-files').getAttribute('aria-modal') === 'true'`);
            await noOverflow(`${width} preview overlay`);
            await page.evaluate("document.querySelector('#close-files').click()");
          }
        }
        await page.command('Emulation.clearDeviceMetricsOverride');
      }
      await page.command('Page.setDownloadBehavior', { behavior: 'allow', downloadPath: downloads });
      let passed = 0;
      for (const item of cases) {
        const started = Date.now();
        let sessionID: string | undefined;
        let matched = false;
        let toolEvents = false;
        let artifact: { path: string; sha256: string } | undefined;
        let failure: string | undefined;
        let stage = 'create session';
        try {
          const previous = await page.evaluate<string>("document.querySelector('[aria-current=true]')?.dataset.session");
          assert.equal(await page.evaluate("document.querySelector('#agent, #workbook') === null"), true);
          await page.evaluate("document.querySelector('#new-session').click()");
          await page.ready(`document.querySelector('[aria-current=true]')?.dataset.session !== ${JSON.stringify(previous)} &&
            !document.querySelector('#pick').disabled`);
          sessionID = await page.evaluate<string>("document.querySelector('[aria-current=true]')?.dataset.session");
          stage = 'prepare tools';
          if (!real) await fixtureBrokerReady(sessionID);
          stage = 'upload fixture';
          if (item.name === 'marker.pdf') {
            const source = readFileSync(asset(item.name)).toString('base64');
            await page.evaluate(`(() => {
              const bytes = Uint8Array.from(atob(${JSON.stringify(source)}), (char) => char.charCodeAt(0));
              const dataTransfer = new DataTransfer();
              dataTransfer.items.add(new File([bytes], 'marker.pdf', { type: 'application/pdf' }));
              document.querySelector('#drop').dispatchEvent(new DragEvent('drop', { bubbles: true, dataTransfer }));
            })()`);
          } else {
            const { root } = await page.command<{ root: { nodeId: number } }>('DOM.getDocument');
            const { nodeId } = await page.command<{ nodeId: number }>('DOM.querySelector', { nodeId: root.nodeId, selector: '#file-input' });
            await page.command('DOM.setFileInputFiles', { nodeId, files: [asset(item.name)] });
          }
          await page.ready(`document.querySelector('#attachments').textContent.includes(${JSON.stringify(item.name)}) &&
            document.querySelector('#attachments input')?.checked`);
          if (item.agent === 'workbook') assert.match(await page.evaluate<string>("document.querySelector('#attachments').textContent"), /CSV/);
          stage = 'submit and complete turn';
          await page.evaluate(`document.querySelector('#prompt').value = ${JSON.stringify(item.prompt)};
            document.querySelector('#send').click()`);
          await page.ready("['已完成','這次處理未完成'].includes(document.querySelector('#progress').textContent)", 130_000);
          const progress = await page.evaluate<string>("document.querySelector('#progress').textContent");
          if (progress !== '已完成') throw new Error(await page.evaluate<string>("document.querySelector('#error').textContent"));
          stage = 'verify reply';
          matched = await page.evaluate<boolean>(`[...document.querySelectorAll('.message.assistant')].some(
            (item) => item.textContent.includes(${JSON.stringify(item.expected)}))`);
          assert.ok(matched, 'Expected fixture value missing from the browser reply');
          assert.equal(await page.evaluate("document.querySelector('.message.assistant > strong').textContent === document.querySelector('#top-agent').textContent"), true);
          if (item.agent === 'workbook') {
            stage = 'verify and download workbook';
            toolEvents = await page.evaluate<boolean>("document.querySelector('#activity').textContent.includes('工具完成')");
            assert.ok(toolEvents, 'Tool completion did not reach the browser');
            const manifest = await page.evaluate<{ bytes: number; sha256: string }>(`(async () => {
              const response = await fetch('/api/sessions/' + document.querySelector('[aria-current=true]')?.dataset.session + '/state');
              return (await response.json()).runs.at(-1).artifact;
            })()`);
            await page.evaluate("document.querySelector('#artifacts a').click()");
            const path = join(downloads, 'output.xlsx');
            await until(async () => existsSync(path) || undefined, 10_000);
            const bytes = readFileSync(path);
            artifact = { path, sha256: sha256(bytes) };
            assert.equal(artifact.sha256, manifest.sha256);
            assert.equal(bytes.length, manifest.bytes);
            assert.deepEqual(await convertWorkbook(bytes), await convertWorkbook(readFileSync(asset(item.name))));
          }
          passed++;
        } catch (error) {
          failure = stage + ' — ' + (error instanceof Error ? error.message.split('\n')[0] : 'Unknown failure');
        } finally {
          const record = { alias: runtime.alias, case: item.name, sessionID, matched, toolEvents, artifact, failure,
            elapsedMs: Date.now() - started, fixtureSha256: sha256(readFileSync(asset(item.name))) };
          appendFileSync(join(audit, 'browser-attempts.jsonl'), `${JSON.stringify(record)}\n`);
          console.log(JSON.stringify(record));
          const screenshot = await page.command<{ data: string }>('Page.captureScreenshot', { format: 'png' });
          writeFileSync(join(audit, `${item.name}.screenshot.png`), Buffer.from(screenshot.data, 'base64'));
        }
      }
      if (!real) {
        await page.ready("document.querySelector('.tool-card[data-status=done]') && !document.querySelector('#send').disabled");
        await page.command('Emulation.setDeviceMetricsOverride', { width: 390, height: 420, deviceScaleFactor: 1, mobile: false });
        await page.ready('innerWidth === 390 && innerHeight === 420');
        await page.evaluate("document.querySelector('#prompt').focus(); new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)))");
        const controls = await page.evaluate<{ selector: string; disabled: boolean; top: number; bottom: number; left: number; right: number }[]>(`
          ['#prompt', '#send'].map(selector => {
            const control = document.querySelector(selector);
            const { top, bottom, left, right } = control.getBoundingClientRect();
            return { selector, disabled: control.disabled, top, bottom, left, right };
          })`);
        assert.ok(controls.every(({ disabled, top, bottom, left, right }) => !disabled && top >= 0 && bottom <= 420 && left >= 0 && right <= 390),
          'The composer fits the remaining viewport: ' + JSON.stringify(controls));
        await page.command('Emulation.clearDeviceMetricsOverride');
        await page.ready('innerWidth > 900');
        const browserWidth = await page.evaluate<number>('innerWidth');
        for (const [width, height] of [[390, 844], [768, 1024], [1440, 900]]) {
          await page.command('Emulation.setDeviceMetricsOverride', { width, height, deviceScaleFactor: 1, mobile: false });
          await page.ready(`innerWidth === ${width}`);
          await assertWorkbenchFits(page, `${width} populated conversation`);
        }
        await page.command('Emulation.clearDeviceMetricsOverride');
        await page.ready(`innerWidth === ${browserWidth}`);
        const artifactButton = "#chat-resources button[data-file*='/artifacts/']";
        const artifactTab = "#panel-tabs [role=tab][aria-selected=true]";
        const visiblePreview = "#file-preview [role=tabpanel]:not([hidden])";
        const clickArtifact = () => page.evaluate(`document.querySelector(${JSON.stringify(artifactButton)}).click()`);
        assert.equal(await page.evaluate("document.querySelector('#chat-files').hidden && getComputedStyle(document.querySelector('#chat-files')).display === 'none'"), true);
        const wideContent = await page.evaluate<number>("document.querySelector('#work-area').getBoundingClientRect().width");
        await clickArtifact();
        await page.ready(`document.activeElement.matches('${artifactTab}') && document.querySelector('#file-preview table')`);
        await assertContrastInThemes(page, [
          { selector: artifactTab }, { selector: `${visiblePreview} td` },
          { selector: `${visiblePreview} td`, property: 'borderTopColor', against: visiblePreview },
        ]);
        assert.ok(await page.evaluate<number>("document.querySelector('#work-area').getBoundingClientRect().width") < wideContent);
        // A workbook is shown as sheet tabs in the panel, so it offers no browser view of the old text outline
        // (DECISIONS 2026-12-02 「Show PowerPoint, Word, Excel, CSV and Google links in the right panel」).
        assert.deepEqual(await page.evaluate(`[...document.querySelectorAll('${visiblePreview} .file-actions a')].map(link => [link.textContent, link.target, Boolean(link.download)])`),
          [['下載', '', true]]);
        await tab();
        await page.ready("document.activeElement.matches('.close-tab')");
        await enter();
        await page.ready(`document.querySelector('#chat-files').hidden && document.activeElement.matches(${JSON.stringify(artifactButton)})`);
        await enter();
        await page.ready("!document.querySelector('#chat-files').hidden");
        await escape();
        assert.equal(await page.evaluate(`document.querySelector('#chat-files').hidden && document.activeElement.matches(${JSON.stringify(artifactButton)})`), true);
        assert.equal(await page.evaluate("document.querySelector('#work-area').getBoundingClientRect().width"), wideContent);

        await page.command('Emulation.setDeviceMetricsOverride', { width: 390, height: 840, deviceScaleFactor: 1, mobile: false });
        await page.ready('innerWidth === 390');
        await clickArtifact();
        await page.ready(`(() => {
          const panel = document.querySelector('#chat-files');
          const bounds = panel.getBoundingClientRect();
          return panel.getAttribute('aria-modal') === 'true' && bounds.left === 0 && bounds.top === 0 &&
            bounds.width === innerWidth && bounds.height === innerHeight &&
            document.querySelector('#work-area').inert && document.querySelector('.navigation').inert;
        })()`);
        assert.equal(await page.evaluate("document.querySelector('#close-files').textContent"), '返回對話');
        await escape();
        assert.equal(await page.evaluate(`document.activeElement.matches(${JSON.stringify(artifactButton)}) && !document.querySelector('#work-area').inert`), true);
        if (capturePanels) {
          const originalTheme = await page.evaluate<string>('document.documentElement.dataset.theme');
          for (const [width, height, layout] of screenshotViewports) {
            await page.command('Emulation.setDeviceMetricsOverride', { width, height, deviceScaleFactor: 1, mobile: false });
            await page.ready(`innerWidth === ${width}`);
            for (const theme of ['light', 'dark']) {
              await page.evaluate(`(() => {
                document.documentElement.dataset.theme = '${theme}';
                document.activeElement.blur();
                const messages = document.querySelector('#messages');
                messages.scrollTop = messages.scrollHeight;
              })()`);
              await capture(`conversation-${theme}-${layout}`);
              await clickArtifact();
              await page.ready(`document.querySelector('${visiblePreview} table')`);
              await capture(`conversation-artifact-${theme}-${layout}`);
              await escape();
            }
          }
          await page.evaluate(`document.documentElement.dataset.theme = ${JSON.stringify(originalTheme)}`);
        }
        await page.command('Emulation.clearDeviceMetricsOverride');
        await page.ready("!matchMedia('(max-width: 800px)').matches");
        await openPanel('toggle-files');
        await clickArtifact();
        await page.ready(`document.querySelector('${visiblePreview} table')`);
        assert.deepEqual(await page.evaluate(`(() => {
          const close = document.querySelector('#close-files');
          const tab = document.querySelector('${artifactTab}');
          const strip = tab.closest('#panel-tabs');
          return { text: close.textContent, label: close.getAttribute('aria-label'),
            sameRow: Math.abs(close.getBoundingClientRect().top - strip.getBoundingClientRect().top) < 1,
            columns: strip.querySelectorAll('[role=tab]').length, border: getComputedStyle(tab).borderTopWidth,
            indicator: getComputedStyle(tab.parentElement).borderBottomWidth,
            closeOpacity: getComputedStyle(tab.nextElementSibling).opacity };
        })()`), { text: '×', label: '關閉附加資料', sameRow: true, columns: 2, border: '0px', indicator: '2px', closeOpacity: '1' });
        await capture('attachment-tabs-zh-TW');
        await page.evaluate(`(() => {
          const editor = document.querySelector('#prompt');
          editor.value = 'Draft with 合成資料';
          editor.dispatchEvent(new Event('input', { bubbles: true }));
          editor.focus();
          editor.setSelectionRange(2, 8);
          window.__languageTabs = [...document.querySelectorAll('#panel-tabs [role=tab]')];
        })()`);
        await click('#top-menu-trigger');
        await page.evaluate("document.querySelector('#menu-locale').focus()");
        await selectLocale(page, 'en', '#menu-locale');
        assert.equal(await page.evaluate(`(() => {
          const composer = document.querySelector('#prompt');
          const tabs = [...document.querySelectorAll('#panel-tabs [role=tab]')];
          return document.activeElement === composer && composer.value === 'Draft with 合成資料' &&
            composer.selectionStart === 2 && composer.selectionEnd === 8 &&
            !document.querySelector('#chat-view').hidden && !document.querySelector('#chat-files').hidden &&
            tabs.length === 2 && tabs.every((tab, index) => tab === window.__languageTabs[index]) &&
            tabs[0].textContent === 'Files' && tabs[1].getAttribute('aria-selected') === 'true' &&
            document.querySelector('#connection').textContent === 'Connected';
        })()`), true, 'Language switch preserves the view, tabs, draft, focus and selection');
        assert.equal(await page.evaluate("document.querySelector('#close-files').getAttribute('aria-label')"), 'Close details');
        await capture('attachment-tabs-en');
        await openPanel('open-notes');
        await openPanel('open-diff');
        await page.command('Emulation.setDeviceMetricsOverride', { width: 390, height: 840, deviceScaleFactor: 1, mobile: false });
        await page.ready(`(() => {
          const strip = document.querySelector('#panel-tabs');
          return innerWidth === 390 && strip.scrollWidth > strip.clientWidth && document.querySelector('#chat-files').matches('[aria-modal=true]');
        })()`);
        assert.equal(await page.evaluate("document.querySelector('#close-files').textContent"), 'Back to chat');
        assert.equal(await page.evaluate('document.documentElement.scrollWidth <= innerWidth'), true);
        await key('Home', 'Home', 36);
        await page.ready("document.activeElement.matches('#tab-files[aria-selected=true]') && document.querySelector('#panel-tabs').scrollLeft === 0");
        await key('ArrowRight', 'ArrowRight', 39);
        await page.ready(`document.activeElement.matches('${artifactTab}[id^=tab-preview-]')`);
        await key('ArrowLeft', 'ArrowLeft', 37);
        await page.ready("document.activeElement.matches('#tab-files[aria-selected=true]')");
        await key('End', 'End', 35);
        await page.ready(`(() => {
          const strip = document.querySelector('#panel-tabs');
          const tab = document.querySelector('#tab-diff[aria-selected=true]');
          return document.activeElement === tab && strip.scrollLeft > 0 &&
            tab.parentElement.getBoundingClientRect().right <= strip.getBoundingClientRect().right + 1;
        })()`);
        await key('Delete', 'Delete', 46);
        await page.ready("!document.querySelector('#tab-diff') && document.activeElement.matches('#tab-notes[aria-selected=true]')");
        await page.command('Emulation.clearDeviceMetricsOverride');
        await page.ready('innerWidth === ' + browserWidth);
        const errorLocales = await page.evaluate<string[]>(`import('/api.js').then(async ({ request, errorText }) => {
          try { await request('/api/projects/unknown/sessions'); }
          catch (error) {
            const message = errorText(error);
            const before = message();
            const select = document.querySelector('#settings-locale');
            select.value = 'zh-TW';
            select.dispatchEvent(new Event('change'));
            const after = message();
            select.value = 'en';
            select.dispatchEvent(new Event('change'));
            return [before, after];
          }
        })`);
        assert.deepEqual(errorLocales, ['Project not found.', '找不到專案。']);
        await reload('Connected');
        assert.equal(await page.evaluate("localStorage.getItem('oep.locale')"), 'en');
        assert.equal(await page.evaluate('document.documentElement.lang'), 'en');
        await click('#open-settings');
        await selectSetting('appearance');
        await page.evaluate("document.querySelector('#settings-locale').focus()");
        await selectLocale(page, 'zh-TW');
        await page.ready("document.activeElement.id === 'settings-locale' && document.querySelector('#settings-appearance h2').textContent === '外觀'");
        await selectSetting('assistant');
        await click('#close-settings');
        await page.ready("document.querySelectorAll('.tool-card').length === 1");
        await assertUiTextInThemes(page);
        assert.equal(await page.evaluate("document.querySelectorAll('.tool-card').length"), 1);
        await page.evaluate("document.querySelector('.tool-card summary').click()");
        assert.equal(await page.evaluate("document.querySelector('.tool-card').open"), true);
        assert.equal(await page.evaluate("/sample-hidden-value|Z:\\/synthetic/.test(document.querySelector('.tool-details').textContent)"), false);
        assert.equal(await page.evaluate("/oep-ticket-|_oep_transport_token/.test(document.querySelector('.tool-details').textContent)"), false);
        assert.equal(await page.evaluate("!!document.querySelector('#messages table') && !!document.querySelector('#messages pre code')"), true);
        await assertContrastInThemes(page, [
          { selector: '.message > div pre code' }, { selector: '.message td' },
          { selector: '.message td', property: 'borderTopColor' },
        ]);
        assert.equal(await page.evaluate("!window.injected && !document.querySelector('#messages script, #messages img, #messages a[href^=javascript]')"), true);
        for (const [width, height, layout] of screenshotViewports) {
          await page.command('Emulation.setDeviceMetricsOverride', { width, height, deviceScaleFactor: 1, mobile: false });
          await page.ready(`innerWidth === ${width}`);
          for (const locale of ['zh-TW', 'en'] as const) {
            await selectLocale(page, locale);
            assert.deepEqual(await page.evaluate(`(() => {
              const list = document.querySelector('.message.assistant > div > ul');
              const link = list?.querySelector('ol > li > ul > li > .reader-link');
              return [list?.querySelector(':scope > li > strong')?.textContent, list?.querySelector('ol strong em')?.textContent,
                list?.querySelector('ol code')?.textContent, link?.querySelector('strong')?.textContent,
                link?.dataset.readerUrl, link?.type, list?.querySelector(':scope > li > em')?.textContent, list?.lastElementChild.textContent];
            })()`), ['回答問題', '合成結果', '**SYN-48B**', '參考資料', 'https://docs.invalid/reference', 'button', '核對格式', '核對格式，保留 * 字元']);
            assert.equal(await page.evaluate("getComputedStyle(document.querySelector('.message.assistant > div > ul')).listStyleType"), 'disc');
            if (captureOwnerRound2 && (layout === 'wide' && locale === 'zh-TW' || layout === 'narrow' && locale === 'en')) {
              await page.evaluate(`document.querySelector('.message.assistant > div > ul').scrollIntoView({ block: '${layout === 'narrow' ? 'start' : 'center'}' })`);
              const { data } = await page.command<{ data: string }>('Page.captureScreenshot', { format: 'png', fromSurface: true });
              writeFileSync(resolve('docs/validation/gui', `owner-round2-markdown-${locale}-${layout}.png`), Buffer.from(data, 'base64'));
            }
          }
        }
        await page.command('Emulation.clearDeviceMetricsOverride');
        await selectLocale(page, 'zh-TW');
        await page.evaluate(`
          document.querySelector('.tool-card summary').click();
          document.documentElement.dataset.beforeToolReload = 'true';
        `);
        await reload();
        await page.ready("!document.documentElement.dataset.beforeToolReload && document.querySelectorAll('.tool-card').length === 1");
        await page.command('Network.enable');
        const network = { latency: 0, downloadThroughput: -1, uploadThroughput: -1 };
        await page.command('Network.emulateNetworkConditions', { ...network, offline: true });
        await page.command('Network.emulateNetworkConditions', { ...network, offline: false });
        await page.ready("document.querySelector('#connection').textContent === '已連線'");
        assert.equal(await page.evaluate("document.querySelectorAll('.tool-card').length"), 1);
        assert.equal(await page.evaluate("document.querySelector('.tool-card').open"), false);
        await page.evaluate("document.querySelector('[aria-current=true]').nextElementSibling.querySelector('summary').focus()");
        await page.command('Input.dispatchKeyEvent', { type: 'keyDown', key: 'Enter', code: 'Enter', windowsVirtualKeyCode: 13 });
        await page.command('Input.dispatchKeyEvent', { type: 'keyUp', key: 'Enter', code: 'Enter', windowsVirtualKeyCode: 13 });
        await page.ready("document.activeElement.dataset.action === 'rename'");
        await assertUiTextInThemes(page, '.session-list details[open]');
        await page.command('Input.dispatchKeyEvent', { type: 'keyDown', key: 'Tab', code: 'Tab', windowsVirtualKeyCode: 9 });
        await page.ready("document.activeElement.dataset.action === 'remove'");
        await page.command('Input.dispatchKeyEvent', { type: 'keyDown', key: 'Escape', code: 'Escape', windowsVirtualKeyCode: 27 });
        await page.ready("document.activeElement.tagName === 'SUMMARY' && !document.activeElement.parentElement.open");
        await assertNativeDialogTextInThemes(page, '.session-list [aria-current=true] + details [data-action=rename]', 'prompt');
        assert.equal(await page.evaluate("document.querySelector('[aria-current=true] time').textContent === '剛剛'"), true);
        const selected = await page.evaluate<string>("document.querySelector('[aria-current=true]')?.dataset.session");
        const longTitle = '合成量測報告與工作表輸出驗證'.repeat(4);
        await page.evaluate(`window.prompt = () => ${JSON.stringify(longTitle)};
          document.querySelector('[aria-current=true]').nextElementSibling.querySelector('[data-action=rename]').click()`);
        await page.ready(`document.querySelector('#session-title').textContent === ${JSON.stringify(longTitle)}`);
        assert.equal(await page.evaluate(`(() => {
          const title = document.querySelector('[aria-current=true] .session-name');
          return title.scrollWidth > title.clientWidth && getComputedStyle(title).textOverflow === 'ellipsis';
        })()`), true);
        await page.evaluate(`
          window.prompt = () => '合成會話';
          document.querySelector('[aria-current=true]').nextElementSibling.querySelector('[data-action=rename]').click();
        `);
        await page.ready("document.querySelector('#session-title').textContent === '合成會話'");
        await page.evaluate(`
          const search = document.querySelector('#session-search');
          search.value = '合成會話';
          search.dispatchEvent(new Event('input'));
        `);
        assert.equal(await page.evaluate("document.querySelectorAll('#sessions [data-session]').length"), 1);
        await page.evaluate("document.querySelector('#clear-session-search').click()");
        assert.equal(await page.evaluate("document.querySelectorAll('#sessions [data-session]').length"), cases.length);
        await page.ready("!document.querySelector('#save-appearance').disabled");
        await page.evaluate(`
          const theme = document.querySelector('#theme');
          theme.value = 'dark';
          theme.dispatchEvent(new Event('change'));
          document.querySelector('#density').value = 'compact';
          document.querySelector('#appearance-settings').requestSubmit();
        `);
        await page.ready("document.querySelector('#appearance-status').textContent === '已儲存'");
        await openMainAgent();
        await page.ready("!document.querySelector('#save-assistant').disabled");
        await page.evaluate(`
          document.querySelector('#assistant-name').value = '合成助理';
          document.querySelector('#assistant-introduction').value = '測試簡介';
          document.querySelector('#assistant-instructions').value = '使用繁體中文';
          document.querySelector('#assistant-settings').requestSubmit();
        `);
        await page.ready("document.querySelector('#settings-status').textContent === '已儲存'");
        await page.evaluate("document.documentElement.dataset.beforeSettingsReload = 'true'");
        await reload();
        await page.ready("Boolean(document.querySelector('#agent-list [data-agent=main]'))");
        await openMainAgent();
        await page.ready(`!document.documentElement.dataset.beforeSettingsReload &&
          document.querySelector('#assistant-name')?.value === '合成助理'`);
        assert.equal(await page.evaluate("document.querySelector('#assistant-introduction').value"), '測試簡介');
        assert.equal(await page.evaluate("document.querySelector('#assistant-instructions').value"), '使用繁體中文');
        await page.evaluate("document.querySelector('#close-agent').click()");
        await page.ready(`document.querySelector('[aria-current=true]')?.dataset.session === ${JSON.stringify(selected)} &&
          document.documentElement.dataset.theme === 'dark' && document.documentElement.dataset.density === 'compact' &&
          document.querySelector('#session-title').textContent === '合成會話'`);
        await page.evaluate(`
          document.querySelector('[aria-current=true]').nextElementSibling.querySelector('[data-action=remove]').click();
        `);
        await assertUiTextInThemes(page, '#remove-session-card');
        await assertContrastInThemes(page, [{ selector: '#remove-session-question' }, { selector: '#remove-session-card [value=accept]' }]);
        await escape();
        await page.ready("!document.querySelector('#remove-session-card').open && document.activeElement.matches('.session-list summary')");
        await page.evaluate(`
          document.querySelector('[aria-current=true]').nextElementSibling.querySelector('[data-action=remove]').click();
          document.querySelector('#remove-session-card [value=reject]').click();
        `);
        assert.equal(await page.evaluate("document.querySelector('[aria-current=true]')?.dataset.session"), selected);
        await page.ready(`fetch('/api/sessions/' + ${JSON.stringify(selected)} + '/action-decisions')
          .then(response => response.json()).then(rows => rows.some(row => row.decision === 'reject'))`);
        const other = await page.evaluate<string>(`(async () => {
          const { csrf } = await fetch('/api/bootstrap').then(response => response.json());
          const response = await fetch('/api/projects/secondary/sessions', { method: 'POST',
            headers: { 'Content-Type': 'application/json', 'X-OEP-CSRF': csrf }, body: JSON.stringify({ agent: 'inspector' }) });
          return (await response.json()).id;
        })()`);
        await reload();
        const otherRow = '[data-session="' + other + '"]';
        await page.ready(`document.querySelector(${JSON.stringify(otherRow)})`);
        await click(otherRow);
        await page.ready(`document.querySelector('[aria-current=true]')?.dataset.session &&
          document.querySelector('[aria-current=true]').dataset.session !== ${JSON.stringify(selected)} &&
          !document.querySelector('#pick').disabled`);
        assert.equal(await page.evaluate("document.querySelector('[aria-current=true]').dataset.session"), other);
        const selectedRow = '[data-session="' + selected + '"]';
        assert.ok(await page.evaluate(`document.querySelector(${JSON.stringify(otherRow)}).closest('ul').querySelector(${JSON.stringify(selectedRow)}) !== null`));
        assert.equal(await page.evaluate("document.querySelector('#session-title').textContent"), '新對話');
        await page.ready("document.querySelector('#attachments').querySelectorAll('input').length === 0");
        assert.equal(await page.evaluate("document.querySelector('#artifacts').querySelectorAll('a').length"), 0);
        const isolation = await page.evaluate<number[]>(`(async () => {
          const first = '/api/projects/default/sessions/';
          const second = '/api/projects/secondary/sessions/';
          const primary = ${JSON.stringify(selected)};
          const secondary = ${JSON.stringify(other)};
          const bootstrap = await fetch('/api/bootstrap').then(response => response.json());
          const request = (path, options) => fetch(path, options).then(response => response.status);
          const state = await fetch(first + primary + '/state').then(response => response.json());
          const run = state.runs.at(-1).id;
          return Promise.all([
            request(first + secondary + '/state'),
            request(second + primary + '/state'),
            request(second + primary + '/events'),
            request(second + primary + '/artifacts/' + run),
            request(second + primary + '/attachments', {
              method: 'POST', headers: { 'X-OEP-CSRF': bootstrap.csrf }, body: 'synthetic',
            }),
          ]);
        })()`);
        assert.deepEqual(isolation, [404, 404, 404, 404, 404]);
        await page.ready(`document.querySelector('[data-session="' + ${JSON.stringify(selected)} + '"]') !== null`);
        await page.evaluate(`document.querySelector('[data-session="' + ${JSON.stringify(selected)} + '"]').click()`);
        await page.ready("document.querySelector('#session-title').textContent === '合成會話'");
        await page.ready("document.querySelector('.tool-card')");
        await page.ready("!document.querySelector('#recheck-model').disabled && !document.querySelector('#save-limits').disabled");
        assert.deepEqual([...pinged].sort(), [...aliases].sort());
        await page.ready(`document.querySelector('#runtime-details').textContent.includes('v2.3.2') &&
          document.querySelector('#runtime-agent').textContent.includes(document.querySelector('#top-agent').textContent)`);
        const avatarBytes = readFileSync(asset('marker.png'));
        const oversized = Buffer.from(avatarBytes);
        oversized.writeUInt32BE(1025, 16);
        const apiChecks = await page.evaluate<{ statuses: number[]; visible: string }>(`(async () => {
          const { csrf } = await fetch('/api/bootstrap').then(response => response.json());
          const post = (path, data) => fetch(path, { method: 'POST', headers: {
            'Content-Type': 'application/json', 'X-OEP-CSRF': csrf,
          }, body: JSON.stringify(data) }).then(response => response.status);
          const session = '/api/sessions/' + ${JSON.stringify(selected)};
          const appearance = '/api/settings/appearance';
          const statuses = [];
          for (const avatar of [btoa('<svg xmlns="http://www.w3.org/2000/svg"></svg>'), btoa('bad signature'),
              ${JSON.stringify(oversized.toString('base64'))}, btoa('A'.repeat(91 * 1024)), ${JSON.stringify(avatarBytes.toString('base64'))}]) {
            statuses.push(await post(appearance, { theme: 'dark', density: 'compact', avatar }));
          }
          statuses.push(await post('/api/settings', { name: ${JSON.stringify(syntheticKey)}, introduction: '', instructions: '' }));
          statuses.push(await post('/api/settings/model', { alias: 'unknown-synthetic-alias' }));
          statuses.push(await post(session + '/model', { alias: 'unknown-synthetic-alias' }));
          statuses.push(await post('/api/settings/limits', { recentMessages: -1, historyBytes: 0 }));
          const responses = await Promise.all(['', '/appearance', '/avatar', '/model', '/limits', '/runtime']
            .map(suffix => fetch('/api/settings' + suffix).then(response => response.text())));
          return { statuses, visible: responses.join(' ') + document.documentElement.outerHTML };
        })()`);
        assert.deepEqual(apiChecks.statuses, [400, 400, 400, 400, 200, 400, 400, 400, 400]);
        for (const marker of [syntheticKey, syntheticURL, 'example.invalid']) assert.equal(apiChecks.visible.includes(marker), false);
        await reload();
        await page.ready("document.querySelector('.sidebar-assistant img')?.naturalWidth > 0 && document.querySelector('#messages .assistant-avatar img')?.naturalWidth > 0");
        await openMainAgent();
        await page.evaluate("document.querySelector('#avatar-reset').click(); document.querySelector('#assistant-settings').requestSubmit()");
        await page.ready("document.querySelector('#settings-status').textContent === '已儲存' && !document.querySelector('.sidebar-assistant img')");
        await page.evaluate("document.querySelector('#close-agent').click()");
        await page.evaluate("document.querySelector('#recheck-model').click()");
        await page.ready("document.querySelector('#model-settings-status').textContent === '已重新檢查'");
        await assertUiTextInThemes(page);
        assert.deepEqual(pinged.slice(2).sort(), [...aliases].sort());
        const traces = ['health.jsonl', 'gateway.jsonl', 'web-turns.jsonl'].map((name) =>
          readFileSync(join(audit, name), 'utf8')).join(' ');
        for (const marker of [syntheticKey, syntheticURL, 'example.invalid']) assert.equal(traces.includes(marker), false);
        await page.evaluate("document.querySelector('#recheck-model').click()");
        await page.ready("document.querySelector('#model-settings-status').textContent.includes('30 秒')");
        await page.evaluate(`
          document.querySelector('#default-alias').value = ${JSON.stringify(gatewayAliases[1])};
          document.querySelector('#model-settings').requestSubmit();
          document.querySelector('#open-chat').click();
          document.querySelector('#open-model-picker').click();
          document.querySelector('[data-model-choice="${gatewayAliases[1]}"]').click();
        `);
        await page.ready("document.querySelector('#session-model-status').textContent === '模型已切換' && document.querySelector('#model-settings-status').textContent === '已儲存'");
        // The settings page only bounds history now. A 5 s turn limit saved by 1.0.25 no longer applies: a slow turn
        // keeps running until the owner stops it (owner decision 2026-12-01).
        {
          using db = new DatabaseSync(join(root, 'web.sqlite'));
          db.prepare('INSERT INTO web_turn_limits VALUES (1, ?) ON CONFLICT(id) DO UPDATE SET settings = excluded.settings')
            .run(JSON.stringify({ recentMessages: 40, historyBytes: 262_144, toolCalls: 0, timeoutSeconds: 5, format: 2 }));
        }
        await page.evaluate(`
          document.querySelector('#limit-recentMessages').value = '30';
          document.querySelector('#limits-settings').requestSubmit();
        `);
        await page.ready("document.querySelector('#limits-status').textContent === '已儲存'");
        await reload();
        await page.ready(`document.querySelector('#composer-model-name').textContent === ${JSON.stringify(gatewayAliases[1])} &&
          document.querySelector('#default-alias').value === ${JSON.stringify(gatewayAliases[1])} &&
          document.querySelector('#limit-recentMessages')?.value === '30' && !document.querySelector('#limit-timeoutSeconds')`);
        await page.ready("!document.querySelector('#send').disabled");
        slowStarted = false;
        await page.evaluate(`
          document.querySelector('#prompt').value = 'SYNTHETIC_SLOW_TURN';
          document.querySelector('#composer').requestSubmit();
        `);
        await until(async () => slowStarted || undefined, 8_000);
        await new Promise(resolve => setTimeout(resolve, 7_000));
        assert.equal(await page.evaluate<boolean>("!document.querySelector('#cancel-turn').hidden && document.querySelector('#error').hidden"), true,
          'the slow turn is still running past the old 5 s limit');
        await page.evaluate("document.querySelector('#cancel-turn').click()");
        await page.ready("document.querySelector('#progress').textContent === '已停止這次處理' && !document.querySelector('#send').disabled");
        assert.equal(await page.evaluate<boolean>("document.querySelector('#error').hidden"), true);
        slowStarted = false;
        await page.evaluate(`
          document.querySelector('#limit-recentMessages').value = '40';
          document.querySelector('#limits-settings').requestSubmit();
        `);
        await page.ready("document.querySelector('#limits-status').textContent === '已儲存'");
        await page.command('Input.dispatchKeyEvent', { type: 'keyDown', key: ',', code: 'Comma', modifiers: 2, windowsVirtualKeyCode: 188 });
        await page.command('Input.dispatchKeyEvent', { type: 'keyUp', key: ',', code: 'Comma', modifiers: 2, windowsVirtualKeyCode: 188 });
        await page.ready("document.activeElement.id === 'settings-title'");
        await page.command('Input.dispatchKeyEvent', { type: 'keyDown', key: 'Tab', code: 'Tab', windowsVirtualKeyCode: 9 });
        await page.ready("document.activeElement.id === 'close-settings'");
        await page.command('Input.dispatchKeyEvent', { type: 'keyUp', key: 'Tab', code: 'Tab', windowsVirtualKeyCode: 9 });
        await page.command('Input.dispatchKeyEvent', { type: 'keyDown', key: 'Tab', code: 'Tab', windowsVirtualKeyCode: 9 });
        await page.ready("document.activeElement.dataset.section === 'assistant'");
        await page.evaluate("document.querySelector('[data-section=assistant]').click(); document.querySelector('#open-main-agent').click()");
        await page.ready("!document.querySelector('#agent-view').hidden && document.querySelector('#assistant-name')?.value === '合成助理'");
        await page.evaluate("document.querySelector('#assistant-name').value = '未儲存的名稱'");
        await assertNativeDialogTextInThemes(page, '#close-agent', 'confirm');
        await page.evaluate(`
          window.confirm = () => false;
          document.querySelector('#assistant-name').value = '未儲存的名稱';
          document.querySelector('#close-agent').click();
        `);
        assert.equal(await page.evaluate("document.querySelector('#settings-appearance').hidden"), true);
        await escape();
        assert.equal(await page.evaluate(`!document.querySelector('#agent-view').hidden &&
          !document.querySelector('#agent-panel-basic').hidden &&
          document.querySelector('#assistant-name').value === '未儲存的名稱'`), true);
        await page.evaluate("window.confirm = () => true; document.querySelector('#close-agent').click(); document.querySelector('[data-section=assistant]').focus()");
        await tab();
        await page.ready("document.activeElement.dataset.section === 'channels'");
        await tab();
        await page.ready("document.activeElement.dataset.section === 'appearance'");
        await page.command('Input.dispatchKeyEvent', { type: 'keyUp', key: 'Tab', code: 'Tab', windowsVirtualKeyCode: 9 });
        await page.command('Input.dispatchKeyEvent', { type: 'keyDown', key: ' ', code: 'Space', text: ' ', windowsVirtualKeyCode: 32 });
        await page.command('Input.dispatchKeyEvent', { type: 'keyUp', key: ' ', code: 'Space', windowsVirtualKeyCode: 32 });
        await page.ready("!document.querySelector('#settings-appearance').hidden");
        await openMainAgent();
        assert.equal(await page.evaluate("document.querySelector('#assistant-name').value"), '合成助理');
        await click('#agent-tab-ability');
        // Every assistant may produce Excel files, so the ability tab no longer has a workbook toggle.
        await page.ready("document.querySelector('#assistant-web-read')");
        assert.equal(await page.evaluate("document.querySelector('#assistant-workbook-write')"), null);
        const settings = await page.evaluate<{ agent: object }>(`(async () => {
          const { csrf } = await fetch('/api/bootstrap').then(response => response.json());
          return fetch('/api/agents/main', { headers: { 'X-OEP-CSRF': csrf } }).then(response => response.json());
        })()`);
        assert.equal(Object.hasOwn(settings.agent, 'workbookWrite'), false);
        await page.evaluate("document.querySelector('#open-settings').click()");

        assert.deepEqual(await page.evaluate(`[...document.querySelectorAll('#settings-nav button')]
          .map(button => [button.dataset.section, button.textContent])`), settingsPages.map(([section, title]) => [section, title]));
        const expectSetting = async (section: string, title: string) => {
          assert.deepEqual(await page.evaluate(`[...document.querySelectorAll('.settings-content > section:not([hidden])')]
            .map(panel => [panel.id, panel.querySelector('h2').textContent])`), [[`settings-${section}`, title]]);
          assert.deepEqual(await page.evaluate(`[...document.querySelectorAll('#settings-nav [aria-current="page"], #settings-section option[aria-current="page"]')]
            .map(entry => entry.dataset.section ?? entry.value)`), [section, section]);
        };
        await assertUiTextInThemes(page, '#settings-view');
        const mapping = mappingChecks(page, 'settings');
        await openMainAgent();
        await mapping.check('settings-assistant', '#agent-view', { selectors: ['#assistant-name', '#assistant-introduction', '#assistant-instructions', '#save-assistant', '#settings-status'] });
        await mapping.check('settings-assistant-advanced', '#agent-view', { selectors: ['#agent-tab-trigger', '#assistant-delegation:enabled', '#assistant-message-trigger:enabled'] });
        await mapping.check('settings-appearance-avatar', '#agent-view', { selectors: ['#avatar-file', '#avatar-reset', '#save-assistant', '#settings-status'] });
        await page.evaluate("document.querySelector('#open-settings').click()");
        for (const [section, title, controls] of settingsPages) {
          await click(`#settings-nav [data-section="${section}"]`);
          await expectSetting(section, title);
          if (section === 'channels') {
            await page.ready("document.querySelector('#budget-delegationsPerMessage')?.value === '3'");
            assert.equal(await page.evaluate("document.querySelector('#delegation-preset-standard').checked && !document.querySelector('#delegation-budget-advanced').open"), true);
            await page.evaluate(`
              document.querySelector('#delegation-budget-advanced').open = true;
              document.querySelector('#budget-delegationsPerMessage').value = '2';
              document.querySelector('#budget-delegationsPerMessage').dispatchEvent(new Event('input', { bubbles:true }));
              document.querySelector('#delegation-budgets').requestSubmit();
            `);
            await page.ready("document.querySelector('#delegation-budget-status').textContent === '已儲存'");
            assert.equal(await page.evaluate("document.querySelector('#budget-delegationsPerMessage').value"), '2');
          }
          if (section === 'integrations') {
            await page.ready(`[...document.querySelectorAll('#telegram-main-status, #telegram-bi-status')]
              .every(status => /^(已設定|未設定)$/.test(status.textContent))`);
          }
          if (section === 'mcp') await page.ready("document.querySelector('#mcp-knowledge-status').textContent !== ''");
          if (section === 'model') await page.ready("document.querySelectorAll('#provider-list [data-provider]').length === 6");
          await assertUiTextInThemes(page, `#settings-${section}`);
          await assertContrastInThemes(page, [
            { selector: `#settings-${section} h2` }, { selector: `#settings-${section} .settings-help` },
            { selector: '#close-settings', property: 'borderTopColor', against: '#settings-view' },
          ]);
          const disclosures = `#settings-${section} > details.settings-advanced`;
          await page.evaluate(`document.querySelectorAll('${disclosures}').forEach(details => { details.open = true; })`);
          await assertUiTextInThemes(page, `#settings-${section}`);
          for (const [row, selectors] of Object.entries(settingsRows[section])) {
            await mapping.check('settings-' + row, `#settings-${section}`, { selectors });
          }
          await page.evaluate(`document.querySelectorAll('${disclosures}').forEach(details => { details.open = false; })`);
          for (const control of controls) {
            assert.equal(await page.evaluate(`Boolean(document.querySelector(${JSON.stringify(`#settings-${section} ${control}`)}))`), true, control);
          }
        }
        await page.evaluate("document.querySelector('#close-settings').focus()");
        for (const [section, title] of settingsPages) {
          await tab();
          await page.ready(`document.activeElement.dataset.section === ${JSON.stringify(section)}`);
          await enter();
          await expectSetting(section, title);
        }
        assert.equal(await page.evaluate(`document.querySelector('.settings-heading').parentElement
          === document.querySelector('#work-area > #settings-view') &&
          document.querySelector('#chat-view').hidden && document.querySelector('#chat-files').hidden`), true);

        const settingFolder = realpathSync(mkdtempSync(join(dataDirectory(), 'setting-folder-')));
        await click('#settings-nav [data-section="projects"]');
        await page.evaluate(`document.querySelector('#project-folder').value = ${JSON.stringify(settingFolder)}`);
        await click('#project-folder-form button[type=submit]');
        await page.ready("document.querySelector('#project-folder-status').textContent === '已加入唯讀資料夾。'");
        await page.ready("document.querySelector('#project-folder-list li button')?.textContent === '移除'");
        await mapping.check('settings-project-folders', '#settings-projects', {
          selectors: ['#project-folder', '#project-folder-status'], labels: ['加入唯讀資料夾', '移除'],
        });
        await reload();
        await page.ready("document.querySelector('#connection').textContent === '已連線'");
        await click('#open-settings');
        await expectSetting('projects', '專案與資料夾');
        await page.ready("document.querySelector('#project-folder-list li button')?.textContent === '移除'");
        assert.equal(await page.evaluate(`document.querySelector('#project-read-folder option').value === ${JSON.stringify(settingFolder)}`), true);
        await click('#project-folder-list li button');
        await page.ready("document.querySelector('#project-folder-status').textContent === '已移除唯讀資料夾。'");
        await page.ready("!document.querySelector('#project-read-folder option')");
        mapping.finish();

        await page.command('Emulation.setDeviceMetricsOverride', { width: 390, height: 960, deviceScaleFactor: 1, mobile: false });
        assert.deepEqual(await page.evaluate(`[...document.querySelector('#settings-section').options]
          .map(option => [option.value, option.label])`), settingsPages.map(([section, title]) => [section, title]));
        assert.equal(await page.evaluate(`document.querySelector('#settings-section').checkVisibility() &&
          !document.querySelector('#settings-nav button').checkVisibility() &&
          document.querySelector('#settings-section').value === 'projects'`), true);
        await page.evaluate("document.querySelector('#close-settings').focus()");
        await tab();
        await page.ready("document.activeElement.id === 'settings-section'");
        await key('ArrowDown', 'ArrowDown', 40);
        await expectSetting('integrations', '整合');
        await assertUiTextInThemes(page, '#settings-view');
        await page.command('Emulation.clearDeviceMetricsOverride');
        await click('#settings-nav [data-section="appearance"]');

        const saveSettingsShots = captureGallery || process.env.OEP_CAPTURE_SETTINGS_PAGE === '1';
        const settingsPaths = ['#project-working-root', '#about-details dd:nth-of-type(2)'];
        const originalPaths = saveSettingsShots ? await page.evaluate<string[]>(`(() => {
          const syntheticPaths = ['工作資料夾 · C:/OEP/合成工作區', 'C:/OEP/合成資料'];
          return ${JSON.stringify(settingsPaths)}.map((selector, index) => {
            const element = document.querySelector(selector);
            const original = element.textContent;
            element.textContent = syntheticPaths[index];
            return original;
          });
        })()`) : [];
        const capturedSections = saveSettingsShots ? settingsPages.map(([section]) => section)
          : ['assistant', 'appearance', 'model', 'limits', 'runtime', 'integrations'];
        for (const [width, height, layout] of screenshotViewports) {
          await page.command('Emulation.setDeviceMetricsOverride', { width, height, deviceScaleFactor: 1, mobile: false });
          for (const theme of ['light', 'dark']) {
            await page.evaluate(`
              document.querySelector('#appearance-status').textContent = '';
              document.querySelector('#theme').value = ${JSON.stringify(theme)};
              document.querySelector('#appearance-settings').requestSubmit();
            `);
            await page.ready("document.querySelector('#appearance-status').textContent === '已儲存'");
            for (const section of capturedSections) {
              await selectSetting(section);
              assert.equal(await page.evaluate('document.documentElement.scrollWidth <= innerWidth'), true);
              const name = `settings-${section}-${theme}-${layout}`;
              await capture(name);
              if (saveSettingsShots && !captureGallery) copyFileSync(join(audit, name + '.png'), join('docs', 'validation', 'gui', name + '.png'));
            }
          }
        }
        if (saveSettingsShots) await page.evaluate(`${JSON.stringify(settingsPaths)}.forEach((selector, index) => {
          document.querySelector(selector).textContent = ${JSON.stringify(originalPaths)}[index];
        })`);
        await page.evaluate("document.querySelector('#open-chat').click()");
        await page.command('Emulation.clearDeviceMetricsOverride');
        const captureLayouts = async (running: boolean) => {
          for (const [width, height, layout] of screenshotViewports) {
            await page.command('Emulation.setDeviceMetricsOverride', { width, height, deviceScaleFactor: 1, mobile: false });
            assert.equal(await page.evaluate("document.documentElement.scrollWidth <= innerWidth"), true);
            if (layout === 'narrow') await page.ready("matchMedia('(max-width: 800px)').matches && document.querySelector('#session-sidebar').hidden");
            for (const theme of ['light', 'dark']) {
              await page.evaluate(`(() => {
                const theme = document.querySelector('#theme');
                theme.value = ${JSON.stringify(theme)};
                theme.dispatchEvent(new Event('change'));
              })()`);
              if (running) {
                await page.evaluate("document.querySelector('#messages').scrollTop = document.querySelector('#messages').scrollHeight; window.scrollTo(0, 0)");
                await capture(`running-${theme}-${layout}`);
              } else {
                if (layout === 'narrow') {
                  await page.evaluate("if (document.querySelector('#session-sidebar').hidden) document.querySelector('#toggle-sidebar').click()");
                  await page.ready("!document.querySelector('#session-sidebar').hidden");
                }
                await capture(`workbench-${theme}-${layout}`);
                if (layout === 'narrow') {
                  await page.evaluate("if (!document.querySelector('#session-sidebar').hidden) document.querySelector('#toggle-sidebar').click()");
                  await page.ready("document.querySelector('#session-sidebar').hidden");
                }
                await page.evaluate(`(() => {
                  const pane = document.querySelector('#messages');
                  const card = document.querySelector('.tool-card');
                  pane.scrollTop += card.getBoundingClientRect().top - pane.getBoundingClientRect().top - 110;
                  window.scrollTo(0, 0);
                })()`);
                if (!capturePanels) await capture(`conversation-${theme}-${layout}`);
                await page.evaluate(`(() => {
                  const pane = document.querySelector('#messages');
                  const card = document.querySelector('.tool-card');
                  card.open = true;
                  pane.scrollTop += card.getBoundingClientRect().top - pane.getBoundingClientRect().top - 5;
                  window.scrollTo(0, 0);
                })()`);
                await capture(`tools-expanded-${theme}-${layout}`);
                await page.evaluate("document.querySelector('.tool-card').open = false; window.scrollTo(0, 0)");
              }
            }
          }
        };
        await captureLayouts(false);
        await page.evaluate(`(() => {
          document.querySelector('#prompt').value = 'SYNTHETIC_SLOW_WORKBOOK';
          document.querySelector('#composer').requestSubmit();
        })()`);
        await until(async () => slowStarted || undefined, 8_000);
        await page.ready("!document.querySelector('#cancel-turn').hidden && document.querySelector('#send').hidden");
        await page.ready(String.raw`/已等候 [1-9]\d* 秒/.test(document.querySelector('#progress').textContent)`);
        await captureLayouts(true);
        await page.evaluate("document.querySelector('#cancel-turn').click(); document.querySelector('#cancel-turn').click()");
        await page.ready("document.querySelector('#progress').textContent === '已停止這次處理' && !document.querySelector('#send').disabled");
        const ledger = new DatabaseSync(join(root, 'web.sqlite'), { readOnly: true });
        try {
          const row = ledger.prepare("SELECT record FROM runs WHERE state = 'cancelled' AND json_extract(record, '$.mode') = 'web-workbook'").get();
          assert.ok(row);
          const run = JSON.parse(String(row.record));
          assert.equal(run.mode, 'web-workbook');
          assert.ok(existsSync(join(run.workspace, 'generated', run.id, 'workbook.json')));
          assert.equal(run.artifact, undefined);
          assert.equal((await runtime.client.session.get({ sessionID: run.sessionID }, call())).outcome, 'interrupted');
          const response = await page.evaluate(`(async () => {
            const root = '/api/sessions/' + ${JSON.stringify(selected)};
            const { csrf } = await fetch('/api/bootstrap').then(r => r.json());
            const cancel = await fetch(root + '/cancel-turn', { method: 'POST', headers: { 'Content-Type': 'application/json',
              'X-OEP-CSRF': csrf }, body: JSON.stringify({ id: ${JSON.stringify(run.id)} }) }).then(r => r.json());
            const download = await fetch(root + '/artifacts/' + ${JSON.stringify(run.id)});
            return [cancel.state, download.status];
          })()`);
          assert.deepEqual(response, ['cancelled', 404]);
        } finally { ledger.close(); }
        await page.evaluate(String.raw`(() => {
          const data = new DataTransfer();
          data.items.add(new File(['合成文字'], 'sample.txt', { type: 'text/plain' }));
          data.items.add(new File(['# 合成標題\n- 項目'], 'sample.md', { type: 'text/markdown' }));
          data.items.add(new File(['編號,備註\r\n' + Array.from({ length: 202 }, (_, i) => (i + 1) + ',"甲,乙"').join('\r\n')], 'sample.csv', { type: 'text/csv' }));
          data.items.add(new File([${JSON.stringify(readFileSync(asset('preview-report.html'), 'utf8'))}], 'sample.html', { type: 'text/html' }));
          window.addEventListener('message', event => { if (event.data === 'oep-preview-script') window.previewScript = true; });
          document.querySelector('#drop').dispatchEvent(new DragEvent('drop', { bubbles: true, dataTransfer: data }));
        })()`);
        await page.ready("document.querySelector('#attachments').textContent.includes('sample.html')");
        const previewAttachment = async (name: string) => {
          await page.evaluate(`(() => {
            document.querySelector('#panel-tabs [id^="tab-preview-"][aria-selected=true]')?.parentElement.querySelector('.close-tab').click();
            const row = [...document.querySelectorAll('#attachments li')].find(row => row.querySelector('label')?.textContent === ${JSON.stringify(name)});
            row.querySelector('button[aria-label^="預覽"]').click();
          })()`);
        };
        await openPanel('toggle-files');
        await openPanel('open-work');
        await page.evaluate("document.querySelector('#tab-files').click()");
        await page.ready("document.querySelector('#toggle-files').getAttribute('aria-expanded') === 'true'");
        await assertUiTextInThemes(page);
        await page.command('Input.dispatchKeyEvent', { type: 'keyDown', key: 'ArrowRight', code: 'ArrowRight', windowsVirtualKeyCode: 39 });
        await page.command('Input.dispatchKeyEvent', { type: 'keyUp', key: 'ArrowRight', code: 'ArrowRight', windowsVirtualKeyCode: 39 });
        await page.ready("document.activeElement.id === 'tab-work' && document.querySelector('#panel-runs').textContent.includes('已完成')");
        await assertUiTextInThemes(page, '#chat-files');
        await reload();
        await page.ready("document.querySelector('#connection').textContent === '已連線' && document.querySelector('#chat-files').hidden && !document.querySelector('#panel-tabs').children.length");
        await openPanel('open-work');
        await page.ready("document.querySelector('#tab-work').getAttribute('aria-selected') === 'true'");
        await page.ready("document.querySelector('#panel-jobs').textContent.includes('知識庫工作')");
        await assertUiTextInThemes(page);
        const summarizeJobs = (pending: number) => page.evaluate(`(() => {
          const fetchAPI = window.fetch;
          window.fetch = (path, options) => {
            if (path !== '/api/jobs') return fetchAPI(path, options);
            window.fetch = fetchAPI;
            return Promise.resolve(Response.json({
              jobs: [...Array.from({ length: ${pending} }, () => ({ completed: 1, review_status: 'pending' })),
                { completed: 0, expires: Date.now() + 10000 }],
              schedules: [{ state: 'paused' }],
            }));
          };
          document.querySelector('#tab-work').click();
        })()`);
        await summarizeJobs(1);
        await page.ready("document.querySelector('#panel-jobs').textContent.includes('待審核 1 筆、執行中 1 筆。排程：已暫停 1 筆')");
        await summarizeJobs(2);
        await page.ready("document.querySelector('#panel-jobs').textContent.includes('待審核 2 筆、執行中 1 筆。排程：已暫停 1 筆')");
        await page.evaluate("document.querySelector('#panel-jobs-link').click()");
        await page.ready("!document.querySelector('#jobs-view').hidden && document.activeElement.id === 'jobs-title'");
        await page.evaluate("document.querySelector('#open-jobs').click()");

        await openPanel('toggle-files');
        await page.evaluate("window.addEventListener('message', event => { if (event.data === 'oep-preview-script') window.previewScript = true; })");
        await page.ready("document.querySelector('#attachments').textContent.includes('sample.html')");
        await previewAttachment('sample.html');
        const htmlSource = htmlReady;
        await page.ready(htmlSource);
        assert.equal(await page.evaluate("!window.previewScript && document.querySelector('#file-preview iframe').getAttribute('sandbox') === ''"), true);
        await previewAttachment('sample.md');
        await page.ready("document.querySelector('#file-preview .preview-body')?.textContent.includes('合成標題')");
        // CSV and workbooks open in the sheet view: 200 rows first, more while scrolling, and one tab per sheet
        // (DECISIONS 2026-12-02 「Show PowerPoint, Word, Excel, CSV and Google links in the right panel」).
        await previewAttachment('sample.csv');
        await page.ready("document.querySelector('#file-preview .sheet-table')?.dataset.renderedRows === '200'", 60_000);
        await page.evaluate("(() => { const grid = document.querySelector('#file-preview .sheet-grid'); grid.scrollTop = grid.scrollHeight; })()");
        await page.ready("document.querySelector('#file-preview .sheet-table').dataset.renderedRows === '203'");
        assert.equal(await page.evaluate("document.querySelectorAll('#file-preview .sheet-table tbody tr[data-row]').length"), 203);
        await previewAttachment('table.xlsx');
        await page.ready("document.querySelectorAll('#file-preview .sheet-tab').length === 2", 60_000);
        await page.evaluate("[...document.querySelectorAll('#file-preview .sheet-tab')].find(tab => tab.textContent === 'Notes').click()");
        await page.ready("document.querySelector('#file-preview .sheet-table').textContent.includes('合成資料')");
        const { root: uploadDocument } = await page.command<{ root: { nodeId: number } }>('DOM.getDocument');
        const { nodeId: uploadInput } = await page.command<{ nodeId: number }>('DOM.querySelector',
          { nodeId: uploadDocument.nodeId, selector: '#file-input' });
        await page.command('DOM.setFileInputFiles', { nodeId: uploadInput, files: [asset('marker.png'), asset('marker.pdf'), previewPdfPath] });
        await page.ready("document.querySelector('#upload-status').textContent.includes('已上傳 3')");
        await page.evaluate(`(async () => {
          const canvas = document.createElement('canvas');
          canvas.width = 240;
          canvas.height = 120;
          const context = canvas.getContext('2d');
          context.fillStyle = '#254c61';
          context.fillRect(0, 0, 240, 120);
          context.fillStyle = 'white';
          context.font = '24px sans-serif';
          context.fillText('SYN-42', 30, 65);
          const blob = await new Promise(resolve => canvas.toBlob(resolve, 'image/jpeg'));
          const data = new DataTransfer();
          data.items.add(new File([blob], 'sample.jpg', { type: 'image/jpeg' }));
          document.querySelector('#drop').dispatchEvent(new DragEvent('drop', { bubbles: true, dataTransfer: data }));
        })()`);
        await page.ready("document.querySelector('#attachments').textContent.includes('sample.jpg')");
        const previews = [
          ['sample.txt', 'text', "document.querySelector('#file-preview pre')?.textContent === '合成文字'"],
          ['sample.md', 'markdown', "document.querySelector('#file-preview .preview-body')?.textContent.includes('合成標題')"],
          ['sample.csv', 'csv', "document.querySelector('#file-preview .sheet-table')?.dataset.renderedRows === '200'"],
          ['table.xlsx', 'xlsx', "document.querySelectorAll('#file-preview .sheet-tab').length === 2"],
          ['marker.png', 'png', "document.querySelector('#file-preview img')?.naturalWidth > 0"],
          ['sample.jpg', 'jpeg', "document.querySelector('#file-preview img')?.naturalWidth > 0"],
          ['marker.pdf', 'pdf', "document.querySelector('#file-preview .pdf-paper')?.dataset.rendered === '1'"],
          ['sample.html', 'html', htmlSource],
        ];
        for (const [name, , ready] of previews) {
          await previewAttachment(name);
          await page.ready(ready);
        }
        const openSourceReader = () => page.evaluate("document.querySelector(`.reader-link[data-reader-url='https://docs.invalid/reference']`).click()");
        assert.deepEqual(previewReads, []);
        await verifyDocumentPreviews(page, previewAttachment, openSourceReader, previewLaunches, previewReads);
        const panelLayouts = async (diff: boolean) => {
          for (const [width, height, layout] of screenshotViewports) {
            await page.command('Emulation.setDeviceMetricsOverride', { width, height, deviceScaleFactor: 1, mobile: false });
            await page.ready(`innerWidth === ${width}`);
            for (const theme of ['light', 'dark']) {
              await page.evaluate(`(() => {
                const theme = document.querySelector('#theme');
                theme.value = ${JSON.stringify(theme)};
                theme.dispatchEvent(new Event('change'));
                window.scrollTo(0, 0);
                document.querySelector('#chat-files').scrollTop = 0;
              })()`);
              if (layout === 'narrow') {
                await page.evaluate('new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)))');
                await page.ready("document.querySelector('#chat-files').getAttribute('aria-modal') === 'true'");
              }
              const screenshot = async (view: string) => {
                if (layout === 'narrow') {
                  await page.ready(`(() => {
                    const bounds = document.querySelector('#chat-files').getBoundingClientRect();
                    return bounds.height === innerHeight && bounds.width === innerWidth && bounds.top === 0 && bounds.left === 0;
                  })()`);
                }
                await capture(`right-panel-${view}-${theme}-${layout}`);
              };
              if (diff) {
                await screenshot('diff');
                continue;
              }
              await page.evaluate("document.querySelector('#panel-tabs [id^=tab-preview-]')?.parentElement.querySelector('.close-tab').click(); document.querySelector('#tab-files').click()");
              await screenshot('files');
              await openPanel('open-work');
              await page.ready("document.querySelector('#panel-jobs').textContent.includes('知識庫工作')");
              await screenshot('work');
              await page.evaluate("document.querySelector('#tab-files').click()");
              for (const [name, view, ready] of previews) {
                await previewAttachment(name);
                await page.ready(ready);
                await screenshot(view);
              }
            }
          }
        };
        if (capturePanels) await panelLayouts(false);
        const downloaded = await page.evaluate<{ href: string; hash: string }>(`(() => {
          const row = [...document.querySelectorAll('#attachments li')].find(row => row.textContent.includes('sample.txt'));
          const link = row.querySelector('a');
          link.click();
          return { href: link.getAttribute('href'), hash: row.querySelector('details button').title };
        })()`);
        const attachmentDownload = join(downloads, 'sample.txt');
        await until(async () => existsSync(attachmentDownload) || undefined, 10_000);
        assert.equal(sha256(readFileSync(attachmentDownload)), downloaded.hash);
        const foreign = downloaded.href.replace('/default/', '/secondary/').replace(selected, other);
        assert.deepEqual(await page.evaluate(`Promise.all([${JSON.stringify(foreign)}, ${JSON.stringify(foreign + '/preview')}]
          .map(url => fetch(url).then(response => response.status)))`), [404, 404]);
        const forbidden = await page.evaluate<number[]>(`(async () => {
          const { csrf } = await fetch('/api/bootstrap').then(response => response.json());
          const artifact = document.querySelector('#artifacts a').getAttribute('href')
            .replace('/default/', '/secondary/').replace(${JSON.stringify(selected)}, ${JSON.stringify(other)});
          const results = await Promise.all([
            fetch(artifact + '/preview'),
            fetch(${JSON.stringify(foreign)}, { method: 'POST', headers: {
              'Content-Type': 'application/json', 'X-OEP-CSRF': csrf
            }, body: '{}' }),
          ]);
          return results.map(response => response.status);
        })()`);
        assert.deepEqual(forbidden, [404, 404]);
        await assertNativeDialogTextInThemes(page, '#attachments', 'confirm', '移除');
        await page.evaluate(`(() => {
          window.confirm = () => true;
          [...document.querySelectorAll('#attachments li')].find(row => row.textContent.includes('sample.txt'))
            .querySelectorAll('.file-actions button')[1].click();
        })()`);
        await page.ready("!document.querySelector('#attachments').textContent.includes('sample.txt')");
        assert.equal(await page.evaluate(`fetch(${JSON.stringify(downloaded.href)}).then(response => response.status)`), 404);
        await page.evaluate(`(() => {
          const checkbox = [...document.querySelectorAll('#attachments label')].find(label => label.textContent === 'table.xlsx').querySelector('input');
          for (const selected of document.querySelectorAll('#attachments input:checked')) {
            if (selected !== checkbox) selected.click();
          }
          if (!checkbox.checked) checkbox.click();
          document.querySelector('#prompt').value = ${JSON.stringify(cases[2].prompt + ' SYNTHETIC_REVISION')};
          document.querySelector('#composer').requestSubmit();
        })()`);
        await page.ready("document.querySelectorAll('#artifacts a').length === 2", 130_000);
        await openPanel('open-diff');
        await page.evaluate("document.querySelector('#panel-diff button').click()");
        await page.ready("document.querySelector('#panel-diff').textContent.includes('1 個儲存格') && document.querySelectorAll('.changed-cell').length === 1");
        await assertContrastInThemes(page, [
          { selector: '#tab-diff' }, { selector: '.changed-cell del' }, { selector: '.changed-cell ins' },
          { selector: '#tab-diff', property: 'borderTopColor', against: '.panel-header' },
        ]);
        await assertUiTextInThemes(page);
        if (capturePanels) await panelLayouts(true);
        await page.evaluate("document.querySelector('#tab-diff').dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }))");
        assert.equal(await page.evaluate("document.activeElement.id === 'top-menu-trigger' && document.querySelector('#chat-files').hidden"), true);
        await page.evaluate(`
          const prompt = document.querySelector('#prompt');
          prompt.focus();
          prompt.value = '/';
          prompt.dispatchEvent(new Event('input'));
        `);
        await page.ready("!document.querySelector('#slash-palette').hidden && document.querySelectorAll('#slash-palette [role=option]').length === 8");
        await assertUiTextInThemes(page, '#slash-palette');
        await page.command('Input.dispatchKeyEvent', { type: 'keyDown', key: 'ArrowUp', code: 'ArrowUp', windowsVirtualKeyCode: 38 });
        await page.ready("document.querySelector('#slash-palette [aria-selected=true]').textContent.includes('/help')");
        await page.command('Input.dispatchKeyEvent', { type: 'keyDown', key: 'Enter', code: 'Enter', windowsVirtualKeyCode: 13 });
        await page.ready("document.querySelector('#command-toast').textContent.includes('/clear-search')");
        await assertUiTextInThemes(page, '#command-toast');
        await page.evaluate(`
          document.querySelector('#prompt').value = '/unknown';
          document.querySelector('#composer').requestSubmit();
        `);
        await page.ready("document.querySelector('#error').textContent.includes('無法辨識')");
        await assertUiTextInThemes(page, '#error');
        const referenceID = await page.evaluate<string>(`[...document.querySelectorAll('.message.assistant')]
          .find(message => message.textContent.includes('合成量測摘要')).dataset.id`);
        const referenceActions = `.message.assistant[data-id=${JSON.stringify(referenceID)}] .message-actions`;
        const referenceAction = (action: string) => `${referenceActions} [data-message-action=${action}]`;
        const pressed = (selector: string, value: boolean) =>
          `document.querySelector(${JSON.stringify(selector)})?.getAttribute('aria-pressed') === '${value}'`;
        const clickAction = (selector: string) => page.evaluate(`document.querySelector(${JSON.stringify(selector)}).click()`);
        await assertUiTextInThemes(page, referenceActions);
        await assertContrastInThemes(page, ['up', 'down', 'note', 'reply'].map(action => ({ selector: referenceAction(action) })));
        await page.evaluate(`
          window.annotationPrompts = 0;
          window.prompt = () => { window.annotationPrompts++; return null; };
          document.querySelector(${JSON.stringify(referenceAction('up'))}).focus();
        `);
        await enter();
        await page.ready(pressed(referenceAction('up'), true));
        await page.ready(`document.activeElement === document.querySelector(${JSON.stringify(referenceAction('up'))}) &&
          document.activeElement.matches(':focus-visible') && getComputedStyle(document.activeElement).outlineStyle === 'solid'`);
        await enter();
        await page.ready(pressed(referenceAction('up'), false));
        await tab();
        assert.equal(await page.evaluate(`document.activeElement === document.querySelector(${JSON.stringify(referenceAction('down'))})`), true);
        await enter();
        await page.ready(pressed(referenceAction('down'), true));
        await clickAction(referenceAction('up'));
        await page.ready(`${pressed(referenceAction('up'), true)} && ${pressed(referenceAction('down'), false)}`);
        await clickAction(referenceAction('down'));
        await page.ready(`${pressed(referenceAction('down'), true)} && ${pressed(referenceAction('up'), false)}`);
        await clickAction(referenceAction('down'));
        await page.ready(pressed(referenceAction('down'), false));
        await clickAction(referenceAction('note'));
        await page.ready(pressed(referenceAction('note'), true));
        assert.equal(await page.evaluate('window.annotationPrompts'), 0);
        await openPanel('open-notes');
        await page.ready("document.querySelector('#tab-notes')?.getAttribute('aria-selected') === 'true' && document.querySelector('#session-notes label')?.textContent.includes('合成量測摘要')");
        assert.equal(await page.evaluate(`(async () => {
          const csrf = (await fetch('/api/bootstrap').then(response => response.json())).csrf;
          const path = '/api/projects/default/sessions/' + ${JSON.stringify(selected)} + '/annotation';
          const post = (messageID, value) => fetch(path, { method: 'POST', headers: {
            'X-OEP-CSRF': csrf, 'Content-Type': 'application/json',
          }, body: JSON.stringify({ messageID, field: 'note', value }) });
          const legacy = await post(${JSON.stringify(referenceID)}, '合成筆記');
          const unselected = await post(document.querySelector('.message.user').dataset.id, '未選取的合成筆記');
          return legacy.ok && unselected.ok;
        })()`), true);
        await page.ready("document.querySelector('#session-notes').textContent.includes('合成筆記')");
        await page.ready("document.querySelectorAll('#session-notes input').length === 2");
        await assertUiTextInThemes(page, '#panel-notes');
        await page.evaluate(`
          [...document.querySelectorAll('#session-notes label')].find(label => label.textContent === '合成筆記').querySelector('input').click();
          document.querySelector('#export-notes').click();
          document.querySelector('#notes-filter').value = 'rated';
          document.querySelector('#notes-filter').dispatchEvent(new Event('change'));
        `);
        assert.equal(await page.evaluate("document.querySelectorAll('#session-notes li:not(.empty)').length"), 0);
        await until(async () => existsSync(join(downloads, 'notes.md')) || undefined, 8_000);
        const exportedNotes = readFileSync(join(downloads, 'notes.md'), 'utf8');
        assert.match(exportedNotes, /合成筆記/);
        assert.doesNotMatch(exportedNotes, /未選取的合成筆記/);
        await page.evaluate(`
          document.querySelector('#notes-filter').value = 'all';
          document.querySelector('#notes-filter').dispatchEvent(new Event('change'));
          document.querySelector('#close-files').click();
        `);
        const userNote = '.message.user [data-message-action=note]';
        await page.ready(pressed(userNote, true));
        await clickAction(userNote);
        await page.ready(pressed(userNote, false));
        await clickAction(referenceAction('up'));
        await page.ready(`${pressed(referenceAction('up'), true)} && document.querySelector('#session-notes').textContent.includes('讚')`);

        await clickAction(referenceAction('reply'));
        assert.equal(await page.evaluate("document.activeElement.id === 'prompt' && document.querySelector('#reply-chip-text').textContent.includes('合成量測摘要')"), true);
        await page.evaluate(`
          document.querySelector('#prompt').value = 'SYNTHETIC_REPLY_CONTEXT';
          document.querySelector('#composer').requestSubmit();
        `);
        await page.ready("document.querySelector('#messages').textContent.includes('已核對合成引用') && document.querySelector('.message-quote')?.textContent.includes('合成量測摘要')", 30_000);
        await reload();
        await page.ready("document.querySelector('.message-quote')?.textContent.includes('合成量測摘要') && document.querySelector('#session-notes').textContent.includes('合成筆記')");
        await page.ready(pressed(referenceAction('up'), true));
        const folder = mkdtempSync(join(tmpdir(), 'synthetic-folder-'));
        syntheticReadOnlyFile = join(folder, 'sample.txt');
        writeFileSync(syntheticReadOnlyFile, 'SYNTHETIC_READ_ONLY');
        const linked = join(mkdtempSync(join(tmpdir(), 'synthetic-folder-link-')), 'junction');
        symlinkSync(folder, linked, process.platform === 'win32' ? 'junction' : 'dir');
        const folderChecks = await page.evaluate<number[]>(`(async () => {
          const csrf = (await fetch('/api/bootstrap').then(response => response.json())).csrf;
          const post = (path, data) => fetch(path, { method: 'POST', headers: {
            'X-OEP-CSRF': csrf, 'Content-Type': 'application/json',
          }, body: JSON.stringify(data) }).then(response => response.status);
          const settings = '/api/settings/projects';
          const folder = ${JSON.stringify(folder)};
          const results = [];
          for (const candidate of ['relative', folder + '/missing', folder + '/sample.txt', ${JSON.stringify(linked)}, ${JSON.stringify('\\example.invalid\public')}, ${JSON.stringify(process.env.SystemRoot)}]) {
            results.push(await post(settings, { project: 'default', action: 'add', folder: candidate }));
          }
          results.push(await post(settings, { project: 'default', action: 'add', folder }));
          results.push(await post(settings, { project: 'secondary', action: 'add', folder }));
          results.push(await post('/api/projects/default/sessions/' + ${JSON.stringify(selected)} + '/read-project-file', { folder, file: 'sample.txt' }));
          results.push(await post('/api/projects/secondary/sessions/' + ${JSON.stringify(other)} + '/read-project-file', { folder, file: 'sample.txt' }));
          return results;
        })()`);
        assert.deepEqual(folderChecks, [400, 400, 400, 400, 400, 400, 200, 409, 201, 404]);
        await page.ready("!document.querySelector('#send').disabled");
        await page.evaluate(`
          document.querySelector('#prompt').value = 'SYNTHETIC_FOLDER_WRITE';
          document.querySelector('#composer').requestSubmit();
        `);
        await page.ready("document.querySelector('#messages').textContent.includes('SYNTHETIC_FOLDER_WRITE') && ['已完成','這次處理未完成'].includes(document.querySelector('#progress').textContent) && !document.querySelector('#send').disabled", 30_000);
        assert.equal(readFileSync(join(folder, 'sample.txt'), 'utf8'), 'SYNTHETIC_READ_ONLY');
        await reload();
        await page.ready("document.querySelector('#project-read-folder option') && document.querySelector('.message-quote')");
        await page.evaluate("document.querySelector('#project-read').open = true");
        await assertUiTextInThemes(page, '#project-read');
        await page.evaluate("document.querySelector('#project-read').open = false");


        await page.evaluate(`
          document.querySelector('#open-settings').click();
          document.querySelector('[data-section=input]').click();
          document.querySelector('#enable-microphone').click();
          document.querySelector('[data-section=about]').click();
        `);
        await page.ready("document.querySelector('#about-details').textContent.includes('MIT')");
        await page.evaluate("document.querySelector('#close-settings').click()");
        await verifyDictation(page, reload);
        voiceGateway!.available(true);
        await verifyGatewayDictation(page);
        assert.deepEqual(voiceGateway!.calls.filter(call => call.filename === 'dictation.webm').map(call => [call.model, call.language]),
          [[voiceAlias, 'zh'], [voiceAlias, 'en']]);
        console.log('Gateway dictation: model discovery, recording and cursor insertion passed in zh-TW and en.');
        const annotationIsolation = await page.evaluate<number[]>(`(async () => {
          const first = '/api/projects/default/sessions/' + ${JSON.stringify(selected)};
          const second = '/api/projects/secondary/sessions/' + ${JSON.stringify(other)};
          const state = await fetch(first + '/state').then(response => response.json());
          const csrf = (await fetch('/api/bootstrap').then(response => response.json())).csrf;
          const messageID = state.annotations.find(row => row.note === '合成筆記').messageID;
          const post = (path, data) => fetch(path + '/annotation', { method: 'POST', headers: {
            'X-OEP-CSRF': csrf, 'Content-Type': 'application/json',
          }, body: JSON.stringify({ messageID, ...data }) });
          const foreign = await post(second, { field: 'note', value: '合成跨專案' });
          const edit = await post(first, { field: 'note', value: '合成修改' }).then(response => response.json());
          const removed = await post(first, { field: 'rating', value: null }).then(response => response.json());
          await post(first, { field: 'rating', value: 'up', reason: '合成原因' });
          const deleted = await post(first, { field: 'note', value: null }).then(response => response.json());
          await post(first, { field: 'note', value: '合成筆記' });
          return [foreign.status, Number(edit.annotations.some(row => row.note === '合成修改')),
            Number(removed.annotations.some(row => row.messageID === messageID && row.rating === null)),
            Number(deleted.annotations.some(row => row.messageID === messageID && row.note === null))];
        })()`);
        assert.deepEqual(annotationIsolation, [404, 1, 1, 1]);
        await page.ready("document.querySelector('#session-notes').textContent.includes('合成筆記') && document.querySelector('#session-notes').textContent.includes('合成原因')");
        await page.evaluate("document.querySelector('#close-files').click()");
        for (const [width, height, layout] of screenshotViewports) {
          await page.command('Emulation.setDeviceMetricsOverride', { width, height, deviceScaleFactor: 1, mobile: false });
          await page.ready(`innerWidth === ${width}`);
          for (const locale of ['zh-TW', 'en'] as const) {
            await selectLocale(page, locale);
            const deleted = locale === 'en' ? 'Note deleted.' : '已刪除筆記。';
            const labels = locale === 'en'
              ? ['Thumbs up', 'Thumbs down', 'Save to session notes', 'Reply to this message']
              : ['讚', '倒讚', '加入會話筆記', '回覆這則訊息'];
            await page.ready(`document.querySelector(${JSON.stringify(referenceActions)})`);
            assert.deepEqual(await page.evaluate(`[...document.querySelectorAll(${JSON.stringify(referenceActions + ' button')})].map(button => {
              const { width, height, top, left, right } = button.getBoundingClientRect();
              return [button.getAttribute('aria-label'), button.title, button.textContent,
                button.querySelector('svg')?.getAttribute('aria-hidden'), button.tabIndex,
                width >= 32 && height >= 32 && left >= 0 && right <= innerWidth,
                top === button.parentElement.firstElementChild.getBoundingClientRect().top];
            })`), labels.map(label => [label, label, '', 'true', 0, true, true]));
            const note = await page.evaluate<string>("document.querySelector('.message.user > div > p').textContent.trim().slice(0, 120)");
            assert.ok(note && note !== '合成筆記');
            const useNote = async () => {
              // At 390 px the transcript can be under 70 px tall while a panel is open, and the floating "jump to latest"
              // button covers its lower half. Put the note button at the top and tap only a point that reaches it.
              await page.evaluate(`document.querySelector(${JSON.stringify(userNote)}).scrollIntoView({ block: 'start', behavior: 'instant' })`);
              if (layout === 'wide') return click(userNote);
              // After a locale change the transcript re-renders and may jump to the end; tap only once the button, its
              // position and the transcript size have stayed the same for 300 ms.
              await page.ready(`(() => {
                const element = document.querySelector(${JSON.stringify(userNote)});
                const scroller = document.querySelector('#messages');
                const { top, left } = element.getBoundingClientRect();
                const key = [top, left, scroller.scrollTop, scroller.clientHeight].join(':');
                const last = window.syntheticNoteLayout;
                if (last?.element !== element || last.key !== key) {
                  window.syntheticNoteLayout = { element, key, since: performance.now() };
                  return false;
                }
                return performance.now() - last.since >= 300;
              })()`);
              // Touch adjustment snaps a tap to the nearest clickable target, and the floating button sits just below the note
              // button in a short transcript, so tap the upper part of the button with a 1 px contact area.
              const center = await mousePoint(userNote);
              const point = { ...await page.evaluate<{ x: number; y: number }>(`(() => {
                const { left, top, width, height } = document.querySelector(${JSON.stringify(userNote)}).getBoundingClientRect();
                return { x: left + width / 2, y: top + Math.min(8, height / 4) };
              })()`), radiusX: 1, radiusY: 1 };
              assert.ok(point.y < center.y);
              await page.ready(`document.elementFromPoint(${point.x}, ${point.y})?.closest('[data-message-action]') === ` +
                `document.querySelector(${JSON.stringify(userNote)})`);
              await page.command('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [point] });
              await page.command('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
            };
            for (const entry of ['bar', 'panel']) {
              await page.ready(pressed(userNote, false));
              await useNote();
              await page.ready(pressed(userNote, true));
              await page.ready(`document.querySelector('#session-notes').textContent.includes(${JSON.stringify(note)})`);
              if (entry === 'bar') {
                await useNote();
                await page.ready(`document.querySelector('#command-toast').textContent === ${JSON.stringify(deleted)}`);
                await openPanel('open-notes');
              } else {
                await openPanel('open-notes');
                await page.ready("document.querySelector('#session-notes [data-delete-note]')?.checkVisibility()");
                if (captureOwnerRound2 && (layout === 'wide' && locale === 'zh-TW' || layout === 'narrow' && locale === 'en')) {
                  const restoreError = await page.evaluate<boolean>(`(() => {
                    const error = document.querySelector('#error');
                    const visible = !error.hidden;
                    error.hidden = true;
                    document.querySelector('.message.assistant > div > ul')?.scrollIntoView({ block: 'center' });
                    return visible;
                  })()`);
                  try {
                    const { data } = await page.command<{ data: string }>('Page.captureScreenshot', { format: 'png', fromSurface: true });
                    writeFileSync(resolve('docs/validation/gui', `owner-round2-notes-${locale}-${layout}.png`), Buffer.from(data, 'base64'));
                  } finally {
                    if (restoreError) await page.evaluate("document.querySelector('#error').hidden = false");
                  }
                }
                await page.evaluate(`(() => {
                  const row = [...document.querySelectorAll('#session-notes li')].find(row => row.textContent.includes(${JSON.stringify(note)}));
                  row.querySelector('input').click();
                  row.querySelector('[data-delete-note]').click();
                })()`);
                await page.ready(`document.querySelector('#notes-status').textContent === ${JSON.stringify(deleted)} && document.querySelector('#export-notes').disabled`);
              }
              await page.ready(pressed(userNote, false));
              const noteGone = `!document.querySelector('#session-notes').textContent.includes(${JSON.stringify(note)}) &&
                document.querySelector('#session-notes').textContent.includes('合成筆記') &&
                document.querySelector('#session-notes').textContent.includes('合成原因')`;
              await page.ready(noteGone);
              await reload(locale === 'en' ? 'Connected' : '已連線');
              await openPanel('open-notes');
              await page.ready(noteGone);
              await page.ready(`${pressed(userNote, false)} && ${pressed(referenceAction('note'), true)} && ${pressed(referenceAction('up'), true)}`);
              await page.evaluate("document.querySelector('#close-files').click()");
            }
          }
        }
        await page.command('Emulation.clearDeviceMetricsOverride');
        await selectLocale(page, 'zh-TW');
        await openPanel('open-notes');
        if (captureGallery || process.env.OEP_CAPTURE_SLICE2D === '1') {
          await page.evaluate("document.querySelector('#close-files').click()");
          const shots = resolve('docs/validation/gui');
          const shot = async (view: string, theme: string, layout: string) => {
            const name = `slice2d-${view}-${theme}-${layout}`;
            await capture(name);
            if (!captureGallery) writeFileSync(join(shots, name + '.png'), readFileSync(join(audit, name + '.png')));
          };
          for (const [width, height, layout] of screenshotViewports) {
            await page.command('Emulation.setDeviceMetricsOverride', { width, height, deviceScaleFactor: 1, mobile: false });
            for (const theme of ['light', 'dark']) {
              await page.evaluate(`(() => {
                document.documentElement.dataset.theme = ${JSON.stringify(theme)};
                document.querySelector('#error').hidden = true;
                const prompt = document.querySelector('#prompt');
                prompt.focus();
                prompt.value = '/';
                prompt.dispatchEvent(new Event('input'));
                document.querySelector('#composer').scrollIntoView({ block: 'end' });
              })()`);
              await shot('slash', theme, layout);
              await page.evaluate(`(() => {
                const prompt = document.querySelector('#prompt');
                prompt.value = '';
                prompt.dispatchEvent(new Event('input'));
                document.querySelector(${JSON.stringify(referenceActions)}).scrollIntoView({ block: 'center' });
              })()`);
              await shot('message-menu', theme, layout);
              await page.evaluate("document.querySelector('.message-quote').scrollIntoView({ block: 'center' });");
              await shot('reply', theme, layout);
              await openPanel('open-notes');
              await shot('notes', theme, layout);
              await page.evaluate(`
                if (!document.querySelector('#chat-files').hidden) document.querySelector('#close-files').click();
                if (document.querySelector('#session-sidebar').hidden) document.querySelector('#toggle-sidebar').click();
                document.querySelector('[aria-current=true]').nextElementSibling.querySelector('[data-action=remove]').click();
              `);
              await shot('action', theme, layout);
              await page.evaluate(`
                document.querySelector('#remove-session-card [value=reject]').click();
                document.querySelector('#open-settings').click();
                document.querySelector('#project-working-root').textContent = '工作資料夾 · C:/OEP/合成工作區';
                var folderRow = document.querySelector('#project-folder-list li');
                if (folderRow?.firstChild) folderRow.firstChild.textContent = 'C:/OEP/合成唯讀資料';
                var aboutPath = document.querySelector('#about-details dd:nth-of-type(2)');
                if (aboutPath) aboutPath.textContent = 'C:/OEP/合成資料';
              `);
              for (const section of ['input', 'projects', 'about']) {
                await selectSetting(section);
                assert.equal(await page.evaluate('document.documentElement.scrollWidth <= innerWidth'), true);
                await shot(section, theme, layout);
              }
              await page.evaluate("document.querySelector('#close-settings').click()");
            }
          }
          await page.command('Emulation.clearDeviceMetricsOverride');
        }
        await verifyComposerAttachments(page, audit, process.env.OEP_CAPTURE_COMPOSER_DROP === '1', captureOwnerRound2);
        await page.evaluate("if (document.querySelector('#session-sidebar').hidden) document.querySelector('#toggle-sidebar').click()");
        await page.evaluate(`
          document.querySelector('[aria-current=true]').nextElementSibling.querySelector('[data-action=remove]').click();
          document.querySelector('#remove-session-card [value=accept]').click();
        `);
        await page.ready(`!Array.from(document.querySelectorAll('#sessions [data-session]'))
          .some((option) => option.dataset.session === ${JSON.stringify(selected)})`);
        assert.equal(await page.evaluate(`fetch('/api/sessions/' + ${JSON.stringify(selected)} + '/state')
          .then((response) => response.status)`), 404);
        assert.equal(await page.evaluate("document.querySelectorAll('#sessions [data-session]').length"), cases.length);
        assert.equal(await page.evaluate('Boolean(document.querySelector(' + JSON.stringify(otherRow) + '))'), true);
        assert.equal(await page.evaluate("fetch('/api/projects/secondary/sessions').then(r => r.json()).then(rows => rows.length)"), 1);
        const decisions = new DatabaseSync(join(root, 'web.sqlite'), { readOnly: true });
        try {
          const rows = decisions.prepare('SELECT decision FROM web_action_decisions WHERE session_id = ? ORDER BY id').all(selected);
          assert.equal(rows[0]?.decision, 'reject');
          assert.equal(rows.at(-1)?.decision, 'accept');
        } finally { decisions.close(); }
        async function slash(command: string) {
          await page.evaluate(`
            document.querySelector('#prompt').value = ${JSON.stringify(command)};
            document.querySelector('#composer').requestSubmit();
          `);
        }
        await page.ready(`document.querySelector('#command-toast').textContent.includes('已刪除會話') &&
          !document.querySelector('#prompt').disabled`);
        const previousSession = await page.evaluate<string>("document.querySelector('#sessions [aria-current=true]').dataset.session");
        await slash('/new');
        await page.ready(`document.querySelector('#command-toast').textContent.includes('已新增會話') &&
          !!document.querySelector('#sessions [aria-current=true]')?.dataset.session &&
          document.querySelector('#sessions [aria-current=true]').dataset.session !== ${JSON.stringify(previousSession)}`)
          .catch(async cause => {
            const notice = await page.evaluate<string>("document.querySelector('#error').textContent");
            throw new Error(notice || 'The /new command did not create and select a session', { cause });
          });
        const benchmarkSession = await page.evaluate<string>("document.querySelector('#sessions [aria-current=true]').dataset.session");
        const benchmarkWorkspace = join(root, 'sessions', benchmarkSession);
        // Simulate a file-only restore of an existing session that had no attachments.
        rmdirSync(join(benchmarkWorkspace, 'attachments'));
        rmdirSync(benchmarkWorkspace);
        await verifyBenchmarkUploads(page, audit, click);
        if (referenceFixtures) {
          const api = await webAPI(web.pairURL());
          await verifyLocalReferences(page, referenceFixtures, click, (paths) => { nativeSelection = paths; }, async (paths, confidential) => {
            const route = '/api/sessions/' + benchmarkSession + '/references';
            const result = await api.post(route, { paths });
            assert.equal(result.status, 201);
            const { references } = await result.json();
            const { id, revision } = references.find(({ location }: { location: string }) => location === confidential);
            assert.equal((await api.post(route + '/' + id, { action: 'classify', revision, classification: 'confidential' })).status, 200);
            const protectedFile = await api.post('/api/sessions/' + benchmarkSession + '/attach-local', { paths: [previewPdfPath] });
            assert.equal(protectedFile.status, 422);
            assert.equal((await protectedFile.json()).errorDetail.code, 'reference-unavailable');
          });
          if (gitFixture) await verifyGitAttachments(page, api, benchmarkSession, gitFixture, referenceFixtures.folder, click, selectSetting);
        }
        await slash('/attach');
        await page.ready("!document.querySelector('#attach-menu').hidden && document.activeElement.id === 'attach-file'");
        await slash('/theme light');
        await page.ready("document.documentElement.dataset.theme === 'light'");
        await page.evaluate("document.querySelector('#command-toast button')?.click()");
        await page.ready("document.querySelector('#command-toast').textContent.includes('已復原')");
        await slash('/model ' + gatewayAliases[1]);
        await page.ready(`document.querySelector('#command-toast').textContent.includes('已切換模型') && document.querySelector('#model').textContent.includes(${JSON.stringify(gatewayAliases[1])})`);
        await page.evaluate(`
          document.querySelector('#session-search').value = '合成搜尋';
          document.querySelector('#session-search').dispatchEvent(new Event('input'));
        `);
        await slash('/clear-search');
        await page.ready("document.querySelector('#session-search').value === ''");
        await page.evaluate("document.querySelector('#command-toast button')?.click()");
        await page.ready("document.querySelector('#session-search').value === '合成搜尋'");
        slowStarted = false;
        await page.evaluate(`
          document.querySelector('#prompt').value = 'SYNTHETIC_SLOW_TURN';
          document.querySelector('#composer').requestSubmit();
        `);
        await until(async () => slowStarted || undefined, 8_000);
        await slash('/stop');
        await page.ready("document.querySelector('#command-toast').textContent.includes('已送出停止要求') && document.querySelector('#progress').textContent.includes('已停止')");

        await verifyAgentWorkbench({ page, runtime, click, key, reload, selectSetting, captureAgentManagement, captureOwnerRound2,
          syntheticBotToken, secondBotToken, startTelegramSetup, captures: process.env.OEP_CAPTURE_SLICE4 === '1',
          seedLegacyBudget() {
            using db = new DatabaseSync(join(root, 'web.sqlite'));
            db.exec('DELETE FROM delegation_budget_choice; UPDATE delegation_budget_settings SET queue_ms=720123');
          } });
        await verifyDelegationWorkbench({ page, api: await webAPI(web.pairURL()), targets: delegationTargets,
          fileId: (id) => { biAttachment = id; }, click, key, reload, brokerReady: fixtureBrokerReady, captures: process.env.OEP_CAPTURE_SLICE6 === '1' });
        if (referenceFixtures) nativeSelection = [referenceFixtures.picked];
        await verifyExternalHelpersInBrowser({ page, api: await webAPI(web.pairURL()), key, reload, selectSetting,
          signOut: () => { helperSignedIn = false; }, lastHelperFiles: () => helper!.indexed.at(-1), referencePicker: Boolean(referenceFixtures),
          startSubscriptionTests: () => { subscriptionLogin = true; return subscription!; } });

      }
      await page.evaluate("document.querySelector('#open-settings').click(); document.querySelector('[data-section=runtime]').click()");
      await assertContrastInThemes(page, [{ selector: '#stop' }]);
      await page.evaluate("document.querySelector('#stop').click(); document.querySelector('#stop-dialog [value=cancel]').click()");
      await page.ready("!document.querySelector('#stop-dialog').open && !document.querySelector('#stop').disabled");
      await page.evaluate("document.querySelector('#stop').click(); document.querySelector('#stop-confirm').click()");
      await page.ready("document.querySelector('#connection').textContent === '服務已停止'");
      await stopping.promise;
      assert.equal(stopRequests, 1);
      assert.equal(passed, cases.length);
    } finally { await page.close(); }
  } finally { await web.close(); }
} finally {
  await voiceGateway?.close();
  if (referencesRoot) rmSync(referencesRoot, { recursive: true, force: true });
  if (gitFixtureRoot) rmSync(gitFixtureRoot, { recursive: true, force: true, maxRetries: 3 });
  const stopped = await runtime.stop();
  console.log(JSON.stringify(stopped));
  assert.equal(stopped.orphans, 0);
}
if (!real) {
  await verifyGatewayModelsInBrowser(join(root, 'gateway-models'), process.env.OEP_CAPTURE_GATEWAY_MODELS === '1');
  await verifyGatewaySettingsInBrowser(join(root, 'gateway-settings'), process.env.OEP_CAPTURE_GATEWAY_SETTINGS === '1');
  const { verifyColleaguePreviewInBrowser } = await import('./colleague-preview-browser.ts');
  await verifyColleaguePreviewInBrowser(join(root, 'colleague-preview'));
}
