import assert from 'node:assert/strict';
import { test } from 'node:test';
import { externalError } from '../../apps/adapter/src/http/external-helpers.ts';
import { webMessage, type WebMessageCode } from '../../apps/adapter/src/http/messages.ts';
import { publicRun } from '../../apps/adapter/src/http/chat.ts';
import { DelegationError } from '../../apps/adapter/src/runs/delegation-ledger.ts';
import { helperFailure, helperFailureCodes, sanitizeHelperMessage } from '../../apps/adapter/src/runs/external-failure.ts';
import { credentialMarker, pathMarker } from '../../apps/adapter/src/runs/local-path-redaction.ts';
import type { RunRecord } from '../../packages/contracts/src/run.ts';

// The browser's catalogs are plain JavaScript modules.
const catalog = async (name: string) =>
  (await import(new URL(`../../apps/web/src/i18n/${name}.js`, import.meta.url).href) as { default: Record<string, string> }).default;
const en = await catalog('en');
const zh = await catalog('zh-TW');

const line = (value: unknown) => JSON.stringify(value);
const codex = (message: string) => [line({ type: 'thread.started' }), line({ type: 'turn.started' }),
  line({ type: 'error', message }), line({ type: 'turn.failed', error: { message } })].join('\n');
const claude = (result: string, extra: object = {}) => [line({ type: 'system', subtype: 'init' }),
  line({ type: 'result', subtype: 'success', is_error: true, result, ...extra })].join('\n');

test('a helper that ran out of usage is told from one that needs sign-in, is rate limited or has a model error', () => {
  const cases: [Parameters<typeof helperFailure>[0], Parameters<typeof helperFailure>[1], string][] = [
    // Codex CLI: protocol error frames.
    ['codex_cli', { exit: 1, stdout: codex("You've hit your usage limit. Upgrade to Pro, or try again in 3 days 5 hours.") }, 'external-cli-quota'],
    ['codex_cli', { exit: 1, stdout: codex('exceeded your current quota, please check your plan and billing details') }, 'external-cli-quota'],
    ['codex_cli', { exit: 1, stdout: '', stderr: 'ERROR: Your access token could not be refreshed. Please log out and sign in again.' }, 'external-cli-sign-in'],
    ['codex_cli', { exit: 1, stdout: codex('unexpected status 401 Unauthorized') }, 'external-cli-sign-in'],
    ['codex_cli', { exit: 1, stdout: codex('stream error: 429 Too Many Requests; retrying') }, 'external-cli-rate-limited'],
    ['codex_cli', { exit: 1, stdout: codex('The model `synthetic-model` does not exist or you do not have access to it.') }, 'external-cli-model-error'],
    // Claude Code: the result frame carries the reason, also with exit code 0.
    ['claude_code', { exit: 1, stdout: claude('Claude AI usage limit reached|1767225600') }, 'external-cli-quota'],
    ['claude_code', { exit: 0, stdout: claude('Credit balance is too low') }, 'external-cli-quota'],
    ['claude_code', { exit: 1, stdout: claude('Invalid API key · Please run /login') }, 'external-cli-sign-in'],
    ['claude_code', { exit: 1, stdout: claude('API Error: Repeated 529 Overloaded errors') }, 'external-cli-rate-limited'],
    ['claude_code', { exit: 1, stdout: claude('API Error: 500 Internal server error', { api_error_status: 500 }) }, 'external-cli-model-error'],
    // Cursor Agent: plain text on the error stream, or a result frame.
    ['cursor_agent', { exit: 1, stdout: '', stderr: "Error: You've hit your usage limit for this billing period.\n    at run (file:///C:/synthetic/cli.js:1:1)" }, 'external-cli-quota'],
    ['cursor_agent', { exit: 1, stdout: '', stderr: 'ConnectError: [resource_exhausted] Error' }, 'external-cli-quota'],
    ['cursor_agent', { exit: 1, stdout: '', stderr: "Authentication required. Please run 'cursor-agent login' first." }, 'external-cli-sign-in'],
    ['cursor_agent', { exit: 1, stdout: '', stderr: 'ConnectError: [unauthenticated] Error' }, 'external-cli-sign-in'],
    ['cursor_agent', { exit: 1, stdout: line({ type: 'result', subtype: 'error', is_error: true, result: 'Rate limit exceeded. Try again later.' }) }, 'external-cli-rate-limited'],
    ['cursor_agent', { exit: 1, stdout: '', stderr: 'Error: getaddrinfo ENOTFOUND api.example.test' }, 'external-cli-network'],
    ['cursor_agent', { exit: 1, stdout: '', stderr: 'Error: Model synthetic-fast is not available on your plan' }, 'external-cli-model-error'],
    // Gemini CLI: one error object.
    ['gemini_cli', { exit: 1, stdout: JSON.stringify({ error: { type: 'Error', message: 'Quota exceeded for quota metric requests per day', code: 429 } }, null, 2) }, 'external-cli-quota'],
    ['gemini_cli', { exit: 1, stdout: line({ error: { message: 'Please set an Auth method. Authentication failed.' } }) }, 'external-cli-sign-in'],
  ];
  for (const [provider, receipt, code] of cases) {
    const failure = helperFailure(provider, receipt);
    assert.equal(failure.code, code, `${provider}: ${receipt.stdout || receipt.stderr}`);
    assert.ok(failure.message, 'the helper’s own message is kept');
  }
});

test('a failure the helper did not explain keeps the general code, and a reply is never quoted', () => {
  assert.deepEqual(helperFailure('codex_cli', { exit: 4, stdout: '' }), {});
  assert.deepEqual(helperFailure('cursor_agent', { exit: 0, stdout: '{broken' }), {});
  // An unknown reason still shows what the helper said.
  assert.deepEqual(helperFailure('cursor_agent', { exit: 1, stdout: '', stderr: 'Error: workspace index is corrupted' }),
    { message: 'Error: workspace index is corrupted' });
  // Assistant text and tool transcripts are not errors: only the error frame is read.
  const stdout = [line({ type: 'thread.started' }), line({ type: 'item.completed', item: { type: 'agent_message', text: 'The quota section of the document says 401.' } }),
    line({ type: 'error', message: 'stream disconnected before completion' })].join('\n');
  const failure = helperFailure('codex_cli', { exit: 1, stdout });
  assert.equal(failure.message, 'stream disconnected before completion');
  assert.notEqual(failure.code, 'external-cli-quota');
});

test('the helper’s message is sanitized: no secret, token, long opaque string, query string, local path or account', () => {
  const known = 'synthetic-known-secret';
  const raw = [
    '\u001b[31mError:\u001b[0m usage limit reached for owner@example.test.',
    `Key ${known} Authorization: Bearer syntheticbearervalue123 token=sk-synthetic1234567890`,
    'See https://example.test/billing?session=synthetic-session-value#frag or http://127.0.0.1:4100/pair?code=1',
    'Credentials: C:\\Users\\synthetic-owner\\.helper\\auth.json',
    'Request ID: 0123456789abcdef0123456789abcdef',
  ].join('\n');
  const message = sanitizeHelperMessage(raw, text => text.replaceAll(known, '[redacted]'));
  for (const gone of [known, 'syntheticbearervalue123', 'sk-synthetic', 'synthetic-session-value', '127.0.0.1', 'synthetic-owner',
    '0123456789abcdef0123456789abcdef', 'owner@example.test', '\u001b', '\n']) assert.ok(!message.includes(gone), gone);
  assert.match(message, /^Error: usage limit reached/);
  assert.ok(message.includes('https://example.test/billing '), 'a public URL stays without its query');
  assert.ok(message.includes(pathMarker) && message.includes(credentialMarker));
  assert.ok([...sanitizeHelperMessage('x'.repeat(31) + ' ' + 'word '.repeat(200))].length <= 300);
  // The classified failure is sanitized the same way.
  const failure = helperFailure('cursor_agent', { exit: 1, stdout: '', stderr: raw }, text => text.replaceAll(known, '[redacted]'));
  assert.equal(failure.code, 'external-cli-quota');
  // Of an error stream only the lines from the error on are quoted, at most four.
  assert.ok(failure.message && message.startsWith(failure.message) && failure.message.includes(pathMarker));
});

test('every helper failure has a message in both languages, with and without the helper’s own words', () => {
  const codes = [...helperFailureCodes, 'external-cli-failed', 'external-cli-invalid-output'];
  for (const code of codes) {
    const plain = externalError(new DelegationError(code)).detail;
    assert.equal(plain.code, code);
    assert.equal(plain.params, undefined);
    const detailed = externalError(new DelegationError(code, undefined, 'synthetic helper words')).detail;
    assert.equal(detailed.code, code + '-detail');
    assert.deepEqual(detailed.params, { detail: 'synthetic helper words' });
    assert.ok(detailed.text.endsWith('幫手回報：synthetic helper words'));
    for (const key of [code, code + '-detail']) {
      assert.ok(webMessage(key as WebMessageCode).text, key);
      for (const catalog of [en, zh] as Record<string, string>[]) {
        const text = catalog['server.' + key];
        assert.equal(typeof text, 'string', key);
        assert.equal(text.includes('{detail}'), key.endsWith('-detail'), key);
      }
    }
  }
  for (const key of ['quota', 'sign-in', 'rate-limited', 'model-error', 'network', 'reported']) {
    for (const catalog of [en, zh] as Record<string, string>[]) assert.equal(typeof catalog['externalHelpers.event.' + key], 'string', key);
  }
  // A failure of another kind carries no helper words, whatever the error holds.
  assert.equal(externalError(new DelegationError('external-copy-unsafe', undefined, 'x')).detail.code, 'external-copy-unsafe');
});

test('a failed helper turn shows the reason and the helper’s words to the owner', () => {
  const run = { id: 'run', state: 'failed', createdAt: 1, finishedAt: 2, retries: 0, errors: [],
    external: { provider: 'cursor_agent', text: '', digest: '', includesSources: false,
      issue: { code: 'external-cli-quota', detail: 'You have hit your usage limit.' } } } as unknown as RunRecord;
  const shown = publicRun(run);
  assert.equal(shown.errorDetail?.code, 'external-cli-quota-detail');
  assert.deepEqual(shown.errorDetail?.params, { detail: 'You have hit your usage limit.' });
  assert.match(String(shown.error), /用量額度已用完.*幫手回報：You have hit your usage limit\./);
});
