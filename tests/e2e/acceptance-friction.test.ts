import assert from 'node:assert/strict';
import { createHash, randomUUID } from 'node:crypto';
import { existsSync, mkdtempSync, readFileSync, readdirSync, rmSync } from 'node:fs';
import { extname, join } from 'node:path';
import { test } from 'node:test';
import { startAdapter } from '../../apps/adapter/src/main.ts';
import { WebStore } from '../../apps/adapter/src/runs/web-store.ts';
import type { Runtime } from '../../apps/launcher/src/runtime.ts';
import { until } from '../../scripts/phase0/probe-http.ts';
import { memoryHelper } from '../fixtures/external-helpers/memory-cli.ts';
import { syntheticDocx, syntheticPptx } from '../fixtures/knowledge/office.ts';
import { guardedFixtureDirectory } from '../project-test-directory.ts';
import { chromium } from './chromium.ts';
import { dataDirectory } from './test-data.ts';
import { webAPI } from './web-api.ts';

const runtime = (root: string) => {
  const alias = 'synthetic-acceptance';
  return {
    root, version: '2.3.2', alias, aliases: [alias], builtInAliases: [alias], credentialsConfigured: true,
    gatewayCursor: () => 0, gatewaySince: () => [], aliasHealth: () => [{ alias, healthy: true }],
    checkAliases: async () => true, setTurnBoundary: () => undefined, redact: (value: string) => value,
    endpoint: { request: async () => new Response(null, { status: 503 }) },
    client: {
      session: { create: async (profile: object) => ({ ...profile, id: randomUUID() }) },
      message: { list: async () => ({ data: [] }) },
    },
  } as unknown as Runtime;
};
const json = async (response: Response, status = 200) => {
  const result = await response.json();
  assert.equal(response.status, status, JSON.stringify(result));
  return result;
};
const get = (selector: string) => 'document.querySelector(' + JSON.stringify(selector) + ')';

test('chat lists helper changes, opens their review, and applies them from the conversation', { timeout: 90_000 }, async t => {
  const root = mkdtempSync(join(dataDirectory(), 'helper-notice-'));
  const folder = guardedFixtureDirectory('oep-helper-notice-');
  t.after(() => rmSync(folder, { recursive: true, force: true }));
  const helper = memoryHelper(root);
  const adapter = await startAdapter(root, runtime(root), () => {}, false, undefined, undefined, {
    executor: helper.executor, intakeFixture: () => ({ installation: 'detected', login: 'signedIn', version: '1.2.3' }),
  });
  try {
    const api = await webAPI(adapter.pairURL());
    const settings = '/api/settings/external-helpers';
    const { provider, revision } = (await json(await api.get(settings)))[0];
    await json(await api.post(settings, { provider, revision, enabled: true }));
    const agents = '/api/agents';
    const { agent } = await json(await api.post(agents, { name: 'Synthetic project assistant', modelSource: provider,
      revision: (await json(await api.get(agents))).revision, projectFolder: { path: folder } }), 201);
    const sessionPath = `${agents}/${agent.id}/workspaces/${agent.workspaces.find((workspace: { isDefault: boolean }) => workspace.isDefault).id}/sessions`;
    const { id } = await json(await api.post(sessionPath, {}), 201);
    const runId = randomUUID();
    const page = await chromium(join(root, 'br'));
    try {
      const output = join(folder, 'synthetic-result.txt');
      const card = get(`[data-helper-project-change="${runId}"]`);
      await page.command('Page.navigate', { url: adapter.pairURL() });
      await page.ready(`location.hash === '' && ${get(`[data-session="${id}"]`)} != null`);
      await page.evaluate(`${get(`[data-session="${id}"]`)}.click()`);
      await page.ready(`!${get('#send')}.disabled`);
      await json(await api.post(`${sessionPath}/${id}/turns`, { id: runId, text: 'Synthetic edit', attachments: [], workbook: false }), 202);
      await page.ready(`${card}?.querySelectorAll('button').length === 2`, 30_000);
      await page.evaluate(`${get('#menu-locale')}.value = 'en'; ${get('#menu-locale')}.dispatchEvent(new Event('change'))`);
      assert.deepEqual(await page.evaluate(`[${card}.querySelector('p').textContent,
        ...Array.from(${card}.querySelectorAll('button'), button => button.textContent)]`), ['1 file changed', 'Review', 'Apply']);
      assert.equal(existsSync(output), false);
      await page.evaluate(`${card}.querySelector('button').click()`);
      await page.ready(`${get('#project-change-apply')}?.checkVisibility()`);
      assert.match(await page.evaluate<string>(`${get('#project-change-apply')}.parentElement.textContent`), /synthetic-result\.txt/);
      await page.evaluate(`${get('#panel-tabs [aria-selected=true] + .close-tab')}.click()`);
      await page.evaluate(`${card}.querySelector('button:last-child').click()`);
      await until(async () => (await json(await api.get(`${agents}/${agent.id}/project-changes/${runId}`))).state === 'applied' || undefined,
        30_000);
      assert.equal(readFileSync(output, 'utf8'), 'Synthetic verified output\n');
      await page.ready(`!${card}`, 30_000);
    } finally { await page.close(); }
  } finally { await adapter.close(); }
});

test('both contact formats download twice from the same review page', { timeout: 45_000 }, async () => {
  const root = mkdtempSync(join(dataDirectory(), 'repeat-contacts-'));
  const store = new WebStore(join(root, 'web.sqlite'));
  try {
    store.savePreviewSettings(['workflows']);
    const cards = store.businessCards();
    const { id } = cards.stage('synthetic-export', 'add-card', { candidates: [{ name: 'Synthetic Contact', email: 'test@example.invalid' }] }, false);
    cards.decide(id, 'approve');
  } finally { store.close(); }
  const adapter = await startAdapter(root, runtime(root), () => {}, false);
  try {
    const profile = join(root, 'br');
    const downloads = join(profile, 'downloads');
    const page = await chromium(profile);
    try {
      await page.command('Page.navigate', { url: adapter.pairURL() });
      await page.ready(`location.hash === '' && !${get('#new-agent')}.disabled`);
      await page.evaluate(`${get('#open-review')}.click()`);
      const start = await page.evaluate('location.href');
      const files = (kind: string) => readdirSync(downloads).filter(name => extname(name) === '.' + kind);
      for (const kind of ['csv', 'vcf', 'csv', 'vcf']) {
        const link = get(`[data-business-export="${kind}"]`);
        await page.ready(`${link}?.checkVisibility()`);
        const prior = files(kind);
        const point = await page.evaluate<{ x: number; y: number }>(`(() => {
          const link = ${link};
          link.scrollIntoView({ block: 'center' });
          const box = link.getBoundingClientRect();
          return { x: box.x + box.width / 2, y: box.y + box.height / 2 };
        })()`);
        for (const type of ['mousePressed', 'mouseReleased']) {
          await page.command('Input.dispatchMouseEvent', { ...point, type, button: 'left', clickCount: 1 });
        }
        const download = await until(async () => files(kind).find(name => !prior.includes(name)), 10_000);
        assert.match(readFileSync(join(downloads, download), 'utf8'), /Synthetic Contact/);
        assert.equal(await page.evaluate('location.href'), start);
      }
    } finally { await page.close(); }
  } finally { await adapter.close(); }
});

test('Word and PowerPoint uploads project document text into chat attachments', { timeout: 40_000 }, async () => {
  const root = mkdtempSync(join(dataDirectory(), 'office-upload-'));
  const adapter = await startAdapter(root, runtime(root), () => {}, false);
  try {
    const api = await webAPI(adapter.pairURL());
    const sessions = '/api/projects/default/sessions';
    const { id } = await json(await api.post(sessions, { agent: 'inspector' }), 201);
    for (const [name, data, text] of [
      ['brief.docx', syntheticDocx(['Synthetic brief paragraph']), 'Synthetic brief paragraph'],
      ['brief.pptx', syntheticPptx([{ lines: ['Synthetic slide text'] }]), 'Slide 1\nSynthetic slide text'],
    ] as const) {
      const uploaded = await json(await api.bytes(`${sessions}/${id}/attachments`, name, Uint8Array.from(data)), 201);
      assert.equal(uploaded.name, name);
      assert.equal(uploaded.converted, true);
      assert.equal(uploaded.projectionSha256, createHash('sha256').update(text).digest('hex'));
    }
  } finally { await adapter.close(); }
});
