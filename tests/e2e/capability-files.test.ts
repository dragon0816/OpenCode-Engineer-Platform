// 從檔案匯入 / 匯出成檔案 (owner request 2026-12-11): every capability kind exported on one OEP and imported on a second
// OEP with its own fresh data folder, through each kind's normal approval. Synthetic fixtures only.
import assert from 'node:assert/strict';
import { createHash, randomUUID } from 'node:crypto';
import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { request } from 'node:http';
import { join } from 'node:path';
import { test } from 'node:test';
import { strToU8, unzipSync, zipSync } from 'fflate';
import { startAdapter } from '../../apps/adapter/src/main.ts';
import { contentDigest, detectPackageKind } from '../../apps/adapter/src/share-platform/package-formats.ts';
import type { Runtime } from '../../apps/launcher/src/runtime.ts';
import { sampleID, samplePlugin } from '../fixtures/plugins/package.ts';
import { dataDirectory } from './test-data.ts';
import { webAPI } from './web-api.ts';

const files = '/api/capabilities/files';
const cap = '/api/capabilities/';
const sha256 = (bytes: Uint8Array) => createHash('sha256').update(bytes).digest('hex');
const encode = (text: string) => new TextEncoder().encode(text) as Uint8Array<ArrayBuffer>;
const bytesOf = (data: Uint8Array) => new Uint8Array(data) as Uint8Array<ArrayBuffer>;

type Api = Awaited<ReturnType<typeof webAPI>>;
type Instance = { api: Api; root: string; credentials: Map<string, string> };

async function instance(name: string, cleanup: (() => Promise<void> | void)[]): Promise<Instance> {
  const root = mkdtempSync(join(dataDirectory(), name + '-'));
  const web = join(root, 'web');
  mkdirSync(web);
  const credentials = new Map<string, string>();
  const credentialStore = {
    readCredentials: (names: string[]) => Object.fromEntries(names.map((key) => [key, credentials.get(key)])),
    writeCredential: (key: string, value: string | null) => { if (value === null) credentials.delete(key); else credentials.set(key, value); },
  };
  const runtime = { root, version: '2.3.2', alias: 'synthetic-files', aliases: ['synthetic-files'], builtInAliases: ['synthetic-files'],
    aliasHealth: () => [], redact: (value: string) => value,
    endpoint: { request: async () => new Response(null, { status: 503 }) } } as unknown as Runtime;
  const app = await startAdapter(web, runtime, () => {}, false, undefined, undefined, undefined, credentialStore, undefined,
    { dataRoot: root, version: '0.8.0' });
  cleanup.push(() => app.close());
  return { api: await webAPI(app.pairURL()), root, credentials };
}

async function json(response: Promise<Response> | Response, status = 200) {
  const result = await response;
  const text = await result.text();
  assert.equal(result.status, status, text);
  return JSON.parse(text);
}

async function download(response: Promise<Response>) {
  const result = await response;
  assert.equal(result.status, 200, result.status === 200 ? '' : await result.text());
  const name = decodeURIComponent(/filename\*=UTF-8''(.+)$/.exec(result.headers.get('content-disposition') ?? '')![1]);
  const data = new Uint8Array(await result.arrayBuffer());
  assert.equal(result.headers.get('x-oep-sha256'), sha256(data));
  assert.equal(result.headers.get('cache-control'), 'no-store');
  return { name, data };
}

/**
 * An upload that announces `length` bytes but sends none: the size check answers from Content-Length alone, so the test
 * need not push megabytes the adapter refuses before reading (which resets the connection on Windows).
 */
function announced(api: Api, path: string, length: number) {
  return new Promise<Response>((resolve, reject) => {
    const sent = request(api.origin + path, { method: 'POST', headers: { cookie: api.cookie, origin: api.origin,
      'x-oep-csrf': api.csrf, 'content-type': 'application/octet-stream', 'content-length': length, 'x-oep-filename': 'x' } },
    (response) => {
      const chunks: Buffer[] = [];
      response.on('data', (chunk: Buffer) => chunks.push(chunk));
      response.on('end', () => { resolve(new Response(Buffer.concat(chunks), { status: response.statusCode })); sent.destroy(); });
    });
    sent.on('error', reject);
    sent.flushHeaders();
  });
}

const refused = async (response: Promise<Response>, status: number, code: string) =>
  assert.equal((await json(response, status)).errorDetail.code, code);

const skillMarkdown = (name: string, description: string, body: string) => `---\nname: ${name}\ndescription: ${description}\n---\n${body}\n`;

test('exports every capability kind to a file and imports it on a fresh OEP through its normal approval', { timeout: 240_000 }, async (t) => {
  const cleanup: (() => Promise<void> | void)[] = [];
  t.after(async () => { for (const close of cleanup.reverse()) await close(); });
  const sender = await instance('files-sender', cleanup);
  const receiver = await instance('files-receiver', cleanup);
  const a = sender.api;
  const b = receiver.api;
  const exported: Record<string, { name: string; data: Uint8Array }> = {};

  await t.test('Skill: a reproducible Skill package ZIP (skill_package), with or without reference files', async () => {
    await json(a.bytes(cap + 'skills/zip', 'notes.zip', bytesOf(zipSync({
      'SKILL.md': strToU8(skillMarkdown('synthetic-notes', 'Synthetic note taking', 'Write synthetic notes in three lines.')) }))));
    await json(a.bytes(cap + 'skills/zip', 'guide.zip', bytesOf(zipSync({
      'guide/SKILL.md': strToU8(skillMarkdown('synthetic-guide', 'Synthetic guide', 'Follow the synthetic guide.')),
      'guide/references/steps.md': strToU8('Synthetic step one.') }))));
    const manifest = await download(a.post(files + '/skill/export', { name: 'synthetic-notes' }));
    assert.equal(manifest.name, 'synthetic-notes.zip');
    const notes = unzipSync(manifest.data);
    assert.deepEqual(Object.keys(notes), ['synthetic-notes/SKILL.md']);
    assert.match(new TextDecoder().decode(notes['synthetic-notes/SKILL.md']), /Write synthetic notes in three lines\./);
    assert.equal(detectPackageKind(manifest.data), 'skill_package');
    // Reproducible: the same Skill exports to the same bytes.
    assert.deepEqual((await download(a.post(files + '/skill/export', { name: 'synthetic-notes' }))).data, manifest.data);
    const folder = await download(a.post(files + '/skill/export', { name: 'synthetic-guide' }));
    assert.equal(folder.name, 'synthetic-guide.zip');
    const guide = unzipSync(folder.data);
    // Sorted entries under one <name>/ folder, no directory entries (contract §2.1).
    assert.deepEqual(Object.keys(guide), ['synthetic-guide/SKILL.md', 'synthetic-guide/references/steps.md']);
    // The files travel unchanged, so the content digest (contract §2.1) is that of the Skill as it was installed.
    assert.equal(contentDigest(new Map(Object.entries(guide).map(([path, data]) => [path.slice('synthetic-guide/'.length), data]))),
      contentDigest(new Map([['SKILL.md', strToU8(skillMarkdown('synthetic-guide', 'Synthetic guide', 'Follow the synthetic guide.'))],
        ['references/steps.md', strToU8('Synthetic step one.')]])));
    assert.deepEqual((await download(a.post(files + '/skill/export', { name: 'synthetic-guide' }))).data, folder.data);
    const bundled = (await json(a.get(cap + 'skills'))).skills.find(({ bundled: value }: { bundled: number }) => value);
    if (bundled) await refused(a.post(files + '/skill/export', { name: bundled.name }), 409, 'capability-file-bundled');
    await refused(a.post(files + '/skill/export', { name: 'synthetic-missing' }), 404, 'skill-or-assistant-missing');
    exported.skill = manifest;
    exported.skillFolder = folder;

    for (const file of [manifest, folder]) {
      const state = await json(b.bytes(cap + 'skills/file', file.name, bytesOf(file.data)));
      const name = file.name.replace(/\.zip$/, '');
      // The normal Skill import: installed, but on for no agent until the owner turns it on.
      assert.deepEqual(state.skills.find((skill: { name: string }) => skill.name === name).enabledFor, []);
      assert.deepEqual(await json(b.post(cap + 'skills/inspect', { name })), await json(a.post(cap + 'skills/inspect', { name })));
    }
    // Exporting the imported copy gives the same file: the round trip is lossless.
    assert.deepEqual((await download(b.post(files + '/skill/export', { name: 'synthetic-notes' }))).data, manifest.data);
    await refused(b.bytes(cap + 'skills/file', manifest.name, bytesOf(manifest.data)), 409, 'skill-already-installed');
  });

  await t.test('Workflow: the manifest as canonical .oepflow.json, imported as an unapproved draft', async () => {
    const workflow = { metadata: { identity: { namespace: 'synthetic', name: 'files-inventory', version: '1.2.0' }, title: 'Synthetic inventory' },
      description: 'Read the synthetic inventory.', parameters: [{ name: 'unit', type: 'text' }],
      steps: [{ capability: 'synthetic/inventory@1.0.0', inputs: { unit: { source: 'run', path: ['unit'] } } }] };
    await json(a.bytes(cap + 'workflows/import', 'inventory.json', encode(JSON.stringify(workflow))));
    const file = await download(a.post(files + '/workflow/export', { id: 'synthetic/files-inventory@1.2.0' }));
    assert.equal(file.name, 'files-inventory-1.2.0.oepflow.json');
    // Canonical JSON: the listed keys first, a private draft, two-space indentation and a final newline.
    const expected = { kind: 'workflow', description: workflow.description, steps: workflow.steps, parameters: workflow.parameters,
      metadata: { ...workflow.metadata, lifecycle: 'draft', visibility: 'private' } };
    assert.equal(new TextDecoder().decode(file.data), JSON.stringify(expected, null, 2) + '\n');
    assert.equal(detectPackageKind(file.data), 'workflow');
    exported.workflow = file;
    await refused(a.post(files + '/workflow/export', { id: 'synthetic/missing@1.0.0' }), 404, 'workflow-unavailable');

    const list = await json(b.bytes(cap + 'workflows/import', file.name, bytesOf(file.data)));
    const imported = list.find(({ id }: { id: string }) => id === 'synthetic/files-inventory@1.2.0');
    assert.equal(imported.state, 'draft', 'An imported Workflow waits for the owner\'s preview and approval');
    const original = (await json(a.get(cap + 'workflows'))).find(({ id }: { id: string }) => id === imported.id);
    assert.deepEqual(imported, original);
    assert.deepEqual((await download(b.post(files + '/workflow/export', { id: imported.id }))).data, file.data);
  });

  await t.test('MCP: an oep.mcp/v1 descriptor without secrets, imported disabled and untrusted', async () => {
    const secret = 'synthetic-secret-' + randomUUID();
    const descriptor = { format: 'oep.mcp/v1', name: 'Synthetic files search', description: 'Searches a synthetic index.',
      transport: 'stdio', command: { program: 'synthetic-files-mcp.exe', args: ['--stdio'] },
      env: [{ name: 'SYNTHETIC_FILES_KEY', description: 'Synthetic key' }],
      tools: [{ name: 'search', effect: 'read' }], side_effects: 'Reads the synthetic index.', data_scope: 'Search terms.',
      timeouts: { startup: 5000, catalog: 5000, execution: 30000 } };
    // The sender sets it up from a file too, then stores a secret the export must never contain.
    const senderFolder = join(sender.root, 'Synthetic Sender Tools');
    mkdirSync(senderFolder);
    const senderProgram = join(senderFolder, 'synthetic-files-mcp.exe');
    writeFileSync(senderProgram, 'synthetic program');
    const preview = await json(a.bytes(files + '/mcp/preview', 'search.oepmcp.json', encode(JSON.stringify(descriptor))));
    assert.equal(preview.consent.kind, 'mcp');
    assert.equal(preview.consent.file, true);
    const installed = await json(a.post(files + '/mcp/install', { token: preview.consent.token, executable: senderProgram, cwd: senderFolder }));
    await json(a.post('/api/settings/mcp/custom', { action: 'credential', id: installed.server.id, name: 'SYNTHETIC_FILES_KEY', value: secret }));
    assert.deepEqual([...sender.credentials.values()], [secret]);
    const input = { id: installed.server.id, tools: 'search\nlookup', effect: 'read', sideEffects: 'Reads the synthetic index only.' };
    await refused(a.post(files + '/mcp/export', { ...input, tools: 'not a tool' }), 400, 'share-mcp-tools');
    const file = await download(a.post(files + '/mcp/export', input));
    assert.equal(file.name, 'Synthetic-files-search.oepmcp.json');
    const text = new TextDecoder().decode(file.data);
    assert.equal(text.includes(secret), false, 'A secret value is never exported');
    assert.equal(text.includes(senderFolder), false, 'A folder of this computer is never exported');
    assert.equal(text.includes(sender.root.split(/[\\/]/).at(-1)!), false);
    const written = JSON.parse(text);
    // The v1 §3.4 field order, and no metadata: only the Marketplace sets it.
    assert.deepEqual(Object.keys(written), ['format', 'name', 'transport', 'command', 'env', 'tools', 'side_effects', 'data_scope',
      'timeouts']);
    assert.equal(text, JSON.stringify(written, null, 2) + '\n');
    assert.deepEqual(written.command, { program: 'synthetic-files-mcp.exe', args: ['--stdio'] });
    assert.deepEqual(written.env, [{ name: 'SYNTHETIC_FILES_KEY' }]);
    assert.deepEqual(written.tools, [{ name: 'search', effect: 'read' }, { name: 'lookup', effect: 'read' }]);
    assert.equal(detectPackageKind(file.data), 'mcp');
    assert.deepEqual((await download(a.post(files + '/mcp/export', input))).data, file.data);
    exported.mcp = file;

    // The receiver: the program is not on this computer yet, and the dialog says so before anything is created.
    const consent = (await json(b.bytes(files + '/mcp/preview', file.name, bytesOf(file.data)))).consent;
    assert.equal(consent.programPath, null);
    assert.deepEqual(consent.descriptor.env, [{ name: 'SYNTHETIC_FILES_KEY' }]);
    const folder = join(receiver.root, 'Synthetic Receiver Tools');
    mkdirSync(folder);
    const program = join(folder, 'synthetic-files-mcp.exe');
    await refused(b.post(files + '/mcp/install', { token: consent.token, executable: program, cwd: folder }), 400,
      'capability-file-mcp-program-missing');
    await refused(b.post(files + '/mcp/install', { token: consent.token, executable: join(folder, 'other.exe'), cwd: folder }), 400,
      'share-mcp-program');
    assert.deepEqual((await json(b.get('/api/settings/mcp/custom'))).servers, [], 'Nothing is created before the program exists');
    writeFileSync(program, 'synthetic program');
    const result = await json(b.post(files + '/mcp/install', { token: consent.token, executable: program, cwd: folder }));
    assert.deepEqual(result.server.environment, ['SYNTHETIC_FILES_KEY']);
    const server = (await json(b.get('/api/settings/mcp/custom'))).servers.find(({ id }: { id: string }) => id === result.server.id);
    assert.equal(server.enabled, false);
    assert.equal(server.trust, undefined, 'The program stays untrusted until the owner trusts it in Capabilities → MCP');
    assert.equal(server.status, 'paused');
    assert.deepEqual(server.command, [program, '--stdio']);
    assert.equal(receiver.credentials.size, 0, 'No secret travels with the file');
    await refused(b.post(files + '/mcp/install', { token: consent.token, executable: program, cwd: folder }), 409, 'share-consent-expired');
    assert.deepEqual((await download(b.post(files + '/mcp/export', { ...input, id: result.server.id }))).data, file.data);
  });

  await t.test('Application: the exact package it was installed from, through the local preview and install', async () => {
    const original = samplePlugin({ version: '1.2.0' });
    const preview = await json(a.bytes('/api/applications/preview', 'synthetic.oepplugin', bytesOf(original)));
    await json(a.post('/api/applications/install', { token: preview.token }));
    const file = await download(a.post(files + '/application/export', { id: sampleID }));
    assert.equal(file.name, sampleID + '-1.2.0.oepplugin');
    assert.equal(sha256(file.data), sha256(original), 'The export is the installed package, byte for byte');
    assert.equal(detectPackageKind(file.data), 'application');
    await refused(a.post(files + '/application/export', { id: 'oep.missing' }), 404, 'plugin-not-installed');
    exported.application = file;

    const consent = await json(b.bytes('/api/applications/preview', file.name, bytesOf(file.data)));
    assert.equal(consent.digest, preview.digest);
    assert.deepEqual(await json(b.get('/api/applications')), [], 'A preview alone installs nothing');
    await json(b.post('/api/applications/install', { token: consent.token }));
    const installed = (await json(b.get('/api/applications'))).find(({ id }: { id: string }) => id === sampleID);
    assert.equal(installed.digest, preview.digest);
  });

  await t.test('refuses tampered, oversized and wrong-kind files with a message that names the right page', async () => {
    // A damaged Skill package (cut short, as by a failed copy), one whose SKILL.md text changed, or one without frontmatter.
    await refused(b.bytes(cap + 'skills/file', 'x.zip', bytesOf(exported.skillFolder.data.subarray(0, exported.skillFolder.data.length - 30))),
      400, 'skill-package-invalid');
    const edited = bytesOf(exported.skillFolder.data);
    edited[60] ^= 0xff;
    assert.equal((await json(b.bytes(cap + 'skills/file', 'x.zip', edited), 400)).errorDetail.code.startsWith('skill-'), true);
    await refused(b.bytes(cap + 'skills/file', 'x.zip', bytesOf(zipSync({ 'x/SKILL.md': strToU8('No frontmatter.') }))), 400,
      'skill-frontmatter-invalid');
    await refused(b.bytes(cap + 'skills/file', 'x.zip', bytesOf(exported.workflow.data)), 422, 'capability-file-is-workflow');
    await refused(b.bytes(cap + 'skills/file', 'x.zip', bytesOf(exported.mcp.data)), 422, 'capability-file-is-mcp');
    await refused(b.bytes(cap + 'skills/file', 'x.zip', bytesOf(exported.application.data)), 422, 'capability-file-is-application');
    await refused(b.bytes(cap + 'workflows/import', 'x.oepflow.json', bytesOf(exported.mcp.data)), 422, 'capability-file-is-mcp');
    await refused(b.bytes(cap + 'workflows/import', 'x.oepflow.json', bytesOf(exported.skill.data)), 422, 'capability-file-is-skill');
    await refused(b.bytes(cap + 'workflows/import', 'x.oepflow.json', encode('{"kind":"workflow","kind":"workflow"}')), 400,
      'workflow-package-invalid');
    const agentPlugin = zipSync({ 'synthetic/.claude-plugin/plugin.json': strToU8('{"name":"synthetic"}') });
    await refused(b.bytes(cap + 'workflows/import', 'x.json', bytesOf(agentPlugin)), 422, 'capability-file-is-agent-plugin');
    await refused(b.bytes(files + '/mcp/preview', 'x.oepmcp.json', bytesOf(exported.skill.data)), 422, 'capability-file-is-skill');
    await refused(b.bytes(files + '/mcp/preview', 'x.oepmcp.json', bytesOf(exported.workflow.data)), 422, 'capability-file-is-workflow');
    // The Applications page's 從檔案匯入 (and drag and drop) names the right page too, even for a file under 22 bytes.
    const application = '/api/applications/preview';
    await refused(b.bytes(application, 'x.oepapp', bytesOf(exported.skill.data)), 422, 'capability-file-is-skill');
    await refused(b.bytes(application, 'x.oepapp', bytesOf(exported.workflow.data)), 422, 'capability-file-is-workflow');
    await refused(b.bytes(application, 'x.oepapp', bytesOf(exported.mcp.data)), 422, 'capability-file-is-mcp');
    await refused(b.bytes(application, 'x.oepapp', bytesOf(agentPlugin)), 422, 'capability-file-is-agent-plugin');
    await refused(b.bytes(application, 'x.oepapp', encode('OEPKB/1\nsynthetic')), 422, 'capability-file-is-knowledge');
    await refused(b.bytes(application, 'x.oepapp', encode('{"steps":[]}')), 422, 'capability-file-is-workflow');
    await refused(b.bytes(application, 'x.oepapp', encode('not a package')), 400, 'plugin-invalid-package');
    await refused(b.bytes(files + '/mcp/preview', 'x.oepmcp.json', encode('{"format":"oep.mcp/v1","format":"oep.mcp/v1"}')), 422,
      'capability-file-invalid');
    const workflow = JSON.parse(new TextDecoder().decode(exported.workflow.data));
    await refused(b.bytes(cap + 'workflows/import', 'x.oepflow.json', encode(JSON.stringify({ ...workflow, steps: [] }))), 400,
      'workflow-package-invalid');

    // An MCP descriptor that carries a secret value, or credential-looking text, is refused like a Marketplace one.
    const descriptor = JSON.parse(new TextDecoder().decode(exported.mcp.data));
    await refused(b.bytes(files + '/mcp/preview', 'x.oepmcp.json', encode(JSON.stringify({ ...descriptor,
      env: [{ name: 'SYNTHETIC_FILES_KEY', value: 'synthetic' }] }))), 422, 'capability-file-invalid');
    await refused(b.bytes(files + '/mcp/preview', 'x.oepmcp.json', encode(JSON.stringify({ ...descriptor,
      description: 'token ghp_' + 'A'.repeat(36) }))), 422, 'capability-file-invalid');

    // Bad digest: a package file changed after the manifest was signed off. Zip-slip: an entry outside the package.
    const entries = unzipSync(exported.application.data);
    const changed = Object.keys(entries).find((name) => name.startsWith('payload/'))!;
    const tampered = zipSync({ ...entries, [changed]: strToU8('synthetic tampering') });
    await refused(b.bytes('/api/applications/preview', 'x.oepplugin', bytesOf(tampered)), 400, 'plugin-digest-mismatch');
    const escaping = zipSync({ ...entries, '../escape.txt': strToU8('synthetic') });
    await refused(b.bytes('/api/applications/preview', 'x.oepplugin', bytesOf(escaping)), 400, 'plugin-invalid-package');
    const skillSlip = zipSync({ 'guide/SKILL.md': strToU8(skillMarkdown('synthetic-slip', 'Slip', 'Body.')), 'guide/../../escape.md': strToU8('x') });
    await refused(b.bytes(cap + 'skills/file', 'x.zip', bytesOf(skillSlip)), 400, 'skill-package-invalid');

    // Oversize: each kind keeps its Marketplace limit.
    await refused(announced(b, files + '/mcp/preview', 1024 * 1024 + 1), 413, 'capability-file-too-large');
    await refused(b.bytes(files + '/mcp/preview', 'x.oepmcp.json', encode(JSON.stringify({ ...descriptor, description: 'x'.repeat(70 * 1024) }))),
      413, 'capability-file-too-large');
    await refused(announced(b, cap + 'skills/file', 16 * 1024 * 1024 + 1), 413, 'skill-package-invalid');
    await refused(announced(b, cap + 'workflows/import', 1024 * 1024 + 1), 413, 'workflow-package-invalid');
    assert.equal(sha256(tampered) === sha256(exported.application.data), false);
  });
});
