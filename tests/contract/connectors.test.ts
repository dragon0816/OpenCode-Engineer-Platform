import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { test } from 'node:test';
import { parseGatewaySetupConfig, readConnectorSetupConfig, readGatewaySetupConfig } from '../../apps/adapter/src/llm-gateway/setup-config.ts';
import { connectorDefinition, connectorIds, connectorPresets, connectorView } from '../../apps/adapter/src/runs/connectors.ts';
import { connectorClientsFile, connectorConfigFile, parseConnectorSettings, readConnectorSettings }
  from '../../apps/adapter/src/runs/connector-settings.ts';
import { saveSetupConnectors } from '../../scripts/windows/gateway-handoff.ts';

// Synthetic values only: none of these is a real OAuth client.
const googleClient = { clientId: 'synthetic-client-0001.apps.googleusercontent.com', clientSecret: 'synthetic-secret-0001' };
const githubClient = { clientId: 'Ov23synthetic0001' };
const gateway = { formatVersion: 1, authentication: 'windows-integrated', upstreamUrl: 'https://gateway.example.invalid/v1',
  models: ['model-a'] };
const repoRoot = resolve(import.meta.dirname, '../..');
const folder = (name: string) => mkdtempSync(join(resolve(process.env.OEP_DATA_DIR!), name));

test('the five presets use the official HTTPS endpoints, least-privilege scopes and their sign-in method', () => {
  assert.deepEqual([...connectorIds], ['gmail', 'google-calendar', 'github', 'atlassian', 'notion']);
  for (const id of connectorIds) {
    const preset = connectorPresets[id];
    assert.equal(preset.id, id);
    assert.equal(new URL(preset.url).protocol, 'https:');
  }
  assert.equal(connectorPresets.gmail.url, 'https://gmailmcp.googleapis.com/mcp/v1self');
  assert.equal(connectorPresets['google-calendar'].url, 'https://calendarmcp.googleapis.com/mcp/v1self');
  assert.equal(connectorPresets.github.url, 'https://api.githubcopilot.com/mcp/');
  assert.equal(connectorPresets.atlassian.url, 'https://mcp.atlassian.com/v2/mcp');
  assert.equal(connectorPresets.notion.url, 'https://mcp.notion.com/mcp');
  assert.deepEqual(connectorIds.map(id => connectorPresets[id].client), ['google', 'google', 'github-device', 'dynamic', 'dynamic']);
  // Gmail reads and drafts; no full-mailbox, send-only or settings scope.
  const gmail = connectorPresets.gmail.scopes.join(' ');
  assert.match(gmail, /gmail\.readonly/);
  assert.match(gmail, /gmail\.compose/);
  assert.doesNotMatch(gmail, /mail\.google\.com|gmail\.send|gmail\.modify|gmail\.settings/);
  assert.doesNotMatch(connectorPresets['google-calendar'].scopes.join(' '), /auth\/calendar(?:\s|$)|calendar\.acls/);
  assert.ok(!connectorPresets.github.scopes.some(scope => /delete|admin/.test(scope)));
  assert.ok(!connectorPresets.atlassian.scopes.some(scope => /^(?:delete|manage):/.test(scope)));
  const device = connectorPresets.github.device!;
  assert.equal(device.code, 'https://github.com/login/device/code');
  assert.equal(device.token, 'https://github.com/login/oauth/access_token');
});

test('the connectors part of the company config is strict and empty values mean not set', () => {
  assert.deepEqual(parseConnectorSettings({ google: googleClient, github: githubClient }), { google: googleClient, github: githubClient });
  assert.deepEqual(parseConnectorSettings({ google: { clientId: '', clientSecret: '' }, github: { clientId: '' } }), {});
  assert.deepEqual(parseConnectorSettings({ google: { clientId: googleClient.clientId } }), { google: { clientId: googleClient.clientId } });
  for (const invalid of [null, [], 'text', { unknown: {} }, { google: { clientId: googleClient.clientId, extra: 'x' } },
    { google: { clientSecret: 'only-a-secret' } }, { google: { clientId: 'has space' } }, { google: { clientId: 'SET-GOOGLE-CLIENT' } },
    { github: { clientId: 'short' } }, { github: { clientId: 'SET-GITHUB-OAUTH-APP-CLIENT-ID' } }, { github: githubClient, google: 7 }]) {
    assert.equal(parseConnectorSettings(invalid), undefined, JSON.stringify(invalid));
  }
  assert.ok(parseGatewaySetupConfig({ ...gateway, connectors: { google: googleClient } }));
  assert.equal(parseGatewaySetupConfig({ ...gateway, connectors: { google: { clientId: 'has space' } } }), undefined);
  assert.equal(parseGatewaySetupConfig({ ...gateway, connectors: [] }), undefined);
});

test('setup keeps the company connectors in the data folder; a setup without them keeps the saved values', async () => {
  const setup = folder('connectors-setup-');
  const data = folder('connectors-data-');
  const write = (value: unknown) => writeFileSync(join(setup, 'oep-gateway.json'), typeof value === 'string' ? value : JSON.stringify(value));
  const saved = () => JSON.parse(readFileSync(join(data, connectorClientsFile), 'utf8'));
  try {
    assert.equal(await readConnectorSetupConfig(setup), 'absent');
    assert.equal(await saveSetupConnectors(setup, data), 'connectors-absent');
    write({ ...gateway, connectors: { google: googleClient } });
    assert.deepEqual(await readConnectorSetupConfig(setup), { google: googleClient });
    assert.equal(await saveSetupConnectors(setup, data), 'connectors-saved');
    assert.deepEqual(saved(), { connectors: { google: googleClient } });
    // A file with only the connectors (and the setup choice) is not a gateway config, and still carries the connectors.
    write({ mode: 'local', connectors: { github: githubClient } });
    assert.equal(await readGatewaySetupConfig(setup), 'absent');
    assert.equal(await saveSetupConnectors(setup, data), 'connectors-saved');
    assert.deepEqual(saved(), { connectors: { github: githubClient } });
    write({ ...gateway });
    assert.equal(await saveSetupConnectors(setup, data), 'connectors-absent');
    assert.deepEqual(saved(), { connectors: { github: githubClient } });
    write({ ...gateway, connectors: { google: { clientId: 'has space' } } });
    assert.equal(await saveSetupConnectors(setup, data), 'connectors-invalid');
    write('{ not json');
    assert.equal(await saveSetupConnectors(setup, data), 'connectors-invalid');
    write({ ...gateway, upstreamUrl: 'http://gateway.example.invalid', connectors: { google: googleClient } });
    assert.equal(await saveSetupConnectors(setup, data), 'connectors-invalid');
    assert.deepEqual(saved(), { connectors: { github: githubClient } });
    // Without Gateway settings both readers refuse the same malformed file.
    write({ mode: 'local', connectors: { google: { clientId: 'has space' } } });
    assert.equal(await readGatewaySetupConfig(setup), 'invalid');
    assert.equal(await readConnectorSetupConfig(setup), 'invalid');
    write({ mode: 'not-a-mode', connectors: { github: githubClient } });
    assert.equal(await readGatewaySetupConfig(setup), 'invalid');
    assert.equal(await readConnectorSetupConfig(setup), 'invalid');
    write({ ...gateway, connectors: { google: { clientId: '' } } });
    assert.equal(await saveSetupConnectors(setup, data), 'connectors-saved');
    assert.throws(() => readFileSync(join(data, connectorClientsFile)), { code: 'ENOENT' });
  } finally {
    rmSync(setup, { recursive: true, force: true });
    rmSync(data, { recursive: true, force: true });
  }
});

test('OEP reads its GitHub OAuth App from the repository; the company config wins; placeholders are not set', () => {
  const data = folder('connectors-settings-');
  try {
    const shipped = join(repoRoot, connectorConfigFile);
    assert.ok(readFileSync(shipped, 'utf8').length < 4096);
    const repoFile = join(data, 'connectors.json');
    assert.deepEqual(readConnectorSettings(join(data, 'missing.json'), data), {});
    writeFileSync(repoFile, JSON.stringify({ github: { clientId: 'SET-GITHUB-OAUTH-APP-CLIENT-ID' } }));
    assert.deepEqual(readConnectorSettings(repoFile, data), {});
    writeFileSync(repoFile, JSON.stringify({ github: githubClient }));
    assert.deepEqual(readConnectorSettings(repoFile, data), { github: githubClient });
    writeFileSync(join(data, connectorClientsFile), JSON.stringify({ connectors: { google: googleClient, github: { clientId: 'Ov23company0002' } } }));
    assert.deepEqual(readConnectorSettings(repoFile, data), { google: googleClient, github: { clientId: 'Ov23company0002' } });
    writeFileSync(join(data, connectorClientsFile), '{ broken');
    assert.deepEqual(readConnectorSettings(repoFile, data), { github: githubClient });
  } finally { rmSync(data, { recursive: true, force: true }); }
});

test('a connector is a remote OAuth MCP definition; the card states follow its sign-in', () => {
  const projects = ['default', 'secondary'] as const;
  const gmail = connectorDefinition(connectorPresets.gmail, projects);
  assert.equal(gmail.connector, 'gmail');
  assert.equal(gmail.transport, 'remote');
  assert.equal(gmail.localService, false);
  assert.deepEqual(gmail.oauth, { client: 'static', scopes: [...connectorPresets.gmail.scopes].sort() });
  assert.deepEqual(gmail.appliesToProjects, ['default', 'secondary']);
  const kept = connectorDefinition(connectorPresets.gmail, projects, undefined,
    { ...gmail, enabled: false, deniedTools: ['create_draft'], appliesToProjects: ['default'] });
  assert.deepEqual([kept.id, kept.enabled, kept.deniedTools, kept.appliesToProjects], [gmail.id, false, ['create_draft'], ['default']]);
  const github = connectorDefinition(connectorPresets.github, projects, { url: 'https://127.0.0.1:9/mcp/', localService: true });
  assert.deepEqual([github.url, github.localService, github.oauth?.client], ['https://127.0.0.1:9/mcp/', true, 'dynamic']);

  const view = (settings: Parameters<typeof connectorView>[1], oauth?: Parameters<typeof connectorView>[3], server = gmail) =>
    connectorView(connectorPresets.gmail, settings, oauth && server, oauth);
  assert.equal(view({}).state, 'not-configured');
  assert.equal(view({ google: googleClient }).state, 'not-connected');
  assert.equal(view({ google: googleClient }, { state: 'signed-out' }).state, 'not-connected');
  const pending = view({ google: googleClient }, { state: 'pending' });
  assert.deepEqual([pending.state, pending.userCode], ['pending', undefined]);
  const connected = view({ google: googleClient }, { state: 'signed-in', account: 'person@example.invalid' });
  assert.deepEqual([connected.state, connected.account, connected.serverId], ['connected', 'person@example.invalid', gmail.id]);
  assert.equal(view({ google: googleClient }, { state: 'reauth', error: 'mcp-oauth-login-required' }).state, 'expired');
  // A connector that is already signed in keeps working when its company client is later removed.
  assert.equal(view({}, { state: 'signed-in' }).state, 'connected');
  const device = connectorView(connectorPresets.github, { github: githubClient }, github,
    { state: 'pending', userCode: 'ABCD-1234', verificationUri: 'https://github.com/login/device' });
  assert.deepEqual([device.userCode, device.verificationUri], ['ABCD-1234', 'https://github.com/login/device']);
  assert.equal(connectorView(connectorPresets.notion, {}).state, 'not-connected');
  assert.ok(!JSON.stringify(connected).includes(googleClient.clientSecret));
});
