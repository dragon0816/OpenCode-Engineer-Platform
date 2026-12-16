import type { Provider } from './external-ledger.ts';
import { credentialMarker, delegationSummaryText } from './local-path-redaction.ts';

/**
 * Why a helper CLI (Claude Code, Codex, Cursor Agent, Gemini CLI) did not complete a message, as far as its own output
 * says. The owner has to tell "the plan's usage is used up" from "sign in again", and only the CLI knows which it was.
 * The code names the kind of failure; `message` is the CLI's own error text after sanitizing, for the owner to read;
 * `diagnostics` is what OEP keeps of the failed run so the cause can be found later.
 */
export const helperFailureCodes = ['external-cli-quota', 'external-cli-sign-in', 'external-cli-rate-limited',
  'external-cli-model-error', 'external-cli-network', 'external-cli-arguments', 'external-cli-gemini-google-discontinued',
  'external-cli-codex-sign-in', 'external-cli-copilot-access'] as const;
export type HelperFailureCode = typeof helperFailureCodes[number];
/**
 * Kept for a failed run: the exit code, the sanitized end of the error stream, and of the output either its sanitized
 * end (when the CLI printed plain text, such as a usage error) or only the kinds of protocol frames it sent. The
 * assistant's text and tool transcripts inside protocol frames are never kept.
 */
export type HelperDiagnostics = { exit: number | null; stderr?: string; stdout?: string; frames?: string };
export type HelperFailure = { code?: HelperFailureCode; message?: string; diagnostics: HelperDiagnostics };

export const isHelperFailureCode = (code: unknown): code is HelperFailureCode =>
  (helperFailureCodes as readonly unknown[]).includes(code);

type Receipt = { exit: number | null; stdout: string; stderr?: string };

// Checked in this order: a rejected argument is the CLI's first answer, a quota answer often arrives as HTTP 429, and a
// sign-in answer often names a model.
const kinds: [HelperFailureCode, RegExp][] = [
  ['external-cli-arguments', /unexpected argument|unknown (?:option|argument|flag|command)|unrecognized (?:option|argument|subcommand)|invalid value '[^']*' for|argument '[^']*' is invalid|error loading config|unknown variant|invalid (?:option|configuration)|\busage: /i],
  ['external-cli-quota', /usage limit|quota|out of (?:credits?|usage|tokens)|credit balance|insufficient[ _-]?(?:quota|credits?|balance|funds)|billing|payment required|\b402\b|spend(?:ing)? limit|(?<!rate[ _-]?)limit (?:reached|exceeded)|exceeded your (?:current )?(?:plan|limit)|upgrade (?:your |to (?:a |the )?)?(?:plan|pro|subscription)|resource[ _]?exhausted|free (?:tier|requests)/i],
  ['external-cli-sign-in', /not (?:logged|signed) in|log ?in (?:required|expired)|(?:please|must|need to) (?:run )?[^.\n]{0,24}(?:log|sign) ?in|unauthori[sz]ed|unauthenticated|\b401\b|authentication (?:failed|required|error)|missing bearer|invalid (?:api[ _-]?key|x-api-key|credentials?|token)|(?:api[ _-]?key|credentials?) (?:is |are )?(?:invalid|missing|not (?:set|found|configured))|token (?:has |is )?expired|session (?:has )?expired|re-?auth|\/login\b/i],
  ['external-cli-rate-limited', /rate[ _-]?limit|too many requests|\b429\b|overloaded|\b529\b|server is busy|at capacity|try again (?:later|in \d)/i],
  ['external-cli-network', /\bE(?:NOTFOUND|CONNREFUSED|CONNRESET|TIMEDOUT|AI_AGAIN|HOSTUNREACH|NETUNREACH|PROTO)\b|getaddrinfo|socket hang up|network (?:error|is unreachable|request failed)|fetch failed|connection (?:refused|reset|error|timed out|closed)|could not (?:connect|resolve)|unable to (?:connect|resolve)|proxy|certificate|self[- ]signed|\bTLS\b|\bSSL\b|dns/i],
  ['external-cli-model-error', /model[^.\n]{0,60}(?:not found|not available|unavailable|not supported|unsupported|does not exist|no access|not allowed|deprecated)|(?:unknown|invalid|unsupported) model|model_not_found|(?:http|status|code|error)[ :=]*5\d\d\b|internal server error|api error|server error|bad gateway|service unavailable|context (?:length|window)|content (?:policy|filter)|refus/i],
];

/**
 * What Copilot CLI says when the signed-in GitHub account may not use it: no Copilot subscription (or a lapsed one), or an
 * organization policy that turns the CLI off. Both read "Access denied by policy settings" (GitHub's troubleshooting
 * guide, https://docs.github.com/en/copilot/how-tos/copilot-cli/set-up-copilot-cli/troubleshoot-copilot-cli-auth).
 */
const copilotAccess = /access denied by policy settings|not (?:have|has) (?:access to|a) (?:github )?copilot|no (?:active )?(?:github )?copilot (?:subscription|license|seat|access)|copilot (?:is )?(?:not enabled|disabled) for/i;
/** Copilot's own words for a missing, rejected or classic token: a new sign-in in OEP helps. */
const copilotSignIn = /no authentication information found|could not be validated|classic personal access tokens|token[^.\n]{0,40}not supported/i;

/**
 * What Codex says when its ChatGPT sign-in is stale: Codex 0.174 first asks the ChatGPT backend which workspace the account
 * belongs to ("workspace routing discovery failed", "... unauthorized (401)", "... timed out", "... missing backend
 * origin", "workspace routing requires a ChatGPT account id", "failed to load workspace requirements"), and a token it
 * cannot refresh ends the same way. Owner report 2026-12-11: a new `codex login` fixed "workspace routing discovery
 * failed · exit code 1".
 */
const codexSignIn = new RegExp(['workspace routing', 'workspace requirements', 'ChatGPT account id',
  "(?:access|refresh|id) token[^.\\n]{0,40}(?:could not|couldn't|cannot|can't|failed to) (?:be )?refresh", 'could not be refreshed',
  'refresh token[^.\\n]{0,40}(?:invalid|expired|revoked|already (?:been )?used)', '(?:sign|log) ?in again'].join('|'), 'i');

const record = (value: unknown) => value && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : undefined;
const text = (value: unknown): string | undefined => {
  if (typeof value === 'string') return value.trim() || undefined;
  const item = record(value);
  if (!item) return;
  // `{ error: { message, code } }`, `{ error: "..." }`, `{ message: "..." }` in any nesting the CLIs use.
  const parts = [text(item.message), text(item.error), text(item.detail), text(item.code),
    typeof item.code === 'number' ? 'code ' + item.code : undefined];
  return parts.filter(Boolean).join(' · ') || undefined;
};

export function classifyHelperFailure(evidence: string) {
  return kinds.find(([, pattern]) => pattern.test(evidence))?.[0];
}

const frames = (stdout: string) => stdout.split(/\r?\n/).flatMap(line => {
  if (!line.trim().startsWith('{')) return [];
  try { const item = record(JSON.parse(line)); return item ? [item] : []; } catch { return []; }
});

/**
 * The error the CLI reported in its protocol output, when it did. Never the assistant's reply or a tool transcript.
 * A CLI that tried again several times reports each attempt; the reason the run ended with is its last word.
 */
function protocolError(provider: Provider, stdout: string) {
  // One protocol frame per line (Codex, Claude Code), or a single object that may be printed over several lines.
  const items = frames(stdout);
  if (!items.length) { try { const whole = record(JSON.parse(stdout)); if (whole) items.push(whole); } catch { /* Not a protocol object. */ } }
  let failed: string | undefined;
  let last: string | undefined;
  for (const item of items) {
    if (provider === 'codex_cli') {
      if (item.type === 'turn.failed') failed = text(item.error ?? item.message) ?? failed;
      else if (item.type === 'error') last = text(item.message ?? item.error) ?? last;
      else if (item.type === 'item.completed' && record(item.item)?.type === 'error') last = text(record(item.item)?.message) ?? last;
    } else if (provider === 'gemini_cli') {
      if (item.error !== undefined) failed = text(item.error) ?? failed;
    } else if (item.type === 'result' && (item.is_error === true || item.subtype !== 'success')) {
      // Claude Code and Cursor Agent: the result frame carries the reason as its text or as `error`.
      const status = typeof item.api_error_status === 'number' ? 'HTTP ' + item.api_error_status : undefined;
      failed = [text(item.result), text(item.error), status].filter(Boolean).join(' · ') ||
        (typeof item.subtype === 'string' ? item.subtype : undefined) || failed;
    } else if (item.type === 'error' || item.type === 'system' && item.subtype === 'api_error') {
      last = text(item.error ?? item.message) ?? last;
    }
  }
  return failed ?? last;
}

const ansi = /\u001b\[[0-9;?]*[ -/]*[@-~]|\u001b\][^\u0007\u001b]*(?:\u0007|\u001b\\)|\u001b[@-Z\\-_]/g;
const messageLimit = 300;
const tailLimit = 800;
const stack = (line: string) => /^at .+\(?.+:\d+:\d+\)?$/.test(line) || /^(?:node:|Node\.js v|\^+$)/.test(line);
const lines = (output: string) => output.replace(ansi, '').split(/\r?\n/).map(line => line.trim()).filter(Boolean);

/** The part of a plain-text error stream that says what went wrong, without the stack trace below an error. */
function streamError(output: string | undefined, errorsOnly = false) {
  if (!output) return;
  const kept = lines(output).filter(line => !stack(line) && !/^[{}[\]]$/.test(line));
  // Of standard output only the lines that report a failure are quoted: the rest can be the conversation.
  if (errorsOnly) return kept.filter(line => errorLine.test(line)).slice(0, 4).join(' ') || undefined;
  // The first line that says "error" starts the message; otherwise the end of the stream is the best there is.
  const start = kept.findIndex(line => /error|failed|denied|limit|unauthori|not logged|expired|invalid|unexpected|usage/i.test(line));
  return (start >= 0 ? kept.slice(start, start + 4) : kept.slice(-3)).join(' ') || undefined;
}

function sanitize(message: string, redact: (text: string) => string, limit: number, fromEnd = false) {
    const single = message.replace(ansi, '').replace(/[\u0000-\u001f\u007f]+/g, ' ').replace(/\s+/g, ' ').trim();
  const safe = delegationSummaryText(single, redact)
    .replace(/(\b(?:https?|wss?):\/\/[^\s?#"'<>]+)[?#][^\s"'<>]*/gi, '$1')
    .replace(/\b[A-Za-z0-9_-]{32,}\b/g, credentialMarker)
    .replace(/\b[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}\b/g, '〔帳號已遮蔽〕');
  const characters = [...safe];
  if (characters.length <= limit) return safe.toWellFormed();
  return (fromEnd ? '…' + characters.slice(-(limit - 1)).join('').trimStart() : characters.slice(0, limit - 1).join('').trimEnd() + '…').toWellFormed();
}

/**
 * What the owner may read of the CLI's error: no secret OEP knows, no credential by shape, no long opaque string (a
 * request ID is as opaque as a token), no query string of a URL (sign-in links carry codes there), no local URL, no
 * local path and no account, on one line and at most 300 characters.
 */
export function sanitizeHelperMessage(message: string, redact: (text: string) => string = value => value) {
  return sanitize(message, redact, messageLimit);
}

// What a line that reports a failure says. Used to tell such a line from the text around it.
const errorLine = /error|fail|denied|refus|forbidden|limit|quota|unauthori|unauthenticated|not (?:logged|signed) in|log ?in|expired|invalid|unexpected|unknown|unrecognized|usage:|exception|panic|fatal|cannot|can't|could not|couldn't|unable|not found|missing|timed? ?out|exit code/i;

/**
 * The end of an output stream, sanitized the same way (see {@link sanitizeHelperMessage}), at most 800 characters.
 * With `errorsOnly`, only the lines that report a failure are kept: the standard output of a CLI that printed no
 * protocol can hold the conversation, or the text of a file it read, and that is not kept.
 */
const tail = (output: string | undefined, redact: (text: string) => string, errorsOnly = false) => {
  const kept = output ? lines(output).filter(line => !stack(line) && (!errorsOnly || errorLine.test(line))).slice(-12).join(' ⏎ ') : '';
  return kept ? sanitize(kept, redact, tailLimit, true) : undefined;
};

/** `thread.started, turn.started, error×9, turn.failed`: which protocol frames a run sent, without their content. */
function frameKinds(stdout: string) {
  const runs: [string, number][] = [];
  for (const item of frames(stdout)) {
    const kind = [item.type, item.subtype].filter(part => typeof part === 'string' && /^[\w.-]{1,40}$/.test(part)).join('/') || 'other';
    const previous = runs.at(-1);
    if (previous?.[0] === kind) previous[1]++;
    else runs.push([kind, 1]);
  }
  return runs.slice(-20).map(([kind, count]) => count > 1 ? `${kind}×${count}` : kind).join(', ') || undefined;
}

/**
 * Classifies a helper run that ended without a usable reply, and says what to keep of it. `message` is only what the
 * CLI itself reported as an error (its protocol error, or its error stream); the assistant's text and tool output are
 * never quoted.
 */
export function helperFailure(provider: Provider, receipt: Receipt, redact: (text: string) => string = value => value): HelperFailure {
  const stdout = receipt.stdout.trim();
  const protocol = frames(stdout).length > 0 || stdout.startsWith('{');
  const diagnostics: HelperDiagnostics = { exit: receipt.exit };
  const stderr = tail(receipt.stderr, redact);
  if (stderr) diagnostics.stderr = stderr;
  if (protocol) { const sent = frameKinds(stdout); if (sent) diagnostics.frames = sent; }
  else { const output = tail(stdout, redact, true); if (output) diagnostics.stdout = output; }
  const reported = protocolError(provider, stdout) ?? streamError(receipt.stderr) ??
    // A CLI that prints its error as plain text on stdout (no protocol frame at all).
    (protocol ? undefined : streamError(stdout, true));
  if (provider === 'gemini_cli' && [reported, receipt.stderr, protocol ? undefined : stdout].some(output =>
    /no longer supported for Gemini Code Assist for individuals/i.test(output?.replace(ansi, '') ?? ''))) {
    return { code: 'external-cli-gemini-google-discontinued', diagnostics };
  }
  if (!reported) return { diagnostics };
  // The whole error stream helps to classify, also when the protocol error is terse ("exit 1").
  const evidence = [reported, receipt.stderr?.replace(ansi, '').slice(-4000)].filter(Boolean).join('\n');
  let code = classifyHelperFailure(evidence);
  // Codex's sign-in failures get Codex's own next step (`codex login`). A rejected argument or a used-up plan stays what
  // it is: a new sign-in does not help there.
  if (provider === 'codex_cli' && code !== 'external-cli-arguments' && code !== 'external-cli-quota' &&
    (code === 'external-cli-sign-in' || codexSignIn.test(evidence))) code = 'external-cli-codex-sign-in';
  // Copilot without a subscription or with the CLI turned off by policy: a new sign-in does not help, the account does.
  if (provider === 'copilot_cli' && code !== 'external-cli-arguments') {
    if (copilotAccess.test(evidence)) code = 'external-cli-copilot-access';
    else if (copilotSignIn.test(evidence)) code = 'external-cli-sign-in';
  }
  const message = sanitizeHelperMessage(reported, redact);
  return { ...(code && { code }), ...(message && { message }), diagnostics };
}

/** One line for the owner: the helper's own words and how it left. */
export function helperFailureDetail({ message, diagnostics }: HelperFailure) {
  const exit = typeof diagnostics.exit === 'number' && diagnostics.exit !== 0 ? 'exit code ' + diagnostics.exit : undefined;
  return [message, exit].filter(Boolean).join(' · ') || undefined;
}
