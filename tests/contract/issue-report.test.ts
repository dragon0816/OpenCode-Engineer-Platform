import assert from 'node:assert/strict';
import { createServer, type IncomingMessage, type Server } from 'node:http';
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { test } from 'node:test';
import { HttpError } from '../../apps/adapter/src/http/errors.ts';
import { deidentify, diagnosticsMarkdown, diagnosticsSummary, masks, type DiagnosticsSummary } from '../../apps/adapter/src/runs/issue-report-redaction.ts';
import { domainLabel, IssueReports, issueReportCredentialTarget, localNames, readIssueReportConfig, type IssueReportCredentials,
  type IssueReportOptions } from '../../apps/adapter/src/runs/issue-report.ts';

// Synthetic values only. Secret-looking strings are assembled at run time so the repository holds none.
const token = ['gh', 'o_', 'Synthetic', 'Token', '0123456789', 'abcdefghij'].join('');
const privateIp = ['10', '20', '30', '40'].join('.');
const internalHost = ['build-07', 'synthetic-corp', 'internal'].join('.');
const gatewayHost = ['llm-gw', 'example-company', 'com'].join('.');
const repository = 'synthetic-owner/synthetic-repo';

type Call = { method: string; url: string; headers: IncomingMessage['headers']; body: string };
type Reply = { status: number; body: unknown; headers?: Record<string, string> };

async function stub(route: (call: Call) => Reply) {
  const calls: Call[] = [];
  const server: Server = createServer((request, response) => {
    let body = '';
    request.setEncoding('utf8');
    request.on('data', chunk => { body += chunk; });
    request.on('end', () => {
      const call = { method: request.method ?? '', url: request.url ?? '', headers: request.headers, body };
      calls.push(call);
      const reply = route(call);
      response.writeHead(reply.status, { 'content-type': 'application/json', ...reply.headers });
      response.end(JSON.stringify(reply.body));
    });
  });
  await new Promise<void>(done => server.listen(0, '127.0.0.1', done));
  const address = server.address();
  assert.ok(address && typeof address === 'object');
  const base = `http://127.0.0.1:${address.port}`;
  return { calls, endpoints: { web: base + '/web', api: base + '/api' }, base,
    close: () => new Promise<void>(done => server.close(() => done())) };
}

function memoryCredentials(initial?: string) {
  let value = initial;
  const store: IssueReportCredentials & { value(): string | undefined } = {
    read: () => value, write: next => { value = next ?? undefined; }, value: () => value,
  };
  return store;
}

function fixture(endpoints: { web: string; api: string }, extra: Partial<IssueReportOptions> = {}) {
  const root = mkdtempSync(join(resolve(process.env.OEP_DATA_DIR!), 'issue-report-'));
  let now = Date.parse('2026-12-10T02:00:00Z');
  const credentials = memoryCredentials();
  const reports = new IssueReports({
    root, config: { repository, clientId: 'Iv1.synthetic00000000', configured: true }, credentials, endpoints,
    facts: () => ({ version: '1.0.58', edition: 'public' }),
    diagnostics: () => diagnosticsSummary(JSON.stringify({ diagnostics: [
      { area: 'gateway', status: 'degraded', reasonCodes: ['auth'], values: { configured: true, approved: 2 } },
      { area: 'versions', status: 'ok', reasonCodes: [], values: { oep: '1.0.58' } },
    ] }), JSON.stringify({ events: [{ area: 'mcp', minutesAgo: 3, code: 'broker-ready' }] }), ['terminal-timeout']),
    context: () => ({ userNames: ['synthuser'], hostNames: ['SYNTH-PC01'], gatewayHosts: [gatewayHost] }),
    now: () => now, ...extra,
  });
  return { root, reports, credentials, advance: (ms: number) => { now += ms; },
    cleanup: () => rmSync(root, { recursive: true, force: true }) };
}

const signal = () => new AbortController().signal;
async function code(promise: Promise<unknown>) {
  try { await promise; } catch (error) {
    assert.ok(error instanceof HttpError, String(error));
    return { code: error.detail.code, status: error.status };
  }
  assert.fail('Expected a failure');
}

test('de-identification masks people, computers, addresses, secrets, credential and company names', () => {
  const input = [
    'Saved to C:\\Users\\synthuser\\AppData\\Local\\OEP\\data\\run.log and \\\\fileserver\\share\\team\\notes.txt',
    `Machine SYNTH-PC01 and DESKTOP-AB12CD3 signed in as CONTOSO\\synthuser at ${internalHost}`,
    `Gateway https://${gatewayHost}/v1 also bare ${gatewayHost} and ${privateIp}:4000 and fe80::1ff:fe23:4567:890a`,
    'Mail synth.person@example.org opened www.example.org/path',
    `Token ${token} and Authorization: Bearer abcdefghijklmnopqrstuvwxyz012345 and api_key=SyntheticValue99`,
    'Credential OEP/Gateway/api-key and OEP_LITELLM_API_KEY in Credential Manager',
    'Works at Contoso Technologies Inc. and 範例科技股份有限公司 with Fabrikam Ltd',
    'Version 1.0.57 at 10:30:45 and step mcp/broker-ready stays readable',
  ].join('\n');
  const output = deidentify(input, { userNames: ['synthuser'], hostNames: ['SYNTH-PC01'], gatewayHosts: [gatewayHost],
    redact: text => text.replaceAll('SyntheticValue99', '[redacted]') });
  for (const leaked of ['synthuser', 'AppData', 'fileserver', 'SYNTH-PC01', 'DESKTOP-AB12CD3', 'CONTOSO', internalHost, gatewayHost,
    privateIp, 'fe80', 'synth.person', 'example.org', token, 'abcdefghijklmnopqrstuvwxyz012345', 'SyntheticValue99',
    'OEP/Gateway', 'OEP_LITELLM_API_KEY', 'Contoso', '範例科技', 'Fabrikam']) {
    assert.ok(!output.includes(leaked), `${leaked} leaked: ${output}`);
  }
  for (const marker of [masks.path, masks.user, masks.host, masks.ip, masks.url, masks.email, masks.secret, masks.credential,
    masks.company, masks.gateway]) assert.ok(output.includes(marker), `${marker} missing: ${output}`);
  assert.match(output, /Version 1\.0\.57 at 10:30:45 and step mcp\/broker-ready stays readable/);
});

test('the diagnostics summary carries only allow-listed fields and never raw text', () => {
  const credentialed = ['https:', '//owner:', 'pw@', internalHost, '/x'].join('');
  const summary = diagnosticsSummary(JSON.stringify({ diagnostics: [
    { area: 'gateway', status: 'degraded', reasonCodes: ['auth', credentialed, 'C:\\Users\\synthuser'],
      values: { configured: true, approved: 3, latency: 'under-1s', note: 'free text with spaces', url: credentialed,
        'bad key': 1, negative: -4, path: 'C:\\Users\\synthuser\\x' },
      items: [{ status: 'unavailable', reasonCodes: ['timeout'], values: { secret: token } }] },
    { area: 'versions', status: 'ok', values: { oep: '1.0.58' } },
    { area: 'search', status: 'unknown', values: {} },
    { area: 'C:\\evil', status: 'ok' },
  ], extra: 'dropped' }), JSON.stringify({ events: [
    { area: 'mcp', minutesAgo: 5, code: 'broker-ready' },
    { area: 'mcp', minutesAgo: 1, code: 'contains space' },
    { area: 'mcp', minutesAgo: -1, code: 'verified' },
  ] }), ['terminal-timeout', 'C:\\Users\\synthuser\\log.txt', 'project-file-busy', 'not-a-known-code']);
  assert.deepEqual(summary, {
    schemaVersion: 1, oepVersion: '1.0.58',
    areas: [
      { area: 'gateway', status: 'degraded', failureClasses: ['auth', 'timeout'], counts: { approved: 3, unavailableItems: 1 },
        states: { configured: 'true', latency: 'under-1s' } },
      { area: 'versions', status: 'ok', failureClasses: [], counts: {}, states: { oep: '1.0.58' } },
    ],
    recentSteps: [{ area: 'mcp', step: 'broker-ready', minutesAgo: 5 }],
    recentErrorCodes: ['terminal-timeout', 'project-file-busy'],
  });
  const text = diagnosticsMarkdown(summary);
  assert.match(text, /gateway: degraded; failure classes auth, timeout/);
  for (const leaked of ['synthuser', token, internalHost, 'free text']) assert.ok(!text.includes(leaked));
});

test('the client ID comes from config, a placeholder means not configured, and the credential is scoped to the data root', () => {
  const folder = mkdtempSync(join(resolve(process.env.OEP_DATA_DIR!), 'issue-config-'));
  try {
    const shipped = readIssueReportConfig(new URL('../../config/issue-report.json', import.meta.url).pathname.replace(/^\/(\w:)/, '$1'));
    // OEP's GitHub OAuth App (2026-12-16); its client ID is public. A placeholder still means not configured (below).
    assert.equal(shipped.configured, true);
    assert.match(shipped.clientId, /^(Ov23[A-Za-z0-9]{16}|[0-9a-f]{20})$/);
    assert.equal(shipped.repository, 'dragon0816/OpenCode-Engineer-Platform');
    assert.equal(readIssueReportConfig(join(folder, 'missing.json')).configured, false);
    writeFileSync(join(folder, 'placeholder.json'), JSON.stringify({ repository: 'dragon0816/OpenCode-Engineer-Platform', clientId: 'SET-GITHUB-OAUTH-APP-CLIENT-ID' }));
    assert.equal(readIssueReportConfig(join(folder, 'placeholder.json')).configured, false);
    assert.match(issueReportCredentialTarget('C:\\data\\one'), /^OEP\/GitHubIssues\/[a-f0-9]{16}$/);
    assert.notEqual(issueReportCredentialTarget('C:\\data\\one'), issueReportCredentialTarget('C:\\data\\two'));
  } finally { rmSync(folder, { recursive: true, force: true }); }
});

test('device flow: code, waits for the interval, slow_down, then stores the token and login', async () => {
  let polls = 0;
  const github = await stub(call => {
    if (call.url === '/web/login/device/code') {
      return { status: 200, body: { device_code: 'synthetic-device', user_code: 'ABCD-1234', verification_uri: github.endpoints.web + '/login/device',
        interval: 5, expires_in: 900 } };
    }
    if (call.url === '/web/login/oauth/access_token') {
      polls++;
      if (polls === 1) return { status: 200, body: { error: 'authorization_pending' } };
      if (polls === 2) return { status: 200, body: { error: 'slow_down' } };
      return { status: 200, body: { access_token: token, token_type: 'bearer', scope: 'public_repo' } };
    }
    if (call.url === '/api/user') return { status: 200, body: { login: 'synthetic-login' } };
    return { status: 404, body: {} };
  });
  const { reports, credentials, advance, cleanup } = fixture(github.endpoints);
  try {
    const flow = await reports.handle('sign-in', {}, 'owner', signal());
    assert.deepEqual(flow, { userCode: 'ABCD-1234', verificationUri: github.endpoints.web + '/login/device', interval: 5, expiresIn: 900 });
    const start = github.calls[0];
    assert.equal(new URLSearchParams(start.body).get('scope'), 'public_repo');
    assert.equal(new URLSearchParams(start.body).get('client_id'), 'Iv1.synthetic00000000');
    // Earlier than the interval: answered without calling GitHub.
    assert.deepEqual(await reports.handle('sign-in/poll', {}, 'owner', signal()), { state: 'pending', interval: 5 });
    assert.equal(github.calls.length, 1);
    advance(5000);
    assert.deepEqual(await reports.handle('sign-in/poll', {}, 'owner', signal()), { state: 'pending', interval: 5 });
    advance(5000);
    assert.deepEqual(await reports.handle('sign-in/poll', {}, 'owner', signal()), { state: 'pending', interval: 10 });
    advance(10_000);
    assert.deepEqual(await reports.handle('sign-in/poll', {}, 'owner', signal()), { state: 'signed-in', login: 'synthetic-login' });
    const grant = github.calls.find(call => call.url === '/web/login/oauth/access_token')!;
    assert.equal(new URLSearchParams(grant.body).get('grant_type'), 'urn:ietf:params:oauth:grant-type:device_code');
    assert.equal(github.calls.find(call => call.url === '/api/user')!.headers.authorization, 'Bearer ' + token);
    assert.deepEqual(JSON.parse(credentials.value()!), { token, login: 'synthetic-login' });
    const status = await reports.handle('status', {}, 'owner', signal());
    assert.deepEqual(status, { configured: true, repository, signedIn: true, login: 'synthetic-login', reports: [] });
    assert.deepEqual(await reports.handle('sign-out', {}, 'owner', signal()), { signedIn: false });
    assert.equal(credentials.value(), undefined);
  } finally { cleanup(); await github.close(); }
});

test('preview: model rewrite is de-identified, the template keeps the text, a feature request has no diagnostics', async () => {
  const github = await stub(() => ({ status: 404, body: {} }));
  const seen: unknown[] = [];
  const model = fixture(github.endpoints, { rewrite: async (_prompt, input) => {
    seen.push(input);
    return { content: '```json\n' + JSON.stringify({ title: 'Reply stays at Thinking on SYNTH-PC01', summary: 'The reply never finishes.',
      steps: ['Open a chat', 'Press Send'], expected: 'A reply appears.', actual: `Spinner forever; log in C:\\Users\\synthuser\\x.log` }) + '\n```' };
  } });
  const template = fixture(github.endpoints, { rewrite: () => undefined });
  const failing = fixture(github.endpoints, { rewrite: async () => ({ failure: 'unavailable' }) });
  try {
    const description = 'After Send the reply stays at Thinking. Gateway ' + gatewayHost + ' user synthuser';
    const bug = await model.reports.handle('preview', { type: 'bug', description, locale: 'en' }, 'o', signal()) as Record<string, string | boolean>;
    assert.equal(bug.rewrite, 'model');
    assert.equal(bug.diagnostics, true);
    assert.equal(bug.title, 'Bug: Reply stays at Thinking on [host]');
    assert.deepEqual(seen, [{ type: 'bug', report: 'After Send the reply stays at Thinking. Gateway [gateway] user [user]' }]);
    const body = String(bug.body);
    for (const heading of ['## Summary', '## Steps to reproduce', '1. Open a chat', '## Expected behaviour', '## Actual behaviour',
      '## Original description', '## Environment', '- OEP version: 1.0.58', '- Edition: public', '- App language: en',
      '## Diagnostics (de-identified)', 'gateway: degraded; failure classes auth', 'mcp/broker-ready', 'terminal-timeout']) {
      assert.ok(body.includes(heading), heading);
    }
    assert.match(body, /- Windows: \S/);
    for (const leaked of ['synthuser', 'SYNTH-PC01', gatewayHost]) assert.ok(!body.includes(leaked), leaked);

    for (const fallback of [template, failing]) {
      const result = await fallback.reports.handle('preview', { type: 'bug', description: 'Line one\nLine two', locale: 'zh-TW' }, 'o', signal()) as
        Record<string, string | boolean>;
      assert.equal(result.rewrite, 'template');
      assert.equal(result.title, 'Bug: Line one');
      assert.ok(String(result.body).includes('## Summary\nLine one\nLine two\n'));
      assert.ok(String(result.body).includes('- App language: zh-TW'));
    }
    const feature = await template.reports.handle('preview', { type: 'feature', description: 'Please add dark mode', locale: 'en' }, 'o', signal()) as
      Record<string, string | boolean>;
    assert.equal(feature.diagnostics, false);
    assert.equal(feature.title, 'Feature: Please add dark mode');
    assert.ok(String(feature.body).includes('## Problem\nPlease add dark mode'));
    assert.ok(!String(feature.body).includes('Diagnostics'));
    assert.deepEqual(await code(template.reports.handle('preview', { type: 'other', description: 'x', locale: 'en' }, 'o', signal())),
      { code: 'issue-report-invalid', status: 400 });
  } finally { model.cleanup(); template.cleanup(); failing.cleanup(); await github.close(); }
});

test('send files exactly the previewed title and body and records only the link and time', async () => {
  const github = await stub(call => call.url === `/api/repos/${repository}/issues` && call.method === 'POST'
    ? { status: 201, body: { number: 42, html_url: `${github.endpoints.web}/${repository}/issues/42`, title: 'echo', body: 'echo' } }
    : { status: 404, body: {} });
  const { root, reports, credentials, cleanup } = fixture(github.endpoints);
  try {
    assert.deepEqual(await code(reports.handle('send', { type: 'bug', title: 'T', body: 'B' }, 'o', signal())),
      { code: 'issue-report-not-signed-in', status: 401 });
    credentials.write(JSON.stringify({ token, login: 'synthetic-login' }));
    const created = await reports.handle('send', { type: 'feature', title: '  Edited title ', body: 'Edited body\n' }, 'o', signal());
    assert.deepEqual(created, { url: `${github.endpoints.web}/${repository}/issues/42`, number: 42 });
    const call = github.calls.at(-1)!;
    assert.deepEqual(JSON.parse(call.body), { title: 'Edited title', body: 'Edited body\n', labels: ['enhancement'] });
    assert.equal(call.headers.authorization, 'Bearer ' + token);
    assert.equal(call.headers.accept, 'application/vnd.github+json');
    assert.equal(call.headers['x-github-api-version'], '2022-11-28');
    const history = JSON.parse(readFileSync(join(root, 'issue-reports.json'), 'utf8'));
    assert.deepEqual(history, { schemaVersion: 1, reports: [{ url: created.url, number: 42, createdAt: '2026-12-10T02:00:00.000Z' }] });
    assert.deepEqual((await reports.handle('status', {}, 'o', signal()) as unknown as { reports: unknown[] }).reports, history.reports);
  } finally { cleanup(); await github.close(); }
});

test('GitHub failures map to stable codes; an expired token is forgotten; offline is detected', async () => {
  let reply: Reply = { status: 500, body: {} };
  const github = await stub(() => reply);
  const { reports, credentials, cleanup } = fixture(github.endpoints);
  const send = () => reports.handle('send', { type: 'bug', title: 'T', body: 'B' }, 'o', signal());
  const signIn = () => reports.handle('sign-in', {}, 'o', signal());
  try {
    const cases: [Reply, string, number][] = [
      [{ status: 410, body: { message: 'Issues are disabled for this repo' } }, 'issue-report-issues-disabled', 410],
      [{ status: 403, body: { message: 'API rate limit exceeded' }, headers: { 'x-ratelimit-remaining': '0' } }, 'issue-report-rate-limited', 429],
      [{ status: 429, body: {} }, 'issue-report-rate-limited', 429],
      [{ status: 403, body: { message: 'You have exceeded a secondary rate limit' } }, 'issue-report-rate-limited', 429],
      [{ status: 404, body: { message: 'Not Found' } }, 'issue-report-repository-unavailable', 403],
      [{ status: 500, body: { message: 'boom' } }, 'issue-report-github-failed', 502],
      [{ status: 201, body: { number: 1, html_url: 'https://elsewhere.example/x' } }, 'issue-report-github-failed', 502],
    ];
    for (const [next, expected, status] of cases) {
      credentials.write(JSON.stringify({ token, login: 'synthetic-login' }));
      reply = next;
      assert.deepEqual(await code(send()), { code: expected, status }, expected);
    }
    reply = { status: 401, body: { message: 'Bad credentials' } };
    assert.deepEqual(await code(send()), { code: 'issue-report-token-expired', status: 401 });
    assert.equal(credentials.value(), undefined);
    assert.equal((await reports.handle('status', {}, 'o', signal()) as unknown as { signedIn: boolean }).signedIn, false);

    reply = { status: 200, body: { error: 'device_flow_disabled' } };
    assert.deepEqual(await code(signIn()), { code: 'issue-report-device-flow-disabled', status: 409 });
    reply = { status: 200, body: { error: 'incorrect_client_credentials' } };
    assert.deepEqual(await code(signIn()), { code: 'issue-report-not-configured', status: 409 });
    reply = { status: 200, body: { device_code: 'd', user_code: 'WXYZ-9876', verification_uri: 'https://phishing.example/login/device', interval: 5 } };
    assert.deepEqual(await code(signIn()), { code: 'issue-report-github-failed', status: 502 });

    for (const [error, expected, status] of [['access_denied', 'issue-report-sign-in-denied', 403], ['expired_token', 'issue-report-sign-in-expired', 410]] as const) {
      reply = { status: 200, body: { device_code: 'd', user_code: 'WXYZ-9876', verification_uri: github.endpoints.web + '/login/device', interval: 1 } };
      await signIn();
      reply = { status: 200, body: { error } };
      await new Promise(done => setTimeout(done, 0));
      const late = fixtureClockSkip(reports);
      assert.deepEqual(await code(late), { code: expected, status });
    }
  } finally { cleanup(); await github.close(); }

  const unconfigured = fixture(github.endpoints, { config: { repository, clientId: 'SET-GITHUB-OAUTH-APP-CLIENT-ID', configured: false } });
  try {
    assert.deepEqual(await code(unconfigured.reports.handle('sign-in', {}, 'o', signal())), { code: 'issue-report-not-configured', status: 409 });
  } finally { unconfigured.cleanup(); }

  // The stub is closed: nothing listens on its port any more.
  const offline = fixture(github.endpoints);
  try {
    offline.credentials.write(JSON.stringify({ token, login: 'synthetic-login' }));
    assert.deepEqual(await code(offline.reports.handle('send', { type: 'bug', title: 'T', body: 'B' }, 'o', signal())),
      { code: 'issue-report-offline', status: 503 });
    assert.deepEqual(await code(offline.reports.handle('sign-in', {}, 'o', signal())), { code: 'issue-report-offline', status: 503 });
  } finally { offline.cleanup(); }
});

// The poll right after start waits for the interval; this fixture's clock is fixed, so poll through a fresh owner time.
function fixtureClockSkip(reports: IssueReports) {
  const pending = (reports as unknown as { pending: Map<string, { next: number }> }).pending.get('o');
  if (pending) pending.next = 0;
  return reports.handle('sign-in/poll', {}, 'o', signal());
}

test('the token is never in a response, an error, a log line or a file OEP writes', async () => {
  const github = await stub(call => {
    if (call.url === '/web/login/device/code') return { status: 200, body: { device_code: 'dc', user_code: 'ABCD-1234', verification_uri: github.endpoints.web + '/login/device', interval: 1 } };
    if (call.url === '/web/login/oauth/access_token') return { status: 200, body: { access_token: token } };
    if (call.url === '/api/user') return { status: 200, body: { login: 'synthetic-login' } };
    if (call.url.endsWith('/issues')) return { status: 401, body: { message: 'Bad credentials ' + token } };
    return { status: 404, body: {} };
  });
  const { root, reports, advance, cleanup } = fixture(github.endpoints, { rewrite: async () => ({ content: `{"title":"${token}"}` }) });
  const logged: string[] = [];
  const originals = { log: console.log, error: console.error, warn: console.warn, info: console.info };
  const stdout = process.stdout.write.bind(process.stdout);
  const stderr = process.stderr.write.bind(process.stderr);
  for (const name of ['log', 'error', 'warn', 'info'] as const) console[name] = (...args: unknown[]) => { logged.push(args.map(String).join(' ')); };
  process.stdout.write = ((chunk: string | Uint8Array, ...rest: never[]) => { logged.push(String(chunk)); return stdout(chunk, ...rest); }) as typeof process.stdout.write;
  process.stderr.write = ((chunk: string | Uint8Array, ...rest: never[]) => { logged.push(String(chunk)); return stderr(chunk, ...rest); }) as typeof process.stderr.write;
  const outputs: string[] = [];
  const run = async (action: string, input: Record<string, unknown> = {}) => {
    try { outputs.push(JSON.stringify(await reports.handle(action, input, 'o', signal()))); }
    catch (error) { outputs.push(String(error), JSON.stringify((error as HttpError).detail ?? {}), (error as Error).stack ?? ''); }
  };
  try {
    await run('sign-in');
    advance(1000);
    await run('sign-in/poll');
    await run('status');
    await run('preview', { type: 'bug', description: 'Synthetic ' + token, locale: 'en' });
    await run('send', { type: 'bug', title: 'T', body: 'B' });
    await run('status');
  } finally {
    Object.assign(console, originals);
    process.stdout.write = stdout;
    process.stderr.write = stderr;
  }
  try {
    assert.ok(outputs.some(output => output.includes('signed-in')));
    for (const text of [...outputs, ...logged]) assert.ok(!text.includes(token), 'token leaked: ' + text.slice(0, 200));
    for (const file of readdirSync(root, { recursive: true, encoding: 'utf8' })) {
      try { assert.ok(!readFileSync(join(root, file), 'utf8').includes(token), file); } catch (error) {
        if ((error as NodeJS.ErrnoException).code !== 'EISDIR') throw error;
      }
    }
  } finally { cleanup(); await github.close(); }
});

// Review probes (DECISIONS addendum 2026-12-10 "issue report redaction hardening"): each input passed through unchanged before.
const backslash = String.fromCharCode(92);
const hex20 = ['0123456789', 'abcdef0123'].join('');
const shortKey = ['sk', '1234abcd'].join('-');
const probes: { input: string; expected: string }[] = [
  { input: 'host FILESRV01 and RFLAB-PC7 and buildbox', expected: 'host [host] and [host] and buildbox' },
  { input: ['acme', 'jdoe'].join(backslash), expected: ['[host]', '[user]'].join(backslash) },
  { input: ['ACME', 'jdoe'].join(backslash), expected: ['[host]', '[user]'].join(backslash) },
  { input: 'intranet:8080/x', expected: '[host]/x' },
  { input: 'jira.acme:8443', expected: '[host]' },
  { input: 'nas01.acme.priv', expected: '[host]' },
  { input: 'db.acme.xyz', expected: '[host]' },
  { input: 'api.acme.ru', expected: '[host]' },
  { input: 'key: abcd1234efgh5678', expected: 'key: [secret]' },
  { input: 'pwd hunter2', expected: 'pwd [secret]' },
  { input: '密碼是 Hunter2', expected: '密碼是 [secret]' },
  { input: '金鑰: Abc123xyz', expected: '金鑰: [secret]' },
  { input: '口令為 opensesame9', expected: '口令為 [secret]' },
  { input: 'token=abc123', expected: 'token=[secret]' },
  { input: shortKey, expected: '[secret]' },
  { input: `key ${hex20}`, expected: 'key [secret]' },
  { input: `hash ${hex20} end`, expected: 'hash [secret] end' },
  { input: `Gateway https://${gatewayHost}/v1 and bare ${gatewayHost}`, expected: 'Gateway [url] and bare [gateway]' },
];

test('review probes: host, account and secret shapes that passed through are masked', () => {
  for (const { input, expected } of probes) {
    assert.equal(deidentify(input, { gatewayHosts: [gatewayHost] }), expected, input);
  }
});

test('ordinary words, file names, short Git SHAs and technical terms stay readable (accepted over-masking is documented)', () => {
  const readable = 'e.g. open index.html and main.ts:12 at line:40, commit 1a2b3c4d, UTF-8, SHA-256, IPV6, WIN11, zh-TW, ' +
    'token expired, the key point, password field, 10:30:45, v1.0.57, Node.js, README.md, store.agentList and buildbox';
  assert.equal(deidentify(readable), readable);
  // Accepted over-masking: a lower-case dotted identifier reads like a host name.
  assert.equal(deidentify('runtime.alias'), '[host]');
  // A mask is never matched again by a known name.
  assert.equal(deidentify('[host] at host', { companyNames: ['host'] }), '[host] at [company]');
});

test('the diagnostics keep only Doctor allow-listed values: computer and account names injected anywhere are dropped', () => {
  const injected = ['FILESRV01', 'jdoe', 'RFLAB'];
  const summary = diagnosticsSummary(JSON.stringify({ diagnostics: [
    { area: 'gateway', status: 'degraded', reasonCodes: ['auth', 'FILESRV01', 'RFLAB'],
      values: { configured: true, latency: 'FILESRV01', builtinState: 'jdoe', handoffStage: 'RFLAB', host: 'FILESRV01', account: 'jdoe' },
      items: [{ status: 'degraded', reasonCodes: ['jdoe', 'timeout'] }] },
    { area: 'helpers', status: 'ok', values: { provider: 'RFLAB', version: 'jdoe', installation: 'detected' } },
    { area: 'FILESRV01', status: 'ok', values: { configured: true } },
  ] }), JSON.stringify({ events: [
    { area: 'mcp', minutesAgo: 1, code: 'jdoe' }, { area: 'maintenance', minutesAgo: 2, code: 'RFLAB' },
    { area: 'FILESRV01', minutesAgo: 3, code: 'verified' }, { area: 'mcp', minutesAgo: 4, code: 'verified' },
  ] }), ['jdoe', 'terminal-timeout']);
  assert.deepEqual(summary.areas, [
    { area: 'gateway', status: 'degraded', failureClasses: ['auth', 'timeout'], counts: { degradedItems: 1 }, states: { configured: 'true' } },
    { area: 'helpers', status: 'ok', failureClasses: [], counts: {}, states: { installation: 'detected' } },
  ]);
  assert.deepEqual(summary.recentSteps, [{ area: 'mcp', step: 'verified', minutesAgo: 4 }]);
  // The second layer re-checks a summary that did not come from `diagnosticsSummary`.
  const forged: DiagnosticsSummary = { schemaVersion: 1, oepVersion: 'jdoe', recentErrorCodes: ['jdoe', 'terminal-timeout'],
    areas: [{ area: 'gateway', status: 'jdoe', failureClasses: ['FILESRV01', 'auth'], counts: { approved: 2, RFLAB: 3 },
      states: { latency: 'FILESRV01', configured: 'true', host: 'jdoe' } }, { area: 'RFLAB', status: 'ok', failureClasses: [], counts: {}, states: {} }],
    recentSteps: [{ area: 'mcp', step: 'jdoe', minutesAgo: 1 }, { area: 'mcp', step: 'verified', minutesAgo: 2 }] };
  const text = diagnosticsMarkdown(forged, { userNames: ['jdoe'] });
  for (const value of injected) assert.ok(!text.includes(value), `${value} leaked: ${text}`);
  assert.match(text, /gateway: unknown; failure classes auth; counts approved=2; states configured=true/);
  assert.match(text, /mcp\/verified \(2 min ago\)/);
  assert.match(text, /Recent error codes: terminal-timeout/);
});

test('company names come from what OEP knows locally; a source that fails is skipped and no key is read', () => {
  const home = mkdtempSync(join(resolve(process.env.OEP_DATA_DIR!), 'issue-gateway-'));
  try {
    writeFileSync(join(home, 'gateway.json'), JSON.stringify({ port: 4000, upstream: 'https://llm.synthcorp.com.tw/v1', secrets_file: 'x' }));
    const names = localNames({
      gatewayUrls: () => ['https://gw.fabrikam-labs.com/v1', 'http://127.0.0.1:4000/v1', undefined, 'not a url'],
      companyGatewayHome: home,
      knowledgeNames: () => ['Synthetic Radar KB', 'Customer Alpha'],
      projectNames: () => { throw new Error('unreadable'); },
      agentNames: () => ['Project Zephyr'],
      env: { USERDOMAIN: 'SYNTHDOM', COMPUTERNAME: 'SYNTH-PC01', USERDNSDOMAIN: ['SYNTHDOM', 'EXAMPLE'].join('.') },
    });
    assert.deepEqual(names.gatewayHosts, ['gw.fabrikam-labs.com', 'llm.synthcorp.com.tw']);
    assert.deepEqual(names.companyNames, ['fabrikam-labs', 'synthcorp', 'SYNTHDOM', 'Synthetic Radar KB', 'Customer Alpha', 'Project Zephyr']);
    // A workgroup computer reports its own name as the domain: that is a host name, not a company.
    assert.deepEqual(localNames({ env: { USERDOMAIN: 'SYNTH-PC01', COMPUTERNAME: 'SYNTH-PC01' } }).companyNames, []);
    assert.equal(domainLabel('api.openai.com'), undefined);
    assert.equal(domainLabel(['198', '51', '100', '7'].join('.')), undefined);
    const output = deidentify('Synthetic Radar KB for customer alpha via synthcorp at SYNTHDOM, 合作專案 Project Zephyr',
      { ...names, companyNames: [...names.companyNames!, '合作'] });
    for (const leaked of ['Synthetic Radar', 'alpha', 'synthcorp', 'SYNTHDOM', 'Zephyr', '合作']) assert.ok(!output.includes(leaked), `${leaked}: ${output}`);
  } finally { rmSync(home, { recursive: true, force: true }); }
});

test('a failed /user keeps the live token and asks again later; a rejected token is forgotten', async () => {
  let user: Reply = { status: 500, body: {} };
  const github = await stub(call => {
    if (call.url === '/web/login/device/code') return { status: 200, body: { device_code: 'dc', user_code: 'ABCD-1234', verification_uri: github.endpoints.web + '/login/device', interval: 1 } };
    if (call.url === '/web/login/oauth/access_token') return { status: 200, body: { access_token: token } };
    if (call.url === '/api/user') return user;
    if (call.url === `/api/repos/${repository}/issues`) return { status: 201, body: { number: 7, html_url: `${github.endpoints.web}/${repository}/issues/7` } };
    return { status: 404, body: {} };
  });
  const { reports, credentials, advance, cleanup } = fixture(github.endpoints);
  try {
    await reports.handle('sign-in', {}, 'o', signal());
    advance(1000);
    assert.deepEqual(await reports.handle('sign-in/poll', {}, 'o', signal()), { state: 'signed-in' });
    assert.deepEqual(JSON.parse(credentials.value()!), { token, login: '' });
    assert.deepEqual(await reports.handle('status', {}, 'o', signal()), { configured: true, repository, signedIn: true, reports: [] });
    // Sending works with the kept token while the login is still unknown.
    assert.equal((await reports.handle('send', { type: 'bug', title: 'T', body: 'B' }, 'o', signal()) as { number: number }).number, 7);
    user = { status: 200, body: { login: 'synthetic-login' } };
    assert.equal((await reports.handle('status', {}, 'o', signal()) as { login?: string }).login, 'synthetic-login');
    assert.deepEqual(JSON.parse(credentials.value()!), { token, login: 'synthetic-login' });

    // A token GitHub rejects right away is not kept.
    user = { status: 401, body: {} };
    await reports.handle('sign-in', {}, 'o', signal());
    advance(1000);
    assert.deepEqual(await code(reports.handle('sign-in/poll', {}, 'o', signal())), { code: 'issue-report-token-expired', status: 401 });
    assert.equal(credentials.value(), undefined);
  } finally { cleanup(); await github.close(); }
});

test('cancel drops the pending device code on the server; status re-reads Credential Manager every time', async () => {
  const github = await stub(call => {
    if (call.url === '/web/login/device/code') return { status: 200, body: { device_code: 'dc', user_code: 'ABCD-1234', verification_uri: github.endpoints.web + '/login/device', interval: 1 } };
    if (call.url === '/web/login/oauth/access_token') return { status: 200, body: { access_token: token } };
    if (call.url === '/api/user') return { status: 200, body: { login: 'synthetic-login' } };
    return { status: 404, body: {} };
  });
  const { reports, credentials, advance, cleanup } = fixture(github.endpoints);
  try {
    await reports.handle('sign-in', {}, 'o', signal());
    assert.deepEqual(await reports.handle('sign-in/cancel', {}, 'o', signal()), { state: 'idle' });
    advance(1000);
    const calls = github.calls.length;
    assert.deepEqual(await reports.handle('sign-in/poll', {}, 'o', signal()), { state: 'idle' });
    assert.equal(github.calls.length, calls);
    assert.equal(credentials.value(), undefined);

    assert.equal((await reports.handle('status', {}, 'o', signal()) as { signedIn: boolean }).signedIn, false);
    credentials.write(JSON.stringify({ token, login: 'synthetic-login' }));
    assert.equal((await reports.handle('status', {}, 'o', signal()) as { signedIn: boolean }).signedIn, true);
    credentials.write(null);
    assert.equal((await reports.handle('status', {}, 'o', signal()) as { signedIn: boolean }).signedIn, false);
  } finally { cleanup(); await github.close(); }
});

test('Doctor refusing its export is a coded error; only GitHub issue links of the repository are listed', async () => {
  const github = await stub(() => ({ status: 404, body: {} }));
  const blocked = fixture(github.endpoints, { diagnostics: () => { throw new Error('doctor-export-blocked'); } });
  try {
    assert.deepEqual(await code(blocked.reports.handle('preview', { type: 'bug', description: 'x', locale: 'en' }, 'o', signal())),
      { code: 'issue-report-diagnostics-blocked', status: 422 });
    // A feature request has no diagnostics, so it still works.
    assert.equal((await blocked.reports.handle('preview', { type: 'feature', description: 'x', locale: 'en' }, 'o', signal()) as { type: string }).type, 'feature');
    const good = { url: `${github.endpoints.web}/${repository}/issues/3`, number: 3, createdAt: '2026-12-10T02:00:00.000Z' };
    writeFileSync(join(blocked.root, 'issue-reports.json'), JSON.stringify({ schemaVersion: 1, reports: [
      good,
      { url: 'javascript:alert(1)', number: 4, createdAt: good.createdAt },
      { url: 'https://phishing.example/x/issues/5', number: 5, createdAt: good.createdAt },
      { url: `${github.endpoints.web}/other/repo/issues/6`, number: 6, createdAt: good.createdAt },
      { url: `${github.endpoints.web}/${repository}/issues/7/../../x`, number: 7, createdAt: good.createdAt },
    ] }));
    assert.deepEqual((await blocked.reports.handle('status', {}, 'o', signal()) as unknown as { reports: unknown[] }).reports, [good]);
  } finally { blocked.cleanup(); await github.close(); }
});

test('the production context wires the local name sources', () => {
  const main = readFileSync(new URL('../../apps/adapter/src/main.ts', import.meta.url), 'utf8');
  const wiring = main.slice(main.indexOf('const issueReports = new IssueReports('), main.indexOf('let restarting = false;'));
  for (const source of ['localNames(', 'gatewayUrls', 'companyGatewayHome: builtinGateway?.home', 'knowledgeNames', 'editionDomains',
    'projectNames', 'agentNames']) assert.ok(wiring.includes(source), source);
  // Only the address credentials are read for the Gateway hosts, never a key.
  assert.match(wiring, /readCredentials\(\[gatewayCredentialNames\[0\], savedRemoteGatewayNames\[0\]\]\)/);
  assert.ok(!/gatewayCredentialNames\[1\]|savedRemoteGatewayNames\[1\]|KEY/.test(wiring));
});
