import assert from 'node:assert/strict';
import { createHash, randomUUID } from 'node:crypto';
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { startAdapter } from '../../apps/adapter/src/main.ts';
import { WebStore } from '../../apps/adapter/src/runs/web-store.ts';
import type { Runtime } from '../../apps/launcher/src/runtime.ts';
import { chromium } from './chromium.ts';

const root = process.env.OEP_DATA_DIR!;
mkdirSync(root, { recursive: true });
const project = mkdtempSync(join(tmpdir(), 'oep-project-browser-'));
const target = join(project, 'sample.txt');
writeFileSync(target, 'Synthetic before');
const runtime = { root, version: '2.3.2', alias: 'synthetic-main', aliases: ['synthetic-main', 'synthetic-alt'],
  builtInAliases: ['synthetic-main', 'synthetic-alt'], redact: (value: string) => value,
  endpoint: { request: async () => new Response(null, { status: 503 }) },
  client: { message: { list: async () => ({ data: [] }) } },
} as unknown as Runtime;
const server = await startAdapter(root, runtime, () => {});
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
  await page.command('Page.navigate', { url: server.pairURL() });
  await wait(assistant('main') + ' .agent-row-settings');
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

  await click('#new-agent');
  await wait('#assistant-name');
  await fill('#assistant-name', '\u5408\u6210\u5c08\u6848\u52a9\u7406');
  await fill('#agent-project-path', project);
  await click('#agent-next');
  await page.ready("document.querySelector('#settings-status').textContent.length > 0");
  await wait('#agent-project-confirm');
  if (capture) {
    const selector = "document.querySelector('#agent-project-path')";
    await page.evaluate(selector + '.value = ' + JSON.stringify('C:\\Synthetic\\Sample Project'));
    await screenshot('zh-TW-project-permissions');
    await page.evaluate(selector + '.value = ' + JSON.stringify(project));
  }
  await click('#agent-project-confirm');
  for (let index = 2; index <= 7; index++) {
    await click('#agent-next');
    await page.ready(`document.querySelector('.agent-steps li:nth-child(${index})').getAttribute('aria-current') === 'step'`);
  }
  await click('#agent-next');
  await details();
  await saved('zh-TW');
  const specialist = await page.evaluate<string>(`[...document.querySelectorAll('#agent-list [data-agent]')]
    .find((row) => row.querySelector('strong').textContent === '\u5408\u6210\u5c08\u6848\u52a9\u7406').dataset.agent`);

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
    const row = assistant(specialist);
    await click(row + ' summary');
    await wait(row + ' [data-agent-settings]');
    await click(row + ' [data-agent-settings]');
    await details();
    await click('#agent-tab-project');
    assert.equal(await selected('#agent-project-path'), project);
    await click('#agent-tab-basic');
    await fill('#assistant-name', 'Synthetic project assistant');
    await fill('#assistant-instructions', 'Use only synthetic examples.');
    await click('#save-assistant');
    await saved('en');
    await reload();
    await click(row + ' .agent-row-settings');
    await details();
    assert.equal(await selected('#assistant-name'), 'Synthetic project assistant');
    assert.equal(await selected('#assistant-instructions'), 'Use only synthetic examples.');

    const revision = db.agents().find(({ id }) => id === specialist)!.revision;
    db.updateAgent(specialist, revision, { introduction: 'Saved in another editor' }, 'available');
    await fill('#assistant-introduction', 'Stale introduction');
    await click('#save-assistant');
    await wait('#reload-assistant');
    await click('#reload-assistant');
    await page.ready("document.querySelector('#assistant-introduction')?.value === 'Saved in another editor'");
    await click('#agent-tab-project');
    await fill('#agent-project-path', '');
    await click('#save-assistant');
    await saved('en');
    assert.equal(db.assistantProjects!.view(specialist), null);
  } finally { db.close(); }
  console.log('Assistant settings and project confirmation, review, apply and reload passed in Chromium (zh-TW and en).');
} finally {
  await page.close();
  await server.close();
}
