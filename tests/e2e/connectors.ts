import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { mkdirSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { getCACertificates, setDefaultCACertificates } from 'node:tls';
import { startAdapter } from '../../apps/adapter/src/main.ts';
import { mcpOAuthStorage } from '../../apps/adapter/src/opencode/mcp-oauth-storage.ts';
import { connectorClientsFile } from '../../apps/adapter/src/runs/connector-settings.ts';
import type { CredentialEnvironment } from '../../apps/adapter/src/runs/custom-mcp-credentials.ts';
import { mcpOAuthCredentialName } from '../../apps/adapter/src/runs/custom-mcp-credentials.ts';
import { startRuntime } from '../../apps/launcher/src/runtime.ts';
import { until as poll } from '../../scripts/phase0/probe-http.ts';
import { sendRemoteMcp } from '../../scripts/windows/custom-mcp-remote.mjs';
import { syntheticConnectorServices } from '../fixtures/mcp/connectors.ts';
import { chromium } from './chromium.ts';
import { selectLocale } from './gui-locales.ts';
import { completion } from './synthetic-completion.ts';
import { dataDirectory } from './test-data.ts';
import en from '../../apps/web/src/i18n/en.js';

const zhTW = (await import('../../apps/web/src/i18n/zh-TW.js' as string)).default as Record<string, string>;

// 能力 → 連接器 (DECISIONS 2026-12-13 "Connectors") against synthetic HTTPS services: a dynamic-registration connector
// (Notion-like), a static company client from the company config (Google-like), GitHub's device flow, token storage,
// refresh and disconnect, grants, and the cards in Chromium in zh-TW and en.

const root = dataDirectory();
const profile = join(root, 'profile');
const serverRoot = join(root, 'fixture');
mkdirSync(profile);
mkdirSync(serverRoot);
const fixture = await syntheticConnectorServices(serverRoot);
setDefaultCACertificates([...getCACertificates('default'), fixture.certificate.cert]);
const values = new Map<string, string>();
const credentials: CredentialEnvironment = {
  readCredentials: (names) => Object.fromEntries(names.map((name) => [name, values.get(name)])),
  writeCredential(name, value) { if (value === null) values.delete(name); else values.set(name, value); },
};
const opened: string[] = [];
const openMcpBrowser = async (url: string) => { opened.push(url); };
const noSecrets = (content: string | Buffer, where: string) => {
  for (const secret of fixture.secrets) assert.ok(!content.includes(secret), 'Unexpected OAuth material in ' + where);
};
function scan(folder: string) {
  for (const entry of readdirSync(folder, { withFileTypes: true })) {
    if (entry.isSymbolicLink() || entry.name.startsWith('chromium') || entry.name === 'fixture') continue;
    const path = join(folder, entry.name);
    // The company config's Google desktop client (Google does not treat its secret as confidential; it is also in the
    // company installer). Checked separately: it holds only the client values.
    if (entry.isFile() && entry.name === connectorClientsFile) {
      noSecrets(readFileSync(path, 'utf8').replace(fixture.google.secret, ''), path);
      continue;
    }
    if (entry.isDirectory()) scan(path);
    else if (entry.isFile()) noSecrets(readFileSync(path), path);
  }
}
/** Polls like `until`, but a deadline names the step and the last card seen. */
let lastSeen: unknown;
let step = '';
async function until<T>(operation: () => Promise<T | undefined>, ms: number): Promise<T> {
  try { return await poll(operation, ms); }
  catch (error) { throw new Error(`Timed out at "${step}"; last state ${JSON.stringify(lastSeen)}`, { cause: error }); }
}
/** The system browser: follows the consent redirect to OEP's loopback callback. */
async function consent(url: string) {
  const response = await fetch(url, { signal: AbortSignal.timeout(10_000) });
  const text = await response.text();
  noSecrets(text, 'the sign-in page');
  return { status: response.status, text };
}

type Connector = { id: string; state: string; account?: string; userCode?: string; verificationUri?: string; serverId?: string;
  error?: string; scopes: string[]; needsRestart: boolean; configured: boolean };
type Snapshot = { connectors: Connector[]; workspaces: { id: string; assistantId: string; servers: string[] }[]; helpUrl: string };

let runtime: Awaited<ReturnType<typeof startRuntime>> | undefined;
let adapter: Awaited<ReturnType<typeof startAdapter>> | undefined;
let page: Awaited<ReturnType<typeof chromium>> | undefined;
try {
  const audit = join(root, 'audit');
  mkdirSync(audit);
  runtime = await startRuntime(audit, { url: 'http://example.invalid/v1', key: randomUUID(), alias: 'synthetic-connectors',
    isolatedJob: true, mcpCredentials: credentials, openMcpBrowser,
    remoteMcpTransport: (definition, message, session, headers, stop) =>
      sendRemoteMcp({ ...definition, localService: true }, message, session, headers, stop),
    fetch: async (_url, init) => {
      const { model } = JSON.parse(String(init?.body)) as { model: string };
      return completion(model, [{ role: 'assistant', content: 'Synthetic connectors reply' }], 'stop');
    },
  }, profile, []);
  adapter = await startAdapter(root, runtime, () => undefined, false, undefined, undefined, undefined, credentials, undefined,
    { connectors: { endpoints: fixture.endpoints } });

  const pair = new URL(adapter.pairURL());
  const paired = await fetch(pair.origin + '/api/pair', { method: 'POST', headers: { origin: pair.origin, 'Content-Type': 'application/json' },
    body: JSON.stringify({ ticket: new URLSearchParams(pair.hash.slice(1)).get('pair') }) });
  assert.equal(paired.status, 200);
  const cookie = paired.headers.get('set-cookie')!.split(';')[0];
  const { csrf } = await paired.json() as { csrf: string };
  const call = async (path: string, data?: object) => {
    const response = await fetch(pair.origin + path, data ? { method: 'POST',
      headers: { cookie, origin: pair.origin, 'x-oep-csrf': csrf, 'Content-Type': 'application/json' }, body: JSON.stringify(data) }
      : { headers: { cookie, origin: pair.origin } });
    const text = await response.text();
    noSecrets(text, path);
    return { status: response.status, data: text ? JSON.parse(text) : undefined };
  };
  const snapshot = async () => (await call('/api/connectors')).data as Snapshot;
  const connector = async (id: string) => (lastSeen = (await snapshot()).connectors.find((entry) => entry.id === id)!) as Connector;
  const act = (action: string, id: string) => call('/api/connectors', { action, id });

  // No company config: the Google cards wait for an administrator. GitHub uses OEP's own OAuth App client ID from
  // config/connectors.json (set 2026-12-16), and Notion and Atlassian need nothing.
  let state = await snapshot();
  assert.deepEqual(state.connectors.map(({ id, state: value }) => [id, value]), [
    ['gmail', 'not-configured'], ['google-calendar', 'not-configured'], ['github', 'not-connected'],
    ['atlassian', 'not-connected'], ['notion', 'not-connected']]);
  assert.match(state.helpUrl, /^https:\/\/github\.com\/[\w.-]+\/[\w.-]+\/blob\/main\/docs\/help\/usage\/connectors-admin\.md$/);
  const refused = await act('connect', 'gmail');
  assert.deepEqual([refused.status, refused.data.errorDetail?.code], [409, 'connector-not-configured']);
  assert.equal((await act('connect', 'unknown')).status, 404);
  assert.equal((await call('/api/settings/mcp/custom')).data.servers.length, 0, 'A refused connector saves nothing');

  // Dynamic client registration (Notion-like).
  step = 'Dynamic client registration (Notion-like).';
  opened.length = 0;
  const started = await act('connect', 'notion');
  assert.equal(started.status, 200, JSON.stringify(started.data));
  assert.equal(started.data.connectors.find(({ id }: Connector) => id === 'notion').state, 'pending');
  assert.equal(opened.length, 1);
  assert.equal(fixture.registrations.size, 1);
  assert.equal((await consent(opened[0])).status, 200);
  let notion = await until(async () => { const value = await connector('notion'); return value.state === 'connected' ? value : undefined; }, 15_000);
  assert.equal(notion.account, 'Synthetic Workspace');
  assert.equal(fixture.scopes.notion.at(-1), 'default');
  const mcpList = (await call('/api/settings/mcp/custom')).data;
  const notionServer = mcpList.servers.find((server: { id: string }) => server.id === notion.serverId);
  assert.equal(notionServer.connector, 'notion');
  assert.equal(notionServer.oauthStatus.state, 'signed-in');
  // A connector's address and OAuth settings follow its preset; MCP keeps tool switches and the test.
  step = "A connector's address and OAuth settings follow its preset; ";
  const update = await call('/api/settings/mcp/custom', { ...notionServer, action: 'update' });
  assert.deepEqual([update.status, update.data.errorDetail?.code], [409, 'connector-managed']);
  const probe = await call('/api/settings/mcp/test', { id: notion.serverId });
  assert.equal(probe.data.ok, true, JSON.stringify(probe.data));
  assert.deepEqual(probe.data.tools.map(({ name }: { name: string }) => name), ['notion-search']);
  // The synthetic services run on this computer, so the existing rule keeps them paused for assistants (localService);
  // the probe above is the connection check, as in the custom MCP OAuth test.

  // Grants: the same per-assistant switches as 能力 → MCP.
  step = 'Grants: the same per-assistant switches as 能力 → MCP.';
  state = await snapshot();
  const main = state.workspaces.find(({ assistantId }) => assistantId === 'main')!;
  assert.ok(main.servers.includes(notion.serverId!), 'A new remote server is granted to the main assistant, as in 能力 → MCP');
  const revoked = await call('/api/settings/mcp/custom', { action: 'grant', id: notion.serverId, workspace: main.id, enabled: false });
  assert.equal(revoked.status, 200, JSON.stringify(revoked.data));
  state = await snapshot();
  assert.ok(!state.workspaces.find(({ id }) => id === main.id)!.servers.includes(notion.serverId!));
  // The existing MCP rule is unchanged: a server on this computer (here the synthetic one) cannot be granted.
  const local = await call('/api/settings/mcp/custom', { action: 'grant', id: notion.serverId, workspace: main.id, enabled: true });
  assert.deepEqual([local.status, local.data.errorDetail?.code], [400, 'agent-mcp-invalid']);

  // The company config brings the Google client and a GitHub OAuth App client ID; no restart is needed.
  step = 'The company config brings the Google client and a GitHub OAu';
  writeFileSync(join(root, connectorClientsFile), JSON.stringify({ connectors: {
    google: { clientId: fixture.google.id, clientSecret: fixture.google.secret }, github: { clientId: fixture.github.id } } }));
  assert.deepEqual((await snapshot()).connectors.map(({ state: value }) => value),
    ['not-connected', 'not-connected', 'not-connected', 'not-connected', 'connected']);

  // Static client from the company config (Google-like): root issuer with a trailing slash, an ID token e-mail.
  step = 'Static client from the company config (Google-like): root is';
  opened.length = 0;
  assert.equal((await act('connect', 'gmail')).status, 200);
  const gmailServer = (await connector('gmail')).serverId!;
  assert.equal(JSON.parse(values.get(mcpOAuthCredentialName(gmailServer))!).id, fixture.google.id,
    'The company client is stored like a custom server’s client, in the credential store');
  assert.equal((await consent(opened[0])).status, 200);
  const gmail = await until(async () => { const value = await connector('gmail'); return value.state === 'connected' ? value : undefined; }, 15_000);
  assert.equal(gmail.account, 'person@example.invalid');
  assert.deepEqual(fixture.scopes.google.at(-1)!.split(' ').sort(), [...gmail.scopes].sort());
  assert.doesNotMatch(fixture.scopes.google.at(-1)!, /gmail\.(modify|send)|mail\.google\.com/, 'Only the preset scopes are requested');
  const gmailProbe = await call('/api/settings/mcp/test', { id: gmailServer });
  assert.deepEqual(gmailProbe.data.tools.map(({ name }: { name: string }) => name), ['search_threads', 'create_draft']);

  // GitHub: OAuth device flow with OEP's public client ID; no client secret anywhere.
  step = "GitHub: OAuth device flow with OEP's public client ID; no cl";
  opened.length = 0;
  assert.equal((await act('connect', 'github')).status, 200);
  let github = await connector('github');
  assert.deepEqual([github.state, github.userCode, github.verificationUri], ['pending', 'WDJB-MJHT', fixture.origin + '/login/device']);
  assert.deepEqual(opened, [fixture.origin + '/login/device']);
  assert.equal(fixture.scopes.github.at(-1), 'read:org repo');
  await until(async () => fixture.stats.devicePolls > 0 || undefined, 10_000);
  assert.equal((await connector('github')).state, 'pending', 'Waiting for the person keeps the sign-in open');
  fixture.approveDevices();
  github = await until(async () => { const value = await connector('github'); return value.state === 'connected' ? value : undefined; }, 15_000);
  assert.equal(github.account, 'synthetic-person');
  assert.ok(fixture.stats.userAgents > 0, 'GitHub API requests name a user agent');
  assert.equal((await call('/api/settings/mcp/test', { id: github.serverId })).data.ok, true);

  // A refused device sign-in ends the wait with an error; the next connect starts again.
  step = 'A refused device sign-in ends the wait with an error; the ne';
  assert.equal((await act('disconnect', 'github')).status, 200);
  assert.equal((await connector('github')).state, 'not-connected');
  assert.equal((await act('connect', 'github')).status, 200);
  fixture.approveDevices(false);
  github = await until(async () => { const value = await connector('github'); return value.state !== 'pending' ? value : undefined; }, 15_000);
  assert.deepEqual([github.state, github.error], ['not-connected', 'mcp-oauth-login']);

  // Expiring GitHub tokens: renewed with the public client ID; when GitHub insists on a secret, the card asks to sign in again.
  step = 'Expiring GitHub tokens: renewed with the public client ID; w';
  fixture.expiringDeviceTokens(true);
  assert.equal((await act('connect', 'github')).status, 200);
  fixture.approveDevices();
  github = await until(async () => { const value = await connector('github'); return value.state === 'connected' ? value : undefined; }, 15_000);
  const refreshes = fixture.stats.refreshes;
  assert.equal((await call('/api/settings/mcp/test', { id: github.serverId })).data.ok, true);
  assert.equal(fixture.stats.refreshes, refreshes + 1);
  assert.equal((await act('reconnect', 'github')).status, 200);
  fixture.refusePublicRefresh(true);
  fixture.approveDevices();
  await until(async () => (await connector('github')).state === 'connected' || undefined, 15_000);
  assert.equal((await call('/api/settings/mcp/test', { id: github.serverId })).data.ok, false);
  github = await connector('github');
  assert.deepEqual([github.state, github.error], ['expired', 'mcp-oauth-login-required']);
  fixture.refusePublicRefresh(false);
  fixture.expiringDeviceTokens(false);
  assert.equal((await act('reconnect', 'github')).status, 200);
  fixture.approveDevices();
  await until(async () => (await connector('github')).state === 'connected' || undefined, 15_000);

  // Token storage: protected on disk and readable again after a restart of the sign-in store; never in plain files.
  step = 'Token storage: protected on disk and readable again after a ';
  const storage = mcpOAuthStorage(root);
  for (const id of [notion.serverId!, gmailServer, github.serverId!]) assert.ok((storage.read(id) as { tokens?: object }).tokens);
  scan(root);

  // Disconnect: revokes where the service supports it, removes the server, its grants and its saved sign-in.
  step = 'Disconnect: revokes where the service supports it, removes t';
  const revocations = fixture.stats.revocations;
  assert.equal((await act('disconnect', 'notion')).status, 200);
  assert.equal(fixture.stats.revocations, revocations + 1);
  notion = await connector('notion');
  assert.deepEqual([notion.state, notion.serverId], ['not-connected', undefined]);
  assert.equal(storage.read(mcpList.servers[0].id), undefined);
  assert.ok(!(await call('/api/settings/mcp/custom')).data.servers.some(({ connector: owner }: { connector?: string }) => owner === 'notion'));
  assert.ok(!(await snapshot()).workspaces.some(({ servers }) => servers.includes(mcpList.servers[0].id)));
  console.log('Connectors verified: dynamic registration, company static client, GitHub device flow, refresh, expiry, grants, storage and disconnect.');

  // The cards in Chromium, keyboard only, in both languages at 390 px.
  step = 'The cards in Chromium, keyboard only, in both languages at 3';
  const browser = page = await chromium(join(root, 'chromium-connectors'));
  await browser.command('Emulation.setDeviceMetricsOverride', { width: 390, height: 844, deviceScaleFactor: 1, mobile: false });
  async function press(key: string, code: number) {
    for (const type of ['keyDown', 'keyUp']) await browser.command('Input.dispatchKeyEvent', { type, key,
      code: key === ' ' ? 'Space' : key, windowsVirtualKeyCode: code, ...(type === 'keyDown' && key === ' ' && { text: ' ' }) });
  }
  const focusAndPress = async (selector: string) => {
    await browser.evaluate(`document.querySelector(${JSON.stringify(selector)}).focus()`);
    await press(' ', 32);
  };
  await browser.command('Page.navigate', { url: adapter.pairURL() });
  await browser.ready("location.hash === '' && !document.querySelector('#open-capabilities').disabled", 30_000);
  await browser.evaluate('window.confirm = () => true');
  for (const [locale, say] of [['zh-TW', zhTW], ['en', en]] as const) {
    await selectLocale(browser, locale);
    await browser.evaluate("document.querySelector('#open-capabilities').click()");
    await browser.ready("document.querySelector('#capability-plugins').checkVisibility()");
    // Arrow keys move along the capability tabs to 連接器 / Connectors.
    await browser.evaluate("document.querySelector('#capability-mcp').focus()");
    await press('ArrowLeft', 37);
    assert.equal(await browser.evaluate('document.activeElement.id'), 'capability-connectors');
    await press('Enter', 13);
    await browser.ready("document.querySelector('#capability-connectors-panel').checkVisibility() && document.querySelectorAll('[data-connector]').length === 5");
    assert.equal(await browser.evaluate("document.querySelector('#capability-connectors').textContent"), say['connectors.tab']);
    const badge = (id: string) => browser.evaluate<string>(`document.querySelector('[data-connector="${id}"] [data-connector-badge]').textContent`);
    assert.equal(await badge('gmail'), say['connectors.state-connected-as'].replace('{account}', 'person@example.invalid'));
    assert.equal(await badge('github'), say['connectors.state-connected-as'].replace('{account}', 'synthetic-person'));
    assert.equal(await badge('notion'), say['connectors.state-not-connected']);
    assert.match(await browser.evaluate<string>("document.querySelector('[data-connector=\"gmail\"]').textContent"),
      new RegExp(say['connectors.gmail-description'].slice(0, 12)));
    assert.ok(await browser.evaluate<boolean>(`[...document.querySelectorAll('[data-connector]')].every(card =>
      card.getBoundingClientRect().right <= 390 && card.querySelector('.settings-actions button')?.checkVisibility())`));
    // Card titles in the page's language (1.0.63 field check: 「Google Calendar」 was not translated).
    assert.deepEqual(await browser.evaluate<string[]>("[...document.querySelectorAll('[data-connector] h3')].map(heading => heading.textContent)"),
      ['name-gmail', 'name-calendar', 'name-github', 'name-atlassian', 'name-notion'].map(key => say['connectors.' + key]));
    assert.equal(say['connectors.name-calendar'], locale === 'zh-TW' ? 'Google 日曆' : 'Google Calendar');
    // No device sign-in runs, so no 「等待你在 GitHub 授權…」 anywhere in the page (1.0.63 field check).
    assert.equal(await browser.evaluate<boolean>(`document.documentElement.textContent.includes(${JSON.stringify(say['issueReport.waiting'])})`), false);
    // A sign-in cancelled at the provider (1.0.63 field check on Jira and Notion): the server entry stays, and the card
    // says 未連線 with only 連線, neither 中斷連線 nor the agent switches.
    opened.length = 0;
    await focusAndPress('[data-connector="notion"] [data-connector-action="connect"]');
    await until(async () => opened[0], 15_000);
    await browser.ready(`document.querySelector('[data-connector="notion"] [data-connector-badge]').textContent === ${JSON.stringify(say['connectors.state-pending'])}`);
    await focusAndPress('[data-connector="notion"] [data-connector-action="cancel"]');
    await browser.ready(`document.querySelector('[data-connector="notion"] [data-connector-badge]').textContent === ${JSON.stringify(say['connectors.state-not-connected'])}`);
    assert.ok((await connector('notion')).serverId, 'the cancelled sign-in keeps the server entry');
    assert.deepEqual(await browser.evaluate<string[]>("[...document.querySelectorAll('[data-connector=\"notion\"] [data-connector-action]')].map(button => button.dataset.connectorAction)"),
      ['connect']);
    assert.equal(await browser.evaluate<number>("document.querySelectorAll('[data-connector=\"notion\"] details[data-server]').length"), 0);
    // Connect Notion from the keyboard; the browser sign-in finishes and the card follows it.
    opened.length = 0;
    await focusAndPress('[data-connector="notion"] [data-connector-action="connect"]');
    await until(async () => opened[0], 15_000);
    await browser.ready(`document.querySelector('[data-connector="notion"] [data-connector-badge]').textContent === ${JSON.stringify(say['connectors.state-pending'])}`);
    assert.equal(await browser.evaluate('document.activeElement.dataset.connectorAction'), 'cancel');
    assert.equal((await consent(opened[0])).status, 200);
    await browser.ready(`document.querySelector('[data-connector="notion"] [data-connector-badge]').textContent ===
      ${JSON.stringify(say['connectors.state-connected-as'].replace('{account}', 'Synthetic Workspace'))}`);
    assert.equal(await browser.evaluate<string>("document.querySelector('[data-connector=\"notion\"] details[data-server] summary').textContent"),
      say['connectors.grants']);
    noSecrets(await browser.evaluate<string>('document.documentElement.outerHTML'), 'the page');
    // The connected service is also in 能力 → MCP, marked as a connector's server.
    await browser.evaluate("document.querySelector('#capability-mcp').click()");
    await browser.ready(`[...document.querySelectorAll('#mcp-servers .mcp-card')].some(card => card.dataset.connectorServer === 'notion')`);
    await browser.evaluate("document.querySelector('#capability-connectors').click()");
    await browser.ready("document.querySelector('[data-connector=\"notion\"] [data-connector-action=\"disconnect\"]')");
    await focusAndPress('[data-connector="notion"] [data-connector-action="disconnect"]');
    await browser.ready(`document.querySelector('[data-connector="notion"] [data-connector-badge]').textContent === ${JSON.stringify(say['connectors.state-not-connected'])}`);
    assert.equal(await browser.evaluate('document.activeElement.dataset.connectorAction'), 'connect');
  }
  // Not configured: the Google cards point the administrator to the setup steps.
  step = 'Not configured: the Google cards point the administrator to ';
  writeFileSync(join(root, connectorClientsFile), JSON.stringify({ connectors: { github: { clientId: fixture.github.id } } }));
  assert.equal((await act('disconnect', 'gmail')).status, 200);
  assert.equal(values.has(mcpOAuthCredentialName(gmailServer)), false, 'The company client saved for Gmail goes with the connector');
  await browser.evaluate("document.querySelector('#capability-mcp').click()");
  await browser.evaluate("document.querySelector('#capability-connectors').click()");
  await browser.ready("document.querySelector('[data-connector=\"google-calendar\"] [data-connector-not-configured] a')");
  assert.equal(await browser.evaluate<string>("document.querySelector('[data-connector=\"google-calendar\"] [data-connector-not-configured] a').href"),
    state.helpUrl);
  assert.equal(await browser.evaluate<number>("document.querySelectorAll('[data-connector=\"gmail\"] [data-connector-action]').length"), 0);
  scan(root);
  console.log('Chromium verified the connector cards in zh-TW and en at 390 px with the keyboard.');
} finally {
  try { await adapter?.close(); }
  finally {
    adapter = undefined;
    try {
      if (runtime) {
        const result = await runtime.stop();
        assert.deepEqual([result.supervisorExit, result.childExit, result.orphans], [0, 0, 0]);
      }
    } finally {
      try { await page?.close(); }
      finally { await fixture.close(); }
    }
  }
}
