import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test, { type TestContext } from 'node:test';
import { startAdapter } from '../../apps/adapter/src/main.ts';
import { ExternalExecutor } from '../../apps/adapter/src/runs/external-executor.ts';
import type { Provider } from '../../apps/adapter/src/runs/external-ledger.ts';
import { loginOutput, type LoginPrompt } from '../../apps/adapter/src/runs/external-login.ts';
import type { Runtime } from '../../apps/launcher/src/runtime.ts';
import { until } from '../../scripts/phase0/probe-http.ts';
import { webAPI } from '../e2e/web-api.ts';
import { subscriptionHelper } from '../fixtures/external-helpers/subscription.ts';

async function subscriptionFixture(t: TestContext) {
  const folder = mkdtempSync(join(process.env.OEP_DATA_DIR ?? tmpdir(), 'oep-subscription-'));
  const root = join(folder, 'oep');
  const profile = join(folder, 'synthetic-helper-profile');
  mkdirSync(root);
  const fixture = subscriptionHelper(root, profile);
  const logs: string[] = [];
  const runtime = {
    root, version: '2.3.2', alias: 'synthetic', aliases: ['synthetic'], builtInAliases: ['synthetic'],
    endpoint: { request: async () => new Response(null, { status: 503 }) },
    redact: (value: string) => { logs.push(value); return value; },
  } as unknown as Runtime;
  const executor = new ExternalExecutor(root, fixture.launcher);
  const server = await startAdapter(root, runtime, () => {}, false, undefined, undefined, { executor });
  t.after(async () => {
    try { await server.close(); }
    finally { rmSync(folder, { recursive: true, force: true }); }
  });
  const api = await webAPI(server.pairURL());
  const otherBrowser = await webAPI(server.pairURL());
  const settings = '/api/settings/external-helpers';
  const auth = settings + '/auth';
  const control = auth + '/prompt';
  const json = async (response: Response, status = 200) => {
    assert.equal(response.status, status);
    assert.equal(response.headers.get('cache-control'), 'no-store');
    const body = await response.text();
    assert.equal(body.includes(fixture.syntheticCredential), false);
    assert.equal(body.includes(fixture.code), false);
    return JSON.parse(body);
  };
  const post = async (path: string, data: object, status?: number) => json(await api.post(path, data), status);
  const recheck = (provider: Provider) => post(settings + '/recheck', { provider });
  const logout = async (provider: Provider) => {
    assert.equal((await post(auth, { provider, action: 'logout' })).login, 'signedOut');
    assert.equal(existsSync(join(profile, provider + '.credential')), false);
  };
  const start = (provider: Provider, action = 'cli', signal?: AbortSignal) => {
    const exchange = randomUUID();
    const result = api.post(auth, { provider, action, exchange }, signal);
    void result.catch(() => {});
    const poll = (predicate: (prompt: LoginPrompt) => unknown = (prompt) => prompt.url) => until(async () => {
      const prompt: LoginPrompt = await post(control, { exchange, action: 'poll' });
      return predicate(prompt) ? prompt : undefined;
    }, 7_000).catch((cause) => { throw new Error(`Timed out waiting for ${provider} ${action} prompt state`, { cause }); });
    return { exchange, result, poll };
  };
  const assertPrivate = () => {
    assert.equal(logs.some((text) => text.includes(fixture.syntheticCredential) || text.includes(fixture.code)), false);
    for (const file of readdirSync(root, { recursive: true, withFileTypes: true }).filter((entry) => entry.isFile())) {
      const contents = readFileSync(join(file.parentPath, file.name));
      assert.equal(contents.includes(fixture.syntheticCredential) || contents.includes(fixture.code), false, file.name);
    }
  };
  return { fixture, otherBrowser, settings, auth, control, json, post, recheck, logout, start, assertPrivate };
}

// The sign-in tests run the real direct launcher against synthetic CLIs on their configured paths. Each sign-in runs in
// the cleanup Job, whose PowerShell wrapper takes a few seconds to start on a busy test computer.
test('subscription login uses the CLI callback, device code and private stdin without exposing credentials', { timeout: 180_000 }, async (t) => {
  const { fixture, otherBrowser, auth, control, json, post, recheck, logout, start, assertPrivate } = await subscriptionFixture(t);
  const codex = 'codex_cli';
  const claude = 'claude_code';
  const callback = (prompt: LoginPrompt) => {
    const url = new URL(prompt.url!);
    assert.equal(url.origin, 'https://auth.openai.com');
    return url.searchParams.get('redirect_uri')! + '?code=synthetic';
  };

  assert.equal((await recheck(codex)).login, 'signedOut');
  // Sign-in works as soon as the CLI is found: no administrator setup, and the Claude terms are only needed to enable it.
  assert.equal((await recheck(claude)).login, 'signedOut');

  const local = start(codex);
  const browserUrl = callback(await local.poll());
  assert.deepEqual(await json(await otherBrowser.post(control, { exchange: local.exchange, action: 'poll' })), {});
  assert.equal((await post(auth, { provider: codex, action: 'cli', exchange: randomUUID() }, 409)).errorDetail.code, 'external-auth-busy');
  assert.equal((await post(control, { exchange: local.exchange, action: 'code', code: fixture.code }, 409)).errorDetail.code,
    'external-auth-code-unavailable');
  assert.equal((await fetch(browserUrl)).status, 200);
  assert.equal((await json(await local.result)).login, 'signedIn');
  assert.deepEqual(await post(control, { exchange: local.exchange, action: 'poll' }), {});
  await logout(codex);

  const device = start(codex, 'device');
  const devicePrompt = await device.poll(({ deviceCode }) => deviceCode);
  assert.deepEqual(devicePrompt, { url: 'https://auth.openai.com/codex/device', deviceCode: 'ABCD-EFGH' });
  fixture.approveDevice();
  assert.equal((await json(await device.result)).login, 'signedIn');
  await logout(codex);

  const paste = start(claude);
  const pastePrompt = await paste.poll(({ url, pasteCode }) => url && pasteCode);
  assert.equal(new URL(pastePrompt.url!).origin, 'https://claude.com');
  assert.equal((await json(await otherBrowser.post(control, { exchange: paste.exchange, action: 'code', code: fixture.code }), 409)).errorDetail.code,
    'external-auth-code-unavailable');
  assert.equal((await post(control, { exchange: paste.exchange, action: 'code', code: 'line\nbreak' }, 400)).errorDetail.code, 'external-invalid-input');
  await post(control, { exchange: paste.exchange, action: 'code', code: fixture.code });
  const signedIn = await json(await paste.result);
  assert.equal(signedIn.login, 'signedIn');
  assert.equal(signedIn.account, 'owner@example.test');
  fixture.mode(claude, 'expired');
  assert.equal((await recheck(claude)).login, 'reauthRequired');
  fixture.mode(claude, 'text');
  assert.equal((await recheck(claude)).login, 'signedIn');
  await logout(claude);

  fixture.mode(codex, 'failure');
  assert.equal((await json(await start(codex).result, 409)).errorDetail.code, 'external-auth-failed');
  fixture.mode(codex, 'timeout');
  assert.equal((await json(await start(codex).result, 409)).errorDetail.code, 'external-auth-timeout');
  fixture.mode(codex, '');

  // Codex keeps an API key itself; OEP passes it on stdin and never stores it.
  const codexKey = 'synthetic-' + randomUUID();
  const keyed = await post(auth, { provider: codex, action: 'key', key: codexKey });
  assert.equal(keyed.login, 'signedIn');
  assert.equal(JSON.stringify(keyed).includes(codexKey), false);
  await logout(codex);

  const cancelled = start(codex);
  const cancelledUrl = callback(await cancelled.poll());
  await post(control, { exchange: cancelled.exchange, action: 'cancel' });
  assert.equal((await json(await cancelled.result, 409)).errorDetail.code, 'external-auth-cancelled');
  await assert.rejects(fetch(cancelledUrl), TypeError);
  const controller = new AbortController();
  const dropped = start(codex, 'cli', controller.signal);
  const droppedUrl = callback(await dropped.poll());
  controller.abort();
  await assert.rejects(dropped.result, { name: 'AbortError' });
  await dropped.poll((prompt) => !prompt.url);
  await assert.rejects(fetch(droppedUrl), TypeError);
  assert.equal((await recheck(codex)).login, 'signedOut');

  assertPrivate();
});

test('Cursor subscription relays the owner-only browser challenge and reports structured status', { timeout: 120_000 }, async (t) => {
  const { fixture, otherBrowser, auth, control, json, post, recheck, logout, start, assertPrivate } = await subscriptionFixture(t);
  const cursor = 'cursor_agent';
  assert.deepEqual(await recheck(cursor), { installation: 'detected', version: '2026.11.22-e9042b2', login: 'signedOut' });
  assert.equal((await post(auth, { provider: cursor, action: 'cli' }, 400)).errorDetail.code, 'external-invalid-input');
  const cursorLogin = start(cursor);
  const cursorPrompt = await cursorLogin.poll(({ matchingCode }) => matchingCode);
  const url = new URL(cursorPrompt.url!);
  assert.equal(url.origin + url.pathname, 'https://cursor.com/loginDeepControl');
  assert.equal(cursorPrompt.matchingCode, '123 456');
  assert.equal(cursorPrompt.pasteCode, undefined);
  const relayed: LoginPrompt[] = [];
  const receive = loginOutput(cursor, (prompt) => relayed.push(prompt));
  for (const invalid of [url.href + '&access_token=synthetic', url.href + '&mode=login', url.href.replace('cursor.com', 'cursor.com.example.test')]) {
    receive(1, Buffer.from(invalid + '\n'));
  }
  assert.deepEqual(relayed, []);
  assert.deepEqual(await json(await otherBrowser.post(control, { exchange: cursorLogin.exchange, action: 'poll' })), {});
  assert.equal((await post(control, { exchange: cursorLogin.exchange, action: 'code', code: '123456' }, 409)).errorDetail.code,
    'external-auth-code-unavailable');
  fixture.approveCursor();
  assert.equal((await json(await cursorLogin.result)).login, 'signedIn');
  assert.deepEqual(await post(control, { exchange: cursorLogin.exchange, action: 'poll' }), {});
  fixture.mode(cursor, 'expired');
  assert.equal((await recheck(cursor)).login, 'reauthRequired');
  fixture.mode(cursor, '');
  await logout(cursor);

  assertPrivate();
});

test('Gemini CLI signs in with Google through the loopback relay or with an API key and reports its own status', { timeout: 180_000 }, async (t) => {
  const { fixture, otherBrowser, auth, control, json, post, recheck, logout, start, assertPrivate } = await subscriptionFixture(t);
  const gemini = 'gemini_cli';
  assert.deepEqual(await recheck(gemini), { installation: 'detected', version: '1.2.3', login: 'signedOut' });
  // Google sign-in needs the browser relay; Gemini has no device code.
  assert.equal((await post(auth, { provider: gemini, action: 'cli' }, 400)).errorDetail.code, 'external-invalid-input');
  assert.equal((await post(auth, { provider: gemini, action: 'device', exchange: randomUUID() }, 400)).errorDetail.code,
    'external-invalid-input');
  for (const input of [
    { provider: 'codex_cli', action: 'remove-key' },
    { provider: gemini, action: 'remove-key', key: 'synthetic-invalid-remove' },
    { provider: gemini, action: 'remove-key', exchange: randomUUID() },
  ]) assert.equal((await post(auth, input, 400)).errorDetail.code, 'external-invalid-input');

  const login = start(gemini);
  const prompt = await login.poll();
  const url = new URL(prompt.url!);
  assert.equal(url.origin + url.pathname, 'https://accounts.google.com/o/oauth2/v2/auth');
  assert.equal(url.searchParams.get('access_token'), null);
  assert.deepEqual([prompt.pasteCode, prompt.deviceCode, prompt.matchingCode], [undefined, undefined, undefined]);
  const relayed: LoginPrompt[] = [];
  const receive = loginOutput(gemini, (next) => relayed.push(next));
  const redirect = url.searchParams.get('redirect_uri')!;
  for (const invalid of [url.href + '&access_token=synthetic', url.href.replace('accounts.google.com', 'accounts.google.com.example.test'),
    url.href.replace(encodeURIComponent(redirect), encodeURIComponent(redirect.replace('127.0.0.1', 'example.test'))),
    url.href.replace(encodeURIComponent(redirect), encodeURIComponent(redirect.replace('/oauth2callback', '/elsewhere'))),
    url.href.replace('response_type=code', 'response_type=token'), url.href.replace('/o/oauth2/v2/auth', '/o/oauth2/auth')]) {
    receive(1, Buffer.from(invalid + '\n'));
  }
  assert.deepEqual(relayed, []);
  assert.deepEqual(await json(await otherBrowser.post(control, { exchange: login.exchange, action: 'poll' })), {});
  assert.equal((await post(control, { exchange: login.exchange, action: 'code', code: 'synthetic' }, 409)).errorDetail.code,
    'external-auth-code-unavailable');
  assert.equal((await fetch(redirect + '?state=synthetic-state&code=synthetic')).status, 200);
  const signedIn = await json(await login.result);
  assert.equal(signedIn.login, 'signedIn');
  assert.equal(signedIn.account, 'owner@example.test');
  assert.deepEqual(await post(control, { exchange: login.exchange, action: 'poll' }), {});
  fixture.mode(gemini, 'odd-account');
  const odd = await recheck(gemini);
  assert.deepEqual([odd.login, odd.account], ['signedIn', undefined]);
  fixture.mode(gemini, '');
  await logout(gemini);

  // Gemini reads an API key from the owner's environment, as in a terminal. OEP does not take or store it.
  const key = 'synthetic-' + randomUUID();
  assert.equal((await post(auth, { provider: gemini, action: 'key', key }, 409)).errorDetail.code, 'external-auth-unavailable');
  fixture.environment.GEMINI_API_KEY = key;
  const keyed = await recheck(gemini);
  assert.deepEqual([keyed.login, keyed.account], ['signedIn', undefined]);
  assert.equal(JSON.stringify(keyed).includes(key), false);
  delete fixture.environment.GEMINI_API_KEY;
  assert.equal((await recheck(gemini)).login, 'signedOut');

  // Gemini also ends successfully when the browser sign-in did not finish; OEP checks the status afterwards.
  fixture.mode(gemini, 'incomplete');
  const incomplete = start(gemini);
  const incompleteUrl = new URL((await incomplete.poll()).url!);
  assert.equal((await fetch(incompleteUrl.searchParams.get('redirect_uri') + '?state=synthetic-state&code=synthetic')).status, 200);
  assert.equal((await json(await incomplete.result, 409)).errorDetail.code, 'external-auth-failed');
  fixture.mode(gemini, 'failure');
  assert.equal((await json(await start(gemini).result, 409)).errorDetail.code, 'external-auth-failed');
  fixture.mode(gemini, 'timeout');
  assert.equal((await json(await start(gemini).result, 409)).errorDetail.code, 'external-auth-timeout');
  fixture.mode(gemini, '');
  const cancelled = start(gemini);
  const cancelledUrl = new URL((await cancelled.poll()).url!);
  await post(control, { exchange: cancelled.exchange, action: 'cancel' });
  assert.equal((await json(await cancelled.result, 409)).errorDetail.code, 'external-auth-cancelled');
  await assert.rejects(fetch(cancelledUrl.searchParams.get('redirect_uri') + '?state=synthetic-state&code=synthetic'), TypeError);
  assert.equal((await recheck(gemini)).login, 'signedOut');

  assertPrivate();
});
