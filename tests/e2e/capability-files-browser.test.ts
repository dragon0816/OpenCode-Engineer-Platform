// 從檔案匯入 buttons in paired Chromium (owner request 2026-12-11): each kind's page imports its offline file through the
// normal path, names a file of another kind, and offers 匯出成檔案 on the imported item. Synthetic fixtures only.
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';
import { strToU8, zipSync } from 'fflate';
import { startAdapter } from '../../apps/adapter/src/main.ts';
import { startRuntime } from '../../apps/launcher/src/runtime.ts';
import en from '../../apps/web/src/i18n/en.js';
import { putBrowserFile } from './capabilities-browser.ts';
import { chromium } from './chromium.ts';
import { selectLocale } from './gui-locales.ts';
import { dataDirectory } from './test-data.ts';
import { webAPI } from './web-api.ts';

// zh-TW.js has no type declaration (en.d.ts describes both), so it is loaded untyped.
const zhTW = (await import('../../apps/web/src/i18n/zh-TW.js' as string)).default as Record<string, string>;
const texts = { en, 'zh-TW': zhTW } as Record<'en' | 'zh-TW', Record<string, string>>;
const fill = (text: string, values: Record<string, string>) => text.replace(/\{(\w+)\}/g, (match, name: string) => values[name] ?? match);

test('paired Chromium imports a Skill, a Workflow and an MCP file with 從檔案匯入 and exports them again', { timeout: 240_000 }, async (t) => {
  const root = mkdtempSync(join(dataDirectory(), 'files-browser-'));
  const profile = join(root, 'profile');
  mkdirSync(profile);
  const alias = 'synthetic-files';
  // A real runtime with a synthetic gateway (as host-grants-browser): the page pairs and loads as on an owner's PC.
  const runtime = await startRuntime(root, {
    url: 'http://example.invalid/v1', alias, key: randomUUID(), isolatedJob: true,
    fetch: async (target, init) => {
      if (String(target).endsWith('/models')) return Response.json({ data: [{ id: alias }] });
      if (String(init?.body).includes('Reply with exactly OEP-READY.')) {
        return Response.json({ choices: [{ message: { content: 'OEP-READY' }, finish_reason: 'stop' }] });
      }
      assert.fail('Importing and exporting files needs no model request');
    },
  }, profile);
  const cleanup: (() => Promise<unknown> | unknown)[] = [() => runtime.stop()];
  t.after(async () => { for (const close of cleanup.reverse()) await close(); });
  const app = await startAdapter(root, runtime, () => {}, false);
  cleanup.push(() => app.close());
  const page = await chromium(join(root, 'chromium'));
  cleanup.push(() => page.close());
  const click = (selector: string) => page.evaluate(`document.querySelector(${JSON.stringify(selector)}).click()`);
  const text = (selector: string) => page.evaluate<string>(`document.querySelector(${JSON.stringify(selector)})?.textContent ?? ''`);
  const visible = (selector: string) => page.evaluate<boolean>(`Boolean(document.querySelector(${JSON.stringify(selector)})?.checkVisibility())`);
  const waitText = (selector: string, expected: string) =>
    page.ready(`(document.querySelector(${JSON.stringify(selector)})?.textContent ?? '').includes(${JSON.stringify(expected)})`, 20_000);
  await page.command('Page.navigate', { url: app.pairURL() });
  await page.ready("location.hash === '' && !document.querySelector('#open-capabilities').disabled", 30_000);
  // The page holds the pairing; the API client pairs afterwards with a fresh ticket.
  const api = await webAPI(app.pairURL());
  assert.equal(await page.evaluate("document.querySelector('#capability-workflows').hidden"), false, 'Workflows are on by default');

  for (const locale of ['zh-TW', 'en'] as const) {
    await t.test(locale, async () => {
      const say = texts[locale];
      const tag = locale.toLowerCase();
      await page.command('Emulation.setDeviceMetricsOverride', { width: 1440, height: 920, deviceScaleFactor: 1, mobile: false });
      await selectLocale(page, locale);
      await click('#open-capabilities');

      // Skill: a Skill package ZIP.
      await click('#capability-skills');
      await page.ready("document.querySelector('#capability-skill-panel').checkVisibility()");
      assert.equal(await visible('#import-skill-file'), true);
      assert.equal(await text('#import-skill-file'), say['capabilityFiles.import']);
      const skill = 'synthetic-browser-' + tag;
      const skillFile = join(root, skill + '.zip');
      writeFileSync(skillFile, zipSync({ [skill + '/SKILL.md']: strToU8(`---\nname: ${skill}\ndescription: Synthetic browser Skill\n---\nWrite one synthetic line.\n`) }));
      await putBrowserFile(page, '#skill-import-file', skillFile);
      await waitText('#skills-status', say['capabilityFiles.skill-imported']);
      const manage = `details[data-skill=${JSON.stringify(skill)}]`;
      await page.ready(`Boolean(document.querySelector(${JSON.stringify(manage)}))`);
      await page.evaluate(`{
        const details = document.querySelector(${JSON.stringify(manage)});
        details.open = true;
        [...details.querySelectorAll('button')].find(button => button.textContent === ${JSON.stringify(say['capabilityFiles.export'])}).click();
      }`);
      await page.ready(`document.querySelector('#skills-status').dataset.exported === ${JSON.stringify(skill + '.zip')}`);
      await waitText('#skills-status', fill(say['capabilityFiles.exported'], { file: skill + '.zip' }));

      // Workflow: a .oepflow.json file arrives as a draft; a Workflow file on the Skill page names the right page.
      const id = `synthetic/browser-${tag}@1.0.0`;
      const workflowFile = join(root, `browser-${tag}-1.0.0.oepflow.json`);
      writeFileSync(workflowFile, JSON.stringify({ kind: 'workflow', description: 'Read a synthetic browser inventory.',
        steps: [{ capability: 'synthetic/inventory@1.0.0' }], parameters: [],
        metadata: { identity: { namespace: 'synthetic', name: 'browser-' + tag, version: '1.0.0' }, lifecycle: 'draft', visibility: 'private' } },
      null, 2) + '\n');
      await putBrowserFile(page, '#skill-import-file', workflowFile);
      await waitText('#skills-status', say['server.capability-file-is-workflow']);
      await click('#capability-workflows');
      await page.ready("document.querySelector('#capability-workflow-panel').checkVisibility()");
      assert.equal(await text('#import-workflow-file'), say['capabilityFiles.import']);
      await putBrowserFile(page, '#workflow-import-file', workflowFile);
      await waitText('#workflows-status', say['capabilityFiles.workflow-imported']);
      await page.ready(`Boolean(document.querySelector('[data-export-workflow=${JSON.stringify(id)}]'))`);
      await click(`[data-export-workflow=${JSON.stringify(id)}]`);
      await page.ready(`document.querySelector('#workflows-status').dataset.exported === ${JSON.stringify(`browser-${tag}-1.0.0.oepflow.json`)}`);

      // MCP: the file opens the install dialog with its source and a note that the program is not on this computer.
      await click('#capability-mcp');
      await page.ready("Boolean(document.querySelector('#mcp-import-oep-file')?.checkVisibility())");
      assert.equal(await text('#mcp-import-oep-file'), say['capabilityFiles.import']);
      const program = `synthetic-browser-${tag}-mcp.exe`;
      const mcpFile = join(root, `browser-${tag}.oepmcp.json`);
      writeFileSync(mcpFile, JSON.stringify({ format: 'oep.mcp/v1', name: 'Synthetic browser ' + tag, transport: 'stdio',
        command: { program, args: ['--stdio'] }, env: [{ name: 'SYNTHETIC_BROWSER_KEY' }], tools: [{ name: 'search', effect: 'read' }],
        side_effects: 'Reads a synthetic index.', data_scope: 'Search terms.' }, null, 2) + '\n');
      await putBrowserFile(page, '#mcp-import-file', mcpFile);
      await page.ready("document.querySelector('#share-mcp-dialog').open", 20_000);
      const dialog = await text('#share-mcp-dialog');
      assert.ok(dialog.includes(fill(say['capabilityFiles.source-file'], { file: `browser-${tag}.oepmcp.json` })), dialog);
      assert.ok(dialog.includes(fill(say['capabilityFiles.mcp-program-missing'], { program })), dialog);
      assert.ok(dialog.includes('SYNTHETIC_BROWSER_KEY'), dialog);
      assert.equal(await page.evaluate<boolean>('document.documentElement.scrollWidth <= document.documentElement.clientWidth'), true);
      await page.evaluate("document.querySelector('#share-mcp-dialog').close()");
      // Nothing was created: the server only exists after the owner confirms the dialog.
      const servers = (await (await api.get('/api/settings/mcp/custom')).json() as { servers: { name: string }[] }).servers;
      assert.equal(servers.some(({ name }) => name === 'Synthetic browser ' + tag), false);

      // Applications keep their file button, now named 從檔案匯入 as on the other pages.
      assert.equal(say['applications.install-file'], say['capabilityFiles.import']);
    });
  }
});
