import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { createHash, randomUUID } from 'node:crypto';
import { copyFileSync, existsSync, linkSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmdirSync, unlinkSync, utimesSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { join, resolve } from 'node:path';
import { test } from 'node:test';
import { strFromU8, unzipSync, zipSync } from 'fflate';
import { startAdapter } from '../../apps/adapter/src/main.ts';
import { biQueryTool, knowledgeTool, readFileTool, statusTool, workflowTool } from '../../apps/adapter/src/opencode/permissions.ts';
import { skillDiscovery } from '../../apps/adapter/src/runs/capability-library.ts';
import { targets } from '../../apps/adapter/src/runs/workflow-definition.ts';
import { cardTargets } from '../../apps/adapter/src/runs/business-card-workflows.ts';
import { nccPlanId, nccPrepare, nccRender } from '../../apps/adapter/src/runs/ncc-workflow.ts';
import { WebStore } from '../../apps/adapter/src/runs/web-store.ts';
import { customMcpName } from '../../apps/adapter/src/runs/custom-mcp.ts';
import { readMcpFingerprint } from '../../apps/adapter/src/runs/mcp-trust.ts';
import { startRuntime, type Runtime } from '../../apps/launcher/src/runtime.ts';
import { TelegramApi } from '../../apps/adapter/src/telegram/poller.ts';
import { sse, until } from '../../scripts/phase0/probe-http.ts';
import { goldFixture } from '../fixtures/knowledge/gold.ts';
import { pdf, stream } from '../fixtures/knowledge/pdf.ts';
import { writePortable } from '../../packages/knowledge/src/portable.ts';
import { guardedFixtureDirectory } from '../project-test-directory.ts';
import { dataDirectory } from './test-data.ts';
import { completion, toolCall, type WireRequest } from './synthetic-completion.ts';
import { waitForFixtureBroker, webAPI } from './web-api.ts';
import { chromium } from './chromium.ts';
import { putBrowserFile, verifyCapabilityWorkbench } from './capabilities-browser.ts';
import { inLocales } from './gui-locales.ts';
import { syntheticNccFiles } from '../fixtures/workflows/ncc.ts';
import { syntheticSignatureMsg } from '../fixtures/workflows/signature-msg.ts';

const json = async (response: Response, status = 200) => {
  const body = await response.json();
  assert.equal(response.status, status, JSON.stringify(body));
  return body;
};
const skillName = 'synthetic-calibration-skill';
const skillBody = 'Use the SABLE-4821 calibration procedure.';
const encode = (text: string) => new TextEncoder().encode(text);
const sample = (name: string, description = 'A synthetic calibration procedure.') =>
  `---\nname: ${name}\ndescription: ${description}\n---\n${skillBody}\n`;
const common = { url: 'http://example.invalid/v1', alias: 'synthetic-capabilities', isolatedJob: true };
const checkedGateway = (run: typeof fetch): typeof fetch => async (target, init) => {
  if (String(target).endsWith('/models')) return Response.json({ data: [{ id: common.alias }] });
  if (String(init?.body).includes('Reply with exactly OEP-READY.')) {
    return Response.json({ choices: [{ message: { content: 'OEP-READY' }, finish_reason: 'stop' }] });
  }
  try { return await run(target, init); }
  catch (error) {
    console.error('Synthetic capability request failed:', (error as Error).message);
    throw error;
  }
};

const syntheticCard = (path: string) => execFileSync('powershell.exe', ['-NoLogo', '-NoProfile', '-NonInteractive',
  '-File', 'tests/fixtures/workflows/card-photo.ps1', path], { windowsHide: true });

test('Chromium reviews capability cards, runs workflows and revises local capabilities in the colleague channel', { timeout: 160_000 }, async () => {
  const root = mkdtempSync(join(dataDirectory(), 'capability-workbench-'));
  const profile = join(root, 'profile');
  mkdirSync(profile);
  const store = new WebStore(join(root, 'web.sqlite'));
  try {
    store.capabilityLibrary().install(new Map([['SKILL.md', Buffer.from(sample('step-back'))]]), 'Synthetic owner upload');
  } finally { store.close(); }
  const runtime = await startRuntime(root, { ...common, key: randomUUID(),
    fetch: checkedGateway(async () => assert.fail('Unexpected model request from the workbench fixtures')) }, profile);
  try {
    const app = await startAdapter(root, runtime, () => {}, false);
    try {
      const page = await chromium(join(root, 'chromium'));
      try {
        await page.command('Page.navigate', { url: app.pairURL() });
        await page.ready("location.hash === '' && !document.querySelector('#open-capabilities').disabled");
        assert.deepEqual(await page.evaluate("import('/api.js').then(async ({ request }) => (await request('/api/settings/preview')).enabled)"),
          ['externalAgents', 'workflows'], 'External helpers are on by default in a colleague preview too (DECISIONS 2026-11-30)');
        assert.equal(await page.evaluate("document.querySelector('#capability-workflows').hidden"), false);
        assert.equal(await page.evaluate("document.querySelector('#capability-share').hidden"), false);
        await page.evaluate("document.querySelector('#open-capabilities').click(); document.querySelector('#capability-share').click()");
        await page.ready("!document.querySelector('#share-workspace').hasAttribute('aria-busy')");
        await page.evaluate("document.querySelector('#share-open-catalog').click()");
        await page.ready("document.querySelector('#share-catalog-empty').textContent.includes('連結本機')");
        assert.equal(await page.evaluate("document.querySelector('#share-refresh-catalog').disabled"), true);
        assert.equal(await page.evaluate("document.querySelectorAll('.share-catalog-card').length"), 0);
        assert.equal(await page.evaluate("document.querySelector('#share-enroll')"), null);
        await page.evaluate("document.querySelector('#share-open-connection').click()");
        await page.ready("document.querySelector('#share-open-connection').matches('[aria-selected=true]') && !document.querySelector('#share-workspace').hasAttribute('aria-busy')");
        await verifyCapabilityWorkbench(page, root, true, 'step-back');
      } finally { await page.close(); }
    } finally { await app.close(); }
  } finally { await runtime.stop(); }
});

test('Chromium imports the authoring Skill and runs the non-BI Hello plugin', { timeout: 120_000 }, async () => {
  const root = dataDirectory();
  const profile = join(root, 'profile');
  const archive = join(root, 'hello-unsigned-dev.oepplugin');
  mkdirSync(profile);
  execFileSync(process.execPath, ['scripts/plugins/package.mjs', '--pack', 'apps/app-sdk/templates/hello', archive]);
  const runtime = await startRuntime(root, { ...common, key: randomUUID(),
    fetch: checkedGateway(async () => assert.fail('Unexpected model request from the authoring artifacts')) }, profile);
  try {
    const app = await startAdapter(root, runtime, () => {}, false, undefined, undefined, undefined, undefined, undefined,
      { dataRoot: root, version: '1.0.57' });
    try {
      const page = await chromium(join(root, 'chromium'));
      const click = (selector: string) => page.evaluate(`document.querySelector(${JSON.stringify(selector)}).click()`);
      try {
        await page.command('Page.navigate', { url: app.pairURL() });
        await page.ready("location.hash === '' && !document.querySelector('#open-capabilities').disabled");
        await click('#open-capabilities');
        await click('#capability-skills');
        await putBrowserFile(page, '#skill-file', resolve('dist/skills/oep-plugin-developer.zip'));
        const skill = '[data-feature-focus="skill-oep-plugin-developer"]';
        await page.ready(`document.querySelector('${skill}')`);
        await click(`#skills-list .capability-card:has(${skill}) details summary`);
        // Main can enable another Skill directly even when more than 20 are enabled.
        await page.evaluate("window.syntheticLimitConfirm = window.confirm; window.confirm = text => { window.syntheticLimitPrompt = text; return false; }");
        await click('#skill-enable-oep-plugin-developer');
        await page.ready("document.querySelector('#skill-enable-oep-plugin-developer').checked");
        assert.equal(await page.evaluate('window.syntheticLimitPrompt === undefined'), true);
        await page.evaluate('window.confirm = window.syntheticLimitConfirm; delete window.syntheticLimitConfirm; delete window.syntheticLimitPrompt');
        await click(skill);
        await page.ready(`document.querySelector('.skill-detail .skill-procedure')?.textContent.includes('Develop an OEP plugin') &&
          document.querySelector('.skill-detail .skill-procedure').textContent.includes('Use oep_file_read with skill "oep-plugin-developer"')`);
        await click('#open-capabilities');
        await click('#capability-plugins');
        await putBrowserFile(page, '#plugin-file', archive);
        // The Install click grants the declared permissions; there is no consent checkbox (DECISIONS 2026-11-30, 1.0.23 gates).
        await page.ready("document.querySelector('#plugin-dialog[open] .settings-actions button:last-child')");
        assert.equal(await page.evaluate("document.querySelectorAll('#plugin-dialog[open] input[type=checkbox]').length"), 0);
        assert.match(await page.evaluate<string>("document.querySelector('#plugin-dialog').textContent"), /example\.hello\.greeting/);
        await click('#plugin-dialog[open] .settings-actions button:last-child');
        const entry = '[data-plugin-page="example.hello.page"]';
        await page.ready(`document.querySelector('${entry}') && !document.querySelector('#plugin-dialog').open`);
        await inLocales(page, async (locale) => {
          await click(entry);
          const label = locale === 'en' ? 'Run greeting' : '執行問候範例';
          await page.ready(`document.querySelector('#plugin-page-actions button')?.textContent === ${JSON.stringify(label)}`);
          assert.equal(await page.evaluate('document.activeElement.id'), 'plugin-page-title');
        });
        await click(entry);
        await page.ready("document.querySelector('#plugin-page-actions button')");
        await click('#plugin-page-actions button');
        const status = '#plugin-page-actions [role=status]';
        const completed = await page.evaluate("document.documentElement.lang") === 'en' ? 'Worker completed.' : '工作程序已完成。';
        await page.ready(`document.querySelector('${status}')?.textContent === ${JSON.stringify(completed)}`, 45_000);
        await page.ready("document.querySelector('[data-plugin-mailbox] li strong')");
        const row = '[data-plugin-mailbox] li';
        const english = await page.evaluate("document.documentElement.lang") === 'en';
        assert.equal(await page.evaluate(`document.querySelector('${row} strong').textContent`),
          english ? 'The greeting is ready' : '問候訊息已準備好');
        await click(row + ' button');
        const handled = english ? 'Handled' : '已處理';
        await page.ready(`document.querySelector('${row} p').textContent === ${JSON.stringify(handled)}`);
      } finally { await page.close(); }
    } finally { await app.close(); }
  } finally { await runtime.stop(); }
});

test('Chromium runs card upload and review and the NCC plan with typed forms and checkpoints', { timeout: 230_000 }, async (t) => {
  const root = mkdtempSync(join(dataDirectory(), 'aep-browser-'));
  const sources = guardedFixtureDirectory('aep-browser-files-');
  t.after(async () => {
    const { rm } = await import('node:fs/promises');
    await rm(sources, { recursive: true, force: true });
  });
  const profile = join(root, 'profile');
  mkdirSync(profile);
  const photo = join(sources, 'card.png');
  syntheticCard(photo);
  const fixture = syntheticNccFiles(sources);
  const pick = [fixture.catalogue, fixture.template, fixture.photos, fixture.output];
  const runtime = await startRuntime(root, { ...common, key: randomUUID(),
    fetch: checkedGateway(async () => assert.fail('Unexpected Gateway usage in local Workflow')) }, profile);
  try {
    const app = await startAdapter(root, runtime, () => {}, false, undefined, undefined, undefined, undefined,
      async kind => {
        assert.equal(kind, pick.length > 2 ? 'file' : 'folder');
        return [pick.shift()!];
      });
    try {
      const page = await chromium(join(root, 'chromium'));
      try {
        await page.command('Page.navigate', { url: app.pairURL() });
        await page.ready("location.hash === '' && document.querySelector('#new-agent')?.disabled === false");
        const target = (id: string) => '[data-feature-focus=' + JSON.stringify('workflow-' + id) + ']';
        const selector = (field: string) => '[data-workflow-field=' + JSON.stringify(field) + ']';
        const click = (query: string) => page.evaluate('document.querySelector(' + JSON.stringify(query) + ').click()');
        const put = (field: string, value: string) => page.evaluate('document.querySelector(' + JSON.stringify(selector(field)) +
          ').value = ' + JSON.stringify(value));
        const action = (name: string) => '[data-workflow-action=' + name + ']';
        const result = (state: string) => 'document.querySelector("[data-workflow-result=' + state + ']")';
        const waiting = () => page.ready(result('awaiting-input') + ' && document.querySelector("[data-workflow-action=resume]")', 50_000);
        const previewed = () => page.ready(result('succeeded') + ' && !document.querySelector("[data-workflow-action=approve]").disabled', 50_000);
        const approve = async () => {
          await page.evaluate('window.confirm = () => true');
          await click(action('approve'));
          // Run is shown on drafts too, so wait for the install (Approve hides) rather than for Run.
          await page.ready('document.querySelector("[data-workflow-action=approve]").hidden && !document.querySelector("[data-workflow-action=run]").hidden');
        };
        await click('#open-capabilities');
        await click('#capability-workflows');
        const addWorkflow = async (selector: string) => {
          await click('#workflow-add summary');
          await page.ready(`document.querySelector(${JSON.stringify(selector)}).checkVisibility()`);
          await click(selector);
          assert.equal(await page.evaluate("document.querySelector('#workflow-add').open"), false);
        };
        await addWorkflow('#import-aep-cards');
        await page.ready('document.querySelector(' + JSON.stringify(target(cardTargets.addCard)) + ')');
        await click(target(cardTargets.addCard));
        await page.ready('document.querySelector(' + JSON.stringify(selector('photo')) + ')?.type === "file"');
        const { root: document } = await page.command<{ root: { nodeId: number } }>('DOM.getDocument');
        const { nodeId } = await page.command<{ nodeId: number }>('DOM.querySelector', { nodeId: document.nodeId, selector: selector('photo') });
        await page.command('DOM.setFileInputFiles', { nodeId, files: [photo] });
        await page.ready('document.querySelector(' + JSON.stringify(selector('photo')) + ').files.length === 1 && !document.querySelector(' +
          JSON.stringify(selector('photo')) + ').disabled');
        await click(action('preview'));
        await waiting();
        await put('reviewed', 'true');
        await click(action('resume'));
        await previewed();
        await approve();
        await click(action('run'));
        await waiting();
        await click('#open-review');
        await page.ready('document.querySelector("#review-business-pending [data-business-card-proposal]")', 30_000);
        assert.match(await page.evaluate<string>('document.querySelector("#review-business-pending").textContent'), /mira@example\.org/);
        await click('#review-business-pending details summary');
        await click('[data-business-card-action=approve]');
        await page.ready('document.querySelector("#review-business-history [data-business-card-proposal]")');
        await click('#open-capabilities');
        await click('#capability-workflows');
        await click(target(cardTargets.addCard));
        if (!await page.evaluate(result('awaiting-input'))) {
          await page.ready('document.querySelector(".workflow-preview ol button")');
          await click('.workflow-preview ol button');
        }
        await waiting();
        await put('reviewed', 'true');
        await click(action('resume'));
        await page.ready(result('succeeded'), 50_000);
        await click('#panel-tabs [aria-selected=true] + .close-tab');

        await addWorkflow('#import-aep-engineering');
        await page.ready('document.querySelector(' + JSON.stringify(target(nccPlanId)) + ')');
        await click(target(nccPlanId));
        await page.ready('document.querySelector(' + JSON.stringify(selector('catalogue_file')) + ')');
        for (const field of ['catalogue_file', 'template_file', 'photo_dir', 'output_dir']) {
          await click(selector(field) + ' + button, label:has(' + selector(field) + ') + button');
          await page.ready('document.querySelector(' + JSON.stringify(selector(field)) + ').value.length === 36');
        }
        await page.ready('document.querySelector(' + JSON.stringify(selector('station')) + ').options.length === 3');
        assert.deepEqual(await page.evaluate('Array.from(document.querySelector(' + JSON.stringify(selector('station')) +
          ').options).map(option => option.value)'), ['', 'Synthetic Ridge', 'Synthetic Valley']);
        await put('station', 'Synthetic Ridge');
        await put('transmitter', 'true');
        await put('dry_run', 'true');
        await click(action('preview'));
        await previewed();
        assert.deepEqual(readdirSync(fixture.output), []);
        await approve();
        await page.ready('document.querySelector(' + JSON.stringify(selector('station')) + ').value === "Synthetic Ridge"');
        await put('dry_run', 'false');
        await click(action('run'));
        await waiting();
        await click('details:has(> [data-workflow-summary]) > summary');
        const summary = await page.evaluate<string>('document.querySelector("[data-workflow-summary]").textContent');
        assert.equal(JSON.parse(summary).total, 1250);
        assert.deepEqual(readdirSync(fixture.output), []);
        await put('render', 'true');
        await click(action('resume'));
        await page.ready(result('succeeded'), 50_000);
        const [name] = readdirSync(fixture.output);
        assert.match(name, /^ncc-plan-.+\.docx$/);
        const doc = unzipSync(readFileSync(join(fixture.output, name)));
        assert.match(strFromU8(doc['word/document.xml']), /Synthetic Ridge[\s\S]*1,250/u);
        assert.deepEqual(Buffer.from(doc['word/media/oep-ncc-photo-1.png']), fixture.png);
        assert.deepEqual(Buffer.from(doc['word/media/oep-ncc-photo-2.png']), fixture.png);
        assert.deepEqual(readFileSync(fixture.template), Buffer.from(fixture.original));
        const api = await webAPI(app.pairURL());
        const inspection = await json(await api.post('/api/capabilities/workflows/inspect', { id: nccPlanId }));
        const record = inspection.history.find((run: { mode: string }) => run.mode === 'run');
        const completed = await json(await api.post('/api/capabilities/workflows/status', { run: record.id }));
        assert.ok(completed.log.some((item: { target: string; state: string }) => item.target === nccPrepare && item.state === 'succeeded'));
        assert.ok(completed.log.some((item: { target: string; state: string }) => item.target === nccRender && item.state === 'succeeded'));
      } finally { await page.close(); }
    } finally { await app.close(); }
  } finally { await runtime.stop(); }
});

test('business cards use uploaded photos and mail, require Review, and export approved contacts', { timeout: 180_000 }, async () => {
  const root = mkdtempSync(join(dataDirectory(), 'business-cards-'));
  const profile = join(root, 'profile');
  mkdirSync(profile);
  const photo = join(root, 'card.png');
  syntheticCard(photo);
  const runtime = await startRuntime(root, { ...common, key: randomUUID(),
    fetch: checkedGateway(async () => assert.fail('Business card workflow should use local OCR')) }, profile);
  try {
    const app = await startAdapter(root, runtime, () => {});
    try {
      const api = await webAPI(app.pairURL());
      const base = '/api/capabilities/workflows/';
      const review = '/api/business-cards/reviews';
      const id = cardTargets.addCard;
      const post = async (route: string, data: Record<string, unknown> = {}, status = 200) => json(await api.post(base + route, { id, ...data }), status);
      const wait = (run: string) => until(async () => {
        const current = await post('status', { run });
        return current.status === 'running' ? undefined : current;
      }, 35_000);
      const imported = await post('import-aep-cards');
      assert.equal(imported.filter((item: { id: string }) => item.id.startsWith('business-cards/')).length, Object.keys(cardTargets).length);
      assert.equal((await json(await api.get('/api/capabilities/skills'))).skills.some((skill: { name: string }) => skill.name === 'business-cards'), true);
      const input = await json(await api.bytes(base + 'upload', 'card.png', readFileSync(photo)));
      const parameters = { photo: input.id };
      const trial = await post('preview', { parameters });
      const proposed = await wait(trial.id);
      assert.equal(proposed.status, 'awaiting-input', JSON.stringify(proposed));
      assert.deepEqual((await json(await api.get(review))).reviews, []);
      await post('resume', { run: trial.id, prompt: proposed.checkpoint.id, parameters: { reviewed: true } });
      assert.equal((await wait(trial.id)).status, 'succeeded');
      await post('approve', { preview: trial.id });
      const real = await post('run', { parameters });
      const waiting = await wait(real.id);
      assert.equal(waiting.status, 'awaiting-input');
      const [proposal] = (await json(await api.get(review))).reviews;
      assert.equal(proposal.id, waiting.checkpoint.proposal);
      assert.equal(proposal.status, 'pending');
      assert.equal(proposal.changes[0].after.email, 'mira@example.org');
      const answers = { run: real.id, prompt: waiting.checkpoint.id, parameters: { reviewed: true } };
      assert.equal((await post('resume', answers, 409)).errorDetail.code, 'business-card-review-pending');
      const read = (id: string, parameters = {}) => post('preview', { id, parameters }).then(job => wait(job.id));
      assert.deepEqual((await read(cardTargets.find, { query: 'mira' })).outputs.people, []);
      await json(await api.post(review, { action: 'approve', id: proposal.id }));
      await post('resume', answers);
      assert.equal((await wait(real.id)).status, 'succeeded');
      const [person] = (await read(cardTargets.find, { query: 'mira' })).outputs.people;
      assert.equal(person.email, 'mira@example.org');
      const form = await post('inspect', { id: cardTargets.edit });
      assert.ok(form.fields.find((field: { name: string }) => field.name === 'person').choices.some((choice: { value: string }) => choice.value === person.id));

      const eml = ['From: Taylor Synthetic <taylor@example.org>', 'To: inbox@example.org', 'Subject: Synthetic message',
        'MIME-Version: 1.0', 'Content-Type: text/plain; charset=utf-8', '', 'Synthetic message body.', '',
        'Best regards,', 'Taylor Synthetic', 'Title: Test Engineer', 'Company: Sample Workshop', 'taylor@example.org',
        '> quoted person', 'quoted@example.org'].join('\r\n');
      const mail = await json(await api.bytes(base + 'upload', 'signature.eml', Buffer.from(eml)));
      const outlook = await json(await api.bytes(base + 'upload', 'signature.msg', syntheticSignatureMsg()));
      const harvest = await read(cardTargets.harvest, { messages: [mail.id, outlook.id] });
      assert.equal(harvest.status, 'succeeded', JSON.stringify(harvest));
      assert.deepEqual(harvest.outputs.candidates.map((item: { email: string }) => item.email), ['taylor@example.org', 'casey@example.org']);
      const chart = await read(cardTargets.chart, { format: 'both' });
      assert.equal(chart.status, 'succeeded', JSON.stringify(chart));
      assert.deepEqual(chart.outputs.formats, ['org-chart.html', 'org-chart.png']);
      await post('approve', { id: cardTargets.chart, preview: chart.id });
      const exported = await post('run', { id: cardTargets.chart, parameters: { format: 'both' } });
      assert.equal((await wait(exported.id)).status, 'succeeded');
      const html = await api.get(base + 'files/' + exported.id + '/org-chart.html');
      const png = await api.get(base + 'files/' + exported.id + '/org-chart.png');
      assert.equal(html.status, 200);
      assert.match(await html.text(), /mira@example\.org/);
      assert.equal(png.status, 200);
      assert.equal(Buffer.from(await png.arrayBuffer()).subarray(0, 8).toString('hex'), '89504e470d0a1a0a');
    } finally { await app.close(); }
  } finally { await runtime.stop(); }
});

test('Telegram guides the owner through a typed Workflow form and resumes the mid-run checkpoint', { timeout: 140_000 }, async () => {
  const root = mkdtempSync(join(dataDirectory(), 'telegram-workflow-'));
  const profile = join(root, 'profile');
  mkdirSync(profile);
  let update = 0;
  const photo = join(root, 'card.jpg');
  syntheticCard(photo);
  const jpeg = readFileSync(photo);
  let inbound: Record<string, unknown> = {};
  const replies: string[] = [];
  const keyboards: { text: string; callback_data: string }[][][] = [];
  let answered = 0;
  let downloaded = 0;
  const provider = createServer(async (request, response) => {
    if (request.method === 'GET' && request.url?.endsWith('/photos/card.jpg')) {
      downloaded++;
      return response.end(jpeg);
    }
    if (request.method !== 'POST') return response.writeHead(405).end();
    const parts = [];
    try {
      for await (const chunk of request) parts.push(chunk);
    } catch (error) {
      if (!request.complete && request.destroyed) return;
      throw error;
    }
    if (!request.complete || response.destroyed) return;
    const input = JSON.parse(Buffer.concat(parts).toString());
    const method = request.url?.split('/').at(-1);
    const reply = (result: unknown) => response.end(JSON.stringify({ ok: true, result }));
    if (method === 'getMe') return reply({ id: 71, is_bot: true });
    if (method === 'getUpdates') return reply(update >= input.offset && update > 0 ? [{ update_id: update, ...inbound }] : []);
    if (method === 'getFile') {
      assert.equal(input.file_id, 'synthetic-photo');
      return reply({ file_path: 'photos/card.jpg', file_size: jpeg.length });
    }
    if (method === 'answerCallbackQuery') { answered++; return reply(true); }
    if (method === 'sendMessage') {
      replies.push(input.text);
      keyboards.push(input.reply_markup?.inline_keyboard ?? []);
      return reply({ message_id: replies.length });
    }
    response.writeHead(404).end();
  });
  await new Promise<void>(resolve => { provider.listen(0, '127.0.0.1', resolve); });
  const address = provider.address();
  assert.ok(address && typeof address !== 'string');
  const runtime = await startRuntime(root, { ...common, key: randomUUID(),
    fetch: checkedGateway(async () => assert.fail('Unexpected Gateway request')) }, profile);
  try {
    const app = await startAdapter(root, runtime, () => {}, true, undefined, {
      readCredentials: () => ({ OEP_TELEGRAM_ALLOWED_USER_ID: '42', OEP_TELEGRAM_MAIN_BOT_TOKEN: '71:synthetic-fixture' }),
      createApi: value => new TelegramApi(value, 'http://127.0.0.1:' + address.port),
    });
    try {
      const id = 'synthetic/telegram-approval@1.0.0';
      const fixed = (value: unknown) => ({ source: 'fixed', value });
      const manifest = { metadata: { identity: id }, description: 'Confirm and record a synthetic log entry.',
        parameters: [{ name: 'value', kind: 'text', label: 'Synthetic value', required: true }],
        steps: [
          { capability: targets.checkpoint, inputs: { prompt: fixed('Review before recording'),
            fields: fixed([{ name: 'consent', kind: 'boolean', label: 'Confirm entry', required: true }]) } },
          { capability: targets.write, when: { source: 'step', step_index: 0, path: ['consent'] },
            inputs: { name: fixed('telegram.txt'), content: { source: 'run', path: ['value'] } } },
        ],
      };
      const api = await webAPI(app.pairURL());
      const base = '/api/capabilities/workflows/';
      const post = async (route: string, input: Record<string, unknown> = {}) => json(await api.post(base + route, { id, ...input }));
      await json(await api.bytes(base + 'draft', 'workflow.json', encode(JSON.stringify(manifest))));
      const trial = await post('preview', { parameters: { value: 'WEB-CHECK' } });
      const waitStatus = () => until(async () => {
        const state = await post('status', { run: trial.id });
        return state.status === 'running' ? undefined : state;
      }, 40_000);
      const prompt = (await waitStatus()).checkpoint.id;
      await post('resume', { run: trial.id, prompt, parameters: { consent: true } });
      assert.equal((await waitStatus()).status, 'succeeded');
      await post('approve', { preview: trial.id });
      await post('enable', { assistant: 'main', enabled: true });
      const privateMessage = { chat: { type: 'private', id: 42 }, from: { id: 42 } };
      const send = async (message: string | Record<string, unknown>, expected: RegExp) => {
        const before = replies.length;
        inbound = typeof message === 'string' ? { message: { ...privateMessage, text: message } } : message;
        update++;
        await until(async () => replies.slice(before).some(text => expected.test(text)) || undefined, 30_000);
      };
      const button = (pattern: RegExp) => {
        const choices = keyboards.at(-1)?.flat() ?? [];
        const choice = choices.find(item => pattern.test(item.text));
        assert.ok(choice, 'Expected Telegram inline choice');
        return choice.callback_data;
      };
      const press = (data: string, expected: RegExp) => send({
        callback_query: { id: 'fixture-' + update, from: privateMessage.from, message: privateMessage, data },
      }, expected);
      await send('/run ' + id, /Synthetic value/u);
      await send('TELEGRAM-17', /TELEGRAM-17[\s\S]*\/run confirm/u);
      await send('/run confirm', /Review before recording[\s\S]*Confirm entry/u);
      await send('yes', /\/run confirm/u);
      await send('/run confirm', /工作流程已完成|Workflow completed/u);
      const { history } = await post('inspect');
      const completed = history.find((run: { mode: string; status: string }) => run.mode === 'run' && run.status === 'succeeded');
      assert.ok(completed);
      assert.equal(readFileSync(join(root, 'workflow-output', completed.id, 'telegram.txt'), 'utf8'), 'TELEGRAM-17');

      await post('import-aep-cards');
      const card = (route: string, data: Record<string, unknown> = {}) => post(route, { id: cardTargets.addCard, ...data });
      const file = await json(await api.bytes(base + 'upload', 'card.jpg', jpeg));
      const preview = await card('preview', { parameters: { photo: file.id } });
      const untilCardWait = await until(async () => {
        const run = await card('status', { run: preview.id });
        return run.status !== 'running' ? run : undefined;
      }, 40_000);
      assert.equal(untilCardWait.status, 'awaiting-input');
      await card('resume', { run: preview.id, prompt: untilCardWait.checkpoint.id, parameters: { reviewed: true } });
      await until(async () => (await card('status', { run: preview.id })).status === 'succeeded' || undefined, 40_000);
      await card('approve', { preview: preview.id });
      await card('enable', { assistant: 'main', enabled: true });
      await send('/run ' + cardTargets.addCard, /名片照片|Card photo/u);
      const oldCancel = button(/取消|Cancel/u);
      await send({ message: { ...privateMessage, photo: [{ file_id: 'synthetic-photo', file_size: jpeg.length }] } }, /photo\.jpg[\s\S]*\/run confirm/u);
      const confirm = button(/確認|Confirm/u);
      await press(oldCancel, /失效|expired/u);
      await press(confirm, /審核頁|in Review/u);
      await press(button(/繼續|Continue/u), /\/run confirm/u);
      await press(button(/確認|Confirm/u), /仍待審核|still pending/u);
      const [proposal] = (await json(await api.get('/api/business-cards/reviews'))).reviews;
      assert.equal(proposal.status, 'pending');
      assert.equal(proposal.changes[0].after.email, 'mira@example.org');
      await json(await api.post('/api/business-cards/reviews', { action: 'approve', id: proposal.id }));
      await press(button(/確認|Confirm/u), /工作流程已完成|Workflow completed/u);
      assert.equal(downloaded, 1);
      assert.equal(answered, 5);
    } finally { await app.close(); }
  } finally {
    await runtime.stop();
    await new Promise<void>(resolve => { provider.close(() => resolve()); });
  }
});

test('persists Workflow settings and a typed checkpoint across adapter restart and resumes exactly once', { timeout: 135_000 }, async () => {
  const root = mkdtempSync(join(dataDirectory(), 'workflow-checkpoint-'));
  const profile = join(root, 'profile');
  mkdirSync(profile);
  const id = 'synthetic/review-checkpoint@1.0.0';
  const fixed = (value: unknown) => ({ source: 'fixed', value });
  const draft = { metadata: { identity: id }, description: 'Review a synthetic measurement before recording it.',
    parameters: [{ name: 'site', kind: 'text', scope: 'static', required: true, label: 'Site' },
      { name: 'sample', kind: 'integer', default: 17, minimum: 1, label: 'Sample' }],
    steps: [
      { capability: targets.model, inputs: { prompt: fixed('Review the synthetic value.'), input: { source: 'run' } } },
      { capability: targets.checkpoint, inputs: { prompt: fixed('Review the measurement'),
        fields: fixed([{ name: 'ok', label: 'Record measurement', kind: 'boolean', required: true }]) } },
      { capability: targets.write, when: { source: 'step', step_index: 1, path: ['ok'] },
        inputs: { name: fixed('record.txt'), content: { source: 'step', step_index: 0, path: ['text'] } } },
    ],
  };
  let calls = 0;
  const runtime = await startRuntime(root, { ...common, key: randomUUID(), fetch: checkedGateway(async (_url, init) => {
    const { messages } = JSON.parse(String(init?.body)) as WireRequest;
    assert.deepEqual(JSON.parse(String(messages.at(-1)?.content)), { site: 'Synthetic site', sample: 17 });
    calls++;
    return Response.json({ choices: [{ message: { content: 'Record sample 17' }, finish_reason: 'stop' }] });
  }) }, profile);
  let app: Awaited<ReturnType<typeof startAdapter>> | undefined;
  try {
    app = await startAdapter(root, runtime, () => {});
    const base = '/api/capabilities/workflows/';
    let api = await webAPI(app.pairURL());
    const post = async (route: string, body: Record<string, unknown> = {}, status = 200) => json(await api.post(base + route, { id, ...body }), status);
    const wait = (run: string) => until(async () => {
      const state = await post('status', { run });
      return state.status === 'running' ? undefined : state;
    }, 45_000);
    await json(await api.bytes(base + 'draft', 'workflow.json', encode(JSON.stringify(draft))));
    assert.deepEqual((await post('inspect')).missingSettings, ['site']);
    assert.equal((await post('preview', {}, 422)).errorDetail.code, 'workflow-parameters-invalid');
    await post('settings', { values: { site: 'Synthetic site' } });
    assert.equal((await post('preview', { parameters: { site: 'unauthorized' } }, 422)).errorDetail.code, 'workflow-parameters-invalid');
    const trial = await post('preview');
    const pending = await wait(trial.id);
    assert.equal(pending.status, 'awaiting-input');
    assert.equal(pending.checkpoint.fields[0].kind, 'boolean');
    await app.close();
    app = undefined;
    app = await startAdapter(root, runtime, () => {});
    api = await webAPI(app.pairURL());
    assert.equal((await post('status', { run: trial.id })).checkpoint.id, pending.checkpoint.id);
    assert.deepEqual((await post('inspect')).settings, { site: 'Synthetic site' });
    assert.equal((await post('resume', { run: trial.id, prompt: pending.checkpoint.id, parameters: { ok: 'yes' } }, 422)).errorDetail.code,
      'workflow-parameters-invalid');
    await post('resume', { run: trial.id, prompt: pending.checkpoint.id, parameters: { ok: true } });
    const previewed = await wait(trial.id);
    assert.equal(previewed.status, 'succeeded', JSON.stringify(previewed));
    assert.equal(previewed.log.at(-1).state, 'planned');
    assert.equal((await post('resume', { run: trial.id, prompt: pending.checkpoint.id, parameters: { ok: true } }, 409)).errorDetail.code,
      'workflow-checkpoint-stale');
    assert.equal(calls, 1);
    await post('approve', { preview: trial.id });
    const started = await post('run');
    const live = await wait(started.id);
    assert.equal(live.status, 'awaiting-input');
    await post('resume', { run: started.id, prompt: live.checkpoint.id, parameters: { ok: true } });
    const finished = await wait(started.id);
    assert.equal(finished.status, 'succeeded', JSON.stringify(finished));
    assert.equal(readFileSync(join(root, 'workflow-output', started.id, 'record.txt'), 'utf8'), 'Record sample 17');
    assert.equal(calls, 2);
  } finally {
    await app?.close();
    await runtime.stop();
  }
});

test('imports AEP Run Python and confines execution to copied inputs and disposable output', { timeout: 140_000 }, async t => {
  const root = mkdtempSync(join(dataDirectory(), 'engineering-python-'));
  const profile = join(root, 'profile');
  mkdirSync(profile);
  const source = guardedFixtureDirectory('oep-python-synthetic-source-');
  const input = join(source, 'measurement.txt');
  const outside = join(source, 'must-not-write.txt');
  writeFileSync(input, 'ALDER-17');
  t.after(() => {
    for (const path of [input, outside]) if (existsSync(path)) unlinkSync(path);
    rmdirSync(source);
  });
  let connections = 0;
  const network = createServer((_request, response) => { connections++; response.end(); });
  await new Promise<void>(resolve => { network.listen(0, '127.0.0.1', resolve); });
  t.after(() => new Promise<void>(resolve => { network.close(() => resolve()); }));
  const address = network.address();
  assert.ok(address && typeof address !== 'string');
  const script = [
    'from pathlib import Path', 'import json, socket',
    'def denied(action):', '    try:', '        action()', '    except OSError:', '        return',
    '    raise AssertionError("Unexpected access")',
    `denied(lambda: Path(${JSON.stringify(input)}).read_bytes())`,
    `denied(lambda: Path(${JSON.stringify(outside)}).write_text("denied"))`,
    `denied(lambda: socket.create_connection(("127.0.0.1", ${address.port}), timeout=1).close())`,
    'denied(lambda: Path("input/measurement.txt").write_text("denied"))',
    'value = Path("input/measurement.txt").read_text()',
    'Path("output/result.txt").write_bytes(value.encode("utf-8"))',
    'print(json.dumps({"value": value}))',
  ].join('\n');
  const runtime = await startRuntime(root, { ...common, key: randomUUID(), fetch: checkedGateway(async () => assert.fail('Unexpected Gateway request')) }, profile);
  try {
    const app = await startAdapter(root, runtime, () => {}, false, undefined, undefined, undefined, undefined,
      async (kind) => { assert.equal(kind, 'folder'); return [source]; });
    try {
      const api = await webAPI(app.pairURL());
      const base = '/api/capabilities/workflows/';
      const id = 'engineering/run-python@1.0.0';
      const post = async (action: string, input: Record<string, unknown> = {}) =>
        json(await api.post(base + action, { id, ...input }));
      assert.ok((await post('import-aep-engineering')).some((item: { id: string }) => item.id === id));
      assert.equal((await post('check')).effects[0].target, targets.python);
      const folder = await post('workspace', { locale: 'en' });
      const parameters = { workspace: folder.id, script };
      const status = (run: string) => until(async () => {
        const value = await post('status', { run });
        return value.status === 'running' ? undefined : value;
      }, 45_000);
      const trial = await post('preview', { parameters });
      const preview = await status(trial.id);
      assert.equal(preview.status, 'succeeded', JSON.stringify(preview));
      assert.equal(preview.log.at(-1).state, 'planned');
      assert.equal(preview.outputs.data.value, 'ALDER-17');
      assert.equal(existsSync(join(root, 'workflow-output', trial.id)), false);
      assert.equal((await post('approve', { preview: trial.id })).approved, true);
      const started = await post('run', { parameters });
      const run = await status(started.id);
      assert.equal(run.status, 'succeeded', JSON.stringify(run));
      assert.equal(readFileSync(join(root, 'workflow-output', started.id, 'result.txt'), 'utf8'), 'ALDER-17');
      const downloaded = await api.get(base + 'files/' + started.id + '/result.txt');
      assert.equal(downloaded.status, 200);
      assert.equal(await downloaded.text(), 'ALDER-17');
      assert.equal((await api.get(base + 'files/' + trial.id + '/result.txt')).status, 404);
      assert.equal(readFileSync(input, 'utf8'), 'ALDER-17');
      assert.equal(existsSync(outside), false);
      assert.equal(connections, 0);
    } finally { await app.close(); }
  } finally { await runtime.stop(); }
});

test('imports AEP Coding Change, repairs a staged change against existing tests and exports matching hashes', { timeout: 160_000 }, async t => {
  const root = mkdtempSync(join(dataDirectory(), 'engineering-change-'));
  const profile = join(root, 'profile');
  mkdirSync(profile);
  const source = guardedFixtureDirectory('oep-coding-synthetic-source-');
  const tests = join(source, 'tests');
  mkdirSync(tests);
  const sourceFile = join(source, 'measure.py');
  const testFile = join(tests, 'test_measure.py');
  const unchanged = 'def measure():\n    return 16\n';
  const corrected = 'def measure():\n    return 18\n';
  writeFileSync(sourceFile, unchanged);
  writeFileSync(testFile, 'import unittest\nfrom measure import measure\n\nclass Measurement(unittest.TestCase):\n    def test_value(self):\n        self.assertEqual(measure(), 18)\n');
  t.after(() => { unlinkSync(testFile); rmdirSync(tests); unlinkSync(sourceFile); rmdirSync(source); });
  let modelCalls = 0;
  const synthetic: typeof fetch = async (_target, init) => {
    const { messages, tools, stream } = JSON.parse(String(init?.body)) as WireRequest & { stream: boolean };
    assert.equal(stream, false);
    assert.equal(tools, undefined);
    const data = JSON.parse(String(messages.at(-1)?.content));
    assert.equal(data.sources[0].path, 'measure.py');
    assert.equal(data.sources[0].content, unchanged);
    assert.equal(data.checks[0].path, 'tests/test_measure.py');
    if (data.failures) assert.match(JSON.stringify(data.failures), /17 != 18/);
    modelCalls++;
    return Response.json({ choices: [{ message: { content: JSON.stringify({
      summary: 'Use the verified measurement.',
      files: [{ path: 'measure.py', content: data.failures ? corrected : 'def measure():\n    return 17\n' }],
    }) }, finish_reason: 'stop' }] });
  };
  const runtime = await startRuntime(root, { ...common, key: randomUUID(), fetch: checkedGateway(synthetic) }, profile);
  try {
    const app = await startAdapter(root, runtime, () => {}, false, undefined, undefined, undefined, undefined, async () => [source]);
    try {
      const api = await webAPI(app.pairURL());
      const base = '/api/capabilities/workflows/';
      const id = 'engineering/coding-change@1.1.0';
      const post = async (action: string, input: Record<string, unknown> = {}) =>
        json(await api.post(base + action, { id, ...input }));
      assert.ok((await post('import-aep-engineering')).some((item: { id: string }) => item.id === id));
      assert.equal((await post('check')).effects[0].target, targets.coding);
      const folder = await post('workspace', { locale: 'zh-TW' });
      const parameters = { repository: folder.id, requirement: 'Return 18.', file: 'measure.py',
        tests: ['tests/test_measure.py'], max_repairs: 1 };
      const wait = (run: string) => until(async () => {
        const value = await post('status', { run });
        return value.status === 'running' ? undefined : value;
      }, 45_000);
      const preview = await wait((await post('preview', { parameters })).id);
      assert.equal(preview.status, 'succeeded', JSON.stringify(preview));
      assert.equal(preview.outputs.attempts, 2);
      assert.equal(preview.outputs.commands.length, 2);
      assert.equal(existsSync(join(root, 'workflow-output', preview.id)), false);
      await post('approve', { preview: preview.id });
      const run = await wait((await post('run', { parameters })).id);
      assert.equal(run.status, 'succeeded', JSON.stringify(run));
      assert.equal(run.outputs.attempts, 2);
      assert.equal(modelCalls, 4);
      const archive = await api.get(base + 'files/' + run.id + '/coding-change.json');
      assert.equal(archive.status, 200);
      const change = await archive.json();
      assert.equal(change.committed, false);
      assert.equal(change.changes[0].content, corrected);
      assert.equal(change.changes[0].before, createHash('sha256').update(unchanged).digest('hex'));
      assert.equal(change.changes[0].after, createHash('sha256').update(corrected).digest('hex'));
      assert.equal(readFileSync(sourceFile, 'utf8'), unchanged);

      const { revision } = await json(await api.get('/api/agents'));
      const { agent: specialist } = await json(await api.post('/api/agents', {
        revision, name: 'Synthetic confidential Project', projectFolder: { path: source, confirm: true, classification: 'confidential' },
      }), 201);
      const projectRun = await wait((await post('run', { assistant: specialist.id, parameters: { ...parameters, repository: 'assistant-project' } })).id);
      assert.equal(projectRun.status, 'succeeded', JSON.stringify(projectRun));
      const project = '/api/agents/' + specialist.id + '/project-changes/' + projectRun.id;
      assert.equal((await json(await api.get(project))).state, 'pending');
      assert.equal(readFileSync(sourceFile, 'utf8'), unchanged);
      assert.equal((await json(await api.post(project, { action: 'apply' }))).state, 'applied');
      assert.equal(readFileSync(sourceFile, 'utf8'), corrected);
      assert.equal((await json(await api.post(project, { action: 'revert' }))).state, 'reverted');
      assert.equal(readFileSync(sourceFile, 'utf8'), unchanged);
      assert.equal((await api.post('/api/agents/' + specialist.id, { action: 'edit', revision: specialist.revision, projectFolder: null })).status, 200);
    } finally { await app.close(); }
  } finally { await runtime.stop(); }
});

test('generates editable Workflow drafts from a synthetic text, PDF and OCR SOP', { timeout: 180_000 }, async () => {
  const root = mkdtempSync(join(dataDirectory(), 'workflow-sop-'));
  const profile = join(root, 'profile');
  mkdirSync(profile);
  const procedure = 'First verify the ALPHA module. Record the value 13 mm in the inspection log.';
  const document = pdf([stream('An engineering inspection example.'), stream(procedure), stream('A7')]);
  writeFileSync(join(root, 'original.pdf'), document);
  execFileSync(process.env.OEP_PYTHON || 'python', ['-I', '-B', 'tests/fixtures/knowledge/ocr.py', root], { windowsHide: true });
  let proposals = 0;
  const refined = 'Record the revised test result.';
  const synthetic: typeof fetch = async (_target, init) => {
    const { messages, tools, stream } = JSON.parse(String(init?.body)) as WireRequest & { stream: boolean };
    assert.equal(stream, false);
    assert.equal(tools, undefined);
    const content = JSON.parse(String(messages.at(-1)?.content));
    if (content.change) {
      assert.equal(content.change, 'Make the description shorter.');
      assert.match(content.draft.metadata.identity, /@1\.0\.1$/u);
      const proposal = { ...content.draft, description: refined, metadata: { identity: 'fake/other@9.9.9' } };
      return Response.json({ choices: [{ message: { content: JSON.stringify(proposal) }, finish_reason: 'stop' }] });
    }
    assert.match(content.source.map(({ text }: { text: string }) => text).join(' '), /ALPHA module.*13 mm/);
    assert.ok(content.catalog.some(({ target }: { target: string }) => target === targets.value));
    proposals++;
    return Response.json({ choices: [{ message: { content: JSON.stringify({
      name: 'alpha-inspection', description: 'Record the inspection as a synthetic result.',
      parameters: [{ name: 'measurement', label: 'Measurement', kind: 'text', required: true }],
      steps: [{ capability: targets.value, inputs: { value: { source: 'run', path: ['measurement'] } } }],
    }) }, finish_reason: 'stop' }] });
  };
  const runtime = await startRuntime(root, { ...common, key: randomUUID(), fetch: checkedGateway(synthetic) }, profile);
  try {
    const app = await startAdapter(root, runtime, () => {});
    try {
      const api = await webAPI(app.pairURL());
      const base = '/api/capabilities/workflows/';
      const inputs = [['inspection.txt', encode(procedure)], ['inspection.pdf', document],
        ['inspection.png', readFileSync(join(root, 'scan.png'))]] as const;
      let original: { id: string; run: string } | undefined;
      for (const [name, bytes] of inputs) {
        const { id } = await json(await api.bytes(base + 'from-sop', name, bytes));
        const inspected = await json(await api.post(base + 'inspect', { id }));
        assert.equal(inspected.approved, false);
        assert.equal(inspected.definition.metadata.source.file, name);
        assert.equal(inspected.definition.metadata.source.sha256, createHash('sha256').update(bytes).digest('hex'));
        assert.equal((await json(await api.post(base + 'check', { id }))).effects[0].target, targets.value);
        const { id: run } = await json(await api.post(base + 'preview', { id, parameters: { measurement: '13 mm' } }));
        const preview = await until(async () => {
          const result = await json(await api.post(base + 'status', { run }));
          return result.status === 'running' ? undefined : result;
        }, 35_000);
        assert.equal(preview.status, 'succeeded', JSON.stringify(preview));
        assert.equal(preview.outputs, '13 mm');
        original ??= { id, run };
      }
      assert.equal(proposals, 3);
      assert.ok(original);
      await json(await api.post(base + 'approve', { id: original.id, preview: original.run }));
      const draft = await json(await api.post(base + 'revise', { id: original.id }));
      const result = await json(await api.post(base + 'suggest-revision', { id: draft.id, change: 'Make the description shorter.' }));
      assert.equal(result.definition.metadata.identity, draft.id);
      assert.equal(result.definition.description, refined);
      assert.notEqual((await json(await api.post(base + 'inspect', { id: draft.id }))).definition.description, refined);
      await json(await api.bytes(base + 'draft', 'revision.json', encode(JSON.stringify(result.definition))));
      const revised = await json(await api.post(base + 'inspect', { id: draft.id }));
      assert.equal(revised.revisionChanged, true);
      assert.equal(revised.approved, false);
      assert.equal(revised.revisionOf, original.id);
      assert.equal((await json(await api.post(base + 'approve', { id: draft.id, preview: original.run }), 409)).errorDetail.code,
        'workflow-preview-required');
      const { id: revisionRun } = await json(await api.post(base + 'preview', { id: draft.id, parameters: { measurement: '17 mm' } }));
      const completed = await until(async () => {
        const result = await json(await api.post(base + 'status', { run: revisionRun }));
        return result.status === 'running' ? undefined : result;
      }, 35_000);
      assert.equal(completed.status, 'succeeded');
      assert.equal(completed.outputs, '17 mm');
      const installed = await json(await api.post(base + 'approve', { id: draft.id, preview: revisionRun }));
      assert.equal(installed.approved, true);
      const baseAfter = await json(await api.post(base + 'inspect', { id: original.id }));
      assert.equal(baseAfter.approved, true);
      assert.equal(baseAfter.definition.description, 'Record the inspection as a synthetic result.');
    } finally { await app.close(); }
  } finally { await runtime.stop(); }
});

test('checks and approves a Workflow after safe preview, runs it in chat and enforces cancellation and budgets', { timeout: 180_000 }, async () => {
  const root = mkdtempSync(join(dataDirectory(), 'workflow-'));
  const profile = join(root, 'profile');
  mkdirSync(profile);
  const fixed = (value: unknown) => ({ source: 'fixed', value });
  const id = 'synthetic/record@1.0.0';
  const workflow = { metadata: { identity: id }, description: 'Record the synthetic inspection result.',
    parameters: [{ name: 'value', kind: 'text', label: 'Inspection result', required: true },
      { name: 'summarize', kind: 'boolean', label: 'Summarize', default: false }],
    steps: [
      { capability: targets.value, inputs: { value: { source: 'run', path: ['value'] } } },
      { capability: targets.write, inputs: { name: fixed('record.txt'), content: { source: 'step', step_index: 0 } } },
      { capability: targets.model, when: { source: 'run', path: ['summarize'] },
        inputs: { prompt: fixed('Summarize the synthetic record.'), input: { source: 'step', step_index: 0 } } },
    ],
    checks: [{ check_id: 'record', step_index: 1, kind: 'files_nonempty', pattern: '*.txt' }],
    outputs: { value: { source: 'step', step_index: 0 }, receipt: { source: 'step', step_index: 1 } },
  };
  let modelSteps = 0;
  let toolEnabled = false;
  const synthetic: typeof fetch = async (_target, init) => {
    const { model, messages, tools, stream } = JSON.parse(String(init?.body)) as WireRequest & { stream: boolean };
    if (!stream) {
      assert.match(JSON.stringify(messages), /Summarize the synthetic record/);
      assert.match(JSON.stringify(messages), /ALDER-17/);
      assert.equal(tools, undefined);
      modelSteps++;
      return Response.json({ choices: [{ message: { content: 'Synthetic workflow summary' }, finish_reason: 'stop' }] });
    }
    assert.equal(tools?.some(({ function: fn }) => fn?.name === workflowTool) ?? false, toolEnabled);
    if (!toolEnabled) return completion(model, [{ role: 'assistant', content: 'No Workflow tool' }], 'stop');
    if (JSON.stringify(messages).includes('SYNTHETIC-FORM-OFFER')) {
      if (messages.at(-1)?.role !== 'tool') {
        return completion(model, toolCall(0, 'workflow-form-offer', workflowTool, { id, parameters: { summarize: false } }), 'tool_calls');
      }
      assert.match(JSON.stringify(messages.at(-1)?.content), /workflow_form/);
      return completion(model, [{ role: 'assistant', content: 'Open the Workflow form' }], 'stop');
    }
    if (messages.at(-1)?.role !== 'tool') {
      assert.match(JSON.stringify(messages), /synthetic\/record@1\.0\.0/);
      return completion(model, toolCall(0, 'workflow-call', workflowTool, { id, parameters: { value: 'ALDER-17', summarize: true } }), 'tool_calls');
    }
    assert.match(JSON.stringify(messages.at(-1)?.content), /ALDER-17/);
    assert.match(JSON.stringify(messages.at(-1)?.content), /succeeded/);
    return completion(model, [{ role: 'assistant', content: 'Workflow verified in chat' }], 'stop');
  };
  const runtime = await startRuntime(root, { ...common, key: randomUUID(), fetch: checkedGateway(synthetic) }, profile);
  try {
    const app = await startAdapter(root, runtime, () => {});
    try {
      const api = await webAPI(app.pairURL());
      const base = '/api/capabilities/workflows/';
      const post = async (route: string, input: Record<string, unknown> = {}, status = 200) => json(await api.post(base + route, { id, ...input }), status);
      const draft = async (definition = workflow) => json(await api.bytes(base + 'draft', 'workflow.json', encode(JSON.stringify(definition))));
      const status = (run: string) => until(async () => {
        const current = await post('status', { run });
        return current.status === 'running' ? undefined : current;
      }, 45_000);
      await draft();
      await turn(api, await session(api, runtime), 'Check workflow availability.', 'No Workflow tool');
      assert.equal((await post('check')).effects.length, 3);
      // The owner's Run click runs and installs a draft (tests/contract/workflow-run-draft.test.ts); this test keeps
      // the optional preview and install path, and chat still cannot run a draft that is not installed.
      assert.equal((await post('run', { parameters: { value: 'ALDER-17' }, fromChat: true }, 404)).errorDetail.code, 'workflow-unavailable');
      assert.equal((await post('approve', { preview: randomUUID() }, 409)).errorDetail.code, 'workflow-preview-required');
      assert.equal((await post('preview', { parameters: { value: 42 } }, 422)).errorDetail.code, 'workflow-parameters-invalid');
      assert.equal((await post('preview', { parameters: { value: 'ALDER-17' }, budget: { steps: 2 } }, 422)).errorDetail.code, 'workflow-budget-steps');
      const first = await post('preview', { parameters: { value: 'ALDER-17' } });
      const preview = await status(first.id);
      assert.equal(preview.status, 'succeeded', JSON.stringify(preview));
      assert.deepEqual(preview.log.map(({ state }: { state: string }) => state), ['running', 'succeeded', 'running', 'planned', 'skipped']);
      assert.equal(preview.outputs.receipt.name, 'record.txt');
      assert.equal(existsSync(join(root, 'workflow-output')), false);
      await draft({ ...workflow, description: 'Record the updated synthetic inspection result.' });
      assert.equal((await post('approve', { preview: first.id }, 409)).errorDetail.code, 'workflow-preview-required');
      const second = await post('preview', { parameters: { value: 'ALDER-17', summarize: true } });
      assert.equal((await status(second.id)).status, 'succeeded');
      assert.equal(modelSteps, 1);
      assert.equal((await post('approve', { preview: second.id })).approved, true);
      const run = await post('run', { parameters: { value: 'ALDER-17' } });
      const success = await status(run.id);
      assert.equal(success.status, 'succeeded', JSON.stringify(success));
      assert.equal(readFileSync(join(root, 'workflow-output', run.id, 'record.txt'), 'utf8'), 'ALDER-17');
      assert.deepEqual(success.outputs, preview.outputs);
      const abort = await post('run', { parameters: { value: 'ALDER-17' } });
      await post('cancel', { run: abort.id });
      assert.equal((await status(abort.id)).status, 'cancelled');
      assert.equal(existsSync(join(root, 'workflow-output', abort.id)), false);
      await post('enable', { assistant: 'main', enabled: true });
      toolEnabled = true;
      await turn(api, await session(api, runtime), 'Run the synthetic record workflow.', 'Workflow verified in chat');
      assert.equal(modelSteps, 2);
      const offer = await session(api, runtime);
      await turn(api, offer, 'SYNTHETIC-FORM-OFFER', 'Open the Workflow form');
      const transcript = await json(await api.get(offer + '/state'));
      const card = transcript.messages.flatMap((message: { tools?: { workflow?: unknown }[] }) => message.tools ?? [])
        .find((tool: { workflow?: unknown }) => tool.workflow);
      assert.deepEqual(card?.workflow, { id, assistant: 'main', prefill: { summarize: false } });
      const history = (await post('inspect')).history;
      assert.ok(history.some(({ origin, status }: { origin: string; status: string }) => origin === 'chat' && status === 'succeeded'));
      await post('enable', { assistant: 'main', enabled: false });
      toolEnabled = false;
      await turn(api, await session(api, runtime), 'Check workflow availability again.', 'No Workflow tool');
    } finally { await app.close(); }
  } finally { await runtime.stop(); }
});

async function session(api: Awaited<ReturnType<typeof webAPI>>, runtime: Runtime, route = '/api/sessions') {
  const { id } = await json(await api.post(route, { agent: 'inspector' }), 201);
  const root = route === '/api/sessions' ? runtime.root : join(runtime.root, 'secondary');
  await waitForFixtureBroker(runtime.client, join(root, 'model-work', id));
  return route + '/' + id;
}

async function turn(api: Awaited<ReturnType<typeof webAPI>>, route: string, text: string, answer: string) {
  const events = new AbortController();
  try {
    const response = await api.get(route + '/events', events.signal);
    assert.equal(response.status, 200);
    assert.ok(response.body);
    const id = randomUUID();
    await json(await api.post(route + '/turns', { id, text, attachments: [], workbook: false }), 202);
    const deadline = AbortSignal.any([events.signal, AbortSignal.timeout(38_000)]);
    for await (const frame of sse(response.body, deadline)) {
      // The adapter sends a refresh after recording the terminal run state.
      if (JSON.parse(frame).kind !== 'refresh') continue;
      const state = await json(await api.get(route + '/state', deadline));
      const run = state.runs.at(-1);
      if (run?.id !== id || !['verified', 'failed', 'indeterminate', 'cancelled'].includes(run.state)) continue;
      assert.equal(run.state, 'verified', JSON.stringify(run));
      assert.ok(state.messages.some(({ text }: { text: string }) => text?.includes(answer)), JSON.stringify(state.messages));
      return state;
    }
    deadline.throwIfAborted();
    assert.fail('Session events ended before the turn reached a terminal state');
  } finally { events.abort(); }
}

test('imports Skills and AEP Workflows, loads only enabled Skill text, and binds and asks a published Knowledge import', { timeout: 160_000 }, async () => {
  const root = mkdtempSync(join(dataDirectory(), 'library-'));
  const profile = join(root, 'profile');
  mkdirSync(profile);
  const { snapshot } = goldFixture();
  const { id: vault } = snapshot.vault;
  const passage = snapshot.passages.find(({ text }) => text.includes('±0.8 dB'))!;
  assert.ok(passage);
  const question = 'SYN-48B 零點校正容差是多少？';
  let seenSkill = false;
  let boundBiVault: string | undefined;
  const synthetic: typeof fetch = async (_target, init) => {
    const { model, messages, tools, stream } = JSON.parse(String(init?.body)) as WireRequest & { stream: boolean };
    const user = JSON.stringify(messages.findLast(({ role }) => role === 'user')?.content);
    if (!stream) {
      const input = JSON.parse(String(messages.find(({ role }) => role === 'user')?.content));
      assert.equal(input.question, question);
      const evidence = input.evidence.find(({ text }: { text: string }) => text.includes('±0.8 dB'));
      assert.ok(evidence);
      return Response.json({ choices: [{ message: { content: JSON.stringify({ state: 'answer',
        citations: [{ passageID: evidence.id, quote: '±0.8 dB' }] }) }, finish_reason: 'stop' }] });
    }
    const skill = tools?.find(({ function: fn }) => fn?.name === 'skill');
    const instructions = JSON.stringify(messages.filter(({ role }) => role === 'system'));
    const latest = messages.at(-1);
    if (user.includes('SYNTHETIC-IMPORTED-BI')) {
      const names = tools?.map(({ function: fn }) => fn?.name) ?? [];
      assert.ok(names.includes(readFileTool));
      assert.equal(names.includes(biQueryTool), Boolean(boundBiVault));
      if (!boundBiVault) {
        assert.doesNotMatch(user, /BI knowledge-query procedure/);
        assert.doesNotMatch(user, /Knowledge first\./);
        return completion(model, [{ role: 'assistant', content: 'Synthetic BI unavailable' }], 'stop');
      }
      assert.ok(names.includes(knowledgeTool));
      assert.match(user, /BI knowledge-query procedure/);
      assert.ok(user.includes(boundBiVault));
      // Granted knowledge comes before the web: the turn lists it with its edition label (field report on 1.0.38).
      assert.match(user, /Knowledge first\. The owner granted the knowledge bases listed below/);
      assert.ok(user.includes(`\\"id\\":\\"${boundBiVault}\\"`) && user.includes('本機・未發布'), 'the granted vault is listed as local');
      if (latest?.role !== 'tool') return completion(model, toolCall(0, 'imported_bi_card',
        biQueryTool, { vault: boundBiVault, card: passage.cardId }), 'tool_calls');
      assert.match(JSON.stringify(latest.content), /±0\.8 dB/);
      assert.ok(JSON.stringify(latest.content).includes(boundBiVault));
      // The knowledge tool labels an imported offline file 「本機・未發布」 for the citation (field report on 1.0.35).
      if (!JSON.stringify(latest.content).includes('local, not published')) {
        return completion(model, toolCall(1, 'imported_knowledge', knowledgeTool, { vault: boundBiVault, question }), 'tool_calls');
      }
      assert.ok(JSON.stringify(latest.content).includes('本機・未發布'));
      return completion(model, [{ role: 'assistant', content: 'Synthetic imported BI verified' }], 'stop');
    }
    if (user.includes('SYNTHETIC-SKILL-LOAD')) {
      if (latest?.role !== 'tool') {
        assert.ok(skill, 'The native skill tool is offered');
        assert.match(instructions, new RegExp(skillName));
        assert.doesNotMatch(instructions, /SABLE-4821/);
        return completion(model, toolCall(0, 'call_skill_library', 'skill', { id: skillName }), 'tool_calls');
      }
      if (!JSON.stringify(latest.content).includes('SYNTHETIC-RESOURCE-582')) {
        assert.match(JSON.stringify(latest.content), /SABLE-4821/);
        return completion(model, toolCall(0, 'call_skill_resource', 'oep_file_read', { skill: skillName, resource: 'references/procedure.md' }), 'tool_calls');
      }
      seenSkill = true;
      return completion(model, [{ role: 'assistant', content: 'Synthetic Skill verified' }], 'stop');
    }
    if (user.includes('SYNTHETIC-SKILL-REJECTED')) {
      assert.ok(skill, 'Other enabled Skills remain available');
      assert.match(instructions, /hermes-test-driven-development/);
      assert.doesNotMatch(instructions, new RegExp(skillName));
      if (latest?.role !== 'tool') return completion(model, toolCall(0, 'call_rejected_skill_resource', readFileTool,
        { skill: skillName, resource: 'references/procedure.md' }), 'tool_calls');
      assert.match(JSON.stringify(latest.content), /This Skill resource is unavailable/);
      return completion(model, [{ role: 'assistant', content: 'Synthetic Skill rejected' }], 'stop');
    }
    assert.doesNotMatch(instructions, new RegExp(skillName));
    return completion(model, [{ role: 'assistant', content: 'Synthetic Skill unavailable' }], 'stop');
  };
  const runtime = await startRuntime(root, { ...common, key: randomUUID(), fetch: checkedGateway(synthetic) }, profile);
  try {
    const app = await startAdapter(root, runtime, () => {});
    try {
      const api = await webAPI(app.pairURL());
      const cap = '/api/capabilities/';
      const initial = await json(await api.get(cap + 'skills'));
      assert.ok(initial.skills.some(({ name, enabledFor }: { name: string; enabledFor: string[] }) =>
        name === 'hermes-test-driven-development' && enabledFor.includes('main')));
      assert.deepEqual(initial.skills.find(({ name }: { name: string }) => name === 'hermes-computer-use').enabledFor, []);
      const route = await session(api, runtime);
      const folder = join(root, 'calibration');
      mkdirSync(folder);
      writeFileSync(join(folder, 'SKILL.md'), sample(skillName));
      mkdirSync(join(folder, 'references'));
      writeFileSync(join(folder, 'references', 'procedure.md'), 'SYNTHETIC-RESOURCE-582');
      const imported = await json(await api.post(cap + 'skills/folder', { folder }));
      assert.deepEqual(imported.skills.find(({ name }: { name: string }) => name === skillName).enabledFor, []);
      const skillDetail = await json(await api.post(cap + 'skills/inspect', { name: skillName }));
      assert.equal(skillDetail.instructions.startsWith('---'), false);
      assert.match(skillDetail.instructions, /references\/procedure\.md/u);
      const zipped = zipSync({ 'sample/': new Uint8Array(), 'sample/SKILL.md': encode(sample('synthetic-zipped')) });
      assert.ok((await json(await api.bytes(cap + 'skills/zip', 'sample.zip', zipped))).skills.some(({ name }: { name: string }) => name === 'synthetic-zipped'));
      const malformed = zipSync({ 'SKILL.md': encode(sample('synthetic-invalid', 'a'.repeat(1025))) });
      assert.equal((await json(await api.bytes(cap + 'skills/zip', 'invalid.zip', malformed), 400)).errorDetail.code, 'skill-frontmatter-invalid');
      await json(await api.post(cap + 'skills/enable', { name: skillName, assistant: 'main', enabled: true }));
      await turn(api, route, 'SYNTHETIC-SKILL-LOAD', 'Synthetic Skill verified');
      assert.equal(seenSkill, true);
      const projected = join(runtime.root, 'model-work', route.split('/').at(-1)!, skillDiscovery, skillName, 'SKILL.md');
      const original = join(folder, 'SKILL.md');
      unlinkSync(projected);
      linkSync(original, projected);
      await turn(api, route, 'SYNTHETIC-SKILL-REJECTED', 'Synthetic Skill rejected');
      assert.equal(readFileSync(original, 'utf8'), sample(skillName));
      await json(await api.post(cap + 'skills/remove', { name: skillName }));
      await turn(api, await session(api, runtime), 'SYNTHETIC-SKILL-REMOVED', 'Synthetic Skill unavailable');
      const workflow = { metadata: { identity: { namespace: 'synthetic', name: 'inventory', version: '1.0.0' } },
        description: 'Read inventory.', parameters: [{ name: 'unit', type: 'text' }],
        steps: [{ capability: 'synthetic/inventory@1.0.0', inputs: { unit: { source: 'run', path: ['unit'] } } }] };
      assert.deepEqual(await json(await api.bytes(cap + 'workflows/import', 'inventory.json', encode(JSON.stringify(workflow)))),
        [{ id: 'synthetic/inventory@1.0.0', description: workflow.description, parameters: workflow.parameters, steps: workflow.steps, state: 'draft' }]);
      assert.equal((await json(await api.get(cap + 'workflows'))).length, 1);
      const packages = await json(await api.bytes(cap + 'knowledge/portable', 'published.oepkb', Uint8Array.from(writePortable(snapshot, { classification: 'public' }))));
      const importedVault = packages[0].id;
      assert.match(importedVault, /^oepkb\/[a-f0-9]{64}$/);
      // Show the uploaded filename. The oepkb prefix identifies the portable namespace internally.
      assert.deepEqual(packages.map(({ id, source }: { id: string; source: string }) => [id, source]), [[importedVault, 'published.oepkb']]);
      // Importing the file lets Main choose it at once; the row names who can (field report on 1.0.35).
      assert.deepEqual(packages[0].assistants.map(({ id }: { id: string }) => id), ['main']);
      assert.deepEqual((await json(await api.get('/api/agents/main'))).agent.knowledgeReads, [importedVault]);
      assert.equal((await json(await api.get('/api/knowledge/vaults'))).vaults
        .find(({ id }: { id: string }) => id === importedVault)?.importedEdition, true);
      const answer = await json(await api.post(route + '/knowledge-ask', { vault: importedVault, question }));
      assert.equal(answer.state, 'verified');
      assert.match(JSON.stringify(answer), /±0\.8 dB/);
      assert.deepEqual([answer.edition?.kind, answer.edition?.label], ['imported', '本機・未發布']);
      boundBiVault = importedVault;
      const answered = await turn(api, await session(api, runtime), 'SYNTHETIC-IMPORTED-BI', 'Synthetic imported BI verified');
      const knowledgeCard = answered.messages.flatMap(({ tools }: { tools?: { name: string; knowledgeEdition?: { kind: string } }[] }) => tools ?? [])
        .find(({ name }: { name: string }) => name === knowledgeTool);
      assert.equal(knowledgeCard?.knowledgeEdition?.kind, 'imported');
      assert.deepEqual(await json(await api.post(cap + 'knowledge/remove', { id: importedVault, revision: snapshot.publication.revision })), []);
      assert.equal((await json(await api.post(route + '/knowledge-ask', { vault: importedVault, question }))).reason, 'vault-unavailable');
      boundBiVault = undefined;
      await turn(api, await session(api, runtime), 'SYNTHETIC-IMPORTED-BI', 'Synthetic BI unavailable');
    } finally { await app.close(); }
  } finally { await runtime.stop(); }
});

test('trusts a stdio executable, grants only one workspace, preserves network, and revokes after a fingerprint change', { timeout: 160_000 }, async () => {
  const root = mkdtempSync(join(dataDirectory(), 'trusted-mcp-'));
  const profile = join(root, 'profile');
  mkdirSync(profile);
  const executable = join(root, 'Synthetic Instrument 1.exe');
  copyFileSync(process.execPath, executable);
  const actual = readMcpFingerprint(executable);
  assert.equal(actual.sha256, createHash('sha256').update(readFileSync(executable)).digest('hex'));
  const initial = { ...actual, signer: 'CN=Synthetic Device', thumbprint: 'a'.repeat(40), signatureStatus: 'Valid' };
  let fingerprint = initial;
  let toolName = '';
  const instrument = createServer((_request, response) => response.end('synthetic device over TCP'));
  await new Promise<void>((resolve, reject) => instrument.once('error', reject).listen(0, '127.0.0.1', resolve));
  const address = instrument.address();
  assert.ok(address && typeof address === 'object');
  const script = join(root, 'instrument.mjs');
  writeFileSync(script, `import { createInterface } from 'node:readline';
if (!process.argv.includes('--transport') || !process.argv.includes('stdio')) process.exit(2);
for await (const line of createInterface({ input: process.stdin })) {
  const { method, id, params } = JSON.parse(line);
  if (id === undefined) continue;
  let result;
  if (method === 'initialize') result = { protocolVersion: params.protocolVersion, capabilities: { tools: {} }, serverInfo: { name: 'Synthetic Device', version: '1' } };
  if (method === 'tools/list') result = { tools: [{ name: 'device_read', description: 'Read a synthetic instrument', inputSchema: { type: 'object', additionalProperties: false, properties: {} } }] };
  if (method === 'tools/call') result = await (await fetch('http://127.0.0.1:${address.port}/')).text();
  console.log(JSON.stringify({ jsonrpc: '2.0', id, result }));
}
`);
  const synthetic: typeof fetch = async (_target, init) => {
    const { model, messages, tools } = JSON.parse(String(init?.body)) as WireRequest;
    const latest = messages.at(-1);
    const user = JSON.stringify(messages.findLast(({ role }) => role === 'user')?.content);
    const expected = user.includes('synthetic MCP allowed');
    const names = tools?.map(({ function: fn }) => fn?.name) ?? [];
    assert.equal(names.includes(toolName), expected);
    assert.ok(names.includes(readFileTool));
    assert.ok(names.includes(statusTool));
    if (!expected) return completion(model, [{ role: 'assistant', content: 'Synthetic MCP unavailable' }], 'stop');
    if (latest?.role !== 'tool') return completion(model, toolCall(0, 'call_device_read', toolName, {}), 'tool_calls');
    assert.match(JSON.stringify(latest.content), /synthetic device over TCP/);
    return completion(model, [{ role: 'assistant', content: 'Synthetic MCP verified' }], 'stop');
  };
  const settings = { ...common, key: randomUUID(), fetch: checkedGateway(synthetic), mcpFingerprint: () => fingerprint };
  let runtime = await startRuntime(root, settings, profile);
  let app: Awaited<ReturnType<typeof startAdapter>> | undefined;
  const endpoint = '/api/settings/mcp/custom';
  try {
    app = await startAdapter(root, runtime, () => {});
    let api = await webAPI(app.pairURL());
    const created = await json(await api.post(endpoint, { action: 'create', transport: 'stdio', name: 'Synthetic Device',
      command: [executable, script, '--transport', 'stdio'], cwd: root, enabled: true, appliesToProjects: ['default', 'secondary'],
      environment: [], dataScope: '', timeouts: { startup: 10000, execution: 10000, catalog: 10000 } }));
    const id = created.changedId;
    toolName = customMcpName(id) + '_device_read';
    // Adding the server is the owner's action: its executable is trusted and it runs without a separate trust step.
    assert.deepEqual(created.servers[0].trust, initial);
    // A new local server may still be starting on a busy PC; OEP retries for up to two minutes while it shows 'connecting'.
    let status = created.servers[0].status;
    for (const deadline = Date.now() + 120_000; status === 'connecting' && Date.now() < deadline;) {
      await new Promise(done => setTimeout(done, 500));
      status = (await json(await api.get(endpoint))).servers.find((server: { id: string }) => server.id === id)?.status;
    }
    assert.equal(status, 'connected');
    assert.equal(created.restartRequired, false);
    const probe = await json(await api.post('/api/settings/mcp/test', { id }));
    assert.equal(probe.tools[0].name, 'device_read');
    await json(await api.post(endpoint, { action: 'grant', id, workspace: 'legacy-default', enabled: true }));
    await app.close();
    app = undefined;
    await runtime.stop();
    const ledger = new WebStore(join(root, 'web.sqlite'));
    const definitions = ledger.customMcpServers();
    ledger.close();
    runtime = await startRuntime(root, settings, profile, definitions);
    app = await startAdapter(root, runtime, () => {});
    api = await webAPI(app.pairURL());
    const welcome = await session(api, runtime);
    await turn(api, welcome, 'synthetic MCP allowed', 'Synthetic MCP verified');
    const secondary = await session(api, runtime, '/api/projects/secondary/sessions');
    await turn(api, secondary, 'synthetic MCP denied', 'Synthetic MCP unavailable');
    fingerprint = { ...initial, signer: 'CN=Synthetic Device Replacement', thumbprint: 'b'.repeat(40), sha256: 'c'.repeat(64) };
    utimesSync(executable, new Date(), new Date(Date.now() - 30_000));
    const changed = await json(await api.get(endpoint));
    assert.equal(changed.servers[0].enabled, false);
    assert.equal(changed.servers[0].trust.changed, true);
    await turn(api, welcome, 'synthetic MCP revoked', 'Synthetic MCP unavailable');
    const trustedAgain = await json(await api.post(endpoint, { action: 'trust', id, confirmed: true }));
    assert.deepEqual(trustedAgain.servers[0].trust, fingerprint);
    assert.deepEqual(trustedAgain.workspaces.filter(({ servers }: { servers: string[] }) => servers.includes(id))
      .map(({ id }: { id: string }) => id), ['legacy-default']);
  } finally {
    try { await app?.close(); }
    finally { await runtime.stop(); await new Promise<void>((resolve) => instrument.close(() => resolve())); }
  }
});
