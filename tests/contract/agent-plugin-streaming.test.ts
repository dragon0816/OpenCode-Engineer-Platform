// Contract tests for large plugins (外掛) and 匯出 (DECISIONS 2026-12-10): the 512 MiB limits and their messages, streamed
// installs through a staging folder, the ZIP bomb stop, start-up integrity checks (small files and programs at once, large
// files in the background), and the exported ZIP (only the plugin's own files, reproducible, same digest when installed
// again). Small synthetic plugins built at run time; tests/e2e/agent-plugin-large.test.ts covers 130 MB.
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { request as httpRequest } from 'node:http';
import { connect, type AddressInfo } from 'node:net';
import { join } from 'node:path';
import { Writable } from 'node:stream';
import { test } from 'node:test';
import { setTimeout as delay } from 'node:timers/promises';
import { deflateRawSync } from 'node:zlib';
import { unzipSync, zipSync } from 'fflate';
import { AgentPluginError, pluginLimits, readPluginZip } from '../../apps/adapter/src/agent-plugins/files.ts';
import { serveAgentPlugins } from '../../apps/adapter/src/agent-plugins/http.ts';
import { HttpError } from '../../apps/adapter/src/http/errors.ts';
import { workbenchListener, workbenchRequestCeilingMs } from '../../apps/adapter/src/main.ts';
import { reservedSkillNames } from '../../apps/adapter/src/runs/capability-library.ts';
import { projects, WebStore } from '../../apps/adapter/src/runs/web-store.ts';

const mebibyte = 1024 * 1024;
const scratch = (t: { after: (run: () => void) => void }) => {
  const root = mkdtempSync(join(process.env.OEP_DATA_DIR ?? tmpdir(), 'agent-plugin-streaming-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  return root;
};
const reason = async (run: () => unknown) => {
  try { await run(); }
  catch (error) {
    assert.ok(error instanceof AgentPluginError, String(error));
    return error.reason ?? error.code;
  }
  assert.fail('Expected an install error');
};
const fingerprint = (path: string) => ({ sha256: createHash('sha256').update(readFileSync(path)).digest('hex'), signer: null, thumbprint: null,
  signatureStatus: 'NotSigned' });
/** Pseudo-random bytes from a seed: incompressible data like the field request's data files. */
function noise(bytes: number, seed: number) {
  const data = Buffer.alloc(bytes);
  let state = seed >>> 0 || 1;
  for (let at = 0; at < bytes; at += 4) {
    state ^= state << 13; state >>>= 0;
    state ^= state >>> 17;
    state ^= state << 5; state >>>= 0;
    data.writeUInt32LE(state, at);
  }
  return data;
}

/** A synthetic MCP plugin with settings, a small server script and a data file. */
function writePlugin(folder: string, options: { dataBytes?: number; serverBytes?: number } = {}) {
  mkdirSync(join(folder, '.claude-plugin'), { recursive: true });
  mkdirSync(join(folder, 'bin'), { recursive: true });
  mkdirSync(join(folder, 'data'), { recursive: true });
  writeFileSync(join(folder, '.claude-plugin', 'plugin.json'), JSON.stringify({ name: 'synthetic-data', version: '1.2.0',
    userConfig: { region: { type: 'string', title: 'Region' }, token: { type: 'string', title: 'Token', sensitive: true } } }));
  writeFileSync(join(folder, '.mcp.json'), JSON.stringify({ lookup: { command: 'node', args: ['${CLAUDE_PLUGIN_ROOT}/bin/server.mjs'],
    env: { REGION: '${user_config.region}', TOKEN: '${user_config.token}' } } }));
  const server = '// Synthetic MCP server placeholder.\n';
  writeFileSync(join(folder, 'bin', 'server.mjs'), options.serverBytes ? server + '/'.repeat(options.serverBytes - server.length) : server);
  writeFileSync(join(folder, 'data', 'table.bin'), noise(options.dataBytes ?? 2 * mebibyte, 7));
  writeFileSync(join(folder, 'README.md'), '# Synthetic data plugin\n' + 'It reads its table from data/table.bin.\n'.repeat(20));
}

function storeWithBindings(root: string) {
  mkdirSync(root, { recursive: true });
  const store = new WebStore(join(root, 'web.sqlite'));
  const registry = store.agentPluginRegistry(root);
  const secrets = new Map<string, string>();
  const credentials = {
    readCredentials: (names: string[]) => Object.fromEntries(names.map(name => [name, secrets.get(name)])),
    writeCredential: (name: string, value: string | null) => { if (value === null) secrets.delete(name); else secrets.set(name, value); },
  };
  const bindings = store.agentPluginBindings(registry, { projects: projects.map(({ id }) => id), reservedSkillNames, fingerprint, credentials });
  registry.onChange = (name, consent) => bindings.sync(name, consent);
  registry.onUninstall = name => bindings.forgetSecrets(name);
  return { store, registry, bindings, secrets };
}

/** Makes a file of a read-only stored copy writable, writes it, and marks it read-only again. */
function overwrite(file: string, data: Buffer | string) {
  chmodSync(file, 0o666);
  writeFileSync(file, data);
  chmodSync(file, 0o444);
}

test('agent plugins may be 512 MiB installed and as a ZIP; the 5000-file and depth limits stay', () => {
  assert.equal(pluginLimits.totalBytes, 512 * mebibyte);
  assert.equal(pluginLimits.archiveBytes, 512 * mebibyte);
  assert.equal(pluginLimits.files, 5000);
  assert.equal(pluginLimits.depth, 32);
  assert.equal(pluginLimits.markdownBytes, mebibyte);
});

test('a plugin over a limit is refused with the limit named, and its staged files are removed', async (t) => {
  const root = scratch(t);
  const source = join(root, 'source');
  writePlugin(source, { dataBytes: 3 * mebibyte });
  const store = new WebStore(join(root, 'web.sqlite'));
  const limits = { ...pluginLimits };
  try {
    const registry = store.agentPluginRegistry(root);
    Object.assign(pluginLimits, { totalBytes: 2 * mebibyte, archiveBytes: mebibyte });
    assert.equal(await reason(() => registry.previewFolder(source, 'owner')), 'The plugin is larger than 2 MiB');
    assert.equal(await reason(() => registry.previewFolderAsync(source, 'owner')), 'The plugin is larger than 2 MiB');
    const zip = zipSync({ 'synthetic-data/.claude-plugin/plugin.json': readFileSync(join(source, '.claude-plugin', 'plugin.json')),
      'synthetic-data/data/table.bin': [readFileSync(join(source, 'data', 'table.bin')), { level: 0 }] });
    assert.equal(await reason(() => registry.previewZip(zip, 'synthetic-data.zip', 'owner')), 'The ZIP file is larger than 1 MiB');
    const file = registry.uploadFile();
    writeFileSync(file, zip);
    assert.equal(await reason(() => registry.previewZipFile(file, 'synthetic-data.zip', 'owner')), 'The ZIP file is larger than 1 MiB');
    rmSync(file);
    // Within the archive limit, but its contents are over the installed-size limit.
    Object.assign(pluginLimits, { totalBytes: 2 * mebibyte, archiveBytes: 8 * mebibyte });
    assert.equal(await reason(() => registry.previewZip(zip, 'synthetic-data.zip', 'owner')), 'The plugin is larger than 2 MiB');
    Object.assign(pluginLimits, limits, { markdownTotalBytes: 16 });
    assert.equal(await reason(() => registry.previewFolder(source, 'owner')), 'The plugin\'s Markdown files are larger than 0.0000152587890625 MiB in total');
    assert.deepEqual(readdirSync(join(root, 'agent-plugins', '.staging')), []);
  } finally {
    Object.assign(pluginLimits, limits);
    store.close();
  }
});

test('a preview is staged on disk and installing renames it into place, read-only and with the previewed digest', async (t) => {
  const root = scratch(t);
  const source = join(root, 'source');
  writePlugin(source);
  const store = new WebStore(join(root, 'web.sqlite'));
  try {
    const registry = store.agentPluginRegistry(root);
    const preview = await registry.previewFolderAsync(source, 'owner');
    assert.equal(preview.totalBytes, readdirSync(source, { recursive: true, withFileTypes: true }).filter(entry => entry.isFile())
      .reduce((total, entry) => total + readFileSync(join(entry.parentPath, entry.name)).length, 0));
    const staging = join(root, 'agent-plugins', '.staging');
    const [staged] = readdirSync(staging);
    assert.match(staged, /^preview-/);
    assert.throws(() => writeFileSync(join(staging, staged, 'data', 'table.bin'), 'x'), /EPERM|EACCES/);
    // A staged file changed while the preview waited is refused at install.
    overwrite(join(staging, staged, 'README.md'), '# Changed\n');
    await assert.rejects(registry.installAsync(preview.token, 'owner'), (error: AgentPluginError) => error.code === 'integrity-failed');
    assert.deepEqual(readdirSync(staging), []);
    const again = await registry.previewFolderAsync(source, 'owner');
    assert.equal(again.digest, preview.digest);
    assert.deepEqual(await registry.installAsync(again.token, 'owner'), { name: 'synthetic-data', changed: true });
    assert.deepEqual(readdirSync(staging), []);
    const copy = registry.paths('synthetic-data').root;
    assert.deepEqual(readFileSync(join(copy, 'data', 'table.bin')), readFileSync(join(source, 'data', 'table.bin')));
    assert.throws(() => writeFileSync(join(copy, 'data', 'table.bin'), 'x'), /EPERM|EACCES/);
    assert.equal(registry.verify('synthetic-data'), true);
    assert.equal(registry.list()[0].digest, preview.digest);
  } finally { store.close(); }
});

test('a preview cancelled while it is staged removes its staging folder', async (t) => {
  const root = scratch(t);
  const source = join(root, 'source');
  // Large enough that staging takes several 20 ms steps, so the cancellation is seen part-way through.
  writePlugin(source, { dataBytes: 48 * mebibyte });
  const store = new WebStore(join(root, 'web.sqlite'));
  try {
    const registry = store.agentPluginRegistry(root);
    const staging = join(root, 'agent-plugins', '.staging');
    const cancelled = AbortSignal.abort();
    assert.equal(await reason(() => registry.previewFolderAsync(source, 'owner', undefined, cancelled)), 'The operation was cancelled');
    assert.deepEqual(readdirSync(staging), []);
    const file = registry.uploadFile();
    writeFileSync(file, zipSync({ 'synthetic-data/.claude-plugin/plugin.json': readFileSync(join(source, '.claude-plugin', 'plugin.json')),
      'synthetic-data/data/table.bin': [readFileSync(join(source, 'data', 'table.bin')), { level: 0 }] }));
    assert.equal(await reason(() => registry.previewZipFile(file, 'synthetic-data.zip', 'owner', undefined, cancelled)), 'The operation was cancelled');
    rmSync(file);
    assert.deepEqual(readdirSync(staging), []);
    // Nothing was left behind for a later preview to trip over.
    assert.equal((await registry.previewFolderAsync(source, 'owner')).name, 'synthetic-data');
  } finally { store.close(); }
});

/** Sends `data` in `parts` pieces spread over `ms`, and resolves with the status and body the server answered. */
function trickle(port: number, path: string, type: string, data: Buffer, parts: number, ms: number) {
  return new Promise<{ status: number; body: string }>((resolve, reject) => {
    const sent = httpRequest({ host: '127.0.0.1', port, path, method: 'POST', headers: { 'content-type': type, 'content-length': data.length } }, response => {
      const chunks: Buffer[] = [];
      response.on('data', chunk => chunks.push(chunk));
      response.on('end', () => resolve({ status: response.statusCode ?? 0, body: Buffer.concat(chunks).toString() }));
    });
    // A server that closes after answering 408 can reset the rest of the upload: the answer is what counts.
    sent.on('error', error => reject(error));
    void (async () => {
      const size = Math.ceil(data.length / parts);
      for (let at = 0; at < data.length && !sent.destroyed; at += size) {
        sent.write(data.subarray(at, at + size));
        await delay(ms / parts);
      }
      if (!sent.destroyed) sent.end();
    })();
  });
}

test('a request answered before its body arrived is still closed at the body limit', { timeout: 10_000 }, async () => {
  const listener = workbenchListener({ bodyTimeoutMs: 200 });
  // As the page route does: answer at once without reading the body.
  listener.handle = (_request, response) => { response.writeHead(200, { 'content-length': 2 }).end('ok'); };
  await new Promise<void>(resolve => listener.server.listen(0, '127.0.0.1', resolve));
  const { port } = listener.server.address() as AddressInfo;
  const socket = connect(port, '127.0.0.1');
  try {
    const closed = new Promise<void>(resolve => socket.once('close', () => resolve()));
    socket.on('error', () => {});
    socket.on('data', () => {});
    socket.write('GET / HTTP/1.1\r\nHost: 127.0.0.1\r\nContent-Length: 100\r\n\r\na');
    const outcome = await Promise.race([closed.then(() => 'closed'), delay(1_500).then(() => 'open')]);
    assert.equal(outcome, 'closed', 'a body that never finishes must not keep the connection open');
  } finally {
    socket.destroy();
    listener.server.close();
    listener.server.closeAllConnections();
  }
});

test('a slow ZIP upload is not cut off by the 30 s body limit, which still holds for other requests', { timeout: 60_000 }, async (t) => {
  const root = scratch(t);
  const source = join(root, 'source');
  writePlugin(source);
  const store = new WebStore(join(root, 'web.sqlite'));
  const registry = store.agentPluginRegistry(root);
  // A short body limit in place of 30 s, so the test stays fast; each upload below takes three times as long.
  const listener = workbenchListener({ bodyTimeoutMs: 400 });
  assert.equal(listener.server.requestTimeout, workbenchRequestCeilingMs);
  assert.ok(workbenchRequestCeilingMs >= pluginLimits.archiveBytes / (150 * 1000) * 1000, 'a 512 MiB upload at 150 KB/s fits the ceiling');
  listener.handle = (request, response) => {
    const stop = new AbortController();
    response.once('close', () => stop.abort());
    const json = async () => {
      const chunks: Buffer[] = [];
      for await (const chunk of request as AsyncIterable<Buffer>) chunks.push(chunk);
      return JSON.parse(Buffer.concat(chunks).toString()) as Record<string, unknown>;
    };
    serveAgentPlugins(registry, request.url!, request, response, 'owner', json, async () => [], stop.signal).catch(error => {
      if (!response.headersSent) response.writeHead(error instanceof HttpError ? error.status : 500).end(String(error));
    });
  };
  await new Promise<void>(resolve => listener.server.listen(0, '127.0.0.1', resolve));
  const { port } = listener.server.address() as AddressInfo;
  try {
    const zip = Buffer.from(zipSync({ 'synthetic-data/.claude-plugin/plugin.json': readFileSync(join(source, '.claude-plugin', 'plugin.json')),
      'synthetic-data/data/table.bin': [readFileSync(join(source, 'data', 'table.bin')), { level: 0 }] }));
    const uploaded = await trickle(port, '/api/agent-plugins/preview', 'application/octet-stream', zip, 12, 1_200);
    assert.equal(uploaded.status, 200, uploaded.body);
    assert.equal(JSON.parse(uploaded.body).name, 'synthetic-data');
    // A JSON body that trickles in past the limit is still answered 408.
    const slowJson = await trickle(port, '/api/agent-plugins/install', 'application/json', Buffer.from(JSON.stringify({ token: 'x'.repeat(30) })), 12, 1_200)
      .catch((error: NodeJS.ErrnoException) => ({ status: 0, body: error.code ?? String(error) }));
    assert.equal(slowJson.status, 408, slowJson.body);
  } finally {
    listener.server.close();
    listener.server.closeAllConnections();
    store.close();
  }
});

/** Sets the uncompressed size a ZIP's central directory declares for the entry `name`. */
function declareSize(zip: Uint8Array, name: string, size: number) {
  const view = Buffer.from(zip.buffer, zip.byteOffset, zip.byteLength);
  for (let at = view.indexOf(Buffer.from([0x50, 0x4b, 0x01, 0x02])); at >= 0; at = view.indexOf(Buffer.from([0x50, 0x4b, 0x01, 0x02]), at + 4)) {
    if (view.toString('utf8', at + 46, at + 46 + view.readUInt16LE(at + 28)) === name) view.writeUInt32LE(size, at + 24);
  }
  return zip;
}

test('a deflated entry that expands past its declared size is stopped there, in one call or in streamed steps', async () => {
  const manifest = { 'p/.claude-plugin/plugin.json': new TextEncoder().encode('{"name":"p"}') };
  // 64 MiB of zeros compress to about 64 KiB; declared as 2 MiB (one native call) or 6 MiB (streamed), the ratio passes.
  const zeros = new Uint8Array(64 * mebibyte);
  for (const declared of [2 * mebibyte, 6 * mebibyte]) {
    const zip = declareSize(zipSync({ ...manifest, 'p/data/zeros.bin': zeros }), 'p/data/zeros.bin', declared);
    const started = performance.now();
    assert.match(await reason(() => readPluginZip(zip, 'p.zip')), /^The ZIP archive (?:is damaged|could not be read)$/, String(declared));
    assert.ok(performance.now() - started < 5_000);
  }
});

test('start-up hashes small files and MCP programs at once and large data files in the background', async (t) => {
  const root = scratch(t);
  const source = join(root, 'source');
  writePlugin(source, { dataBytes: 3 * mebibyte, serverBytes: 2 * mebibyte });
  let { store, registry } = storeWithBindings(root);
  registry.install(registry.previewFolder(source, 'owner').token, 'owner');
  const copy = registry.paths('synthetic-data').root;
  const restart = () => {
    store.close();
    ({ store, registry } = storeWithBindings(root));
    registry.recover();
  };
  const state = () => registry.list()[0].state;
  try {
    // A data file changed in place (same size): the plugin stays ready until the background check reads it.
    overwrite(join(copy, 'data', 'table.bin'), noise(3 * mebibyte, 8));
    restart();
    assert.equal(state(), 'ready');
    await registry.backgroundChecks();
    assert.equal(state(), 'integrity-failed');

    // Trusted again, then the 2 MiB program changes: refused at start-up, before anything could start it.
    registry.install(registry.trustCurrent('synthetic-data', 'owner').token, 'owner');
    assert.equal(state(), 'ready');
    const program = readFileSync(join(copy, 'bin', 'server.mjs'));
    program[program.length - 1] = 0x2a;
    overwrite(join(copy, 'bin', 'server.mjs'), program);
    restart();
    assert.equal(state(), 'integrity-failed');

    // A large file changed after its first hash is read again (its signature changed), so verify() notices it.
    registry.install(registry.trustCurrent('synthetic-data', 'owner').token, 'owner');
    assert.equal(registry.verify('synthetic-data'), true);
    overwrite(join(copy, 'data', 'table.bin'), noise(3 * mebibyte, 9));
    assert.equal(registry.verify('synthetic-data'), false);
    assert.equal(state(), 'integrity-failed');
  } finally { store.close(); }
});

test('匯出 writes only the plugin\'s own files, the same bytes every time, and installs elsewhere with the same digest', async (t) => {
  const root = scratch(t);
  const source = join(root, 'source');
  writePlugin(source);
  // A highly compressible data file is stored, not deflated, so the reader's ZIP bomb check accepts it on the other PC.
  writeFileSync(join(source, 'data', 'zeros.bin'), Buffer.alloc(2 * mebibyte));
  const first = storeWithBindings(join(root, 'first'));
  const second = storeWithBindings(join(root, 'second'));
  try {
    const preview = first.registry.previewFolder(source, 'owner');
    first.registry.install(preview.token, 'owner');
    first.bindings.saveSettings('synthetic-data', { region: 'SYNTHETIC-REGION-VALUE', token: 'SYNTHETIC-TOKEN-VALUE' });
    const dataFolder = join(root, 'first', 'agent-plugins-data', 'synthetic-data');
    writeFileSync(join(dataFolder, 'state.json'), '{"SYNTHETIC-STATE":true}');

    const exported = await first.registry.exportZip('synthetic-data');
    assert.equal(exported.filename, 'synthetic-data-1.2.0.zip');
    const bytes = readFileSync(exported.file);
    rmSync(exported.file);
    const again = await first.registry.exportZip('synthetic-data');
    assert.deepEqual(readFileSync(again.file), bytes, 'the export is byte-reproducible');
    rmSync(again.file);
    for (const value of ['SYNTHETIC-REGION-VALUE', 'SYNTHETIC-TOKEN-VALUE', 'SYNTHETIC-STATE', 'install_key']) {
      assert.equal(bytes.includes(Buffer.from(value)), false, value);
    }
    const entries = unzipSync(bytes);
    assert.deepEqual(Object.keys(entries).sort(), ['.claude-plugin/plugin.json', '.mcp.json', 'README.md', 'bin/server.mjs', 'data/table.bin',
      'data/zeros.bin'].map(path => 'synthetic-data/' + path));
    const view = Buffer.from(bytes);
    const zerosAt = view.indexOf(Buffer.from('synthetic-data/data/zeros.bin')) - 30;
    assert.equal(view.readUInt16LE(zerosAt + 8), 0, 'stored');
    assert.equal(view.readUInt16LE(view.indexOf(Buffer.from('synthetic-data/README.md')) - 30 + 8), 8, 'deflated');

    // Another OEP (its own data folder): same files and digest; the settings are asked for again.
    const installed = second.registry.previewZip(bytes, exported.filename, 'owner');
    assert.equal(installed.digest, preview.digest);
    assert.equal(installed.name, 'synthetic-data');
    second.registry.install(installed.token, 'owner');
    assert.deepEqual(second.bindings.settings('synthetic-data').map(({ key, ...rest }) => [key, 'configured' in rest ? rest.configured : rest.value]),
      [['region', null], ['token', false]]);
    assert.equal(second.secrets.size, 0);
    assert.ok(!existsSync(join(root, 'second', 'agent-plugins-data', 'synthetic-data', 'state.json')));

    // A changed stored copy is never exported: the plugin turns integrity-failed instead.
    overwrite(join(first.registry.paths('synthetic-data').root, 'README.md'), '# Changed\n');
    await assert.rejects(first.registry.exportZip('synthetic-data'), (error: AgentPluginError) => error.code === 'integrity-failed');
    assert.equal(first.registry.list()[0].state, 'integrity-failed');
    assert.deepEqual(readdirSync(join(root, 'first', 'agent-plugins', '.staging')), []);
  } finally {
    first.store.close();
    second.store.close();
  }
});

test('匯出 of a stored copy with a missing, replaced or oversized file marks the plugin changed and answers 409', async (t) => {
  const root = scratch(t);
  const source = join(root, 'source');
  writePlugin(source);
  const limits = { ...pluginLimits };
  const cases: [string, (copy: string) => void][] = [
    ['missing', copy => { chmodSync(join(copy, 'README.md'), 0o666); rmSync(join(copy, 'README.md')); }],
    ['replaced by a folder', copy => { chmodSync(join(copy, 'README.md'), 0o666); rmSync(join(copy, 'README.md')); mkdirSync(join(copy, 'README.md')); }],
    ['over the size limit', () => { Object.assign(pluginLimits, { totalBytes: mebibyte }); }],
  ];
  for (const [label, change] of cases) {
    const folder = join(root, label.replace(/ /g, '-'));
    const { store, registry } = storeWithBindings(folder);
    try {
      registry.install(registry.previewFolder(source, 'owner').token, 'owner');
      change(registry.paths('synthetic-data').root);
      // Through the route, as the 匯出 button calls it: 409 agent-plugin-integrity-failed, not a 500.
      const request = { method: 'POST', headersDistinct: {} } as unknown as Parameters<typeof serveAgentPlugins>[2];
      const failure = await serveAgentPlugins(registry, '/api/agent-plugins/synthetic-data/export', request, {} as Parameters<typeof serveAgentPlugins>[3],
        'owner', async () => ({}), async () => [], new AbortController().signal).then(() => undefined, (error: unknown) => error);
      assert.ok(failure instanceof HttpError, `${label}: ${String(failure)}`);
      assert.deepEqual([failure.status, failure.detail.code], [409, 'agent-plugin-integrity-failed'], label);
      Object.assign(pluginLimits, limits);
      assert.equal(registry.list()[0].state, 'integrity-failed', label);
      assert.deepEqual(readdirSync(join(folder, 'agent-plugins', '.staging')), [], label);
    } finally {
      Object.assign(pluginLimits, limits);
      store.close();
    }
  }
});

test('匯出 with a link holds the ZIP for one download by the same session, and removes it when nobody fetches it', async (t) => {
  const root = scratch(t);
  const source = join(root, 'source');
  writePlugin(source);
  const { store, registry } = storeWithBindings(root);
  const staging = join(root, 'agent-plugins', '.staging');
  const route = (path: string, method: string, owner: string, input: Record<string, unknown> = {}) => {
    const chunks: Buffer[] = [];
    let status = 0;
    const response = new Writable({ write(chunk, _encoding, done) { chunks.push(Buffer.from(chunk)); done(); } }) as Writable & Record<string, unknown>;
    Object.assign(response, { writeHead(code: number) { status = code; return response; }, setHeader() {}, getHeader() {}, headersSent: false });
    const request = { method, headersDistinct: {} } as unknown as Parameters<typeof serveAgentPlugins>[2];
    return serveAgentPlugins(registry, path, request, response as unknown as Parameters<typeof serveAgentPlugins>[3], owner, async () => input,
      async () => [], new AbortController().signal).then(() => ({ status, body: Buffer.concat(chunks) }),
      (error: unknown) => ({ status: error instanceof HttpError ? error.status : 500, body: Buffer.from(String(error)) }));
  };
  try {
    registry.install(registry.previewFolder(source, 'owner').token, 'owner');
    const held = await route('/api/agent-plugins/synthetic-data/export', 'POST', 'owner', { link: true });
    assert.equal(held.status, 200, held.body.toString());
    const { download, filename, bytes } = JSON.parse(held.body.toString()) as { download: string; filename: string; bytes: number };
    assert.match(download, /^\/api\/agent-plugins\/-\/exports\/[a-f\d-]{36}$/);
    assert.equal(filename, 'synthetic-data-1.2.0.zip');
    assert.equal((await route(download, 'GET', 'another-session')).status, 404, 'only the session that asked');
    const fetched = await route(download, 'GET', 'owner');
    assert.equal(fetched.status, 200);
    assert.equal(fetched.body.length, bytes);
    assert.ok(Object.keys(unzipSync(fetched.body)).includes('synthetic-data/data/table.bin'));
    assert.equal((await route(download, 'GET', 'owner')).status, 404, 'once');
    assert.deepEqual(readdirSync(staging), []);
    assert.equal((await route('/api/agent-plugins/synthetic-data/export', 'POST', 'owner', { link: 'yes' })).status, 400);

    // Unfetched links never keep more than four ZIPs on disk; the oldest link stops working.
    const links: string[] = [];
    for (let index = 0; index < 6; index++) {
      links.push((JSON.parse((await route('/api/agent-plugins/synthetic-data/export', 'POST', 'owner', { link: true })).body.toString()) as { download: string }).download);
    }
    assert.equal(readdirSync(staging).length, 4);
    assert.equal((await route(links[0]!, 'GET', 'owner')).status, 404);
    for (const link of links.slice(2)) assert.equal((await route(link, 'GET', 'owner')).status, 200);
    assert.deepEqual(readdirSync(staging), []);

    registry.exportHoldMs = 50;
    const unfetched = JSON.parse((await route('/api/agent-plugins/synthetic-data/export', 'POST', 'owner', { link: true })).body.toString()) as { download: string };
    assert.equal(readdirSync(staging).length, 1);
    await delay(300);
    assert.deepEqual(readdirSync(staging), []);
    assert.equal((await route(unfetched.download, 'GET', 'owner')).status, 404);
  } finally { store.close(); }
});

test('a plugin without a manifest keeps its name through 匯出 and 從 ZIP 安裝', async (t) => {
  const root = scratch(t);
  const source = join(root, 'notes-without-manifest');
  mkdirSync(join(source, 'commands'), { recursive: true });
  writeFileSync(join(source, 'commands', 'hello.md'), 'Say hello.');
  writeFileSync(join(source, 'notes.txt'), deflateRawSync(Buffer.from('synthetic')));
  const first = storeWithBindings(join(root, 'first'));
  const second = storeWithBindings(join(root, 'second'));
  try {
    const preview = first.registry.previewFolder(source, 'owner');
    first.registry.install(preview.token, 'owner');
    const exported = await first.registry.exportZip('notes-without-manifest');
    const reinstalled = second.registry.previewZip(readFileSync(exported.file), 'renamed-download.zip', 'owner');
    rmSync(exported.file);
    assert.equal(reinstalled.name, 'notes-without-manifest');
    assert.equal(reinstalled.digest, preview.digest);
    assert.equal(reinstalled.version, preview.version);
  } finally {
    first.store.close();
    second.store.close();
  }
});

test('a ZIP just over the limit never shows the same size as the limit in the 512 MiB message', async () => {
  if (!('localStorage' in globalThis)) Object.defineProperty(globalThis, 'localStorage', { configurable: true, value: { getItem: () => null } });
  const { sizeText } = await import(new URL('../../apps/web/src/agent-plugins.js', import.meta.url).href) as { sizeText(bytes: number, limit?: number): string };
  const limit = pluginLimits.archiveBytes;
  assert.equal(sizeText(limit), '512 MiB');
  assert.equal(sizeText(limit + 1, limit), '512.1 MiB');
  assert.equal(sizeText(limit + 60 * 1024, limit), '512.1 MiB');
  assert.equal(sizeText(limit + mebibyte, limit), '513 MiB');
  assert.equal(sizeText(limit, limit), '512 MiB', 'at the limit is not over it');
  assert.equal(sizeText(130 * mebibyte), '130 MiB', 'other sizes keep their rounding');
  assert.equal(sizeText(1025, 1024), '1.1 KiB');
});
