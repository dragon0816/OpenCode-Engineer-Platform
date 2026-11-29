// Secure secret entry from chat (DECISIONS 2026-11-29): closed destinations, restricted turn kinds, the request card's
// lifetime, the value route's checks, and that a seeded synthetic value never reaches audits, reports or responses.
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';
import { startAdapter } from '../../apps/adapter/src/main.ts';
import { grantsSecretEntry } from '../../apps/adapter/src/http/chat.ts';
import { allowedModelTool, brokerToolNames, sessionPermissions } from '../../apps/adapter/src/opencode/permissions.ts';
import { ChatProposals, SecretRetry } from '../../apps/adapter/src/runs/chat-proposals.ts';
import { parseSecretRequest, ProjectSecrets, projectSecretTarget, secretRequestTool, secretToolDefinition,
  type SecretStore } from '../../apps/adapter/src/runs/secret-entry.ts';
import type { Runtime } from '../../apps/launcher/src/runtime.ts';
import { guardedFixtureDirectory } from '../project-test-directory.ts';

const label = 'Synthetic service token';
const reason = 'The synthetic build step signs in with it.';
const request = (destination: unknown, extra: Record<string, unknown> = {}) => ({ label, reason, destination, ...extra });
const server = 'a'.repeat(32);

/** An in-memory Credential Manager. Tests never write to the real Windows store. */
function memoryStore() {
  const values = new Map<string, string>();
  const store: SecretStore = {
    read: target => values.get(target),
    write: (target, value) => { values.set(target, value); },
    remove: target => { values.delete(target); },
    list: prefix => [...values.keys()].filter(target => target.startsWith(prefix)),
  };
  return { values, store };
}

function filesUnder(root: string): string[] {
  return readdirSync(root, { recursive: true, encoding: 'utf8' }).map(name => join(root, name))
    .filter(path => statSync(path).isFile());
}

test('secret destinations are a closed set and never accept a file, path or reserved name', () => {
  assert.deepEqual(parseSecretRequest(request({ kind: 'gateway-key' }))?.destination, { kind: 'gateway-key' });
  assert.deepEqual(parseSecretRequest(request({ kind: 'mcp', serverId: server, field: 'X-Api-Key' }))?.destination,
    { kind: 'mcp', serverId: server, field: 'X-Api-Key' });
  assert.deepEqual(parseSecretRequest(request({ kind: 'project-env', projectId: 'synthetic-project', name: 'DEPLOY_TOKEN' }))?.destination,
    { kind: 'project-env', projectId: 'synthetic-project', name: 'DEPLOY_TOKEN' });
  const rejected: unknown[] = [
    // Unknown kinds and free paths.
    { kind: 'file', path: 'C:\\Users\\owner\\.npmrc' }, { kind: 'path', target: '../.env' }, { kind: 'env', name: 'DEPLOY_TOKEN' },
    { kind: 'gateway-key', file: 'gateway.txt' }, { kind: 'project-env', projectId: 'synthetic-project', name: 'DEPLOY_TOKEN', path: '.env' },
    // Path-like or malformed identifiers.
    { kind: 'project-env', projectId: '../synthetic', name: 'DEPLOY_TOKEN' },
    { kind: 'project-env', projectId: 'C:\\synthetic', name: 'DEPLOY_TOKEN' },
    { kind: 'project-env', projectId: 'synthetic/project', name: 'DEPLOY_TOKEN' },
    { kind: 'mcp', serverId: '../' + server, field: 'TOKEN' }, { kind: 'mcp', serverId: server, field: '../TOKEN' },
    { kind: 'mcp', serverId: server, field: 'TOKEN/../x' }, { kind: 'mcp', serverId: 'not-hex', field: 'TOKEN' },
    // Names outside the pattern.
    ...['deploy_token', 'A', '1TOKEN', 'TOKEN-1', 'TOKEN.TXT', 'C:\\TOKEN', '..\\TOKEN', 'TOKEN/X', 'A'.repeat(65), '']
      .map(name => ({ kind: 'project-env', projectId: 'synthetic-project', name })),
    // Reserved variables.
    ...['PATH', 'SYSTEMROOT', 'COMSPEC', 'PSMODULEPATH', 'PATHEXT', 'OEP_DATA_DIR', 'OEP_LITELLM_API_KEY', 'HTTP_PROXY',
      'HTTPS_PROXY', 'NO_PROXY', 'ALL_PROXY', 'GIT_SSH_COMMAND', 'NODE_OPTIONS', 'PYTHONPATH', 'TEMP', 'USERPROFILE', 'APPDATA']
      .map(name => ({ kind: 'project-env', projectId: 'synthetic-project', name })),
  ];
  for (const destination of rejected) {
    assert.equal(parseSecretRequest(request(destination)), undefined, JSON.stringify(destination));
    assert.equal(secretToolDefinition.validate(request(destination)), false, JSON.stringify(destination));
  }
  for (const input of [request({ kind: 'gateway-key' }, { value: 'x' }), { label, destination: { kind: 'gateway-key' } },
    request({ kind: 'gateway-key' }, { file: 'a.txt' }), { ...request({ kind: 'gateway-key' }), label: 'two\nlines' },
    { ...request({ kind: 'gateway-key' }), reason: 'x'.repeat(301) }, { ...request({ kind: 'gateway-key' }), label: ' ' }]) {
    assert.equal(parseSecretRequest(input), undefined, JSON.stringify(input));
  }
  // The project store refuses the same names even when called directly.
  const { store } = memoryStore();
  const secrets = new ProjectSecrets(store);
  assert.throws(() => secrets.save('synthetic-project', 'PATH', 'synthetic-value-123'), /名稱/);
  assert.throws(() => secrets.save('../x', 'DEPLOY_TOKEN', 'synthetic-value-123'));
  assert.throws(() => secrets.save('synthetic-project', 'DEPLOY_TOKEN', 'two\nlines'));
});

test('only paired web turns get oep_request_secret; Telegram, delegated, scheduled, agent-task and plugin-event turns never do', () => {
  assert.ok(brokerToolNames.includes(secretRequestTool));
  const base = { origin: 'web' as const, task: false, delegated: false, paired: true, available: true };
  assert.equal(grantsSecretEntry(base), true);
  assert.equal(grantsSecretEntry({ ...base, origin: 'channel' }), false, 'Telegram');
  assert.equal(grantsSecretEntry({ ...base, origin: 'delegation' }), false, 'delegated');
  assert.equal(grantsSecretEntry({ ...base, origin: 'schedule' }), false, 'scheduled');
  assert.equal(grantsSecretEntry({ ...base, delegated: true }), false, 'delegated web turn');
  assert.equal(grantsSecretEntry({ ...base, task: true }), false, 'agent-task, scheduled agent and plugin-event turns');
  assert.equal(grantsSecretEntry({ ...base, paired: false }), false, 'a turn without a current pairing');
  assert.equal(grantsSecretEntry({ ...base, available: false }), false);
  for (const agentID of ['main', 'synthetic-project']) {
    assert.equal(allowedModelTool(sessionPermissions({ origin: 'web', agentID, secretEntry: true }), secretRequestTool), true);
    assert.equal(allowedModelTool(sessionPermissions({ origin: 'web', agentID, secretEntry: false }), secretRequestTool), false);
    for (const origin of ['channel', 'delegation', 'schedule'] as const) {
      assert.equal(allowedModelTool(sessionPermissions({ origin, agentID, secretEntry: true }), secretRequestTool), false, origin);
    }
  }
});

test('a secret card belongs to the sending pairing, ends after 15 minutes, on unpairing or restart, and never holds the value', async () => {
  let now = Date.UTC(2026, 10, 29, 8);
  const audit: string[] = [];
  const marker = 'SYNTHETIC-SECRET-' + randomUUID();
  let paired = true;
  const proposals = new ChatProposals(async () => { throw new Error('unused'); }, () => {}, row => audit.push(JSON.stringify(row)), () => now);
  const conversation = randomUUID();
  const context = { owner: 'pairing-a', conversation, current: () => paired };
  const secret = (key = 'project-env:synthetic-project:DEPLOY_TOKEN') => ({ key, label, reason, target: { kind: 'project-env' },
    destination: { kind: 'project-env', project: 'Synthetic project', name: 'DEPLOY_TOKEN' } });
  const card = proposals.requestSecret(context, 'project-env', secret());
  assert.ok('requestId' in card && card.state === 'review_required');
  assert.deepEqual(card.secret, { label, reason, destination: { kind: 'project-env', project: 'Synthetic project', name: 'DEPLOY_TOKEN' } });
  assert.equal('target' in card.secret!, false, 'the parsed destination is not shown');
  // The same destination reuses the open card; only the sending pairing sees or reviews it.
  assert.equal((proposals.requestSecret(context, 'project-env', secret()) as { requestId: string }).requestId, card.requestId);
  assert.deepEqual(proposals.cards('pairing-b', conversation), []);
  assert.throws(() => proposals.review(card.requestId, 'pairing-b'), /request_expired/);
  const { continuation } = proposals.review(card.requestId, 'pairing-a');
  await assert.rejects(proposals.submitSecret(card.requestId, 'pairing-a', 'wrong', () => {}), /consent_required/);
  await assert.rejects(proposals.submitSecret(card.requestId, 'pairing-b', continuation, () => {}), /request_expired/);
  // A refused value keeps the card open; the error is the destination's own, without the value.
  await assert.rejects(proposals.submitSecret(card.requestId, 'pairing-a', continuation, () => {
    throw new SecretRetry(new Error('secret-value-invalid'));
  }), /secret-value-invalid/);
  let received: unknown;
  const waiting = proposals.waitSecret(card.requestId, AbortSignal.timeout(5000), 4000, 5);
  await proposals.submitSecret(card.requestId, 'pairing-a', continuation, target => { received = target; void marker; });
  assert.equal(await waiting, 'saved');
  assert.deepEqual(received, { kind: 'project-env' });
  assert.equal(proposals.cards('pairing-a', conversation).find(item => item.requestId === card.requestId)?.state, 'applied');
  await assert.rejects(proposals.submitSecret(card.requestId, 'pairing-a', continuation, () => {}), /request_expired/, 'no replay');

  // Cancel.
  const cancelled = proposals.requestSecret(context, 'gateway-key', secret('gateway-key')) as { requestId: string };
  const review = proposals.review(cancelled.requestId, 'pairing-a');
  await proposals.decline(cancelled.requestId, 'pairing-a', review.continuation);
  assert.equal(await proposals.waitSecret(cancelled.requestId, AbortSignal.timeout(1000), 100, 5), 'cancelled');

  // A bounded wait returns `waiting` while the card stays open.
  const open = proposals.requestSecret(context, 'mcp-credential', secret('mcp:x:TOKEN')) as { requestId: string };
  assert.equal(await proposals.waitSecret(open.requestId, AbortSignal.timeout(1000), 20, 5), 'waiting');
  // Fifteen minutes later the card is gone and the agent learns `expired`.
  now += 15 * 60_000;
  assert.equal(await proposals.waitSecret(open.requestId, AbortSignal.timeout(1000), 20, 5), 'expired');
  assert.equal(proposals.cards('pairing-a', conversation).some(item => item.requestId === open.requestId), false);

  // Unpairing ends an open card.
  const unpaired = proposals.requestSecret(context, 'mcp-credential', secret('mcp:y:TOKEN')) as { requestId: string };
  paired = false;
  assert.equal(await proposals.waitSecret(unpaired.requestId, AbortSignal.timeout(1000), 100, 5), 'expired');
  assert.deepEqual(proposals.requestSecret(context, 'project-env', secret('other')), { state: 'error', code: 'owner_ui_required' });
  paired = true;

  // Restart: cards live in memory. A new layer that recovers the audit has no open secret card.
  const pending = proposals.requestSecret(context, 'project-env', secret('restart')) as { requestId: string };
  const restarted = new ChatProposals(async () => { throw new Error('unused'); }, () => {}, () => {}, () => now);
  restarted.recover(audit);
  assert.equal(await restarted.waitSecret(pending.requestId, AbortSignal.timeout(1000), 100, 5), 'expired');
  assert.equal(restarted.cards('pairing-a', conversation).some(item => item.requestId === pending.requestId && item.state === 'review_required'), false);
  assert.equal(restarted.cards('pairing-a', conversation).find(item => item.requestId === card.requestId)?.state, 'applied');

  // The audit has enums and opaque IDs only: no value, label, reason, project or destination name.
  const log = audit.join('\n');
  for (const text of [marker, label, reason, 'Synthetic project', 'DEPLOY_TOKEN', continuation]) assert.equal(log.includes(text), false, text);
  assert.ok(audit.every(line => Object.keys(JSON.parse(line)).sort().join() ===
    'action,at,conversation,event,origin,requestId,schemaVersion,sourceType,state'));
});

test('the value and project secret routes enforce pairing, CSRF, Origin, a body bound and no query, and leak no value', {
  skip: process.platform !== 'win32',
}, async t => {
  mkdirSync('.phase0/tmp', { recursive: true });
  const root = mkdtempSync(join(process.cwd(), '.phase0/tmp', 'secret-entry-'));
  const fixtures = guardedFixtureDirectory('oep-secret-entry-');
  t.after(() => {
    rmSync(root, { recursive: true, force: true });
    rmSync(fixtures, { recursive: true, force: true });
  });
  const folder = join(fixtures, 'project');
  mkdirSync(folder);
  const marker = 'SYNTHETIC-SECRET-' + randomUUID();
  const markers: string[] = [];
  const runtime = {
    root, version: '2.3.2', alias: 'synthetic-api', gatewayCursor: () => 0, gatewaySince: () => [], aliases: ['synthetic-api'],
    builtInAliases: ['synthetic-api'], credentialsConfigured: true, aliasHealth: () => [{ alias: 'synthetic-api', healthy: true }],
    checkAliases: async () => true, setTurnBoundary: () => undefined, redact: (value: string) => value,
    addRedactionMarker: (value: string) => { markers.push(value); },
    endpoint: { request: async () => new Response(null, { status: 503 }) },
    client: { session: { create: async (input: object) => ({ ...input, id: randomUUID() }) }, message: { list: async () => ({ data: [] }) } },
  } as unknown as Runtime;
  const { values, store } = memoryStore();
  const app = await startAdapter(root, runtime, () => {}, false, undefined, undefined, undefined, undefined, undefined,
    { projectSecretStore: store });
  try {
    const url = new URL(app.pairURL());
    const origin = url.origin;
    const paired = await fetch(origin + '/api/pair', { method: 'POST', headers: { origin, 'content-type': 'application/json' },
      body: JSON.stringify({ ticket: new URLSearchParams(url.hash.slice(1)).get('pair') }) });
    const cookie = paired.headers.get('set-cookie')!.split(';')[0];
    const { csrf } = await paired.json();
    const headers = { cookie, origin, 'x-oep-csrf': csrf, 'content-type': 'application/json' };
    const post = (path: string, data: unknown, overrides: Record<string, string> = {}) => fetch(origin + path, {
      method: 'POST', headers: { ...headers, ...overrides }, body: typeof data === 'string' ? data : JSON.stringify(data) });
    const agents = await (await fetch(origin + '/api/agents', { headers })).json();
    const created = await post('/api/agents', { revision: agents.revision, name: 'Synthetic secret project',
      projectFolder: { path: folder, classification: 'unclassified', confirm: true } });
    assert.equal(created.status, 201, await created.clone().text());
    const project = (await created.json()).agent.id as string;

    const secretPath = '/api/chat-proposals/' + randomUUID() + '/secret';
    const payload = { continuation: randomUUID(), value: marker };
    for (const path of [secretPath, '/api/project-secrets']) {
      const data = path === secretPath ? payload : { project, action: 'replace', name: 'DEPLOY_TOKEN', value: marker };
      assert.equal((await post(path, data, { cookie: '' })).status, 401, 'pairing ' + path);
      assert.equal((await post(path, data, { 'x-oep-csrf': 'bad' })).status, 403, 'CSRF ' + path);
      assert.equal((await post(path, data, { 'x-oep-csrf': '' })).status, 403, 'CSRF ' + path);
      assert.equal((await post(path, data, { origin: 'http://example.invalid' })).status, 403, 'Origin ' + path);
      assert.equal((await post(path, data, { origin: '' })).status, 403, 'Origin ' + path);
      assert.equal((await post(path + '?value=' + marker, data)).status, 400, 'query ' + path);
      assert.equal((await post(path, JSON.stringify({ ...data, padding: 'x'.repeat(17 * 1024) }))).status, 413, 'body bound ' + path);
    }
    // A request ID without an open card for this pairing is refused before any value is handled.
    const unknown = await post(secretPath, payload);
    assert.equal(unknown.status, 409);
    assert.equal((await unknown.json()).errorDetail.code, 'proposal.request_expired');
    assert.equal((await post(secretPath, { ...payload, file: 'x' })).status, 400);
    assert.equal(values.size, 0);

    // Project secrets list names only; Replace changes an existing name; Remove deletes it.
    const list = async () => (await (await post('/api/project-secrets', { project, action: 'list' })).json()).names;
    assert.deepEqual(await list(), []);
    store.write(projectSecretTarget(project, 'DEPLOY_TOKEN'), 'synthetic-initial-value');
    assert.deepEqual(await list(), ['DEPLOY_TOKEN']);
    assert.equal((await post('/api/project-secrets', { project, action: 'replace', name: 'OTHER_TOKEN', value: marker })).status, 404);
    assert.equal((await post('/api/project-secrets', { project: 'missing-project', action: 'list' })).status, 404);
    const replaced = await post('/api/project-secrets', { project, action: 'replace', name: 'DEPLOY_TOKEN', value: marker });
    const replacedText = await replaced.text();
    assert.equal(replaced.status, 200);
    assert.equal(replacedText.includes(marker), false);
    assert.deepEqual(JSON.parse(replacedText), { names: ['DEPLOY_TOKEN'] });
    assert.equal(values.get(projectSecretTarget(project, 'DEPLOY_TOKEN')), marker, 'stored under the OEP-scoped target');
    assert.equal(values.get(`OEP/PROJECT/${project}/DEPLOY_TOKEN`), marker);
    assert.ok(markers.includes(marker), 'the value joined the redaction markers');
    assert.deepEqual(app.projectSecretEnvironment(project), { DEPLOY_TOKEN: marker });

    // The Doctor report and every file in the data folder stay free of the value.
    const report = await post('/api/doctor/v1/report', { areas: ['gateway', 'versions', 'mcp', 'settings'] });
    assert.equal(report.status, 200);
    assert.equal((await report.text()).includes(marker), false, 'Doctor report');
    for (const file of filesUnder(root)) assert.equal(readFileSync(file).includes(marker), false, file);

    assert.equal((await post('/api/project-secrets', { project, action: 'remove', name: 'DEPLOY_TOKEN' })).status, 200);
    assert.deepEqual(await list(), []);
    assert.deepEqual(app.projectSecretEnvironment(project), {});
  } finally { await app.close(); }
});
