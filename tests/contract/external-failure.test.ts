import assert from 'node:assert/strict';
import { test } from 'node:test';
import { externalError } from '../../apps/adapter/src/http/external-helpers.ts';
import { webMessage, type WebMessageCode } from '../../apps/adapter/src/http/messages.ts';
import { publicRun } from '../../apps/adapter/src/http/chat.ts';
import { DelegationError } from '../../apps/adapter/src/runs/delegation-ledger.ts';
import { cliArgumentChecks, cliArgumentIssue } from '../../apps/adapter/src/runs/external-cli.ts';
import { helperFailure, helperFailureCodes, helperFailureDetail, sanitizeHelperMessage } from '../../apps/adapter/src/runs/external-failure.ts';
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
    ['codex_cli', { exit: 1, stdout: '', stderr: 'ERROR: Your access token could not be refreshed. Please log out and sign in again.' }, 'external-cli-codex-sign-in'],
    ['codex_cli', { exit: 1, stdout: codex('unexpected status 401 Unauthorized') }, 'external-cli-codex-sign-in'],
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
  // The exit code is always kept, also when the helper said nothing.
  assert.deepEqual(helperFailure('codex_cli', { exit: 4, stdout: '' }), { diagnostics: { exit: 4 } });
  assert.equal(helperFailureDetail(helperFailure('codex_cli', { exit: 4, stdout: '' })), 'exit code 4');
  assert.deepEqual(helperFailure('cursor_agent', { exit: 0, stdout: '{broken' }), { diagnostics: { exit: 0 } });
  // An unknown reason still shows what the helper said.
  assert.deepEqual(helperFailure('cursor_agent', { exit: 1, stdout: '', stderr: 'Error: workspace index is corrupted' }),
    { message: 'Error: workspace index is corrupted', diagnostics: { exit: 1, stderr: 'Error: workspace index is corrupted' } });
  // Assistant text and tool transcripts are not errors: only the error frame is read, and of the protocol output only
  // the kinds of frames are kept.
  const stdout = [line({ type: 'thread.started' }), line({ type: 'item.completed', item: { type: 'agent_message', text: 'The quota section of the document says 401.' } }),
    line({ type: 'error', message: 'stream disconnected before completion' })].join('\n');
  const failure = helperFailure('codex_cli', { exit: 1, stdout });
  assert.equal(failure.message, 'stream disconnected before completion');
  assert.notEqual(failure.code, 'external-cli-quota');
  assert.deepEqual(failure.diagnostics, { exit: 1, frames: 'thread.started, item.completed, error' });
  assert.equal(JSON.stringify(failure).includes('quota section'), false);
  assert.equal(helperFailureDetail(failure), 'stream disconnected before completion · exit code 1');
});

test('real outputs: Codex without a usable sign-in, a rejected argument, a rejected setting', () => {
  // Codex 0.171.0 with OEP's arguments and no credentials in the selected store (captured on the development computer):
  // it tries again several times and reports each attempt; the reason is its last word.
  const attempt = (count: string, transport: string) => line({ type: 'error', message:
    `Reconnecting... ${count} (unexpected status 401 Unauthorized: Missing bearer or basic authentication in header, url: ${transport}://api.openai.com/v1/responses, cf-ray: 0000000000000000-TPE)` });
  const last = 'unexpected status 401 Unauthorized: Missing bearer or basic authentication in header, url: https://api.openai.com/v1/responses, cf-ray: 0000000000000000-TPE, request id: req_0123456789abcdef0123456789abcdef';
  const stdout = [line({ type: 'thread.started', thread_id: '01a23ee5-601d-7e50-a968-269844098ba7' }), line({ type: 'turn.started' }),
    attempt('2/5', 'wss'), attempt('3/5', 'wss'), attempt('4/5', 'wss'), attempt('5/5', 'wss'),
    line({ type: 'error', message: last }), line({ type: 'turn.failed', error: { message: last } })].join('\n');
  const stderr = Array.from({ length: 7 }, () =>
    '2026-12-04T02:32:29.617393Z ERROR codex_api::endpoint::responses_websocket: failed to connect to Responses WebSocket stage=Unknown').join('\n');
  const unsigned = helperFailure('codex_cli', { exit: 1, stdout, stderr });
  assert.equal(unsigned.code, 'external-cli-codex-sign-in');
  assert.match(String(unsigned.message), /^unexpected status 401 Unauthorized: Missing bearer/);
  assert.doesNotMatch(String(unsigned.message), /Reconnecting|req_0123456789abcdef/);
  assert.equal(unsigned.diagnostics.exit, 1);
  assert.equal(unsigned.diagnostics.frames, 'thread.started, turn.started, error×5, turn.failed');
  assert.match(String(unsigned.diagnostics.stderr), /failed to connect to Responses WebSocket/);
  assert.ok([...String(unsigned.diagnostics.stderr)].length <= 800);

  // Codex (clap) on an option this version does not have: plain text on the error stream, exit code 2.
  const flag = helperFailure('codex_cli', { exit: 2, stdout: '', stderr:
    "error: unexpected argument '--ignore-rules' found\n\n  tip: a similar argument exists: '--ignore-user-config'\n\nUsage: codex exec [OPTIONS] [PROMPT]\n\nFor more information, try '--help'." });
  assert.equal(flag.code, 'external-cli-arguments');
  assert.match(String(helperFailureDetail(flag)), /unexpected argument '--ignore-rules' found.*exit code 2/);
  // Codex on a setting value this version does not know.
  const setting = helperFailure('codex_cli', { exit: 1, stdout: '', stderr:
    'Error loading configuration: unknown variant `mxc`, expected one of `elevated`, `unelevated`\nin `windows.sandbox`' });
  assert.equal(setting.code, 'external-cli-arguments');
  // Cursor Agent (commander) and Gemini CLI (yargs) on an option or value they do not know.
  assert.equal(helperFailure('cursor_agent', { exit: 1, stdout: '', stderr: "error: option '--sandbox <mode>' argument 'off' is invalid. Allowed choices are enabled, disabled." }).code,
    'external-cli-arguments');
  assert.equal(helperFailure('cursor_agent', { exit: 1, stdout: '', stderr: "error: unknown option '--sandbox'" }).code, 'external-cli-arguments');
  const gemini = helperFailure('gemini_cli', { exit: 1, stdout: '', stderr: 'Usage: gemini [options] [command]\n\nOptions:\n  -d, --debug\n\nUnknown arguments: exclude-tools, excludeTools' });
  assert.equal(gemini.code, 'external-cli-arguments');
  // Cursor Agent without a sign-in (captured on the development computer).
  assert.equal(helperFailure('cursor_agent', { exit: 1, stdout: '', stderr:
    "Error: Authentication required. Please run 'agent login' first, or set CURSOR_API_KEY environment variable." }).code, 'external-cli-sign-in');
});

test('of plain-text output only the lines that report a failure are kept', () => {
  // Review of 9a90d4f: the last twelve lines of a plain-text standard output were kept, whatever they were. A CLI that
  // prints its answer as text, or a file it read, would have left that in the record.
  const stdout = ['Here is the summary of the customer letter you asked for:', 'Dear Synthetic Customer, the contract value is 123456 and the terms are private.',
    'def confidential_formula(x):', '    return x * 42', 'error: unexpected argument \'--sandbox\' found', '', 'Usage: agent [OPTIONS]',
    'The remaining lines of the letter follow here.', 'Kind regards, Synthetic Owner'].join('\n');
  const failure = helperFailure('cursor_agent', { exit: 2, stdout });
  assert.equal(failure.code, 'external-cli-arguments');
  assert.equal(failure.diagnostics.stdout, "error: unexpected argument '--sandbox' found ⏎ Usage: agent [OPTIONS]");
  assert.equal(failure.message, "error: unexpected argument '--sandbox' found Usage: agent [OPTIONS]");
  for (const kept of [failure.message, failure.diagnostics.stdout, JSON.stringify(failure)]) {
    assert.doesNotMatch(String(kept), /customer letter|contract value|confidential_formula|Kind regards|remaining lines/);
  }
  // Plain text that reports nothing leaves only the exit code.
  assert.deepEqual(helperFailure('cursor_agent', { exit: 3, stdout: 'The answer is 42.\nKind regards' }), { diagnostics: { exit: 3 } });
  // The error stream is the CLI's own channel for this and is kept as before.
  assert.equal(helperFailure('cursor_agent', { exit: 1, stdout: 'The answer is 42.', stderr: 'Error: workspace index is corrupted\nrun the repair command' })
    .diagnostics.stderr, 'Error: workspace index is corrupted ⏎ run the repair command');
});

test('the argument checks use a run’s own arguments and read only what speaks against them', () => {
  const codex = cliArgumentChecks('codex_cli', '0.171.0');
  assert.deepEqual(codex.map(({ kind }) => kind), ['config', 'help', 'help']);
  assert.deepEqual(codex[0].args.slice(-2), ['login', 'status']);
  assert.ok(codex[0].args.includes('windows.sandbox="mxc"'));
  for (const check of codex.slice(1)) {
    assert.equal(check.args.at(-1), '--help');
    assert.ok(check.args.includes('exec') && check.args.includes('--ignore-rules') && !check.args.includes('-'));
  }
  const cursor = cliArgumentChecks('cursor_agent');
  assert.deepEqual(cursor, [{ kind: 'options', args: ['--help'], listed: ['--print', '--output-format', '--sandbox'] },
    { kind: 'help', args: ['--print', '--output-format', 'json', '--sandbox', 'disabled', '--help'], listed: [] }]);
  const help = 'Usage: agent [options]\n\nOptions:\n  -p, --print  Print\n  --output-format <format>  Format\n  --sandbox <mode>  Sandbox\n  -h, --help  Help';
  assert.equal(cliArgumentIssue(cursor[0], { exit: 0, stdout: help }), undefined);
  assert.equal(cliArgumentIssue(cursor[0], { exit: 0, stdout: help.replace('  --sandbox <mode>  Sandbox\n', '') }), 'Not listed by --help: --sandbox');
  // `--sandboxed` is another option.
  assert.equal(cliArgumentIssue(cursor[0], { exit: 0, stdout: help.replace('--sandbox <mode>', '--sandboxed') }), 'Not listed by --help: --sandbox');
  assert.match(String(cliArgumentIssue(cursor[1], { exit: 1, stdout: '', stderr: "error: option '--sandbox <mode>' argument 'disabled' is invalid." })), /is invalid/);
  // The run's own arguments with --help are read for a rejection only, never for the options the help lists.
  assert.equal(cliArgumentIssue(cursor[1], { exit: 0, stdout: 'Usage: agent [options]\n  -h, --help  Help' }), undefined);
  // An answer that is no help text, a check that could not run, and a sign-in answer say nothing about arguments.
  assert.equal(cliArgumentIssue(cursor[0], { exit: 0, stdout: '{"status":"authenticated"}' }), undefined);
  assert.equal(cliArgumentIssue(cursor[0], { exit: null, stdout: '' }), undefined);
  assert.equal(cliArgumentIssue(codex[0], { exit: 1, stdout: '', stderr: 'Not logged in' }), undefined);
  assert.equal(cliArgumentIssue(codex[0], { exit: 0, stdout: '', stderr: 'Logged in using ChatGPT' }), undefined);
  assert.match(String(cliArgumentIssue(codex[0], { exit: 1, stdout: '', stderr: 'Error loading configuration: unknown variant `mxc`, expected one of `elevated`, `unelevated`\nin `windows.sandbox`' })),
    /unknown variant/);
  assert.match(String(cliArgumentIssue(codex[1], { exit: 2, stdout: '', stderr: "error: unexpected argument '--ignore-rules' found" })), /--ignore-rules/);
  for (const provider of ['claude_code', 'gemini_cli'] as const) {
    const [options, ...runs] = cliArgumentChecks(provider);
    assert.ok(options.kind === 'options' && options.listed.length > 2 && options.args.length === 1);
    assert.ok(runs.length && runs.every(check => check.kind === 'help' && check.args.at(-1) === '--help' && check.args.length > 3));
  }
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
  const codes = [...helperFailureCodes, 'external-cli-failed', 'external-cli-invalid-output', 'external-cli-start-failed'];
  for (const code of codes) {
    const plain = externalError(new DelegationError(code)).detail;
    assert.equal(plain.code, code);
    assert.equal(plain.params, undefined);
    const detailed = externalError(new DelegationError(code, undefined, 'synthetic helper words')).detail;
    if (code === 'external-cli-gemini-google-discontinued') {
      for (const catalog of [en, zh] as Record<string, string>[]) {
        assert.match(catalog['server.' + code], /https:\/\/aistudio\.google\.com\/apikey/);
        assert.match(catalog['server.' + code + '-detail'], /https:\/\/aistudio\.google\.com\/apikey/);
        assert.match(catalog['externalHelpers.status.geminiGoogleDiscontinued'], /Google AI Studio/);
      }
    }
    assert.equal(detailed.code, code + '-detail');
    assert.deepEqual(detailed.params, { detail: 'synthetic helper words' });
    assert.ok(detailed.text.endsWith('synthetic helper words'));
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

// Owner report 2026-12-11 (OEP 1.0.58): Codex 0.174.0 ended a chat turn with "workspace routing discovery failed · exit
// code 1", and a new `codex login` fixed it. OEP showed only "could not complete this message".
test('Codex sign-in and workspace-routing failures tell the owner to run codex login, in both languages', () => {
  const stderr = (text: string) => ({ exit: 1, stdout: '', stderr: text });
  for (const text of ['workspace routing discovery failed', 'Error: workspace routing discovery unauthorized (401)',
    'workspace routing discovery timed out', 'workspace routing discovery missing backend origin',
    'workspace routing requires a ChatGPT account id', 'failed to load workspace requirements',
    'Your access token could not be refreshed because your refresh token was already used.', 'Please sign in again to continue.',
    'Not logged in', 'unexpected status 401 Unauthorized: Missing bearer or basic authentication in header']) {
    assert.equal(helperFailure('codex_cli', stderr(text)).code, 'external-cli-codex-sign-in', text);
    assert.equal(helperFailure('codex_cli', { exit: 1, stdout: codex(text) }).code, 'external-cli-codex-sign-in', 'frame: ' + text);
  }
  // A rejected setting or a used-up plan is not a sign-in problem, also with a workspace line on the error stream.
  assert.equal(helperFailure('codex_cli', { exit: 1, stdout: codex("You've hit your usage limit."),
    stderr: 'workspace routing discovery failed' }).code, 'external-cli-quota');
  assert.equal(helperFailure('codex_cli', stderr('Error loading configuration: unknown variant `mxc`')).code, 'external-cli-arguments');
  // Other helpers keep the general sign-in explanation, and a Codex network or model error stays what it is.
  assert.equal(helperFailure('claude_code', stderr('workspace routing discovery failed')).code, undefined);
  assert.equal(helperFailure('cursor_agent', stderr('Authentication required. Please sign in again.')).code, 'external-cli-sign-in');
  assert.equal(helperFailure('codex_cli', stderr('Error: getaddrinfo ENOTFOUND api.example.test')).code, 'external-cli-network');
  assert.equal(helperFailure('codex_cli', { exit: 1, stdout: codex('The model `synthetic-model` does not exist.') }).code,
    'external-cli-model-error');

  // What the owner reads: the next step and the helper's own words.
  const detail = helperFailureDetail(helperFailure('codex_cli', stderr('workspace routing discovery failed')));
  assert.equal(detail, 'workspace routing discovery failed · exit code 1');
  const shown = externalError(new DelegationError('external-cli-codex-sign-in', undefined, detail)).detail;
  assert.equal(shown.code, 'external-cli-codex-sign-in-detail');
  assert.equal(shown.text, 'Codex 登入已過期，請在終端機執行 codex login 重新登入後再試（也可以在「設定 → 模型提供者」重新登入 Codex）。' +
    '幫手回報：workspace routing discovery failed · exit code 1');
  assert.match(zh['server.external-cli-codex-sign-in'], /^Codex 登入已過期，請在終端機執行 codex login 重新登入後再試/);
  assert.match(en['server.external-cli-codex-sign-in'], /^Your Codex sign-in has expired\. Run codex login in a terminal/);
  assert.match(en['server.external-cli-codex-sign-in-detail'], /Settings → LLM Provider.*The helper reported: \{detail\}$/);
  for (const catalog of [en, zh] as Record<string, string>[]) assert.equal(typeof catalog['externalHelpers.event.codex-sign-in'], 'string');
});
