import type { Provider } from './external-ledger.ts';
import { credentialMarker, delegationSummaryText } from './local-path-redaction.ts';

/**
 * Why a helper CLI (Claude Code, Codex, Cursor Agent, Gemini CLI) did not complete a message, as far as its own output
 * says. The owner has to tell "the plan's usage is used up" from "sign in again", and only the CLI knows which it was.
 * The code names the kind of failure; `message` is the CLI's own error text after sanitizing, for the owner to read.
 */
export const helperFailureCodes = ['external-cli-quota', 'external-cli-sign-in', 'external-cli-rate-limited',
  'external-cli-model-error', 'external-cli-network'] as const;
export type HelperFailureCode = typeof helperFailureCodes[number];
export type HelperFailure = { code?: HelperFailureCode; message?: string };

export const isHelperFailureCode = (code: unknown): code is HelperFailureCode =>
  (helperFailureCodes as readonly unknown[]).includes(code);

type Receipt = { exit: number | null; stdout: string; stderr?: string };

// Checked in this order: a quota answer often arrives as HTTP 429, and a sign-in answer often names a model.
const kinds: [HelperFailureCode, RegExp][] = [
  ['external-cli-quota', /usage limit|quota|out of (?:credits?|usage|tokens)|credit balance|insufficient[ _-]?(?:quota|credits?|balance|funds)|billing|payment required|\b402\b|spend(?:ing)? limit|(?<!rate[ _-]?)limit (?:reached|exceeded)|exceeded your (?:current )?(?:plan|limit)|upgrade (?:your |to (?:a |the )?)?(?:plan|pro|subscription)|resource[ _]?exhausted|free (?:tier|requests)/i],
  ['external-cli-sign-in', /not (?:logged|signed) in|log ?in (?:required|expired)|(?:please|must|need to) (?:run )?[^.\n]{0,24}(?:log|sign) ?in|unauthori[sz]ed|unauthenticated|\b401\b|authentication (?:failed|required|error)|invalid (?:api[ _-]?key|x-api-key|credentials?|token)|(?:api[ _-]?key|credentials?) (?:is |are )?(?:invalid|missing|not (?:set|found|configured))|token (?:has |is )?expired|session (?:has )?expired|re-?auth|\/login\b/i],
  ['external-cli-rate-limited', /rate[ _-]?limit|too many requests|\b429\b|overloaded|\b529\b|server is busy|at capacity|try again (?:later|in \d)/i],
  ['external-cli-network', /\bE(?:NOTFOUND|CONNREFUSED|CONNRESET|TIMEDOUT|AI_AGAIN|HOSTUNREACH|NETUNREACH|PROTO)\b|getaddrinfo|socket hang up|network (?:error|is unreachable|request failed)|fetch failed|connection (?:refused|reset|error|timed out|closed)|could not (?:connect|resolve)|unable to (?:connect|resolve)|proxy|certificate|self[- ]signed|\bTLS\b|\bSSL\b|dns/i],
  ['external-cli-model-error', /model[^.\n]{0,60}(?:not found|not available|unavailable|not supported|unsupported|does not exist|no access|not allowed|deprecated)|(?:unknown|invalid|unsupported) model|model_not_found|(?:http|status|code|error)[ :=]*5\d\d\b|internal server error|api error|server error|bad gateway|service unavailable|context (?:length|window)|content (?:policy|filter)|refus/i],
];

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

/** The error the CLI reported in its protocol output, when it did. Never the assistant's reply or a tool transcript. */
function protocolError(provider: Provider, stdout: string) {
  const found: string[] = [];
  const add = (value: unknown) => { const message = text(value); if (message && !found.includes(message)) found.push(message); };
  // One protocol frame per line (Codex, Claude Code), or a single object that may be printed over several lines.
  const candidates = [...stdout.split(/\r?\n/).filter(line => line.trim().startsWith('{')).slice(-200), stdout];
  for (const line of candidates) {
    let item: Record<string, unknown> | undefined;
    try { item = record(JSON.parse(line)); } catch { continue; }
    if (!item) continue;
    if (provider === 'codex_cli') {
      if (item.type === 'error') add(item.message ?? item.error ?? item);
      if (item.type === 'turn.failed') add(item.error ?? item.message);
    } else if (provider === 'gemini_cli') {
      if (item.error !== undefined) add(item.error);
    } else if (item.type === 'result' && (item.is_error === true || item.subtype !== 'success')) {
      // Claude Code and Cursor Agent: the result frame carries the reason as its text or as `error`.
      add(item.result);
      add(item.error);
      if (typeof item.api_error_status === 'number') add('HTTP ' + item.api_error_status);
      if (!found.length && typeof item.subtype === 'string') add(item.subtype);
    } else if (item.type === 'error' || item.type === 'system' && item.subtype === 'api_error') {
      add(item.error ?? item.message);
    }
  }
  return found.join(' · ') || undefined;
}

const ansi = /\u001b\[[0-9;?]*[ -/]*[@-~]|\u001b\][^\u0007\u001b]*(?:\u0007|\u001b\\)|\u001b[@-Z\\-_]/g;
const messageLimit = 300;

/** The last lines of a plain-text error stream, without the stack trace below an error. */
function streamError(output: string | undefined) {
  if (!output) return;
  const lines = output.replace(ansi, '').split(/\r?\n/).map(line => line.trim())
    .filter(line => line && !/^at .+\(?.+:\d+:\d+\)?$/.test(line) && !/^(?:node:|Node\.js v|\^+$|\{|\}|\[|\])/.test(line));
  // The first line that says "error" starts the message; otherwise the end of the stream is the best there is.
  const start = lines.findIndex(line => /error|failed|denied|limit|unauthori|not logged|expired/i.test(line));
  return (start >= 0 ? lines.slice(start, start + 4) : lines.slice(-3)).join(' ') || undefined;
}

/**
 * What the owner may read of the CLI's error: no secret OEP knows, no credential by shape, no long opaque string (a
 * request ID is as opaque as a token), no query string of a URL (sign-in links carry codes there), no local URL and no
 * local path, on one line and at most 300 characters.
 */
export function sanitizeHelperMessage(message: string, redact: (text: string) => string = value => value) {
  const single = message.replace(ansi, '').replace(/[\u0000-\u001f\u007f]+/g, ' ').replace(/\s+/g, ' ').trim();
  const safe = delegationSummaryText(single, redact)
    .replace(/(\b(?:https?|wss?):\/\/[^\s?#"'<>]+)[?#][^\s"'<>]*/gi, '$1')
    .replace(/\b[A-Za-z0-9_-]{32,}\b/g, credentialMarker)
    .replace(/\b[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}\b/g, '〔帳號已遮蔽〕');
  const cut = [...safe].length > messageLimit ? [...safe].slice(0, messageLimit - 1).join('').trimEnd() + '…' : safe;
  return cut.toWellFormed();
}

/**
 * Classifies a helper run that ended without a usable reply. `message` is only what the CLI itself reported as an error
 * (its protocol error, or its error stream); the assistant's text and tool output are never quoted.
 */
export function helperFailure(provider: Provider, receipt: Receipt, redact: (text: string) => string = value => value): HelperFailure {
  const reported = protocolError(provider, receipt.stdout) ?? streamError(receipt.stderr) ??
    // A CLI that prints its error as plain text on stdout (no protocol frame at all).
    (receipt.stdout.trim() && !receipt.stdout.trim().startsWith('{') ? streamError(receipt.stdout) : undefined);
  if (!reported) return {};
  // The whole error stream helps to classify, also when the protocol error is terse ("exit 1").
  const evidence = [reported, receipt.stderr?.replace(ansi, '').slice(-4000)].filter(Boolean).join('\n');
  const code = kinds.find(([, pattern]) => pattern.test(evidence))?.[0];
  const message = sanitizeHelperMessage(reported, redact);
  return { ...(code && { code }), ...(message && { message }) };
}
