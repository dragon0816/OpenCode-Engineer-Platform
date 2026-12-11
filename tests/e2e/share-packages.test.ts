// Marketplace v2 packages (docs/design/MARKETPLACE_PACKAGES_V2_CONTRACT.md, design O7): every kind goes from OEP to a
// synthetic Marketplace and back. Uploads survive a bad chunk, a dropped connection, an expired session and an OEP
// restart; downloads resume with Range and a wrong digest blocks the install. Synthetic fixtures only.
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';
import { startAdapter } from '../../apps/adapter/src/main.ts';
import type { ShareTiming } from '../../apps/adapter/src/share-platform/uploads.ts';
import type { Runtime } from '../../apps/launcher/src/runtime.ts';
import { actor, startSyntheticMarketplace, syntheticAgentPlugin, syntheticSkillPackage, team } from '../fixtures/marketplace/synthetic-marketplace.ts';
import { sampleID, samplePlugin } from '../fixtures/plugins/package.ts';
import { dataDirectory } from './test-data.ts';
import { webAPI } from './web-api.ts';

const base = '/api/capabilities/share';
const sha256 = (bytes: Uint8Array) => createHash('sha256').update(bytes).digest('hex');
// Contract §4.8 timing, shortened: three retries, then a network pause that resumes on its own.
const testTiming: ShareTiming = { retryDelays: [40, 40, 40], pollFast: 30, pollFastFor: 300, pollSlow: 60, verifyLimit: 30_000,
  autoResume: 150, chunkTimeout: 15_000, idle: 10_000 };
const declaration = { declarationSideEffects: 'Starts a bundled synthetic search program. Changes no files outside its folder.',
  declarationDataScope: 'Search terms typed by the assistant.' };

async function json(response: Promise<Response> | Response, status = 200, secrets: string[] = []) {
  const result = await response;
  const text = await result.text();
  assert.equal(secrets.some(value => text.includes(value)), false, 'OEP responses must omit Marketplace secrets');
  assert.equal(result.status, status, text);
  return JSON.parse(text);
}

async function until<T>(check: () => Promise<T | undefined>, what: string, timeout = 60_000, last?: () => Promise<unknown>) {
  const stop = Date.now() + timeout;
  for (;;) {
    const value = await check();
    if (value !== undefined) return value;
    if (Date.now() > stop) throw new Error('Timed out waiting for ' + what + (last ? ': ' + JSON.stringify(await last()) : ''));
    await new Promise(resolve => setTimeout(resolve, 50));
  }
}

test('Marketplace v2 packages: upload, review, download and install every kind', { timeout: 300_000 }, async (t) => {
  const root = dataDirectory();
  const web = join(root, 'web');
  mkdirSync(web);
  const cleanup: (() => Promise<void> | void)[] = [];
  t.after(async () => { for (const close of cleanup.reverse()) await close(); });
  const market = await startSyntheticMarketplace(root);
  cleanup.push(() => market.close());

  const credentials = new Map<string, string>();
  const credentialStore = {
    readCredentials: (names: string[]) => Object.fromEntries(names.map(name => [name, credentials.get(name)])),
    writeCredential: (name: string, value: string | null) => { if (value === null) credentials.delete(name); else credentials.set(name, value); },
  };
  const runtime = { root, version: '2.3.2', alias: 'synthetic-share', aliases: ['synthetic-share'], builtInAliases: ['synthetic-share'],
    aliasHealth: () => [], redact: (value: string) => value,
    endpoint: { request: async () => new Response(null, { status: 503 }) } } as unknown as Runtime;
  const start = async () => {
    const app = await startAdapter(web, runtime, () => {}, false, undefined, undefined, undefined, credentialStore, undefined,
      { dataRoot: root, version: '0.8.0', shareTiming: testTiming, agentPluginDailyChecks: false });
    return { app, api: await webAPI(app.pairURL()) };
  };
  let { app, api } = await start();
  let closeApp = () => app.close();
  cleanup.push(() => closeApp());
  const post = (action: string, data: object = {}, status = 200) => json(api.post(base + '/' + action, data), status, market.secrets());
  const get = (action: string) => json(api.get(base + action), 200, market.secrets());
  const stage = (name: string, bytes: Buffer, status = 200) =>
    json(api.bytes(base + '/package-file', name, new Uint8Array(bytes)), status, market.secrets());
  type Upload = { id: string; state: string; kind: string; problem?: { code: string; params?: Record<string, string> };
    receipt?: { id: string; status: string; asset: { version: string } }; inspection?: Record<string, unknown>; pause?: string;
    sentBytes: number; size: number };
  const uploads = async () => (await get('/uploads')).uploads as Upload[];
  const settled = (id: string, states = ['submitted', 'rejected', 'refused']) => until(async () =>
    (await uploads()).find(entry => entry.id === id && states.includes(entry.state)), 'upload ' + id + ' to reach ' + states.join('/'), 60_000,
    async () => [(await uploads()).find(entry => entry.id === id), market.log.paths.slice(-12)]);
  const publishFile = async (name: string, bytes: Buffer, extra: object = {}) => {
    const { staged } = await stage(name, bytes);
    const draft = { kind: staged.kind, id: staged.id, namespace: 'synthetic', visibility: 'team', team, ...extra };
    const preview = await post('publish-preview', draft);
    const { upload } = await post('submit', { ...draft, staged: preview.staged, digest: preview.digest, confirmed: true, authorized: true });
    return { staged, preview, upload: upload as Upload };
  };
  const item = async (name: string, version?: string) => (await post('catalog')).items
    .find(({ asset }: { asset: { name: string; version: string } }) => asset.name === name && (!version || asset.version === version));
  const downloadsFolder = join(web, 'share-platform', 'downloads');
  const parts = () => existsSync(downloadsFolder) ? readdirSync(downloadsFolder) : [];

  await post('configure', { portal: market.portal.origin, bridge: market.bridge.origin });
  for (const [name, endpoint] of [['portal', market.portal], ['bridge', market.bridge]] as const) {
    await post('trust', { endpoint: name, origin: endpoint.origin, fingerprint: endpoint.pin });
  }
  const signedIn = await post('sign-in', { mode: 'password', account: actor, password: market.password });
  assert.ok(signedIn.device.id);

  await t.test('reads the v2 feature answer', async () => {
    const { features } = signedIn.catalog;
    assert.deepEqual(features.agent_plugin, { install: true, submit: true });
    assert.deepEqual(features.skill_package, { install: true, submit: true });
    assert.equal(features.plugin.kind, 'application');
    assert.equal(features.uploads.chunkBytes, 1024 * 1024);
    assert.deepEqual(features.downloads, { stream: true });
  });

  const plugin = syntheticAgentPlugin('1.0.0');
  let pluginReceipt = '';
  await t.test('uploads an agent plugin in chunks through a bad chunk, a dropped connection and an expired session', async () => {
    market.faults.chunk.set(1, 'digest');
    market.faults.chunk.set(2, 'reset');
    market.expireSession();
    const renewals = market.log.renewals;
    const { staged, preview, upload } = await publishFile('synthetic-search-1.0.0.zip', plugin, declaration);
    assert.equal(staged.kind, 'agent_plugin');
    assert.equal(preview.asset.name, 'synthetic-search');
    assert.equal(preview.asset.version, '1.0.0');
    assert.equal(preview.payload.sha256, sha256(plugin));
    assert.equal(preview.review, 'administrator');
    const done = await settled(upload.id);
    assert.equal(done.state, 'submitted', JSON.stringify(done));
    assert.equal(done.receipt!.status, 'pending');
    assert.equal(done.sentBytes, plugin.length);
    assert.equal((done.inspection as { summary: { files: number } }).summary.files, 3);
    assert.ok(market.log.renewals > renewals, 'OEP renews an expired session once and continues (§4.8)');
    const uploadId = (market.log.submitPackage.at(-1)!.package as { upload_id: string }).upload_id;
    const sent = market.log.chunks.filter(chunk => chunk.upload === uploadId);
    const statuses = (index: number) => sent.filter(chunk => chunk.index === index).map(chunk => chunk.status);
    assert.deepEqual(statuses(0), [200]);
    assert.deepEqual(statuses(1), [422, 200], 'A chunk the server could not verify is sent again');
    assert.deepEqual(statuses(2), [0, 200], 'A chunk lost with the connection is sent again');
    assert.deepEqual(statuses(3), [200]);
    const body = market.log.submitPackage.at(-1)!;
    assert.deepEqual({ ...body, package: undefined }, { kind: 'agent_plugin', namespace: 'synthetic', name: 'synthetic-search',
      version: '1.0.0', visibility: 'team', team, package: undefined,
      declaration: { side_effects: declaration.declarationSideEffects, data_scope: declaration.declarationDataScope } });
    const pkg = body.package as Record<string, unknown>;
    assert.match(String(pkg.upload_id), /^up-[a-f0-9]{32}$/);
    assert.deepEqual([pkg.sha256, pkg.size, pkg.media_type, pkg.content], [sha256(plugin), plugin.length,
      'application/vnd.oep.agent-plugin+zip', undefined]);
    pluginReceipt = done.receipt!.id;
    const listed = (await post('submissions')).submissions.find(({ id }: { id: string }) => id === pluginReceipt);
    assert.equal(listed.status, 'pending');
    assert.equal(listed.size, plugin.length);
  });

  await t.test('shows the Marketplace check result for a refused package', async () => {
    market.faults.reject = { code: 'secret_detected', detail: { path: 'synthetic-glossary/terms.txt' } };
    const { upload } = await publishFile('synthetic-glossary.zip', syntheticSkillPackage(), { change: 'minor' });
    const done = await settled(upload.id);
    assert.equal(done.state, 'rejected');
    assert.deepEqual(done.problem, { code: 'share-upload-rejected-secret', params: { path: 'synthetic-glossary/terms.txt' } });
    assert.equal(market.state.submissions.filter(entry => entry.kind === 'skill_package').length, 0, 'No submission after a failed check');
  });

  let skillReceipt = '';
  await t.test('submits a Skill package; the Marketplace assigns its version', async () => {
    const { upload, preview } = await publishFile('synthetic-glossary.zip', syntheticSkillPackage(), { change: 'minor' });
    assert.equal(preview.review, undefined, 'Skill packages follow the self-review setting, not the administrator rule');
    const done = await settled(upload.id);
    assert.equal(done.state, 'submitted', JSON.stringify(done));
    assert.equal(done.receipt!.asset.version, '1.0.0');
    const body = market.log.submitPackage.at(-1)!;
    assert.equal(body.kind, 'skill_package');
    assert.equal(body.change, 'minor');
    assert.equal(body.version, undefined);
    skillReceipt = done.receipt!.id;
  });

  let pluginUpdate: Upload | undefined;
  await t.test('continues an interrupted upload after OEP restarts, sending only the missing chunks', async () => {
    const update = syntheticAgentPlugin('1.1.0');
    market.faults.offlineAfterChunk = 1;
    const { upload } = await publishFile('synthetic-search-1.1.0.zip', update, declaration);
    const paused = await until(async () => (await uploads()).find(entry => entry.id === upload.id && entry.state === 'paused'), 'network pause');
    assert.equal(paused.pause, 'network');
    assert.equal(paused.problem!.code, 'share-upload-network');
    await app.close();
    market.faults.offline = false;
    ({ app, api } = await start());
    closeApp = () => app.close();
    pluginUpdate = await settled(upload.id);
    assert.equal(pluginUpdate.state, 'submitted', JSON.stringify(pluginUpdate));
    const id = (market.log.submitPackage.at(-1)!.package as { upload_id: string }).upload_id;
    const stored = market.log.chunks.filter(chunk => chunk.upload === id && chunk.status === 200).map(chunk => chunk.index);
    assert.deepEqual(stored, [0, 1, 2, 3], 'Chunks already stored before the restart are not sent again');
    assert.equal(market.log.submitPackage.at(-1)!.version, '1.1.0');
  });

  await t.test('installs an approved agent plugin after a download resumed with Range, then opens its settings', async () => {
    market.approve(pluginReceipt);
    const target = await item('synthetic-search', '1.0.0');
    assert.equal(target.installable, true);
    assert.equal(target.size, plugin.length);
    market.faults.cutDownloadAfter = 1024 * 1024 + 17;
    const ranges = market.log.ranges.length;
    const { consent } = await post('install', { asset: target.asset, sha256: target.sha256, confirmed: true });
    assert.deepEqual(market.log.ranges.slice(ranges), [undefined, `bytes=${1024 * 1024 + 17}-`]);
    assert.equal(consent.kind, 'agent_plugin');
    assert.equal(consent.preview.name, 'synthetic-search');
    assert.equal(consent.preview.version, '1.0.0');
    assert.equal(Object.hasOwn(consent.preview, 'token'), false, 'The registry consent token stays inside the adapter');
    assert.equal(consent.marketplace.declaration.sideEffects, declaration.declarationSideEffects);
    assert.equal(consent.marketplace.inspection.files, 3);
    assert.deepEqual((await json(api.get('/api/agent-plugins'))).plugins, [], 'Downloading installs nothing before consent');
    assert.deepEqual(parts(), [], 'The verified download is removed once previewed');
    const installed = await post('install-agent-plugin', { token: consent.token });
    assert.equal(installed.pluginName, 'synthetic-search');
    assert.equal(installed.settingsRequired, true);
    const [local] = (await json(api.get('/api/agent-plugins'))).plugins;
    assert.equal(local.version, '1.0.0');
    assert.equal((await item('synthetic-search', '1.0.0')).installed, true);
    assert.equal((await post('install-agent-plugin', { token: consent.token }, 409)).errorDetail.code, 'share-consent-expired');
  });

  await t.test('a package that differs from the catalog digest is never installed', async () => {
    market.approve(pluginUpdate!.receipt!.id);
    const target = await item('synthetic-search', '1.1.0');
    market.faults.tamperDownload = true;
    assert.equal((await post('install', { asset: target.asset, sha256: target.sha256, confirmed: true }, 409)).errorDetail.code,
      'share-hash-mismatch');
    assert.deepEqual(parts(), [], 'A part that failed verification is deleted');
    market.faults.linkSha = 'f'.repeat(64);
    assert.equal((await post('install', { asset: target.asset, sha256: target.sha256, confirmed: true }, 409)).errorDetail.code,
      'share-hash-mismatch');
    market.faults.linkSha = undefined;
    const [local] = (await json(api.get('/api/agent-plugins'))).plugins;
    assert.equal(local.version, '1.0.0', 'The installed plugin is unchanged');
  });

  await t.test('installs an approved Skill package under its own name', async () => {
    market.approve(skillReceipt);
    const target = await item('synthetic-glossary');
    assert.equal(target.installable, true);
    const view = await post('install', { asset: target.asset, sha256: target.sha256, confirmed: true });
    assert.equal(view.items.find(({ asset }: { asset: { name: string } }) => asset.name === 'synthetic-glossary').installed, true);
    const skills = (await json(api.get('/api/capabilities/skills'))).skills;
    assert.ok(skills.some(({ name }: { name: string }) => name === 'synthetic-glossary'));
  });

  await t.test('uploads an Application, then installs it through the Applications consent', async () => {
    const application = samplePlugin({ version: '1.0.0' });
    const { staged, upload } = await publishFile('synthetic.oepplugin', application, declaration);
    assert.equal(staged.kind, 'plugin');
    const done = await settled(upload.id);
    assert.equal(done.state, 'submitted', JSON.stringify(done));
    assert.equal(market.log.submitPackage.at(-1)!.kind, 'application');
    market.approve(done.receipt!.id);
    const target = await item(sampleID.replaceAll('.', '-'));
    const { consent } = await post('install', { asset: target.asset, sha256: target.sha256, confirmed: true });
    assert.equal(consent.kind, 'plugin');
    const installed = await post('install-plugin', { token: consent.token, consent: true });
    assert.equal(installed.pluginId, sampleID);
  });

  await t.test('MCP settings and Workflows keep their manifest route and round-trip too', async () => {
    const tools = join(root, 'synthetic-tools');
    mkdirSync(tools);
    writeFileSync(join(tools, 'synthetic-mcp.exe'), 'synthetic placeholder');
    const server = await json(api.post('/api/settings/mcp/custom', { action: 'create', name: 'Synthetic lookup', transport: 'stdio',
      enabled: false, command: [join(tools, 'synthetic-mcp.exe'), '--stdio'], cwd: tools, environment: ['SYNTHETIC_API_KEY'],
      timeouts: { startup: 5000, catalog: 5000, execution: 30000 }, dataScope: '', appliesToProjects: ['default'] }));
    const mcpDraft = { kind: 'mcp', id: server.changedId, namespace: 'synthetic', change: 'minor', visibility: 'private',
      tools: 'search', effect: 'read', sideEffects: 'Reads the synthetic index only.' };
    const mcpPreview = await post('publish-preview', mcpDraft);
    const mcpReceipt = await post('submit', { ...mcpDraft, digest: mcpPreview.digest, confirmed: true, authorized: true });
    assert.equal(mcpReceipt.kind, 'mcp');
    assert.equal(mcpReceipt.asset.name, 'synthetic-lookup');
    market.approve(mcpReceipt.id);
    const workflow = { kind: 'workflow', description: 'Synthetic package Workflow', execution: { mode: 'local' },
      dependencies: { central_required: false }, input_contract: 'sample-input', output_contract: 'sample-output',
      // The local draft is 0.9.0; the Marketplace assigns 1.0.0, so the installed copy does not collide with the draft.
      metadata: { identity: { namespace: 'synthetic', name: 'package-flow', version: '0.9.0' } },
      steps: [{ namespace: 'synthetic', name: 'preview', version: '1.0.0' }] };
    await json(api.bytes('/api/capabilities/workflows/import', 'package-flow.json', new TextEncoder().encode(JSON.stringify(workflow))));
    const workflowDraft = { kind: 'workflow', id: 'synthetic/package-flow@0.9.0', change: 'patch' };
    const workflowPreview = await post('publish-preview', workflowDraft);
    const workflowReceipt = await post('submit', { ...workflowDraft, digest: workflowPreview.digest, confirmed: true, authorized: true });
    market.approve(workflowReceipt.id);
    const mcpItem = await item(mcpReceipt.asset.name);
    const { consent } = await post('install', { asset: mcpItem.asset, sha256: mcpItem.sha256, confirmed: true });
    assert.equal(consent.kind, 'mcp');
    const flow = await item('package-flow');
    assert.equal(flow.installable, true);
    const installed = await post('install', { asset: flow.asset, sha256: flow.sha256, confirmed: true });
    assert.equal(installed.items.find(({ asset }: { asset: { name: string } }) => asset.name === 'package-flow').installed, true);
  });

  await t.test('shows review results and stops new installs of a version', async () => {
    const { upload } = await publishFile('synthetic-glossary.zip', syntheticSkillPackage('Use the revised glossary.'), { change: 'patch' });
    const done = await settled(upload.id);
    market.reject(done.receipt!.id, 'Synthetic reviewer: add an example.');
    const rejected = (await post('submissions')).submissions.find(({ id }: { id: string }) => id === done.receipt!.id);
    assert.deepEqual([rejected.status, rejected.reason], ['rejected', 'Synthetic reviewer: add an example.']);
    const target = await item('synthetic-search', '1.1.0');
    assert.equal((await post('deprecate', { asset: target.asset, reason: 'Replaced by a later version.' }, 400)).errorDetail.code,
      'share-invalid-input');
    await post('deprecate', { asset: target.asset, reason: 'Replaced by a later version.', confirmed: true });
    assert.equal(await item('synthetic-search', '1.1.0'), undefined, 'A deprecated version leaves the catalog');
    assert.ok(await item('synthetic-search', '1.0.0'));
  });

  await t.test('cancels an upload and tells the Marketplace to drop it', async () => {
    market.faults.offlineAfterChunk = 0;
    const { upload } = await publishFile('synthetic-search-1.2.0.zip', syntheticAgentPlugin('1.2.0'), declaration);
    await until(async () => (await uploads()).find(entry => entry.id === upload.id && entry.state === 'paused'), 'network pause');
    market.faults.offline = false;
    await post('upload-pause', { id: upload.id });
    const cancelled = (await post('upload-cancel', { id: upload.id })).uploads.find((entry: Upload) => entry.id === upload.id);
    assert.equal(cancelled.state, 'cancelled');
    assert.ok([...market.state.uploads.values()].some(entry => entry.state === 'aborted'));
    const outbox = join(web, 'share-platform', 'outbox');
    assert.equal(readdirSync(outbox).some(name => name.startsWith(upload.id)), false, 'The outbox copy is deleted');
  });
});
