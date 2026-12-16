import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { join } from 'node:path';
import { test } from 'node:test';
import { startAdapter } from '../../apps/adapter/src/main.ts';
import { companyIds, companyTargets, companyWorkflows } from '../../apps/adapter/src/runs/company-workflows.ts';
import { convertWorkbook } from '../../apps/adapter/src/runs/attachments.ts';
import { TelegramApi } from '../../apps/adapter/src/telegram/poller.ts';
import type { Runtime } from '../../apps/launcher/src/runtime.ts';
import { until } from '../../scripts/phase0/probe-http.ts';
import { SyntheticCompanyConnectors, syntheticCompanyFiles } from '../fixtures/workflows/company.ts';
import { chromium } from './chromium.ts';
import { dataDirectory } from './test-data.ts';
import { webAPI } from './web-api.ts';

const alias = 'synthetic-company';
function fixture(root: string) {
  // Company workflows use fixed broker steps and need no model or OpenCode process.
  return {
    root, version: '2.3.2', alias, aliases: [alias], builtInAliases: [alias], credentialsConfigured: true,
    redact: (value: string) => value,
    endpoint: { request: async () => new Response(null, { status: 503 }) },
  } as unknown as Runtime;
}

const base = '/api/capabilities/workflows/';
const json = async (response: Response, status = 200) => {
  const value = await response.json();
  assert.equal(response.status, status, JSON.stringify(value));
  return value;
};
type API = Awaited<ReturnType<typeof webAPI>>;
const post = async (api: API, action: string, data: Record<string, unknown> = {}, status = 200) =>
  json(await api.post(base + action, data), status);
const wait = (api: API, run: string) => until(async () => {
  const value = await post(api, 'status', { run });
  return value.status === 'running' ? undefined : value;
}, 15_000);

test('company Workflows use Chromium and the owner API', async (context) => {
  const root = mkdtempSync(join(dataDirectory(), 'company-'));
  const fake = new SyntheticCompanyConnectors();
  const files = syntheticCompanyFiles(root, fake);
  const runtime = fixture(root);
  const app = await startAdapter(root, runtime, () => {}, false, undefined, undefined, undefined, undefined, undefined,
    { companyConnectors: files.connectors });
  try {
    const page = await chromium(join(root, 'chromium'));
    try {
      const api = await webAPI(app.pairURL());
      const find = (query: string) => 'document.querySelector(' + JSON.stringify(query) + ')';
      const click = (query: string) => page.evaluate(find(query) + '.click()');
      const field = (key: string) => '[data-workflow-field=' + JSON.stringify(key) + ']';
      const action = (key: string) => '[data-workflow-action=' + key + ']';
      const installed = () => page.ready(find('.workflow-chat-permission:not([hidden])') +
        ' && !' + find(action('run')) + '?.disabled');
      const select = async (key: string, value: string) => page.evaluate(`(() => {
        const input = ${find(field(key))};
        input.value = ${JSON.stringify(value)};
        input.dispatchEvent(new Event('change', { bubbles: true }));
      })()`);
      const result = (state: string) => find('[data-workflow-result=' + state + ']');
      const output = async () => JSON.parse(await page.evaluate<string>(find('.workflow-preview pre:not([data-workflow-summary]):not([hidden])') + '.textContent'));
      await page.command('Page.navigate', { url: app.pairURL() });
      await page.ready("location.hash === '' && !document.querySelector('#open-capabilities')?.disabled");
      await page.evaluate('window.confirm = () => true');
      await click('#open-capabilities');
      await click('#capability-workflows');
      await click('#workflow-add summary');
      assert.equal(await page.evaluate(find('#import-aep-company') + '.checkVisibility()'), true);
      await click('#import-aep-company');
      const releasePaths = { inbox_path: files.inbox, allowed_root: files.allowedRoot, work_root: files.workRoot,
        release_repo_url: files.repoUrl };
      const releaseOptions = { companyName: 'Example', chipsetId: 'sx42', cmpKtOption: 'SYN-CMP' };
      const prepareOptions = { ...releasePaths, ...releaseOptions };
      const open = async (id: string) => {
        const button = '[data-feature-focus=' + JSON.stringify('workflow-' + id) + ']';
        await page.ready(find(button));
        await click(button);
        await page.ready(find(field('profile')));
        await select('profile', 'synthetic');
        await click(action('settings'));
        await page.ready(find(field('profile')) + '?.value === "synthetic" && !' + find(action('preview')) + '?.disabled');
      };
      const close = () => click('#panel-tabs [aria-selected=true] + .close-tab');
      const preview = async (id: string, parameters: object) => wait(api, (await post(api, 'preview', { id, parameters })).id);
      const install = async (id: string, parameters: object) => {
        await post(api, 'settings', { id, values: { profile: 'synthetic' } });
        const run = await preview(id, parameters);
        assert.equal(run.status, 'succeeded', JSON.stringify(run));
        await post(api, 'approve', { id, preview: run.id });
        return run.outputs;
      };
      const start = async (id: string, parameters: object, dry_run = false) =>
        wait(api, (await post(api, 'run', { id, parameters: { ...parameters, dry_run } })).id);
      const resume = async (run: { id: string; status: string; checkpoint: { id: string } }, apply: boolean) => {
        assert.equal(run.status, 'awaiting-input', JSON.stringify(run));
        await post(api, 'resume', { run: run.id, prompt: run.checkpoint.id, parameters: { apply } });
        return wait(api, run.id);
      };
      await context.test('weekly reports review workbook, Outlook and download effects', { timeout: 180_000 }, async () => {
        const weekly = companyIds.weekly;
        await open(weekly);
        assert.equal(await page.evaluate(find(field('dry_run')) + '.value'), 'true');
        assert.equal(await page.evaluate(find(field('draft_mail')) + '.value'), 'false');
        await select('week', '2026_02W');
        await click(action('preview'));
        await page.ready(result('succeeded') + ' && !' + find(action('approve')) + '?.disabled', 20_000);
        assert.match(JSON.stringify(await output()), /confirmed calibration/);
        assert.equal(fake.writes.length, 0);
        await click(action('approve'));
        await installed();
        await select('dry_run', 'false');
        await select('draft_mail', 'true');
        await click(action('run'));
        await page.ready(result('awaiting-input') + ' && ' + find(action('resume')), 20_000);
        assert.match(await page.evaluate<string>(find('[data-workflow-summary]') + '.textContent'), /confirmed calibration/);
        await select('apply', 'true');
        await click(action('resume'));
        await page.ready(result('awaiting-input') + ' && ' + find('[data-workflow-summary]') + '.textContent.includes("SDE Weekly Report")', 20_000);
        assert.equal(fake.writes.length, 0);
        await select('apply', 'true');
        await click(action('resume'));
        await page.ready(result('succeeded'), 20_000);
        assert.equal((await output()).draftSaved, true);
        assert.deepEqual(fake.writes.map(write => write.operation), ['weekly.apply', 'weekly.mail']);
        assert.match(JSON.stringify(fake.writes[0].input), /\[Completed\]/);
        assert.equal(fake.writes[0].input.draft, undefined);
        assert.match(JSON.stringify(fake.writes[1].input), /SDE Weekly Report 2026_02W/);
        assert.match(JSON.stringify(fake.writes[1].input), /cid:oep-weekly-byinstrument/u);
        assert.match(JSON.stringify(fake.writes[1].input), /cid:oep-weekly-members/u);
        assert.match(JSON.stringify(fake.writes[1].input), /iVBORw0KGgo/u);
        await close();

        const week = { week: '2026_02' };
        const workbookDeclined = await resume(await resume(await start(weekly, { ...week, draft_mail: true }), false), true);
        assert.equal(workbookDeclined.outputs.reason, 'declined');
        assert.equal(workbookDeclined.outputs.draftSaved, false);
        assert.equal(fake.writes.length, 2);
        const mailDeclined = await resume(await resume(await start(weekly, { ...week, draft_mail: true }), true), false);
        assert.equal(mailDeclined.outputs.applied, true);
        assert.equal(mailDeclined.outputs.draftSaved, false);
        assert.deepEqual(fake.writes.map(write => write.operation), ['weekly.apply', 'weekly.mail', 'weekly.apply']);
        fake.defaultWeek = true;
        const defaulted = await wait(api, (await post(api, 'run', { id: weekly, parameters: {} })).id);
        assert.equal(defaulted.status, 'succeeded');
        assert.match(defaulted.outputs.week, /^20\d{2}_\d{2}W$/u);
        assert.equal(defaulted.outputs.draftMail, false);
        fake.defaultWeek = false;
        fake.capped = true;
        assert.equal((await start(weekly, week)).outputs.approvalBlocked, 'incomplete-source');
        fake.capped = false;

        const v2 = companyIds.weeklyV2;
        const v2Options = { ...week, github_repo: 'sample/repository' };
        assert.match(JSON.stringify(await install(v2, v2Options)), /confirmed calibration/);
        const exported = await resume(await start(v2, v2Options), true);
        assert.equal(exported.status, 'succeeded', JSON.stringify(exported));
        const entries = exported.log.flatMap((step: { files?: { name: string }[] }) => step.files ?? []);
        assert.deepEqual(entries.map((item: { name: string }) => item.name), ['sde-weekly-2026_02w.xlsx', 'sde-weekly-2026_02w.md']);
        const downloads = base + 'files/' + exported.id + '/';
        const markdown = await api.get(downloads + entries[1].name);
        assert.equal(markdown.status, 200);
        assert.match(await markdown.text(), /confirmed calibration/u);
        const workbook = await api.get(downloads + entries[0].name);
        assert.equal(workbook.status, 200);
        const projection = await convertWorkbook(Buffer.from(await workbook.arrayBuffer()));
        assert.match(projection.toString('utf8'), /confirmed calibration/u);
        assert.equal(fake.writes.length, 3);
      });

      let preparedRelease: { checkout: string; branch: string; fingerprint: string } | undefined;
      await context.test('release packaging previews and reviews workspace preparation and apply', { timeout: 180_000 }, async () => {
        await install(companyIds.releasePreview, { checkout_path: files.template, inbox_path: files.inbox, ...releaseOptions });
        assert.ok(!files.calls.some(args => ['clone', 'switch', 'commit', 'push'].includes(args[0])));
        await open(companyIds.releasePrepare);
        for (const [key, value] of Object.entries(prepareOptions)) await select(key, value);
        await page.ready('Array.from(document.getElementById(' + find(field('generalTestcaseVersion')) + '.list.id)?.options ?? [])' +
          '.some(option => option.value === "2.4.0")');
        assert.deepEqual(await page.evaluate('Array.from(' + find(field('cmpKtOption')) + '.list.options, option => option.value)'),
          ['SYN-CMP']);
        await click(action('preview'));
        await page.ready(result('succeeded') + ' && !' + find(action('approve')) + '?.disabled', 20_000);
        assert.match(JSON.stringify(await output()), /0\.1\.0/);
        assert.deepEqual(readdirSync(files.workRoot), ['Isolated_sx42']);
        await click(action('approve'));
        await installed();
        await close();
        const dry = await start(companyIds.releasePrepare, prepareOptions, true);
        assert.equal(dry.status, 'succeeded');
        assert.deepEqual(readdirSync(files.workRoot), ['Isolated_sx42']);
        assert.equal((await start(companyIds.releasePrepare, { ...prepareOptions, cmpKtOption: 'SYN-UNLISTED' }, true)).error,
          'company-workflow-input');
        const stale = await start(companyIds.releasePrepare, prepareOptions);
        writeFileSync(join(files.inbox, 'synthetic.json'), '{"changed":true}');
        assert.equal((await resume(stale, true)).error, 'company-workflow-stale');
        assert.deepEqual(readdirSync(files.workRoot), ['Isolated_sx42']);
        assert.equal((await post(api, 'resume', { run: stale.id, prompt: stale.checkpoint.id, parameters: { apply: true } }, 409)).errorDetail.code,
          'workflow-checkpoint-stale');
        writeFileSync(join(files.inbox, 'synthetic.json'), '{"case":"synthetic"}');
        const prepared = await resume(await start(companyIds.releasePrepare, prepareOptions), true);
        assert.equal(prepared.status, 'succeeded', JSON.stringify(prepared));
        assert.equal(prepared.outputs.applied, true);
        assert.deepEqual(prepared.outputs.changedFiles, ['configurations/synthetic.yaml', 'release.yaml', 'requirements.txt', 'testplans/synthetic.json']);
        const destination = prepared.outputs.checkout;
        assert.match(readFileSync(join(destination, 'release.yaml'), 'utf8'), /VERSION: 0\.1\.0/u);
        assert.equal(readFileSync(join(destination, 'requirements.txt'), 'utf8'), 'synthetic-chipset==1.2.0\nsynthetic-testcase==2.4.0\n');
        assert.equal(readFileSync(join(destination, 'testplans', 'synthetic.json'), 'utf8'), '{"case":"synthetic"}');
        assert.equal(readFileSync(join(files.template, 'release.yaml'), 'utf8'), 'VERSION: 0.0.15\n');
        assert.ok(!files.calls.some(args => ['commit', 'push'].includes(args[0])));

        const applyOptions = { checkout_path: files.applyCheckout, inbox_path: files.inbox, allowed_root: files.allowedRoot,
          ...releaseOptions, companyName: 'Isolated' };
        await install(companyIds.releaseApply, applyOptions);
        const applied = await resume(await start(companyIds.releaseApply, applyOptions), true);
        assert.equal(applied.status, 'succeeded', JSON.stringify(applied));
        assert.deepEqual(applied.outputs.changedFiles, prepared.outputs.changedFiles);
        assert.equal((await start(companyIds.releaseApply, { ...applyOptions, checkout_path: files.template })).status, 'failed');
        preparedRelease = prepared.outputs;
      });

      await context.test('release packaging separately reviews commit and push', { timeout: 180_000 }, async () => {
        assert.ok(preparedRelease);
        const { checkout: destination, branch, fingerprint } = preparedRelease;
        const commitOptions = { ...releasePaths, branch, fingerprint };
        await install(companyIds.releaseCommit, commitOptions);
        const commitRequest = await start(companyIds.releaseCommit, commitOptions);
        writeFileSync(join(destination, 'noise.txt'), 'unrelated');
        assert.equal((await resume(commitRequest, true)).error, 'company-workflow-stale');
        assert.ok(!files.calls.some(args => ['add', 'commit', 'push'].includes(args[0])));
        rmSync(join(destination, 'noise.txt'));
        const committed = await resume(await start(companyIds.releaseCommit, commitOptions), true);
        assert.equal(committed.outputs.commit, files.commitId);
        assert.equal(files.calls.filter(args => args[0] === 'commit').length, 1);
        assert.ok(!files.calls.some(args => args[0] === 'push'));

        const pushOptions = { ...releasePaths, branch, commit: files.commitId };
        await install(companyIds.releasePush, pushOptions);
        const refused = await resume(await start(companyIds.releasePush, pushOptions), false);
        assert.equal(refused.outputs.reason, 'declined');
        assert.ok(!files.calls.some(args => args[0] === 'push'));
        const pushed = await resume(await start(companyIds.releasePush, pushOptions), true);
        assert.equal(pushed.outputs.commit, files.commitId);
        assert.deepEqual(files.calls.filter(args => args[0] === 'push'),
          [['push', '--no-force', '--no-follow-tags', '--recurse-submodules=no', 'origin', files.commitId + ':refs/heads/Example_sx42']]);
      });

      await context.test('sales previews results and applies only the approved plan', { timeout: 180_000 }, async () => {
        const salesPreview = await install(companyIds.chipsetPreview, {});
        assert.match(JSON.stringify(salesPreview), /SX42/);
        assert.ok(salesPreview.warnings.includes('dropped-models'));
        assert.equal(fake.writes.length, 3);
        await install(companyIds.chipset, { max_rows: 20 });
        const sales = await resume(await start(companyIds.chipset, { max_rows: 20 }), true);
        assert.equal(sales.outputs.sourceChanges.critical, 1);
        assert.match(JSON.stringify(fake.writes[3].input), /"match":"tracked"/u);
        assert.match(JSON.stringify(fake.writes[3].input), /"priority":"P1"/u);
        assert.deepEqual(fake.writes.map(write => write.operation), ['weekly.apply', 'weekly.mail', 'weekly.apply', 'chipset.apply']);
        assert.equal(sales.log.filter((step: { target: string; state: string }) =>
          step.target === companyTargets.apply && step.state === 'succeeded').length, 1);

        const altered = structuredClone(companyWorkflows.weekly);
        altered.steps.splice(1, 1);
        const changed = { ...altered, metadata: { identity: 'synthetic/unguarded-company-workflow@1.0.0' } };
        await json(await api.bytes(base + 'draft', 'workflow.json', Buffer.from(JSON.stringify(changed))));
        await post(api, 'check', { id: changed.metadata.identity }, 422);
      });
    } finally { await page.close(); }
  } finally { await app.close(); }
});

type TelegramFixture = {
  api: API;
  fake: SyntheticCompanyConnectors;
  install: (id: string, parameters: Record<string, unknown>) => Promise<void>;
  message: (text: string, expected: RegExp) => Promise<unknown>;
  press: (label: RegExp, expected: RegExp) => Promise<unknown>;
};

async function withCompanyTelegram(run: (fixture: TelegramFixture) => Promise<void>) {
  const root = mkdtempSync(join(dataDirectory(), 'company-tg-'));
  const fake = new SyntheticCompanyConnectors();
  const files = syntheticCompanyFiles(root, fake);
  const runtime = fixture(root);
  let update = 0;
  let inbound = {};
  const replies: { text: string; reply_markup?: { inline_keyboard: { text: string; callback_data: string }[][] } }[] = [];
  const provider = createServer(async (request, response) => {
    const chunks = [];
    try {
      for await (const chunk of request) chunks.push(chunk);
    } catch (error) {
      if (request.aborted) return;
      throw error;
    }
    const input = JSON.parse(Buffer.concat(chunks).toString());
    const send = (result: unknown) => response.end(JSON.stringify({ ok: true, result }));
    switch (request.url?.split('/').at(-1)) {
      case 'getMe': send({ id: 71, is_bot: true }); break;
      case 'getUpdates': send(update >= input.offset && update ? [{ update_id: update, ...inbound }] : []); break;
      case 'answerCallbackQuery': send(true); break;
      case 'sendMessage': replies.push(input); send({ message_id: replies.length }); break;
      default: response.writeHead(404).end();
    }
  });
  await new Promise<void>(resolve => { provider.listen(0, '127.0.0.1', resolve); });
  const address = provider.address();
  assert.ok(address && typeof address !== 'string');
  try {
    const app = await startAdapter(root, runtime, () => {}, true, undefined, {
      readCredentials: () => ({ OEP_TELEGRAM_ALLOWED_USER_ID: '42', OEP_TELEGRAM_MAIN_BOT_TOKEN: '71:synthetic-fixture' }),
      createApi: value => new TelegramApi(value, 'http://127.0.0.1:' + address.port),
    }, undefined, undefined, undefined, { companyConnectors: files.connectors });
    try {
      const api = await webAPI(app.pairURL());
      await post(api, 'import-aep-company');
      const install = async (id: string, parameters: Record<string, unknown>) => {
        await post(api, 'settings', { id, values: { profile: 'synthetic' } });
        const preview = await post(api, 'preview', { id, parameters });
        assert.equal((await wait(api, preview.id)).status, 'succeeded');
        await post(api, 'approve', { id, preview: preview.id });
        await post(api, 'enable', { id, enabled: true });
      };
      const privateMessage = { chat: { type: 'private', id: 42 }, from: { id: 42 } };
      const send = async (message: object, expected: RegExp) => {
        const before = replies.length;
        inbound = message;
        update++;
        await until(async () => replies.slice(before).find(reply => expected.test(reply.text)), 20_000);
      };
      const message = (text: string, expected: RegExp) => send({ message: { ...privateMessage, text } }, expected);
      const press = (label: RegExp, expected: RegExp) => {
        const button = replies.at(-1)?.reply_markup?.inline_keyboard.flat().find(item => label.test(item.text));
        assert.ok(button, JSON.stringify(replies.at(-1)));
        return send({ callback_query: { id: 'synthetic-' + update, from: privateMessage.from, message: privateMessage,
          data: button.callback_data } }, expected);
      };
      await run({ api, fake, install, message, press });
    } finally { await app.close(); }
  } finally {
    await new Promise<void>(resolve => { provider.close(() => resolve()); });
  }
}

test('company weekly report requires Telegram confirmation before updating the workbook', { timeout: 90_000 }, () =>
  withCompanyTelegram(async ({ api, fake, install, message, press }) => {
    const id = companyIds.weekly;
    await install(id, { week: '2026_02' });
    await message('/run ' + id, /報告週次|Report week/u);
    await message('2026_02', /執行方式|Execution mode/u);
    await press(/審核後執行|Apply after review/u, /\/run confirm/u);
    assert.equal(fake.writes.length, 0);
    await press(/確認|Confirm/u, /confirmed calibration/u);
    assert.equal(fake.writes.length, 0);
    await press(/核准|Approve/u, /\/run confirm/u);
    assert.equal(fake.writes.length, 0);
    await press(/確認|Confirm/u, /synthetic-weekly\.apply/u);
    assert.equal(fake.writes.length, 1);
    assert.equal(fake.writes[0].operation, 'weekly.apply');
    const { history } = await post(api, 'inspect', { id });
    assert.equal((await wait(api, history.find((item: { mode: string }) => item.mode === 'run').id)).outputs.applied, true);
  }));

test('company weekly report v2 confirms exports in Telegram and offers both downloads', { timeout: 90_000 }, () =>
  withCompanyTelegram(async ({ api, install, message, press }) => {
    const id = companyIds.weeklyV2;
    await install(id, { week: '2026_02', github_repo: 'sample/repository' });
    await message('/run ' + id, /報告週次|Report week/u);
    await message('2026_02', /GitHub/u);
    await message('sample/repository', /執行方式|Execution mode/u);
    await press(/審核後執行|Apply after review/u, /\/run confirm/u);
    await press(/確認|Confirm/u, /confirmed calibration/u);
    await press(/核准|Approve/u, /\/run confirm/u);
    await press(/確認|Confirm/u, /下載報告|Download the report/u);
    const { history } = await post(api, 'inspect', { id });
    const report = await wait(api, history.find((item: { mode: string }) => item.mode === 'run').id);
    assert.equal(report.outputs.applied, true);
    assert.deepEqual(report.log.flatMap((step: { files?: { name: string }[] }) => step.files ?? [])
      .map(({ name }: { name: string }) => name.split('.').at(-1)).sort(), ['md', 'xlsx']);
  }));

test('company sales declines the reviewed write in Telegram', { timeout: 90_000 }, () =>
  withCompanyTelegram(async ({ fake, install, message, press }) => {
    const id = companyIds.chipset;
    await install(id, {});
    await message('/run ' + id, /執行方式|Execution mode/u);
    await press(/審核後執行|Apply after review/u, /\/run confirm/u);
    await press(/確認|Confirm/u, /SX42/u);
    assert.equal(fake.writes.length, 0);
    await press(/拒絕|Decline/u, /\/run confirm/u);
    await press(/確認|Confirm/u, /declined/u);
    assert.equal(fake.writes.length, 0);
  }));
