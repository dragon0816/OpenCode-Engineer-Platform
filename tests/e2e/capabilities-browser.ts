import { canonical, sha256 } from '../../packages/knowledge/src/snapshot.ts';
import assert from 'node:assert/strict';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { mock } from 'node:test';
import { strToU8, zipSync } from 'fflate';
import { writePortable } from '../../packages/knowledge/src/portable.ts';
import { goldFixture } from '../fixtures/knowledge/gold.ts';
import { samplePlugin } from '../fixtures/plugins/package.ts';
import type { chromium } from './chromium.ts';
import { assertWorkbenchFits, inLocales } from './gui-locales.ts';
import { mappingChecks } from './gui-mapping.ts';
import { assertUiTextInThemes } from './forbidden-shell-text.ts';

export async function putBrowserFile(page: Awaited<ReturnType<typeof chromium>>, selector: string, filename: string) {
  const { root } = await page.command<{ root: { nodeId: number } }>('DOM.getDocument');
  const { nodeId } = await page.command<{ nodeId: number }>('DOM.querySelector', { nodeId: root.nodeId, selector });
  await page.command('DOM.setFileInputFiles', { nodeId, files: [filename] });
}

export async function verifyCapabilityWorkbench(page: Awaited<ReturnType<typeof chromium>>, root: string, useSkill = false, keptSkill?: string) {
  const click = (selector: string) => page.evaluate(`document.querySelector(${JSON.stringify(selector)}).click()`);
  const set = (selector: string, value: string, event = 'input') => page.evaluate(`{
    const element = document.querySelector(${JSON.stringify(selector)});
    element.value = ${JSON.stringify(value)};
    element.dispatchEvent(new Event(${JSON.stringify(event)}, { bubbles: true }));
  }`);
  const screenshot = async (name: string, theme = 'light', wide = false) => {
    if (process.env.OEP_CAPTURE_CAPABILITIES !== '1') return;
    const directory = join('docs', 'validation', 'capabilities-ux');
    mkdirSync(directory, { recursive: true });
    const previous = await page.evaluate<string | null>("document.documentElement.getAttribute('data-theme')");
    if (wide) await page.command('Emulation.setDeviceMetricsOverride', { width: 1440, height: 1000, deviceScaleFactor: 1, mobile: false });
    try {
      await page.evaluate(`document.documentElement.dataset.theme = ${JSON.stringify(theme)};
        new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)))`);
      const { data } = await page.command<{ data: string }>('Page.captureScreenshot', { format: 'png' });
      writeFileSync(join(directory, name + '.png'), Buffer.from(data, 'base64'));
    } finally {
      await page.evaluate(previous === null ? "document.documentElement.removeAttribute('data-theme')" :
        `document.documentElement.dataset.theme = ${JSON.stringify(previous)}`);
      if (wide) await page.command('Emulation.clearDeviceMetricsOverride');
    }
  };
  const putFile = (selector: string, filename: string) => putBrowserFile(page, selector, filename);
  const confirmPlugin = async () => {
    await page.ready('document.querySelector("#plugin-dialog").open');
    await page.evaluate(`{
      const dialog = document.querySelector('#plugin-dialog');
      for (const box of dialog.querySelectorAll('input[type=checkbox]')) box.click();
      dialog.querySelector('button:last-child').click();
    }`);
  };
  const acceptPlugin = async () => {
    await confirmPlugin();
    await page.ready(`(() => {
      const dialog = document.querySelector('#plugin-dialog');
      return !dialog.open || Boolean(dialog.querySelector('[role=alert]')?.textContent);
    })()`, 25_000);
    const failed = await page.evaluate<string>(`(() => {
      const dialog = document.querySelector('#plugin-dialog');
      return dialog.open ? dialog.querySelector('[role=alert]').textContent : '';
    })()`);
    assert.equal(failed, '', 'The plugin confirmation should finish successfully');
  };
  const mapping = mappingChecks(page, 'capabilities');
  await click('#open-capabilities');
  await page.ready("document.activeElement.id === 'capabilities-title' && document.querySelector('#capability-plugins').getAttribute('aria-selected') === 'true'");
  await mapping.check('capabilities-navigation', '#main-features', { selectors: ['#open-capabilities'] });
  await mapping.check('capabilities-plugins', '#capability-plugin-panel', { selectors: ['#install-plugin.button-primary', '#plugins-list', '#plugins-status', '#plugin-search'] });
  const plugin = join(root, 'capability-fixture.oepplugin');
  writeFileSync(plugin, samplePlugin());
  await page.evaluate(`document.querySelector('#plugin-file').addEventListener('click', (event) => {
    event.preventDefault(); window.syntheticPluginPicker = true;
  }, { once: true })`);
  await click('#install-plugin');
  assert.equal(await page.evaluate('window.syntheticPluginPicker'), true);
  await putFile('#plugin-file', plugin);
  await page.ready("document.querySelector('#plugin-dialog[open]')?.textContent.includes('預覽有效時間為 5 分鐘。')");
  const now = Date.now();
  const clock = mock.method(Date, 'now', () => now + 5 * 60_000 + 1);
  try {
    await confirmPlugin();
    await page.ready("document.querySelector('#plugin-dialog[open] [role=alert]')?.textContent.includes('應用程式預覽已過期')");
  } finally {
    clock.mock.restore();
  }
  assert.deepEqual(await page.evaluate(`{
    const dialog = document.querySelector('#plugin-dialog');
    const alert = dialog.querySelector('[role=alert]');
    const controls = dialog.querySelector('.settings-actions');
    ({
      visible: alert.checkVisibility(),
      nextToControls: alert.nextElementSibling === controls,
      confirmDisabled: controls.lastElementChild.disabled,
      recovery: document.activeElement.textContent,
    });
  }`), { visible: true, nextToControls: true, confirmDisabled: true, recovery: '重新選檔' });
  await page.evaluate(`document.querySelector('#plugin-file').addEventListener('click', (event) => {
    event.preventDefault();
    window.syntheticPluginPicker = !document.querySelector('#plugin-dialog').open && !event.target.value;
  }, { once: true })`);
  await page.evaluate('window.syntheticPluginPicker = false; document.activeElement.click()');
  assert.equal(await page.evaluate('window.syntheticPluginPicker'), true, 'Recovery opens the picker with its previous selection cleared');
  await putFile('#plugin-file', plugin);
  // A fresh preview opens with no error. This fixture is outside the OEP range, so only its compatibility override is
  // left to tick; there is no consent checkbox (DECISIONS 2026-11-30, 1.0.23 gates).
  await page.ready("document.querySelector('#plugin-dialog[open] [role=alert]')?.textContent === ''");
  assert.equal(await page.evaluate("document.querySelectorAll('#plugin-dialog[open] input[type=checkbox]').length"), 1);
  await acceptPlugin();
  await page.ready("document.querySelector('#plugins-list').textContent.includes('1.0.0')");
  await assertUiTextInThemes(page, '#plugins-list');
  await click('#plugins-list details:last-child summary');
  assert.ok(await page.evaluate("document.querySelector('#plugins-list details[open] li').checkVisibility()"));
  await screenshot('plugin-permissions-zh-tw');
  await click('#plugins-list details:last-child summary');
  await set('#plugin-search', 'nothing matches this fixture');
  await page.ready("document.querySelector('#plugins-list .capability-card').hidden && !document.querySelector('#plugins-list .capability-empty').hidden");
  await set('#plugin-search', '');

  await click('#capability-skills');
  await page.ready("document.querySelector('#skills-list').textContent.includes('hermes-test-driven-development')");
  await inLocales(page, async locale => {
    assert.equal(await page.evaluate("document.querySelector('#skill-assistant').selectedOptions[0].textContent"),
      locale === 'en' ? 'Main assistant' : '主智能體');
    if (keptSkill) {
      const card = `#skills-list .capability-card:has([data-feature-focus="skill-${keptSkill}"])`;
      const text = locale === 'en' ? 'Your Skill was kept. The new built-in Skill with the same name was skipped.' :
        '已保留您的技能，並略過同名的新內建技能。';
      assert.ok((await page.evaluate<string>(`document.querySelector(${JSON.stringify(card)}).textContent`)).includes(text));
    }
  });
  await mapping.check('capabilities-skills', '#capability-skill-panel', { selectors: ['#skill-add summary', '#install-skill', '#pick-skill-folder', '#skill-assistant',
    '#skill-search', '#skills-list input:checked'] });
  await set('#skill-search', '測試驅動');
  const skill = '#skills-list .capability-card:not([hidden])';
  assert.equal(await page.evaluate(`document.querySelectorAll(${JSON.stringify(skill)}).length`), 1);
  await click(skill + ' > button');
  await page.ready("document.querySelector('.skill-detail .skill-procedure')?.textContent.includes('Test-Driven Development')");
  await click('#panel-tabs [aria-selected=true] + .close-tab');
  await set('#skill-state-filter', 'disabled', 'change');
  await page.ready("!document.querySelector('#skills-list .capability-empty').hidden");
  await set('#skill-state-filter', '', 'change');
  await set('#skill-search', '');
  await assertUiTextInThemes(page, '#skills-list');
  await page.command('Emulation.setDeviceMetricsOverride', { width: 390, height: 844, deviceScaleFactor: 1, mobile: false });
  await page.ready('innerWidth === 390 && document.querySelector("#session-sidebar").hidden');
  await assertWorkbenchFits(page, 'Skills narrow');
  await screenshot('skills-narrow-zh-tw');
  await page.command('Emulation.clearDeviceMetricsOverride');
  await page.ready('!document.querySelector("#session-sidebar").hidden');
  const skillArchive = join(root, 'fixture-inspection-skill.zip');
  const skillName = 'fixture-inspection-notes';
  const originalSkill = `---\nname: ${skillName}\ndescription: 記錄樣件檢驗結果。\n---\n# 樣件檢驗\n記錄原始結果。\n`;
  writeFileSync(skillArchive, zipSync({ 'SKILL.md': strToU8(originalSkill) }));
  await putFile('#skill-file', skillArchive);
  const skillButton = '[data-feature-focus="skill-' + skillName + '"]';
  await page.ready(`document.querySelector(${JSON.stringify(skillButton)})`);
  await click('#skills-list .capability-card:has(' + skillButton + ') details summary');
  // Main can enable another Skill directly even when more than 20 are enabled.
  assert.equal(await page.evaluate("document.querySelectorAll('#skills-list [data-capability-state=enabled]').length > 20"), true);
  await page.evaluate("window.syntheticLimitConfirm = window.confirm; window.confirm = text => { window.syntheticLimitPrompt = text; return false; }");
  await click('#skill-enable-' + skillName);
  await page.ready(`document.querySelector('#skill-enable-${skillName}').checked`);
  assert.equal(await page.evaluate('window.syntheticLimitPrompt === undefined'), true);
  await page.evaluate('window.confirm = window.syntheticLimitConfirm; delete window.syntheticLimitConfirm; delete window.syntheticLimitPrompt');
  await click(skillButton);
  const activeSkill = '#file-preview .feature-preview:not([hidden]) .skill-detail';
  await page.ready(`document.querySelector('${activeSkill} .skill-procedure')?.textContent.includes('記錄原始結果。')`);
  await click('[data-skill-action=revise]');
  const procedure = activeSkill + ' [data-skill-field=procedure]';
  await page.ready(`document.querySelector('${procedure}')?.value.includes('記錄原始結果。')`);
  await click('[data-skill-action=check]');
  await page.ready(`document.querySelector('${activeSkill} [role=status]').textContent.includes('請先調整草稿內容')`);
  await set(procedure, '# 樣件檢驗\n記錄已修訂的結果。\n');
  await click('[data-skill-action=check]');
  await page.ready("!document.querySelector('[data-skill-action=approve]').disabled && document.querySelector('#skills-list [data-capability-state=needs-approval]')");
  await screenshot('skill-review-zh-tw', 'light', true);
  await page.evaluate("window.syntheticRevisionConfirm = window.confirm; window.confirm = () => true");
  await click('[data-skill-action=approve]');
  await page.ready(`document.querySelector('${procedure}').readOnly && !document.querySelector('#skills-list [data-capability-state=needs-approval]')`);
  await page.evaluate("window.confirm = window.syntheticRevisionConfirm; delete window.syntheticRevisionConfirm");
  await click('#panel-tabs [aria-selected=true] + .close-tab');
  await click(skillButton);
  await page.ready(`document.querySelector('${activeSkill} .skill-procedure')?.textContent.includes('記錄已修訂的結果。')`);
  assert.equal(await page.evaluate(`document.querySelector('#skill-enable-${skillName}').checked`), true);
  if (useSkill) {
    await click(activeSkill + ' .button-primary');
    await page.ready(`!document.querySelector('#chat-view').hidden && document.querySelector('#prompt').value.includes('${skillName}')`);
    assert.equal(await page.evaluate("document.activeElement.id"), 'prompt');
    await click('#open-capabilities');
    await click('#capability-skills');
  } else await click('#panel-tabs [aria-selected=true] + .close-tab');
  const encoded = Buffer.from(samplePlugin({ version: '1.1.0' })).toString('base64');
  await page.evaluate(`{
    const files = new DataTransfer();
    files.items.add(new File([Uint8Array.from(atob(${JSON.stringify(encoded)}), char => char.charCodeAt(0))], 'update.oepplugin'));
    document.querySelector('#capabilities-view').dispatchEvent(new DragEvent('drop', { dataTransfer: files, bubbles: true, cancelable: true }));
  }`);
  await acceptPlugin();
  await page.ready("document.querySelector('#capability-plugins').getAttribute('aria-selected') === 'true' && document.querySelector('#plugins-list').textContent.includes('1.1.0')");
  await click('#plugins-list .capability-item-details summary');
  await click('#plugins-list .capability-item-details[open] .plugin-actions button:last-child');
  await acceptPlugin();
  await page.ready("!document.querySelector('#plugins-list .capability-card')");

  await click('#capability-workflows');
  const workflow = join(root, 'capability-workflow.json');
  writeFileSync(workflow, JSON.stringify({ metadata: {
    identity: { namespace: 'synthetic', name: 'browser-preview', version: '1.0.0' }, title: '檢驗紀錄' },
    description: '填寫樣件數量與單位，確認檢驗結果。', parameters: [{ name: 'fixture-unit', type: 'text' }],
    steps: [{ capability: 'synthetic/catalog@1.0.0', inputs: {} }] }));
  assert.equal(await page.evaluate("document.querySelector('#workflow-add').open"), false);
  await click('#workflow-add summary');
  assert.equal(await page.evaluate("document.querySelector('#import-workflow').checkVisibility()"), true);
  await screenshot('workflow-add-zh-tw');
  await click('#workflow-add summary');
  await putFile('#workflow-file', workflow);
  await page.ready("document.querySelector('#workflows-list [data-capability-state=draft] h3')?.textContent === '檢驗紀錄'");
  assert.match(await page.evaluate<string>("document.querySelector('#workflows-list').innerText"), /自訂[\s\S]*檢驗紀錄[\s\S]*草稿[\s\S]*synthetic\/browser-preview@1.0.0/u);
  assert.equal(await page.evaluate("document.querySelector('#workflows-list pre, #workflows-list textarea')"), null);
  await set('#workflow-search', '樣件數量');
  await page.ready("!document.querySelector('#workflows-list .capability-card').hidden");
  await set('#workflow-search', 'synthetic/browser-preview');
  await page.ready("!document.querySelector('#workflows-list .capability-card').hidden");
  await set('#workflow-search', '');
  await set('#workflow-state-filter', 'installed', 'change');
  await page.ready("document.querySelector('#workflows-list .capability-group').hidden");
  await set('#workflow-state-filter', '', 'change');
  await mapping.check('capabilities-workflows', '#capability-workflow-panel', { selectors: ['#workflow-add summary', '#import-workflow',
    '#workflows-list .capability-card button.button-primary', '#workflow-state-filter', '#workflow-search', '#workflows-status'] });
  await assertUiTextInThemes(page, '#workflows-list');
  await click('#workflows-list [data-feature-focus]');
  await page.ready("document.querySelector('.workflow-advanced textarea')?.value.includes('browser-preview')");
  assert.equal(await page.evaluate("document.querySelector('.workflow-advanced').open"), false);
  await assertUiTextInThemes(page, '.workflow-preview');
  await click('.workflow-advanced > summary');
  assert.match(await page.evaluate<string>("document.querySelector('.workflow-advanced textarea').value"), /fixture-unit[\s\S]*synthetic\/catalog/u);
  await assertUiTextInThemes(page, '.workflow-preview');
  await inLocales(page, async locale => {
    const label = await page.evaluate("document.querySelector('[data-workflow-action=check]').textContent");
    assert.equal(label, locale === 'en' ? 'Check' : '檢查');
  });
  await click('[data-workflow-action=check]');
  await page.ready("document.querySelector('.workflow-preview [role=status]').textContent.includes('未提供的能力')");
  await page.evaluate(`{
    const field = document.querySelector('.workflow-advanced textarea');
    const workflow = JSON.parse(field.value);
    workflow.parameters = [
      { name: 'amount', label: '樣件數量', kind: 'integer', required: true, default: 17 },
      { name: 'unit', label: '單位', kind: 'select', default: 'mm', choices: [{ value: 'mm', label: '毫米' }] },
    ];
    workflow.steps = [
      { capability: 'oep/value@1.0.0', inputs: { value: { source: 'run', path: ['amount'] } } },
      { capability: 'oep/request-input@1.0.0', inputs: {
        prompt: { source: 'fixed', value: 'Record sample' },
        fields: { source: 'fixed', value: [{ name: 'result', label: 'Result', kind: 'text', required: true }] }
      } },
    ];
    field.value = JSON.stringify(workflow);
    field.dispatchEvent(new Event('input', { bubbles: true }));
  }`);
  await click('[data-workflow-action=check]');
  await page.ready("document.querySelector('[data-workflow-field=amount]')?.value === '17'");
  assert.equal(await page.evaluate("document.querySelector('[data-workflow-action=preview]').classList.contains('button-primary')"), true);
  assert.equal(await page.evaluate("document.querySelector('[data-workflow-field=amount]').type"), 'number');
  assert.equal(await page.evaluate("document.querySelector('[data-workflow-field=unit]').value"), 'mm');
  const resume = async () => {
    await page.ready("document.querySelector('[data-workflow-result=awaiting-input]') && document.querySelector('[data-workflow-action=resume]')", 40_000);
    await page.evaluate("document.querySelector('[data-workflow-field=result]').value = 'BROWSER-17'");
    await click('[data-workflow-action=resume]');
  };
  await click('[data-workflow-action=preview]');
  await resume();
  await page.ready("document.querySelector('[data-workflow-result=succeeded]') && !document.querySelector('[data-workflow-action=approve]').disabled", 40_000);
  assert.equal(await page.evaluate("document.querySelector('[data-workflow-output]').closest('details').open"), false);
  await click('details:has(> [data-workflow-output]) > summary');
  assert.match(await page.evaluate<string>("document.querySelector('[data-workflow-output]').textContent"), /BROWSER-17/u);
  await page.ready("document.querySelector('#workflows-list [data-capability-state=needs-approval] button')?.textContent === '檢閱並執行'");
  await page.evaluate("window.syntheticWorkflowConfirm = window.confirm; window.confirm = () => true");
  await click('[data-workflow-action=approve]');
  // Run is shown on drafts too, so wait for the install (Approve hides) rather than for Run.
  await page.ready("document.querySelector('[data-workflow-action=approve]').hidden && !document.querySelector('[data-workflow-action=run]').hidden");
  await page.ready("document.querySelector('#workflows-list [data-capability-state=installed] button')?.textContent === '執行'");
  await click('#panel-tabs [aria-selected=true] + .close-tab');
  await click('#workflows-list [data-feature-focus]');
  await page.ready("document.querySelector('[data-workflow-action=run]').classList.contains('button-primary')");
  assert.equal(await page.evaluate("document.querySelector('.workflow-advanced').open"), false);
  assert.equal(await page.evaluate("document.querySelector('[data-workflow-field=amount]').checkVisibility()"), true);
  await screenshot('workflow-run-dark-zh-tw', 'dark');
  await page.command('Emulation.setDeviceMetricsOverride', { width: 390, height: 844, deviceScaleFactor: 1, mobile: false });
  await page.ready("innerWidth === 390 && document.querySelector('#chat-files').getAttribute('aria-modal') === 'true'");
  await assertWorkbenchFits(page, 'Workflow run form narrow');
  await page.command('Emulation.clearDeviceMetricsOverride');
  await page.ready("innerWidth > 900 && document.querySelector('#chat-files').getAttribute('aria-modal') !== 'true'");
  await click('[data-workflow-action=run]');
  await resume();
  await page.ready("document.querySelector('.workflow-preview ol').textContent.includes('正式執行') && document.querySelector('[data-workflow-result=succeeded]')", 40_000);
  await click('[data-workflow-action=revise]');
  const activeWorkflow = '#file-preview .feature-preview:not([hidden]) .workflow-preview';
  const draftSource = activeWorkflow + ' .workflow-advanced textarea';
  await page.ready(`document.querySelector('${draftSource}')?.value.includes('synthetic/browser-preview@1.0.1')`);
  assert.match(await page.evaluate<string>("document.querySelector('#panel-tabs [aria-selected=true]').textContent"), /版本 1\.0\.1/u);
  assert.equal(await page.evaluate(`document.querySelector('${activeWorkflow} [data-workflow-action=approve]').disabled`), true);
  assert.equal(await page.evaluate("document.querySelector('#workflows-list [data-capability-state=installed] .capability-identity').textContent"),
    'synthetic/browser-preview@1.0.0');
  await page.command('Emulation.setDeviceMetricsOverride', { width: 1440, height: 1000, deviceScaleFactor: 1, mobile: false });
  const workflowColumns = () => page.evaluate<number>(`getComputedStyle(document.querySelector(
    '#workflows-list .capability-cards')).gridTemplateColumns.split(' ').filter(width => width !== '0px').length`);
  const resizePanel = (key: string) => page.evaluate(`document.querySelector('#panel-splitter').dispatchEvent(
    new KeyboardEvent('keydown', { key: ${JSON.stringify(key)} }))`);
  await page.ready("innerWidth === 1440 && document.querySelector('#panel-splitter').checkVisibility()");
  await resizePanel('Home');
  assert.ok(await workflowColumns() >= 2);
  await resizePanel('End');
  assert.equal(await workflowColumns(), 1);
  await assertWorkbenchFits(page, 'Capabilities with expanded side panel');
  await page.evaluate("document.querySelector('#panel-splitter').dispatchEvent(new MouseEvent('dblclick'))");
  await page.command('Emulation.clearDeviceMetricsOverride');
  await screenshot('workflow-revision-zh-tw', 'light', true);
  await click(activeWorkflow + ' .workflow-advanced > summary');
  const revision = JSON.parse(await page.evaluate<string>(`document.querySelector('${draftSource}').value`));
  revision.description = '補記樣件的檢驗結果與量測單位。';
  await set(draftSource, JSON.stringify(revision));
  await click(activeWorkflow + ' [data-workflow-action=check]');
  await page.ready(`document.querySelector('${activeWorkflow} [role=status]').textContent.includes('已通過檢查')`);
  await click(activeWorkflow + ' [data-workflow-action=discard]');
  await page.ready("!document.querySelector('#workflows-list [data-feature-focus=\"workflow-synthetic/browser-preview@1.0.1\"]')");
  await page.evaluate("window.confirm = window.syntheticWorkflowConfirm; delete window.syntheticWorkflowConfirm");
  await click('#panel-tabs [aria-selected=true] + .close-tab');
  for (const [namespace, name, title, description] of [
    ['business-cards', 'fixture-summary', '整理展會聯絡人', '預覽如何整理展會的聯絡人清單。'],
    ['engineering', 'fixture-summary', '量測檔案彙整', '核對樣件量測檔案並整理批次清單。'],
    ['engineering', 'fixture-calibration', '校正紀錄', '核對樣件的校正日期與檢查結果。'],
  ]) {
    const fixture = join(root, 'capabilities-' + namespace + '-' + name + '.json');
    writeFileSync(fixture, JSON.stringify({
      title, description,
      metadata: { identity: namespace + '/' + name + '@1.0.0' },
      steps: [{ capability: 'oep/value@1.0.0', inputs: { value: { source: 'fixed', value: 'FIXTURE-17' } } }],
    }));
    await putFile('#workflow-file', fixture);
    await page.ready(`[...document.querySelectorAll('#workflows-list h3')].some(heading => heading.textContent === ${JSON.stringify(title)})`);
  }
  assert.deepEqual(await page.evaluate("[...document.querySelectorAll('#workflows-list h2')].map(node => node.textContent)"), ['名片', '工程', '自訂']);
  await screenshot('workflow-library-zh-tw', 'light', true);
  await click('#workflow-add summary');
  await click('#create-workflow-sop');
  await page.ready("document.querySelector('.workflow-preview input[type=file]')");
  await inLocales(page, async locale => {
    assert.equal(await page.evaluate("document.querySelector('.workflow-preview label span').textContent"),
      locale === 'en' ? 'Paste SOP text' : '貼上 SOP 文字');
  });
  await click('#panel-tabs [aria-selected=true] + .close-tab');
  await mapping.check('capabilities-knowledge', '#capability-knowledge-panel', { selectors: ['#import-published-knowledge', '#published-knowledge-list', '#published-knowledge-search'] });
  await mapping.check('capabilities-mcp', '#capability-mcp-panel', { selectors: ['#mcp-add', '#mcp-import', '#mcp-servers',
    '#mcp-restart-bar #mcp-restart', '#mcp-status', '#mcp-search'] });

  await page.command('Emulation.setDeviceMetricsOverride', { width: 390, height: 844, deviceScaleFactor: 1, mobile: false });
  await page.ready('innerWidth === 390 && document.querySelector("#session-sidebar").hidden');
  const tabKey = async (key: string, windowsVirtualKeyCode: number) => {
    for (const type of ['keyDown', 'keyUp']) await page.command('Input.dispatchKeyEvent', { type, key, code: key, windowsVirtualKeyCode });
  };
  const sharePaneReady = (pane: string) => page.ready(`
    document.querySelector('#share-open-${pane}').getAttribute('aria-selected') === 'true' &&
    !document.querySelector('#share-${pane}-pane').hidden &&
    !document.querySelector('#share-workspace').hasAttribute('aria-busy')
  `);
  await page.evaluate("document.querySelector('#capability-workflows').focus()");
  await tabKey('ArrowRight', 39);
  await page.ready("document.activeElement.id === 'capability-knowledge' && !document.querySelector('#capability-knowledge-panel').hidden");
  await tabKey('End', 35);
  assert.deepEqual(await page.evaluate(`(() => {
    const strip = document.querySelector('#capability-tabs[role=tablist]');
    const active = strip.querySelector('[role=tab][aria-selected=true]');
    const first = strip.querySelector('[role=tab]');
    const style = getComputedStyle(active);
    return {
      active: active.id,
      focused: active === document.activeElement,
      selectedPanel: !document.getElementById(active.getAttribute('aria-controls')).hidden,
      tabStops: [...strip.querySelectorAll('[role=tab]')].filter(tab => tab.tabIndex === 0).length,
      scrolls: strip.scrollWidth > strip.clientWidth && strip.scrollLeft > 0,
      singleRow: active.offsetTop === first.offsetTop,
      underline: style.borderBottomColor !== getComputedStyle(first).borderBottomColor,
      focusRing: style.outlineStyle === 'solid',
    };
  })()`), { active: 'capability-share', focused: true, selectedPanel: true, tabStops: 1, scrolls: true,
    singleRow: true, underline: true, focusRing: true });
  await sharePaneReady('connection');
  await page.ready("document.querySelector('#share-navigation').getAttribute('aria-orientation') === 'horizontal'");
  await page.evaluate("document.querySelector('#share-open-connection').focus()");
  await tabKey('ArrowRight', 39);
  await sharePaneReady('catalog');
  await tabKey('ArrowRight', 39);
  await sharePaneReady('publish');
  assert.equal(await page.evaluate("document.activeElement.id"), 'share-open-publish');
  await tabKey('ArrowLeft', 37);
  await sharePaneReady('catalog');
  await page.evaluate("document.querySelector('#capability-share').focus()");
  await tabKey('Home', 36);
  assert.equal(await page.evaluate("document.activeElement.matches('#capability-plugins[aria-selected=true]')"), true);
  await tabKey('ArrowLeft', 37);
  assert.equal(await page.evaluate("document.activeElement.matches('#capability-share[aria-selected=true]')"), true);
  await tabKey('ArrowLeft', 37);
  await tabKey('ArrowLeft', 37);
  await page.ready("document.activeElement.matches('#capability-knowledge[aria-selected=true]') && !document.querySelector('#capability-knowledge-panel').hidden");
  await inLocales(page, async (locale) => {
    assert.equal(await page.evaluate("document.querySelector('#capabilities-title').textContent"), locale === 'en' ? 'Capabilities' : '能力');
    assert.equal(await page.evaluate("document.querySelector('#published-knowledge-import-title').textContent"),
      locale === 'en' ? 'Import a knowledge base' : '知識庫匯入');
  });
  await assertWorkbenchFits(page, 'Capabilities narrow');
  await page.command('Emulation.clearDeviceMetricsOverride');
  await page.ready('!document.querySelector("#session-sidebar").hidden');
  await click('#capability-share');
  await sharePaneReady('catalog');
  await page.ready("document.querySelector('#share-navigation').getAttribute('aria-orientation') === 'vertical'");
  await page.evaluate("document.querySelector('#share-open-catalog').focus()");
  await tabKey('ArrowUp', 38);
  await sharePaneReady('connection');
  await tabKey('ArrowDown', 40);
  await sharePaneReady('catalog');
  assert.equal(await page.evaluate("document.activeElement.id"), 'share-open-catalog');
  await click('#capability-knowledge');
  if (useSkill) {
    const { snapshot } = goldFixture();
    const publication = join(root, 'inspection-knowledge.oepkb');
    snapshot.vault.title = '樣件檢驗指南';
    writeFileSync(publication, writePortable(snapshot, { classification: 'public' }));
    await putFile('#published-knowledge-file', publication);
    await page.ready("document.querySelector('#published-knowledge-list h3')?.textContent === '樣件檢驗指南'");
    await set('#published-knowledge-search', '項目不存在');
    await page.ready("document.querySelector('#published-knowledge-list .capability-card').hidden");
    await set('#published-knowledge-search', '樣件檢驗');
    await assertUiTextInThemes(page, '#published-knowledge-list');
    await screenshot('knowledge-zh-tw');
    await click('#published-knowledge-list .button-primary');
    await page.ready(`document.querySelector('#knowledge-view').checkVisibility() && document.querySelector('#vault').value === ${JSON.stringify('oepkb/' + sha256(canonical(['file', snapshot.vault.id])))}`);
    await click('#open-capabilities');
    await click('#capability-mcp');
    await page.evaluate(`(async () => {
      const { request } = await import('/api.js');
      await request('/api/settings/mcp/custom', { data: {
        action: 'create', name: 'fixture-meter', transport: 'stdio',
        command: ${JSON.stringify([process.execPath, resolve('tests/fixtures/mcp/stdio.mjs')])}, cwd: ${JSON.stringify(root)},
        environment: [], enabled: false, dataScope: 'Fixture calibration', appliesToProjects: ['default'],
        timeouts: { startup: 5000, catalog: 5000, execution: 5000 },
      } });
    })()`);
    await click('#capability-mcp');
    await page.ready("document.querySelector('#mcp-servers .mcp-card h4')?.textContent === 'fixture-meter'");
    await set('#mcp-search', '項目不存在');
    await page.ready("document.querySelector('#mcp-servers .mcp-card').hidden");
    await set('#mcp-search', 'meter');
    await page.ready("document.querySelector('#mcp-servers .mcp-card .button-primary').checkVisibility()");
    await assertUiTextInThemes(page, '#capability-mcp-panel');
    await screenshot('mcp-zh-tw');
  }
  await click('#open-chat');
  mapping.finish();
}
