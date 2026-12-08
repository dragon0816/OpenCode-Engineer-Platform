import assert from 'node:assert/strict';
import { createHash, randomUUID, X509Certificate } from 'node:crypto';
import { mkdirSync, readFileSync, readdirSync, statSync } from 'node:fs';
import { createServer } from 'node:https';
import type { RequestListener } from 'node:http';
import type { AddressInfo } from 'node:net';
import { join } from 'node:path';
import { test } from 'node:test';
import { unzipSync } from 'fflate';
import { startAdapter } from '../../apps/adapter/src/main.ts';
import { verifyPackage } from '../../apps/adapter/src/plugins/package.ts';
import { certificateFingerprint, portalRoutes, bridgeRoutes } from '../../apps/adapter/src/share-platform/transport.ts';
import type { Runtime } from '../../apps/launcher/src/runtime.ts';
import { sampleID, samplePlugin } from '../fixtures/plugins/package.ts';
import { syntheticMcpCertificate } from '../fixtures/mcp/tls.ts';
import { chromium } from './chromium.ts';
import { inLocales } from './gui-locales.ts';
import { dataDirectory } from './test-data.ts';
import { webAPI } from './web-api.ts';

const base = '/api/capabilities/share';
const actor = 'synthetic-member';
const future = () => new Date(Date.now() + 3_600_000).toISOString();
const sha256 = (bytes: Uint8Array | string) => createHash('sha256').update(bytes).digest('hex');
const privateValue = () => randomUUID();

async function listen(root: string, name: string, handle: RequestListener) {
  const directory = join(root, name);
  mkdirSync(directory);
  const tls = syntheticMcpCertificate(directory);
  const server = createServer(tls, handle);
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  return { origin: 'https://127.0.0.1:' + (server.address() as AddressInfo).port,
    pin: certificateFingerprint(new X509Certificate(tls.cert).fingerprint256),
    close: () => new Promise<void>((resolve, reject) => server.close((error) => error ? reject(error) : resolve())) };
}

function filesUnder(directory: string): string[] {
  return readdirSync(directory, { withFileTypes: true }).flatMap((entry) => {
    const path = join(entry.parentPath, entry.name);
    return entry.isDirectory() ? filesUnder(path) : entry.isFile() && statSync(path).size < 32 * 1024 * 1024 ? [path] : [];
  });
}

test('installs and publishes plugins and MCP servers only when the marketplace advertises them', { timeout: 240_000 }, async (t) => {
  const root = dataDirectory();
  const web = join(root, 'web');
  mkdirSync(web);
  const cleanup: (() => Promise<void> | void)[] = [];
  t.after(async () => { for (const close of cleanup.reverse()) await close(); });

  const password = privateValue();
  const browserLogin = 'login-browser:' + privateValue();
  const agentLogin = 'login-agent:' + privateValue();
  const session = 'session-items:' + privateValue();
  const bridgeToken = { token_id: 'bridge-token', secret: privateValue() };
  const mcpSecret = 'synthetic-key-' + privateValue();
  const secrets = [password, browserLogin, agentLogin, session, bridgeToken.secret, mcpSecret];
  let bridgeID: unknown;
  let features: object | undefined;
  let downloadFault: 'bytes' | undefined;
  let dropSubmission = false;
  let testFault: unknown;
  const downloads: string[] = [];
  const selections = new Map<string, { asset: { namespace: string; name: string; version: string }; kind: string }>();
  const reviews: { submission_id: string; status: string; [key: string]: unknown }[] = [];
  const packagePosts: Record<string, unknown>[] = [];
  const manifestPosts: Record<string, unknown>[] = [];
  const reviewedAt = '2026-11-20T08:00:00.000Z';

  // Synthetic catalog: a plugin package, an MCP descriptor and a passive Skill to show existing flows still work.
  const packages = new Map<string, { kind: string; bytes: Buffer; identity: { namespace: string; name: string; version: string } }>();
  const publish = (kind: string, identity: { namespace: string; name: string; version: string }, bytes: Buffer) => {
    packages.set(identity.name + '@' + identity.version, { kind, bytes, identity });
    return { identity, sha256: sha256(bytes), ref: 'package-' + identity.name + '-' + identity.version };
  };
  const pluginBytes = samplePlugin({ version: '1.2.0' });
  const plugin = publish('plugin', { namespace: 'synthetic', name: 'oep-synthetic', version: '1.2.0' }, pluginBytes);
  const descriptor = (identity: object) => ({
    format: 'oep.mcp/v1', name: 'Synthetic search', description: 'Searches a synthetic index.', transport: 'stdio',
    command: { program: 'synthetic-mcp.exe', args: ['--stdio'] },
    env: [{ name: 'SYNTHETIC_API_KEY', description: 'Synthetic key' }],
    tools: [{ name: 'search', description: 'Search the synthetic index', effect: 'read' }],
    side_effects: 'Reads the synthetic index. Does not change files.', data_scope: 'Search terms.',
    timeouts: { startup: 5000, catalog: 5000, execution: 30000 },
    metadata: { identity, owner: { type: 'team', id: 'synthetic-team' }, lifecycle: 'published', visibility: 'team' },
  });
  const mcpIdentity = { namespace: 'synthetic', name: 'synthetic-search', version: '1.0.0' };
  const mcp = publish('mcp', mcpIdentity, Buffer.from(JSON.stringify(descriptor(mcpIdentity))));
  const skillIdentity = { namespace: 'synthetic', name: 'plain-skill', version: '1.0.0' };
  const skillMetadata = { identity: skillIdentity, owner: { type: 'team', id: 'synthetic-team' }, visibility: 'team', lifecycle: 'published' };
  const skill = publish('skill', skillIdentity, Buffer.from(JSON.stringify({ alias: 'plain_skill',
    instructions: 'Use the synthetic example.', metadata: skillMetadata })));
  const wire = (entry: ReturnType<typeof publish>, kind: string) => ({ kind, description: 'Synthetic ' + kind,
    metadata: { identity: entry.identity, owner: { type: 'team', id: 'synthetic-team' }, visibility: 'team', lifecycle: 'published',
      categories: ['synthetic'], review: { status: 'approved', reviewed_at: reviewedAt },
      package: { artifact_ref: entry.ref, sha256: entry.sha256 } } });
  // A marketplace that supports the Applications rename lists the same package under kind `application`.
  let applicationKind = 'plugin';
  const catalog = () => [wire(plugin, applicationKind), wire(mcp, 'mcp'), wire(skill, 'skill')];
  const key = (asset: { name: string; version: string }) => asset.name + '@' + asset.version;
  const selection = (value: { asset: object; kind: string }, status = 'active') =>
    ({ bridge_id: bridgeID, actor, ...value, status, decided_at: future() });

  const handle = (listener: 'portal' | 'bridge'): RequestListener => async (req, res) => {
    try {
      const reply = (status: number, data: object) => res.writeHead(status, { 'Content-Type': 'application/json' }).end(JSON.stringify(data));
      const path = req.url;
      if (req.method === 'GET') return reply(path === (listener === 'portal' ? portalRoutes.health : bridgeRoutes.health) ? 200 : 404, { ok: true });
      const chunks: Buffer[] = [];
      for await (const chunk of req as AsyncIterable<Buffer>) chunks.push(chunk);
      const body = JSON.parse(Buffer.concat(chunks).toString('utf8'));
      if (listener === 'bridge') {
        assert.equal(req.headers.authorization, 'Bearer ' + bridgeToken.token_id + ':' + bridgeToken.secret);
        if (path === bridgeRoutes.probe) return reply(200, { identity: { actor, bridge_id: bridgeID, expires_at: future() }, platform_time: future() });
        assert.equal(path, bridgeRoutes.sync);
        // Sync keeps excluding plugin and MCP items, as the contract requires.
        const installed = new Set(body.installed.map(key));
        const pending = [...selections.values()].filter(({ asset, kind }) => kind === 'skill' && !installed.has(key(asset)));
        return reply(200, { authorization: { bridge_id: bridgeID, issued_at: future(),
          selections: [...selections.values()].filter(({ kind }) => kind === 'skill').map((value) => selection(value)) },
        plan: { bridge_id: bridgeID, actor, packages: pending.map(() => wire(skill, 'skill')) },
        artifacts: pending.map(() => ({ artifact_ref: skill.ref, content: packages.get(key(skillIdentity))!.bytes.toString('base64') })) });
      }
      if (path === portalRoutes.password) {
        if (body.account !== actor || body.password !== password) return reply(401, {});
        return reply(200, { session, login: browserLogin, expires_at: future() });
      }
      if (req.headers.authorization !== 'Bearer ' + session) {
        if (path === portalRoutes.session && req.headers.authorization === 'Login ' + agentLogin) return reply(200, { session, expires_at: future() });
        return reply(401, {});
      }
      if (path === portalRoutes.me) return reply(200, { actor, role: 'member', groups: ['synthetic-team'], session_expires_at: future() });
      if (path === portalRoutes.issue) return reply(200, { login: agentLogin, login_id: 'login-agent', expires_at: future() });
      if (path === portalRoutes.revokeLogin) return reply(200, { login_id: body.login_id, status: 'revoked' });
      if (path === portalRoutes.enroll) {
        bridgeID = body.device.bridge_id;
        return reply(200, { bridge_id: bridgeID, ...bridgeToken, expires_at: future() });
      }
      if (path === portalRoutes.features) return features ? reply(200, features) : reply(404, { code: 'not_found' });
      if (path === portalRoutes.catalog) {
        return reply(200, { bridge_id: bridgeID, entries: catalog().map((entry) => ({ package: entry,
          selected: selections.has(entry.metadata.identity.name) })) });
      }
      if (path === portalRoutes.select || path === portalRoutes.replace) {
        assert.equal(body.bridge_id, bridgeID);
        const target = body.replacement ?? body.asset;
        const found = packages.get(key(target));
        assert.ok(found);
        // The current server only accepts plugin and MCP selections once it implements the contract.
        if (found.kind !== 'skill' && !features) return reply(409, { code: 'kind_not_installable' });
        const prior = selections.get(target.name);
        const chosen = { asset: target, kind: found.kind };
        selections.set(target.name, chosen);
        return reply(200, { previous: prior && selection(prior, 'revoked'), selection: selection(chosen) });
      }
      if (path === portalRoutes.download) {
        const found = packages.get(key(body.asset));
        if (!found || !selections.has(body.asset.name)) return reply(409, { code: 'selection_missing' });
        downloads.push(key(body.asset));
        const bytes = downloadFault === 'bytes' ? Buffer.concat([found.bytes, Buffer.from(' ')]) : found.bytes;
        return reply(200, { asset: body.asset, kind: found.kind, sha256: sha256(found.bytes), size: bytes.length,
          content: bytes.toString('base64') });
      }
      if (path === portalRoutes.nextVersion) return reply(200, { namespace: body.namespace, name: body.name, version: '1.0.0' });
      if (path === portalRoutes.submit || path === portalRoutes.submitPackage) {
        let identity: object;
        let hash: string;
        if (path === portalRoutes.submitPackage) {
          packagePosts.push(body);
          const bytes = Buffer.from(body.package.content, 'base64');
          assert.equal(bytes.toString('base64'), body.package.content);
          assert.equal(sha256(bytes), body.package.sha256);
          assert.equal(bytes.length, body.package.size);
          const manifest = JSON.parse(Buffer.from(unzipSync(bytes)['manifest.json']).toString());
          // Until it advertises `application`, the marketplace validates only the older manifest family.
          if (body.kind === 'plugin') {
            assert.equal(manifest.format, 'oep.plugin/v1');
            assert.equal(body.package.media_type, 'application/vnd.oep.plugin+zip');
          } else {
            assert.equal(body.kind, 'application');
            assert.ok(['oep.app/v1', 'oep.plugin/v1'].includes(manifest.format));
            assert.equal(body.package.media_type, 'application/vnd.oep.app+zip');
          }
          assert.equal(manifest.id.replaceAll('.', '-'), body.name);
          assert.equal(manifest.version, body.version);
          identity = { namespace: body.namespace, name: body.name, version: body.version };
          hash = body.package.sha256;
        } else {
          manifestPosts.push(body);
          assert.equal(body.kind, 'mcp');
          assert.equal(body.manifest.format, 'oep.mcp/v1');
          assert.equal(body.manifest.metadata.lifecycle, 'draft');
          identity = { ...body.manifest.metadata.identity, version: '1.0.0' };
          hash = sha256(JSON.stringify(body.manifest));
        }
        const submission = { submission_id: 'submission-' + (reviews.length + 1), submitter: actor, submitted_at: future(),
          status: 'pending', identity, kind: body.kind, sha256: hash };
        reviews.push(submission);
        if (dropSubmission) { res.destroy(); return; }
        return reply(200, { submission });
      }
      if (path === portalRoutes.submissions) return reply(200, { submissions: reviews });
      if (path === portalRoutes.withdraw) {
        const entry = reviews.find(({ submission_id: id }) => id === body.submission_id);
        if (!entry || entry.status !== 'pending') return reply(409, {});
        entry.status = 'withdrawn';
        return reply(200, { submission: entry });
      }
      return reply(404, {});
    } catch (error) {
      testFault = error;
      res.destroy();
    }
  };
  const portal = await listen(root, 'portal-tls', handle('portal'));
  cleanup.push(portal.close);
  const bridge = await listen(root, 'bridge-tls', handle('bridge'));
  cleanup.push(bridge.close);

  const credentials = new Map<string, string>();
  const credentialStore = {
    readCredentials: (names: string[]) => Object.fromEntries(names.map((name) => [name, credentials.get(name)])),
    writeCredential: (name: string, value: string | null) => { if (value === null) credentials.delete(name); else credentials.set(name, value); },
  };
  const runtime = { root, version: '2.3.2', alias: 'synthetic-share', aliases: ['synthetic-share'], builtInAliases: ['synthetic-share'],
    aliasHealth: () => [], redact: (value: string) => value,
    endpoint: { request: async () => new Response(null, { status: 503 }) } } as unknown as Runtime;
  const app = await startAdapter(web, runtime, () => {}, false, undefined, undefined, undefined, credentialStore, undefined,
    { dataRoot: root, version: '0.8.0' });
  cleanup.push(() => app.close());
  const api = await webAPI(app.pairURL());
  const clean = async (response: Promise<Response>, status = 200) => {
    const result = await response;
    const text = await result.text();
    assert.equal(secrets.some((value) => text.includes(value)), false, 'OEP responses must omit marketplace and MCP secrets');
    assert.equal(result.status, status, text);
    return JSON.parse(text);
  };
  const post = (action: string, data: object = {}, status = 200) => clean(api.post(base + '/' + action, data), status);
  type Listed = Record<string, unknown> & { asset: { name: string }; sha256: string };
  const item = (view: { items: Listed[] }, name: string) => view.items.find(({ asset }) => asset.name === name)!;

  await post('configure', { portal: portal.origin, bridge: bridge.origin });
  for (const [name, endpoint] of [['portal', portal], ['bridge', bridge]] as const) {
    await post('trust', { endpoint: name, origin: endpoint.origin, fingerprint: endpoint.pin });
  }
  const signedIn = await post('sign-in', { mode: 'password', account: actor, password });
  assert.equal(signedIn.device.id, bridgeID);

  await t.test('keeps plugin and MCP options off while the marketplace does not advertise them', async () => {
    const view = signedIn.catalog;
    assert.deepEqual(view.features, { plugin: { install: false, submit: false }, mcp: { install: false, submit: false } });
    assert.equal(item(view, 'oep-synthetic').installable, false);
    assert.equal(item(view, 'synthetic-search').installable, false);
    assert.equal(item(view, 'plain-skill').installable, true);
    const target = item(view, 'oep-synthetic');
    assert.equal((await post('install', { asset: target.asset, sha256: target.sha256, confirmed: true }, 422)).errorDetail.code,
      'share-format-unsupported');
    assert.equal(selections.size, 0);
    const publishing = await post('submissions');
    assert.equal(publishing.features.plugin.submit, false);
    assert.equal(publishing.sources.some(({ kind }: { kind: string }) => kind === 'plugin' || kind === 'mcp'), false);
    assert.equal((await clean(api.bytes(base + '/plugin-package', 'synthetic.oepplugin', new Uint8Array(pluginBytes)), 422))
      .errorDetail.code, 'share-item-unsupported');
    assert.equal((await post('publish-preview', { kind: 'plugin', id: 'installed:' + sampleID, namespace: 'synthetic',
      visibility: 'private' }, 422)).errorDetail.code, 'share-item-unsupported');
    // Existing Skill installation is unaffected by the missing contract.
    const skillItem = item(view, 'plain-skill');
    const installed = await post('install', { asset: skillItem.asset, sha256: skillItem.sha256, confirmed: true });
    assert.equal(item(installed, 'plain-skill').installed, true);
  });

  features = { schema_version: '1', item_types: [
    { kind: 'plugin', install: true, submit: true, max_artifact_bytes: 16 * 1024 * 1024 },
    { kind: 'mcp', install: true, submit: true },
    { kind: 'future-kind', install: true, submit: true },
  ] };

  await t.test('installs a plugin only through the local consent, bound to the catalog digest', async () => {
    const view = await post('catalog');
    assert.deepEqual(view.features, { plugin: { install: true, submit: true }, mcp: { install: true, submit: true } });
    const target = item(view, 'oep-synthetic');
    assert.equal(target.installable, true);
    assert.equal(target.reviewedAt, reviewedAt);
    const request = { asset: target.asset, sha256: target.sha256, confirmed: true };
    downloadFault = 'bytes';
    assert.equal((await post('install', request, 409)).errorDetail.code, 'share-hash-mismatch');
    downloadFault = undefined;
    assert.deepEqual(await clean(api.get('/api/plugins')), []);

    const { consent } = await post('install', request);
    assert.equal(consent.kind, 'plugin');
    assert.equal(Object.hasOwn(consent.preview, 'token'), false, 'The registry consent token stays inside the adapter');
    assert.equal(consent.preview.id, sampleID);
    assert.equal(consent.preview.version, '1.2.0');
    assert.equal(consent.preview.digest, plugin.sha256);
    assert.equal(consent.preview.digest, verifyPackage(pluginBytes).digest);
    assert.deepEqual(consent.preview.permissions.operations, ['worker.run']);
    assert.equal(consent.marketplace.publisher, 'synthetic-team');
    assert.equal(consent.marketplace.review, 'approved');
    assert.equal(consent.marketplace.reviewedAt, reviewedAt);
    assert.deepEqual(downloads, ['oep-synthetic@1.2.0', 'oep-synthetic@1.2.0']);
    assert.deepEqual(await clean(api.get('/api/plugins')), [], 'Marketplace approval alone installs nothing');

    assert.equal((await post('install-plugin', { token: consent.token, allowIncompatible: 'yes' }, 400)).errorDetail.code, 'share-invalid-input');
    assert.equal((await post('install-plugin', { token: randomUUID(), consent: true }, 409)).errorDetail.code, 'share-consent-expired');
    assert.deepEqual(await clean(api.get('/api/plugins')), []);
    const installed = await post('install-plugin', { token: consent.token, consent: true });
    assert.equal(installed.pluginId, sampleID);
    assert.equal(item(installed, 'oep-synthetic').installed, true);
    const local = (await clean(api.get('/api/plugins'))).find(({ id }: { id: string }) => id === sampleID);
    assert.equal(local.digest, plugin.sha256);
    assert.equal(local.status, 'enabled');
    assert.equal((await post('install-plugin', { token: consent.token, consent: true }, 409)).errorDetail.code, 'share-consent-expired');

    // Removing it in the Plugins tab clears the Marketplace installed state.
    await clean(api.post(`/api/plugins/${sampleID}/uninstall`, {}));
    assert.equal(item(await clean(api.get(base + '/catalog')), 'oep-synthetic').installed, false);
  });

  let serverID = '';
  await t.test('installs an MCP descriptor disabled and stores secrets only through MCP credentials', async () => {
    const target = item(await clean(api.get(base + '/catalog')), 'synthetic-search');
    assert.equal(target.installable, true);
    const { consent } = await post('install', { asset: target.asset, sha256: target.sha256, confirmed: true });
    assert.equal(consent.kind, 'mcp');
    assert.equal(consent.descriptor.transport, 'stdio');
    assert.deepEqual(consent.descriptor.command, { program: 'synthetic-mcp.exe', args: ['--stdio'] });
    assert.deepEqual(consent.descriptor.env, [{ name: 'SYNTHETIC_API_KEY', description: 'Synthetic key' }]);
    assert.deepEqual(consent.descriptor.tools, [{ name: 'search', description: 'Search the synthetic index', effect: 'read' }]);
    assert.equal(Object.hasOwn(consent.descriptor, 'metadata'), false);
    assert.equal(consent.marketplace.publisher, 'synthetic-team');
    const folder = join(root, 'Synthetic Tools');
    mkdirSync(folder);
    const executable = join(folder, 'synthetic-mcp.exe');
    assert.equal((await post('install-mcp', { token: consent.token, consent: true, executable: join(folder, 'other.exe'), cwd: folder }, 400))
      .errorDetail.code, 'share-mcp-program');
    // A legacy consent field is ignored. The Install request grants the descriptor as of 1.0.23.
    const installed = await post('install-mcp', { token: consent.token, consent: false, executable, cwd: folder });
    assert.deepEqual(installed.server.environment, ['SYNTHETIC_API_KEY']);
    serverID = installed.server.id;
    assert.equal(item(installed, 'synthetic-search').installed, true);
    const settings = await clean(api.get('/api/settings/mcp/custom'));
    const server = settings.servers.find(({ id }: { id: string }) => id === serverID);
    assert.equal(server.enabled, false);
    assert.equal(server.trust, undefined, 'The program stays untrusted until the person trusts it in MCP settings');
    assert.deepEqual(server.command, [executable, '--stdio']);
    assert.equal(server.status, 'paused');
    await clean(api.post('/api/settings/mcp/custom', { action: 'credential', id: serverID, name: 'SYNTHETIC_API_KEY', value: mcpSecret }));
    assert.deepEqual([...credentials.values()], [mcpSecret]);
    assert.equal((await post('install-mcp', { token: consent.token, consent: true, executable, cwd: folder }, 409)).errorDetail.code,
      'share-consent-expired');
  });

  await t.test('publishes plugin packages and MCP descriptors for review without secrets', async () => {
    const state = await post('submissions');
    assert.deepEqual(state.sources.filter(({ kind }: { kind: string }) => kind === 'mcp'),
      [{ kind: 'mcp', id: serverID, title: 'Synthetic search' }]);
    const packed = samplePlugin({ version: '1.3.0' });
    const staged = await clean(api.bytes(base + '/plugin-package', 'synthetic.oepplugin', new Uint8Array(packed)));
    assert.match(staged.staged.id, /^file:/);
    assert.ok(staged.sources.some(({ id }: { id: string }) => id === staged.staged.id));
    const draft = { kind: 'plugin', id: staged.staged.id, namespace: 'synthetic', visibility: 'team', team: 'synthetic-team',
      note: 'Synthetic Application release' };
    const preview = await post('publish-preview', draft);
    assert.equal(preview.nextVersion, '1.3.0');
    assert.equal(preview.visibility, 'team');
    assert.equal(preview.payload.pluginId, sampleID);
    assert.equal(preview.payload.sha256, verifyPackage(packed).digest);
    assert.equal(Object.hasOwn(preview.payload, 'content'), false);
    const submit = (input: object, digest: string, status = 200) => post('submit', { ...input, digest, confirmed: true, authorized: true }, status);
    assert.equal((await post('submit', { ...draft, digest: preview.digest, confirmed: true }, 400)).errorDetail.code, 'share-invalid-input');
    const receipt = await submit(draft, preview.digest);
    assert.equal(receipt.kind, 'plugin');
    assert.equal(receipt.status, 'pending');
    assert.deepEqual(receipt.asset, { namespace: 'synthetic', name: 'oep-synthetic', version: '1.3.0' });
    assert.equal((await submit(draft, preview.digest)).id, receipt.id);
    assert.equal(packagePosts.length, 1);
    assert.equal(packagePosts[0].visibility, 'team');
    assert.equal(packagePosts[0].team, 'synthetic-team');
    reviews[0].status = 'approved';
    assert.equal((await post('submissions')).submissions.find(({ id }: { id: string }) => id === receipt.id).status, 'approved');

    // A package that contains a marketplace credential never leaves OEP.
    const leaking = samplePlugin({ version: '1.4.0', body: 'Synthetic ' + session.split(':')[1] });
    const leakingSource = (await clean(api.bytes(base + '/plugin-package', 'leaking.oepplugin', new Uint8Array(leaking)))).staged.id;
    assert.equal((await post('publish-preview', { ...draft, id: leakingSource }, 422)).errorDetail.code, 'share-publication-sensitive');

    // A marketplace that still validates oep.plugin/v1 cannot take an oep.app/v1 package; the publish form says so.
    const current = samplePlugin({ version: '1.4.0', format: 'oep.app/v1' });
    assert.equal((await clean(api.bytes(base + '/plugin-package', 'synthetic.oepapp', new Uint8Array(current)), 422)).errorDetail.code,
      'share-application-format');
    assert.equal(packagePosts.length, 1);

    const mcpDraft = { kind: 'mcp', id: serverID, namespace: 'synthetic', change: 'minor', visibility: 'private',
      tools: 'search\nlookup', effect: 'read', sideEffects: 'Reads the synthetic index only.' };
    assert.equal((await post('publish-preview', { ...mcpDraft, tools: 'not a tool name' }, 400)).errorDetail.code, 'share-mcp-tools');
    const mcpPreview = await post('publish-preview', mcpDraft);
    const manifest = mcpPreview.payload.manifest;
    assert.deepEqual(manifest.command, { program: 'synthetic-mcp.exe', args: ['--stdio'] });
    assert.deepEqual(manifest.env, [{ name: 'SYNTHETIC_API_KEY' }]);
    assert.deepEqual(manifest.tools, [{ name: 'search', effect: 'read' }, { name: 'lookup', effect: 'read' }]);
    assert.equal(JSON.stringify(mcpPreview).includes('Synthetic Tools'), false, 'Local folders are never published');
    const mcpReceipt = await submit(mcpDraft, mcpPreview.digest);
    assert.equal(mcpReceipt.kind, 'mcp');
    assert.equal(manifestPosts.length, 1);
    assert.equal(JSON.stringify(manifestPosts[0]).includes(mcpSecret), false);
    assert.equal((await post('withdraw', { id: mcpReceipt.id })).status, 'withdrawn');

    // Arguments that point into this computer cannot be published.
    const local = await clean(api.post('/api/settings/mcp/custom', { action: 'create', name: 'Synthetic local', transport: 'stdio',
      enabled: false, command: [join(root, 'Synthetic Tools', 'synthetic-mcp.exe'), '--root', join(root, 'Synthetic Tools')],
      cwd: root, environment: [], timeouts: { startup: 5000, catalog: 5000, execution: 30000 }, dataScope: '',
      appliesToProjects: ['default'] }));
    assert.equal((await post('publish-preview', { ...mcpDraft, id: local.changedId }, 422)).errorDetail.code, 'share-mcp-not-publishable');

    dropSubmission = true;
    const interrupted = { ...mcpDraft, change: 'patch' };
    const interruptedPreview = await post('publish-preview', interrupted);
    assert.equal((await submit(interrupted, interruptedPreview.digest, 409)).errorDetail.code, 'share-submission-unknown');
    dropSubmission = false;
    assert.ok((await clean(api.get(base + '/submissions'))).unresolved.includes('synthetic/synthetic-search'));
  });

  await t.test('walks through the plugin and MCP consent dialogs in Chromium', { timeout: 150_000 }, async () => {
    await clean(api.post('/api/settings/mcp/custom', { action: 'remove', id: serverID }));
    const page = await chromium(join(root, 'items-browser'));
    try {
      await page.command('Page.navigate', { url: app.pairURL() });
      await page.ready('document.querySelector("#connection")?.textContent === "已連線"');
      await page.evaluate('document.querySelector("#open-capabilities").click(); document.querySelector("#capability-share").click()');
      await page.ready('document.querySelector("#share-settings [name=portal]").value.startsWith("https:")');
      await page.evaluate('document.querySelector("#share-open-catalog").click()');
      const cards = "[...document.querySelectorAll('.share-catalog-card')]";
      const card = (name: string) => `${cards}.find(node => node.querySelector('h3').textContent === ${JSON.stringify(name)})`;
      const action = (name: string) => `${card(name)}.querySelector('.share-card-action')`;
      await page.ready(`${action('Oep Synthetic')}?.textContent === '安裝' && !document.querySelector('#share-workspace').hasAttribute('aria-busy')`);
      assert.equal(await page.evaluate('[...document.querySelectorAll(".share-availability")].every(node => node.hidden)'), true);
      assert.equal(await page.evaluate('document.querySelector("#share-kind option[value=plugin]").disabled'), false);

      const dialog = 'document.querySelector("#plugin-dialog")';
      const openPluginConsent = async () => {
        await page.evaluate(`${action('Oep Synthetic')}.click()`);
        await page.ready(`${dialog}.open`);
      };
      await openPluginConsent();
      const consentText = await page.evaluate<string>(`${dialog}.innerText`);
      assert.match(consentText, /合成應用程式[\s\S]*Synthetic OEP fixture[\s\S]*市集發布者：synthetic-team[\s\S]*市集審核：已核准[\s\S]*申請權限/);
      assert.ok(consentText.includes(plugin.sha256));
      // Install is enabled at once: no consent checkbox (DECISIONS 2026-11-30, 1.0.23 gates).
      assert.equal(await page.evaluate(`${dialog}.querySelector('.settings-actions button:last-child').disabled`), false);
      assert.equal(await page.evaluate(`${dialog}.querySelectorAll('input[type=checkbox]').length`), 0);
      await page.evaluate(`${dialog}.querySelector('.settings-actions button').click()`);
      await page.ready(`!${dialog}.open`);
      assert.deepEqual(await clean(api.get('/api/plugins')), [], 'Cancelling the local consent installs nothing');
      await openPluginConsent();
      await page.evaluate(`${dialog}.querySelector('.settings-actions button:last-child').click()`);
      await page.ready(`!${dialog}.open && ${action('Oep Synthetic')}.textContent === '已安裝 ✓'`);
      assert.equal(await page.evaluate('document.querySelector("#share-feedback").textContent'), '應用程式已安裝。可在「能力 → 應用程式」管理。');
      assert.equal((await clean(api.get('/api/plugins')))[0].digest, plugin.sha256);

      await inLocales(page, async (locale) => {
        await page.evaluate(`${action('Synthetic Search')}.click()`);
        await page.ready('document.querySelector("#share-mcp-dialog").open');
        const text = await page.evaluate<string>('document.querySelector("#share-mcp-dialog").innerText');
        assert.match(text, locale === 'zh-TW'
          ? /在這台電腦上執行程式[\s\S]*synthetic-mcp\.exe[\s\S]*search · 只讀取[\s\S]*SYNTHETIC_API_KEY[\s\S]*密鑰只存在 Windows 認證管理員/
          : /Runs a program on this computer[\s\S]*synthetic-mcp\.exe[\s\S]*search · Only reads[\s\S]*SYNTHETIC_API_KEY[\s\S]*Windows Credential Manager/);
        assert.equal(await page.evaluate('document.querySelector("#share-mcp-install").disabled'), true);
        if (locale === 'zh-TW') {
          await page.evaluate('document.querySelector("#share-mcp-dialog .settings-actions button").click()');
          await page.ready('!document.querySelector("#share-mcp-dialog").open');
          return;
        }
        const folder = join(root, 'Synthetic Tools');
        await page.evaluate(`(() => {
          const set = (id, value) => {
            const control = document.getElementById(id);
            control.value = value;
            control.dispatchEvent(new Event('input', { bubbles: true }));
          };
          set('share-mcp-program', ${JSON.stringify('"' + join(folder, 'synthetic-mcp.exe') + '"')});
          set('share-mcp-cwd', ${JSON.stringify(folder)});
          set('share-mcp-secret-0', ${JSON.stringify(mcpSecret)});
        })()`);
        assert.equal(await page.evaluate('document.querySelector("#share-mcp-install").disabled'), false);
        await page.evaluate('document.querySelector("#share-mcp-install").click()');
        await page.ready(`!document.querySelector("#share-mcp-dialog").open && ${action('Synthetic Search')}.textContent === 'Installed ✓'`);
        assert.equal(await page.evaluate('document.querySelector("#share-feedback").textContent'),
          'Added to MCP settings (turned off). Go to Capabilities → MCP to trust the program and turn it on.');
      });
      const servers = (await clean(api.get('/api/settings/mcp/custom'))).servers;
      const added = servers.find(({ name, enabled }: { name: string; enabled: boolean }) => name === 'Synthetic search' && !enabled);
      assert.ok(added);
      assert.deepEqual(added.environment, [{ name: 'SYNTHETIC_API_KEY', configured: true }]);
      assert.equal(credentials.get('OEP_MCP_' + added.id.toUpperCase() + '_SYNTHETIC_API_KEY'), mcpSecret);
      assert.equal(await page.evaluate('[...document.querySelectorAll("#share-mcp-dialog input[type=password]")].every(node => node.value === "")'), true);

      await page.evaluate('document.querySelector("#share-open-publish").click()');
      await page.ready('!document.querySelector("#share-choose-plugin").hidden && document.querySelector("#share-publish-availability").hidden');
      await page.evaluate(`(() => {
        const source = document.querySelector('#share-publish-source');
        source.value = [...source.options].find(option => option.value && JSON.parse(option.value).kind === 'mcp').value;
        source.dispatchEvent(new Event('change', { bubbles: true }));
      })()`);
      assert.equal(await page.evaluate('document.querySelector("#share-mcp-submission").hidden'), false);
      assert.equal(await page.evaluate('document.querySelector("#share-knowledge-submission").hidden'), false);
      assert.equal(await page.evaluate('document.querySelector("#share-item-visibility-help").hidden'), false);
    } finally { await page.close(); }
  });

  await t.test('reads kind application as an Application and submits under it once the marketplace advertises it', async () => {
    features = { schema_version: '1', item_types: [
      { kind: 'plugin', install: true, submit: true }, { kind: 'application', install: true, submit: true },
      { kind: 'mcp', install: true, submit: true },
    ] };
    applicationKind = 'application';
    const view = await post('catalog');
    assert.deepEqual(view.features.plugin, { install: true, submit: true, kind: 'application' });
    const listed = item(view, 'oep-synthetic');
    assert.equal(listed.kind, 'application');
    assert.equal(listed.installed, true, 'The receipt matches the same asset under the newer kind');
    const packed = samplePlugin({ version: '1.5.0', format: 'oep.app/v1' });
    const staged = await clean(api.bytes(base + '/plugin-package', 'synthetic.oepapp', new Uint8Array(packed)));
    const draft = { kind: 'plugin', id: staged.staged.id, namespace: 'synthetic', visibility: 'private' };
    const preview = await post('publish-preview', draft);
    const receipt = await post('submit', { ...draft, digest: preview.digest, confirmed: true, authorized: true });
    assert.equal(receipt.kind, 'application');
    assert.equal(packagePosts.at(-1)?.kind, 'application');
    assert.ok((await post('submissions')).submissions.some(({ id }: { id: string }) => id === receipt.id));
    applicationKind = 'plugin';
  });

  await t.test('hides plugin and MCP options again when the marketplace stops advertising them', async () => {
    features = undefined;
    const view = await post('catalog');
    assert.equal(view.features.plugin.install, false);
    assert.equal(item(view, 'synthetic-search').installed, true, 'Installed items stay installed locally');
    assert.equal(item(view, 'oep-synthetic').installable, false);
    const publishing = await post('submissions');
    assert.equal(publishing.sources.some(({ kind }: { kind: string }) => kind === 'plugin' || kind === 'mcp'), false);
    assert.equal(item(view, 'plain-skill').installed, true);
  });

  for (const file of filesUnder(web)) {
    const bytes = readFileSync(file);
    assert.equal(secrets.some((value) => bytes.includes(value)), false, 'OEP files must omit marketplace and MCP secrets: ' + file);
  }
  assert.equal(testFault, undefined, String(testFault));
});
