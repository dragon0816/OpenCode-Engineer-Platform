import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { pinCustomRemoteMcp, validateCustomRemoteMcp } from '../../apps/adapter/src/runs/custom-mcp.ts';
import { WebStore } from '../../apps/adapter/src/runs/web-store.ts';
import { credentialPlaceholder, formatMcpConfig, missingCredential, serverSnippet } from '../../apps/web/src/mcp-config.js';

test('validates and persists local MCP definitions with credential names only', { skip: process.platform !== 'win32' }, () => {
  const root = mkdtempSync(join(tmpdir(), 'oep-custom-mcp-'));
  const file = join(root, 'web.sqlite');
  const id = 'a'.repeat(32);
  const valid = { name: '合成 MCP', transport: 'stdio', enabled: true, command: [process.execPath, 'fixture.mjs'],
    cwd: root, environment: ['SYNTHETIC_TOKEN'], timeouts: { startup: 1000, catalog: 1000, execution: 1000 },
    dataScope: '合成資料', appliesToProjects: ['default'] };
  const store = new WebStore(file);
  try {
    for (const command of ['node fixture.mjs', ['relative.exe'], ['\\\\server\\share\\fixture.exe'], ['C:\\fixture&other.exe']]) {
      assert.throws(() => store.saveCustomStdioMcp(id, { ...valid, command }));
    }
    for (const environment of [['Path'], ['PATHEXT'], ['COMSPEC'], ['NODE_OPTIONS'], ['9INVALID'], ['TOKEN', 'token']]) {
      assert.throws(() => store.saveCustomStdioMcp(id, { ...valid, environment }));
    }
    assert.throws(() => store.saveCustomStdioMcp(id, { ...valid, cwd: join(root, 'missing') }));
    assert.throws(() => store.saveCustomStdioMcp(id, { ...valid, appliesToProjects: ['unknown'] }));
    assert.throws(() => store.saveCustomStdioMcp(id, { ...valid, timeouts: { ...valid.timeouts, execution: 120001 } }));
    const marker = 'synthetic-mcp-value-check';
    const saved = store.saveCustomStdioMcp(id, { ...valid, ignoredValue: marker });
    assert.deepEqual(saved.environment, [{ name: 'SYNTHETIC_TOKEN', reference: `OEP_MCP_${id.toUpperCase()}_SYNTHETIC_TOKEN` }]);
    assert.equal(JSON.stringify(saved).includes(marker), false);
    const reopened = new WebStore(file);
    try {
      assert.deepEqual(reopened.customMcpServers(), [saved]);
    } finally {
      reopened.close();
    }
    for (let index = 0; index < 19; index++) store.saveCustomStdioMcp(index.toString(16).padStart(32, '0'), valid);
    assert.throws(() => store.saveCustomStdioMcp('b'.repeat(32), valid));
    assert.equal(store.saveCustomStdioMcp(id, { ...valid, enabled: false }).createdAt, saved.createdAt);
    assert.equal(store.removeCustomMcp(id), true);
    assert.equal(store.removeCustomMcp(id), false);
    assert.equal(readFileSync(file).includes(marker), false);
    assert.equal(readFileSync(file + '-wal').includes(marker), false);
  } finally {
    store.close();
    rmSync(root, { recursive: true, force: true });
  }
});

test('remote MCP accepts HTTPS and secret references and requires confirmation for private addresses', async () => {
  const id = 'b'.repeat(32);
  const definition = { name: '合成遠端 MCP', transport: 'remote', enabled: true, url: 'https://127.0.0.1:8443/mcp',
    localService: false, headers: ['X-Synthetic-Token'], timeouts: { startup: 1000, catalog: 1000, execution: 1000 },
    appliesToProjects: ['default'], dataScope: '合成資料' };
  const validate = (input: Record<string, unknown>) => validateCustomRemoteMcp(id, input, ['default']);
  const withCredentials = new URL(definition.url);
  withCredentials.username = 'synthetic';
  withCredentials.password = 'fixture';
  for (const url of ['http://127.0.0.1', withCredentials.href, 'https://127.0.0.1/?token=value']) {
    assert.throws(() => validate({ ...definition, url }));
  }
  for (const headers of [['Host'], ['Invalid: Name'], ['X-Synthetic-Token', 'x_synthetic_token'], [{ name: 'Authorization', value: 'synthetic' }]]) {
    assert.throws(() => validate({ ...definition, headers }));
  }
  const server = validate(definition);
  assert.deepEqual(server.environment, [{ name: 'X-Synthetic-Token', reference: `OEP_MCP_${id.toUpperCase()}_X_SYNTHETIC_TOKEN` }]);
  await assert.rejects(pinCustomRemoteMcp(server, AbortSignal.timeout(1000)), /未確認/);
  assert.equal(await pinCustomRemoteMcp({ ...server, localService: true }, AbortSignal.timeout(1000)), '127.0.0.1');
  const oauth = { client: 'dynamic', scopes: ['read'] };
  const plainHeaders = { 'Use-Case-Name': 'fixture' };
  const timeouts = { ...definition.timeouts, execution: 600000 };
  assert.deepEqual(validate({ ...definition, timeouts, headers: [], oauth, plainHeaders }).plainHeaders, plainHeaders);
  assert.throws(() => validate({ ...definition, timeouts: { ...timeouts, execution: 600001 } }));
  assert.throws(() => validate({ ...definition, oauth, plainHeaders }));
  for (const plainHeaders of [{ Authorization: 'fixture' }, { 'X-Option': 'Bearer fixture' }, { Host: 'fixture' },
    { 'x_synthetic_token': 'fixture' }, { 'X-Option': 'abc\r\n' }, { 'X-Option': '🧪' }]) {
    assert.throws(() => validate({ ...definition, plainHeaders }));
  }
});

const vendorUrl = 'https://mcp.example.test/mcp';
const vendorName = 'example-mcp (usecase)';
const vendor = (entry: object, wrapper = 'mcpServers') => JSON.stringify({ [wrapper]: { [vendorName]: entry } }, null, 2);

for (const [wrapper, type] of [['mcpServers', 'http'], ['servers', 'streamable-http'], ['mcp', 'streamableHttp'],
  ['mcpServers', 'remote'], ['servers', undefined]] as const) {
  test(`imports ${wrapper} with ${type ?? 'no explicit type'} and preserves display names`, () => {
    const parsed = serverSnippet(vendor({ type, url: vendorUrl, timeout: 5000, requestOptions: { timeout: 360000 } }, wrapper));
    assert.ok(!parsed.error);
    assert.equal(parsed.definition.transport, 'remote');
    assert.equal(parsed.definition.name, vendorName);
    assert.equal(parsed.definition.timeouts.execution, 360000);
  });
}

test('imports a direct configuration and maps entry timeout while rejecting invalid durations and legacy SSE', () => {
  const parsed = serverSnippet(JSON.stringify({ name: vendorName, url: vendorUrl, timeout: 360001 }));
  assert.ok(!parsed.error);
  assert.equal(parsed.definition.timeouts.execution, 360001);
  for (const timeout of [99, 600001, 100.5, '360000']) {
    assert.deepEqual(serverSnippet(vendor({ url: vendorUrl, timeout })).error, { code: 'timeout', line: 5 });
  }
  assert.deepEqual(serverSnippet(vendor({ type: 'sse', url: vendorUrl })).error, { code: 'sse', line: 4 });
});

test('routes credential-like header names and values, keeps normal headers with OAuth, and rejects reserved headers', () => {
  const headers = { 'Use-Case-Name': 'usecase', Authorization: 'fixture', 'X-Project-Key': 'fixture',
    'X-Token-Name': 'fixture', Cookie: 'fixture', 'X-Forwarded-Value': 'Bearer fixture',
    'X-Other': 'Bearer ${env:FIXTURE}.fixture-private-suffix' };
  const parsed = serverSnippet(vendor({ url: vendorUrl, headers }), { discardSecrets: true });
  assert.ok(!parsed.error && parsed.definition.transport === 'remote');
  assert.deepEqual(parsed.definition.plainHeaders, [{ name: 'Use-Case-Name', value: 'usecase' }]);
  assert.deepEqual(parsed.definition.credentials.map(({ name, value }) => [name, value]),
    Object.keys(headers).slice(1).map((name) => [name, '']));
  assert.equal(parsed.definition.credentials.at(-1)?.placeholder, '${env:FIXTURE}');
  assert.ok(!serverSnippet(vendor({ url: vendorUrl, oauth: {}, headers: { 'Use-Case-Name': 'usecase' } })).error);
  assert.equal(serverSnippet(vendor({ url: vendorUrl, oauth: {}, headers })).error?.code, 'oauth-headers');
  assert.equal(serverSnippet(vendor({ url: vendorUrl, headers: { 'MCP-Session-Id': 'unsupported' } })).error?.code, 'headers');
});

test('JSON diagnostics use source lines and format masks pending and stored secrets', () => {
  const timeouts = { startup: 15000, catalog: 15000, execution: 360000 };
  const parsed = serverSnippet(vendor({ type: 'http', url: vendorUrl, ignoredField: true, headers: {
    Authorization: credentialPlaceholder, 'X-Private-Token': 'fixture-value', 'Use-Case-Name': 'usecase',
  } }), { defaults: { timeouts } });
  assert.ok(!parsed.error && parsed.definition.transport === 'remote');
  assert.deepEqual(parsed.warnings, [{ code: 'unknown', line: 6 }]);
  assert.equal(parsed.lineFor('headers', 'X-Private-Token'), 9);
  const [existing, pending] = parsed.definition.credentials;
  assert.equal(existing.value, '');
  existing.configured = true;
  assert.equal(pending.value, 'fixture-value');
  const formatted = formatMcpConfig({ ...parsed.definition, timeouts });
  assert.doesNotMatch(formatted, /fixture-value|ignoredField/);
  const result = JSON.parse(formatted).mcpServers[vendorName];
  assert.deepEqual(result.headers, { Authorization: credentialPlaceholder, 'X-Private-Token': missingCredential, 'Use-Case-Name': 'usecase' });
  assert.equal(result.requestOptions.timeout, 360000);
  assert.deepEqual(serverSnippet('{\n  "a": 1,\n  "a": 2\n}').error, { code: 'duplicate', line: 3 });
  assert.equal(serverSnippet('{\n  "broken": ]\n}').error?.line, 2);
});

test('stdio JSON round trips command arguments and exports environment placeholders', () => {
  const timeouts = { startup: 15000, catalog: 18000, execution: 15000 };
  const parsed = serverSnippet(vendor({ type: 'local', command: ['C:\\fixture.exe', 'sample'], cwd: 'C:\\',
    environment: { SAMPLE_TOKEN: 'fixture-env-value' } }), { defaults: { timeouts } });
  assert.ok(!parsed.error && parsed.definition.transport === 'stdio');
  assert.deepEqual(parsed.definition.command, ['C:\\fixture.exe', 'sample']);
  const formatted = formatMcpConfig({ ...parsed.definition, timeouts });
  assert.doesNotMatch(formatted, /fixture-env-value/);
  const imported = serverSnippet(formatted, { defaults: { timeouts } });
  assert.ok(!imported.error && imported.definition.transport === 'stdio');
  assert.deepEqual(imported.definition.command, parsed.definition.command);
  assert.equal(imported.definition.credentials[0].placeholder, missingCredential);
  assert.equal(imported.definition.timeouts.catalog, 18000);
});

