// Contract tests for large plugins (外掛) and 匯出 (DECISIONS 2026-12-10): the 512 MiB limits and their messages, streamed
// installs through a staging folder, the ZIP bomb stop, start-up integrity checks (small files and programs at once, large
// files in the background), and the exported ZIP (only the plugin's own files, reproducible, same digest when installed
// again). Small synthetic plugins built at run time; tests/e2e/agent-plugin-large.test.ts covers 120 MB.
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { deflateRawSync } from 'node:zlib';
import { unzipSync, zipSync } from 'fflate';
import { AgentPluginError, pluginLimits, readPluginZip } from '../../apps/adapter/src/agent-plugins/files.ts';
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
