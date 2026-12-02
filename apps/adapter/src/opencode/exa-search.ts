import { randomUUID } from 'node:crypto';
import { readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { isIP } from 'node:net';
import { boundedUpstreamText, redactFields } from '../../../../scripts/phase0/probe-redaction.ts';
import type { CredentialEnvironment } from '../runs/custom-mcp-credentials.ts';
import { objectRecord } from './tool-transport.ts';
import { publicAddress, publicHostname, webURL } from './web-read.ts';
import { searchResults, type SearchArgs } from './web-tools.ts';

export const exaCredentialName = 'OEP_EXA_API_KEY';
export const exaAttemptBudget = 2_500;
const endpoint = 'https://mcp.exa.ai/mcp';
const defaultCooldown = 60 * 60_000;
const quotaMessage = /\b(?:quota|(?:rate|usage|credit|credit balance|billing|plan) limit|insufficient (?:funds|credits)|out of credits|payment required|too many requests)\b/i;

type ExaFailure = 'exa-quota' | 'exa-unavailable';
type Cooldown = { reason: ExaFailure; until: number };
type ExaAttempt = { engine: 'exa'; outcome: 'ok' | 'no-results' | 'timeout' | ExaFailure; status?: number;
  durationMs: number; results: number };

export class ExaSearchError extends Error {
  readonly reason: ExaFailure;
  constructor(reason: ExaFailure) {
    super(reason);
    this.reason = reason;
  }
}

function savedCooldown(file: string): Cooldown | undefined {
  try {
    const state = objectRecord(JSON.parse(readFileSync(file, 'utf8')));
    const until = state?.until;
    const reason = state?.reason;
    if (typeof until === 'number' && Number.isSafeInteger(until) && until <= 8.64e15 &&
        (reason === 'exa-quota' || reason === 'exa-unavailable')) {
      return { until, reason };
    }
  } catch { /* A missing or unreadable state file leaves the service eligible. */ }
}

function retryAt(headers: Headers, now: number) {
  const value = headers.get('retry-after')?.trim();
  const retry = value && (/^\d+$/.test(value) ? now + Number(value) * 1_000 : Date.parse(value));
  if (typeof retry === 'number' && Number.isSafeInteger(retry) && retry >= now && retry <= 8.64e15) return Math.max(retry, now + 1_000);
  return now + defaultCooldown;
}

function payload(text: string) {
  // The pinned OpenCode integration accepts JSON or a streamable HTTP MCP response.
  const messages = text.trimStart().startsWith('{') ? [text] :
    text.split(/\r?\n\r?\n/).map(event => event.split(/\r?\n/)
      .filter(line => line.startsWith('data:')).map(line => line.slice(5).trimStart()).join('\n'));
  for (const message of messages) {
    if (!message.trimStart().startsWith('{')) continue;
    const record = objectRecord(JSON.parse(message));
    if (record?.id === 1 && (record.result !== undefined || record.error !== undefined)) return record;
  }
}

function exaRows(result: Record<string, unknown>) {
  if (!Array.isArray(result.content)) throw new ExaSearchError('exa-unavailable');
  return result.content.flatMap(item => {
    const part = objectRecord(item);
    if (part?.type !== 'text' || typeof part.text !== 'string') return [];
    return part.text.split(/\r?\n\r?\n---\r?\n\r?\n/).flatMap(block => {
      const url = webURL(block.match(/^URL:[ \t]*(.+)$/m)?.[1].trim() ?? '');
      if (!url) return [];
      const host = url.hostname.replace(/^\[|\]$/g, '');
      if (!(isIP(host) ? publicAddress(host) : publicHostname(host))) return [];
      return [{ url: url.href, title: block.match(/^Title:[ \t]*(.+)$/m)?.[1].trim(),
        date: block.match(/^Published:[ \t]*(.+)$/m)?.[1].trim(),
        snippet: block.match(/^(?:Highlights|Text):[ \t]*\r?\n?([\s\S]*)$/m)?.[1].trim() }];
    });
  });
}

export function exaSearch(file: string, credentials: CredentialEnvironment, redact: (value: string) => string,
  options: { fetch?: typeof fetch; now?: () => number; onAttempt?: (attempt: ExaAttempt) => void;
    onKey?: (key: string) => void } = {}) {
  const now = options.now ?? Date.now;
  let cooldown = savedCooldown(file);
  let key: string | undefined;
  let revision = 0;
  try { key = credentials.readCredentials([exaCredentialName])[exaCredentialName] || undefined; }
  catch { /* Use the public Exa endpoint if Windows Credential Manager is unavailable. */ }
  if (key) options.onKey?.(key);

  function persist(next?: Cooldown) {
    cooldown = next;
    if (!next) {
      rmSync(file, { force: true });
      return;
    }
    const temporary = file + '.' + randomUUID() + '.tmp';
    try {
      writeFileSync(temporary, JSON.stringify(next), { flag: 'wx', mode: 0o600 });
      renameSync(temporary, file);
    } finally { rmSync(temporary, { force: true }); }
  }
  const cooling = () => cooldown && cooldown.until > now() ? cooldown : undefined;
  const remember = (attemptRevision: number, next?: Cooldown) => {
    if (attemptRevision !== revision || !next && !cooldown) return;
    try { persist(next); }
    catch { /* Keep the current decision in memory if the state directory is temporarily unavailable. */ }
  };

  return {
    status() {
      const blocked = cooling();
      const state = blocked?.reason === 'exa-quota' ? 'quota-exhausted' : blocked ? 'failing' : 'available';
      return { state, until: blocked?.until, keyConfigured: Boolean(key) } as const;
    },
    saveKey(value: string | null) {
      credentials.writeCredential(exaCredentialName, value);
      if ((value || undefined) === key) return;
      key = value || undefined;
      if (key) options.onKey?.(key);
      remember(++revision);
    },
    async search(args: SearchArgs, parent: AbortSignal, beforeRequest: () => void) {
      parent.throwIfAborted();
      const blocked = cooling();
      if (blocked) throw new ExaSearchError(blocked.reason);
      const requestKey = key;
      const attemptRevision = revision;
      const started = performance.now();
      const timeout = AbortSignal.timeout(exaAttemptBudget);
      const signal = AbortSignal.any([parent, timeout]);
      let status: number | undefined;
      let headers = new Headers();
      const report = (outcome: ExaAttempt['outcome'], results = 0) => {
        try { options.onAttempt?.({ engine: 'exa', outcome, status, durationMs: Math.round(performance.now() - started), results }); }
        catch { /* Logging must not interrupt a search. */ }
      };
      const query = args.query.trim() + (args.domains?.length === 1 ? ' site:' + args.domains[0] : '');
      beforeRequest();
      try {
        const response = await (options.fetch ?? fetch)(endpoint, {
          method: 'POST', redirect: 'manual', signal,
          headers: { accept: 'application/json, text/event-stream', 'content-type': 'application/json',
            ...(requestKey && { 'x-api-key': requestKey }) },
          body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/call',
            params: { name: 'web_search_exa', arguments: { query, numResults: Math.min(args.max_results ?? 8, 8) } } }),
        });
        status = response.status;
        headers = response.headers;
        if (!response.ok) {
          await response.body?.cancel();
          throw new ExaSearchError(status === 402 || status === 429 ? 'exa-quota' : 'exa-unavailable');
        }
        const reply = payload(await boundedUpstreamText(response, undefined, 256 * 1024));
        const result = objectRecord(reply?.result);
        if (!result || reply?.error || result.isError === true) {
          const error = objectRecord(reply?.error);
          const code = error?.code;
          const messages = Array.isArray(result?.content) ? result.content.map(item => objectRecord(item)?.text) : [];
          const detail = [error?.message, ...messages]
            .filter(value => typeof value === 'string').join(' ');
          throw new ExaSearchError(code === 429 || code === 402 || quotaMessage.test(detail) ? 'exa-quota' : 'exa-unavailable');
        }
        const hideKey = redactFields(requestKey ? [requestKey] : []);
        const results = searchResults(exaRows(result), args, value => hideKey(redact(value)));
        remember(attemptRevision);
        report(results.length ? 'ok' : 'no-results', results.length);
        return results;
      } catch (error) {
        if (parent.aborted) {
          report('timeout');
          parent.throwIfAborted();
        }
        const reason = error instanceof ExaSearchError ? error.reason : 'exa-unavailable';
        remember(attemptRevision, { reason, until: retryAt(headers, now()) });
        report(timeout.aborted ? 'timeout' : reason);
        throw new ExaSearchError(reason);
      }
    },
  };
}
