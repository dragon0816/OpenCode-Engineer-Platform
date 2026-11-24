import assert from 'node:assert/strict';
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { mock } from 'node:test';
import { samplePlugin } from '../fixtures/plugins/package.ts';
import type { chromium } from './chromium.ts';
import { assertWorkbenchFits, inLocales } from './gui-locales.ts';
import { mappingChecks } from './gui-mapping.ts';

export async function verifyCapabilityWorkbench(page: Awaited<ReturnType<typeof chromium>>, root: string) {
  const click = (selector: string) => page.evaluate(`document.querySelector(${JSON.stringify(selector)}).click()`);
  const putFile = async (selector: string, filename: string) => {
    const { root: documentRoot } = await page.command<{ root: { nodeId: number } }>('DOM.getDocument');
    const { nodeId } = await page.command<{ nodeId: number }>('DOM.querySelector', { nodeId: documentRoot.nodeId, selector });
    await page.command('DOM.setFileInputFiles', { nodeId, files: [filename] });
  };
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
  await mapping.check('capabilities-plugins', '#capability-plugin-panel', { selectors: ['#install-plugin.button-primary', '#plugins-list', '#plugins-status'] });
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
    await page.ready("document.querySelector('#plugin-dialog[open] [role=alert]')?.textContent.includes('外掛預覽已過期')");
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
  await page.ready("document.querySelector('#plugin-dialog[open] .settings-actions button:last-child')?.disabled");
  await acceptPlugin();
  await page.ready("document.querySelector('#plugins-list').textContent.includes('1.0.0')");

  await click('#capability-skills');
  await page.ready("document.querySelector('#skills-list').textContent.includes('hermes-test-driven-development')");
  await mapping.check('capabilities-skills', '#capability-skill-panel', { selectors: ['#install-skill', '#pick-skill-folder', '#skill-assistant', '#skills-list input:checked'] });
  const encoded = Buffer.from(samplePlugin({ version: '1.1.0' })).toString('base64');
  await page.evaluate(`{
    const files = new DataTransfer();
    files.items.add(new File([Uint8Array.from(atob(${JSON.stringify(encoded)}), char => char.charCodeAt(0))], 'update.oepplugin'));
    document.querySelector('#capabilities-view').dispatchEvent(new DragEvent('drop', { dataTransfer: files, bubbles: true, cancelable: true }));
  }`);
  await acceptPlugin();
  await page.ready("document.querySelector('#capability-plugins').getAttribute('aria-selected') === 'true' && document.querySelector('#plugins-list').textContent.includes('1.1.0')");
  await click('#plugins-list .plugin-actions button:last-child');
  await acceptPlugin();
  await page.ready("!document.querySelector('#plugins-list .plugin-row')");

  await click('#capability-workflows');
  const workflow = join(root, 'capability-workflow.json');
  writeFileSync(workflow, JSON.stringify({ metadata: { identity: { namespace: 'synthetic', name: 'browser-preview', version: '1.0.0' } },
    description: 'A synthetic workflow preview.', parameters: [{ name: 'fixture-unit', type: 'text' }],
    steps: [{ capability: 'synthetic/catalog@1.0.0', inputs: {} }] }));
  await putFile('#workflow-file', workflow);
  await page.ready("document.querySelector('#workflows-list summary')?.textContent.includes('browser-preview')");
  await click('#workflows-list summary');
  assert.match(await page.evaluate<string>("document.querySelector('#workflows-list').innerText"), /fixture-unit[\s\S]*synthetic\/catalog/u);
  await mapping.check('capabilities-workflows', '#capability-workflow-panel', { selectors: ['#import-workflow', '#workflows-list details pre', '#workflows-status'] });
  await click('#workflows-list [data-feature-focus]');
  await page.ready("document.querySelector('.workflow-preview textarea')?.value.includes('browser-preview')");
  await inLocales(page, async locale => {
    const label = await page.evaluate("document.querySelector('[data-workflow-action=check]').textContent");
    assert.equal(label, locale === 'en' ? 'Check' : '檢查');
  });
  await click('[data-workflow-action=check]');
  await page.ready("document.querySelector('.workflow-preview [role=status]').textContent.includes('未提供的能力')");
  await page.evaluate(`{
    const field = document.querySelector('.workflow-preview textarea');
    const workflow = JSON.parse(field.value);
    workflow.parameters = [
      { name: 'amount', label: 'Quantity', kind: 'integer', required: true, default: 17 },
      { name: 'unit', label: 'Unit', kind: 'select', default: 'mm', choices: [{ value: 'mm', label: 'mm' }] },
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
  assert.match(await page.evaluate<string>("document.querySelector('.workflow-preview pre').textContent"), /BROWSER-17/u);
  await page.evaluate("window.syntheticWorkflowConfirm = window.confirm; window.confirm = () => true");
  await click('[data-workflow-action=approve]');
  await page.ready("!document.querySelector('[data-workflow-action=run]').hidden");
  await click('[data-workflow-action=run]');
  await resume();
  await page.ready("document.querySelector('.workflow-preview ol').textContent.includes('正式執行') && document.querySelector('[data-workflow-result=succeeded]')", 40_000);
  await page.evaluate("window.confirm = window.syntheticWorkflowConfirm; delete window.syntheticWorkflowConfirm");
  await click('#panel-tabs [aria-selected=true] + .close-tab');
  await click('#create-workflow-sop');
  await page.ready("document.querySelector('.workflow-preview input[type=file]')");
  await inLocales(page, async locale => {
    assert.equal(await page.evaluate("document.querySelector('.workflow-preview label span').textContent"),
      locale === 'en' ? 'Paste SOP text' : '貼上 SOP 文字');
  });
  await click('#panel-tabs [aria-selected=true] + .close-tab');
  await mapping.check('capabilities-knowledge', '#capability-knowledge-panel', { selectors: ['#import-published-knowledge', '#pick-published-knowledge-folder', '#published-knowledge-consent', '#published-knowledge-list'] });
  await mapping.check('capabilities-mcp', '#capability-mcp-panel', { selectors: ['#mcp-add', '#mcp-import', '#mcp-servers', '#mcp-restart-bar #mcp-restart', '#mcp-status'] });

  await page.command('Emulation.setDeviceMetricsOverride', { width: 390, height: 844, deviceScaleFactor: 1, mobile: false });
  await page.ready('innerWidth === 390 && document.querySelector("#session-sidebar").hidden');
  await page.evaluate("document.querySelector('#capability-workflows').focus()");
  await page.command('Input.dispatchKeyEvent', { type: 'keyDown', key: 'ArrowRight', code: 'ArrowRight', windowsVirtualKeyCode: 39 });
  await page.command('Input.dispatchKeyEvent', { type: 'keyUp', key: 'ArrowRight', code: 'ArrowRight', windowsVirtualKeyCode: 39 });
  await page.ready("document.activeElement.id === 'capability-knowledge' && !document.querySelector('#capability-knowledge-panel').hidden");
  await inLocales(page, async (locale) => {
    assert.equal(await page.evaluate("document.querySelector('#capabilities-title').textContent"), locale === 'en' ? 'Capabilities' : '能力');
    assert.equal(await page.evaluate("document.querySelector('#capability-knowledge-panel h2').textContent"),
      locale === 'en' ? 'Import a knowledge base' : '知識庫匯入');
  });
  await assertWorkbenchFits(page, 'Capabilities narrow');
  await page.command('Emulation.clearDeviceMetricsOverride');
  await page.ready('!document.querySelector("#session-sidebar").hidden');
  await click('#open-chat');
  mapping.finish();
}
