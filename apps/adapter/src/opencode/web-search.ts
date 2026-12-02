import { BrowserSearchError, BrowserSearchEdgeMissing, BrowserSearchRateLimit,
  browserSearchReasons, networkSearchReason, type BrowserSearchReason } from '../../../launcher/src/browser-search.ts';
import { searxngLanguage } from '../../../launcher/src/searxng.ts';
import type { Runtime } from '../../../launcher/src/runtime.ts';
import type { WebStore } from '../runs/web-store.ts';
import { searchEngine, type SearchEngine } from './search-engines.ts';
import { ExaSearchError } from './exa-search.ts';
import { objectRecord } from './tool-transport.ts';
import { searchResults, type SearchArgs } from './web-tools.ts';

type SearchRuntime = Partial<Pick<Runtime, 'exaSearch' | 'webSearch' | 'browserSearch' | 'searxng' | 'redact' | 'logWebSearch'>>;
type SearchSettings = Pick<WebStore, 'gatewaySearchDefault' | 'searxngFallback'>;
export type SearchProvider = { exa: boolean; browser: boolean; searxng: boolean; selected?: string };
export type SearchSource = SearchEngine | 'exa' | 'searxng' | 'gateway';
export type SearchFallbackReason = BrowserSearchReason | 'exa-quota' | 'exa-unavailable' | 'gateway-unavailable' |
  'searxng-unavailable' | 'rate-limit' | 'edge-missing';
export type SearchFallback = { from: SearchSource; to: SearchSource; reason: SearchFallbackReason };
export type SearchReport = { searchEngine?: SearchSource; searchFallback?: SearchFallback; searchIssue?: WebSearchIssue };
type SearchResult = SearchReport & { results: ReturnType<typeof searchResults> };
const fallbackReasons: readonly string[] = [...browserSearchReasons, 'exa-quota', 'exa-unavailable', 'gateway-unavailable',
  'searxng-unavailable', 'rate-limit', 'edge-missing'];
const searchSource = (value: unknown): value is SearchSource =>
  searchEngine(value) || value === 'exa' || value === 'searxng' || value === 'gateway';
const searchBudget = 10_000;

export function activeWebSearch(runtime: SearchRuntime, store: SearchSettings): SearchProvider | undefined {
  const exa = Boolean(runtime.exaSearch);
  const browser = Boolean(runtime.browserSearch?.available());
  const searxng = store.searxngFallback() && Boolean(runtime.searxng?.available());
  const selected = runtime.webSearch && store.gatewaySearchDefault();
  if (exa || browser || searxng || selected) return { exa, browser, searxng, selected };
}

export function publicSearchProvider(provider: SearchProvider | undefined) {
  return provider ? { order: [
    ...provider.exa ? ['exa'] : [],
    ...provider.browser ? ['duckduckgo', 'bing'] : [],
    ...provider.searxng ? ['searxng'] : [],
    ...provider.selected ? ['gateway'] : [],
  ], ...(provider.selected && { selected: provider.selected }) } : null;
}

type SourceFailure = 'searxng-unavailable' | 'gateway-unavailable';
export class SearchSourceError extends Error {
  readonly reason: SourceFailure;
  constructor(reason: SourceFailure) {
    super(reason);
    this.reason = reason;
  }
}

/** Records fixed metadata for one fallback request and preserves the caller's authorization failure. */
async function serviceSearch(runtime: SearchRuntime, engine: 'searxng' | 'gateway', signal: AbortSignal,
  beforeRequest: () => void, request: (onStatus: (status: number) => void) => Promise<SearchResult['results']>) {
  signal.throwIfAborted();
  const started = performance.now();
  beforeRequest();
  let status: number | undefined;
  const report = (outcome: string, results = 0) => {
    try { runtime.logWebSearch?.({ engine, outcome, status, results, durationMs: Math.round(performance.now() - started) }); }
    catch { /* Logging must not interrupt a search. */ }
  };
  try {
    const results = await request(value => { status = value; });
    report(results.length ? 'ok' : 'no-results', results.length);
    return results;
  } catch {
    report(signal.aborted ? 'timeout' : 'unavailable');
    signal.throwIfAborted();
    throw new SearchSourceError(engine === 'searxng' ? 'searxng-unavailable' : 'gateway-unavailable');
  }
}

/** Searches the bundled SearXNG and filters its rows like every other source. */
export async function searxngSearch(runtime: SearchRuntime, args: SearchArgs, signal: AbortSignal, beforeRequest: () => void) {
  if (!runtime.searxng?.available()) throw new SearchSourceError('searxng-unavailable');
  const query = args.domains?.length ? `${args.query} ${args.domains.map(domain => 'site:' + domain).join(' OR ')}` : args.query;
  return serviceSearch(runtime, 'searxng', signal, beforeRequest, async onStatus => {
    const { rows } = await runtime.searxng!.search(query, searxngLanguage(args.query), signal, onStatus);
    return searchResults(rows, args, runtime.redact ?? (value => value), Date.now(), true);
  });
}

export async function runWebSearch(runtime: SearchRuntime, provider: SearchProvider, args: SearchArgs, parent: AbortSignal,
  beforeRequest: () => void): Promise<SearchResult> {
  parent.throwIfAborted();
  const deadline = performance.now() + searchBudget;
  const remaining = () => Math.max(0, Math.floor(deadline - performance.now()));
  const limited = (budget: number) => AbortSignal.any([parent, AbortSignal.timeout(Math.max(0, budget))]);
  let denied: { error: unknown } | undefined;
  const authorize = () => {
    try { beforeRequest(); }
    catch (error) { denied = { error }; throw error; }
  };
  let last: { from: SearchSource; reason: SearchFallbackReason } | undefined;
  let failure: unknown;
  let empty: SearchResult | undefined;
  const accept = (result: SearchResult, source: SearchSource) => {
    const searchEngine = result.searchEngine ?? source;
    const searchFallback = result.searchFallback ?? (last && { ...last, to: searchEngine });
    return { ...result, searchEngine, searchFallback };
  };

  if (provider.exa && runtime.exaSearch) {
    try {
      // A successful Exa response is authoritative for the search, even when it found zero usable results.
      return { searchEngine: 'exa', results: await runtime.exaSearch.search(args, parent, authorize) };
    } catch (error) {
      parent.throwIfAborted();
      if (denied) throw denied.error;
      if (!(error instanceof ExaSearchError)) throw error;
      last = { from: 'exa', reason: error.reason };
      failure = error;
    }
  }

  if (provider.browser && runtime.browserSearch && remaining()) {
    // Reserve a small window for each configured fallback after Edge.
    const reserve = (provider.searxng ? 1_250 : 0) + (provider.selected ? 1_250 : 0);
    const budget = Math.max(1, remaining() - reserve);
    const signal = limited(budget);
    try {
      const result = await runtime.browserSearch.searchWithFallback('duckduckgo', args, signal, authorize, 'bing', budget);
      const report = accept(result, 'duckduckgo');
      if (result.results.length) return report;
      empty = report;
      last = { from: report.searchEngine, reason: 'no-results' };
    } catch (error) {
      parent.throwIfAborted();
      if (denied) throw denied.error;
      const reason = error instanceof BrowserSearchError ? error.reason : error instanceof BrowserSearchRateLimit ? 'rate-limit' :
        error instanceof BrowserSearchEdgeMissing ? 'edge-missing' : signal.aborted ? 'timeout' : 'network';
      failure = error instanceof BrowserSearchRateLimit || error instanceof BrowserSearchEdgeMissing ? error :
        error instanceof BrowserSearchError ? error : new BrowserSearchError(reason as BrowserSearchReason);
      last = { from: error instanceof BrowserSearchError ? error.fallback?.to ?? 'duckduckgo' : 'duckduckgo', reason };
    }
  }

  if (provider.searxng && remaining() && !networkSearchReason(last?.reason ?? '')) {
    const signal = limited(remaining() - (provider.selected ? 1_250 : 0));
    try {
      const report = accept({ results: await searxngSearch(runtime, args, signal, authorize) }, 'searxng');
      if (report.results.length) return report;
      empty ??= report;
      last = { from: 'searxng', reason: 'no-results' };
    } catch (error) {
      parent.throwIfAborted();
      if (denied) throw denied.error;
      last = { from: 'searxng', reason: 'searxng-unavailable' };
      if (!failure || failure instanceof ExaSearchError) failure = new SearchSourceError('searxng-unavailable');
    }
  }

  if (provider.selected && runtime.webSearch && remaining()) {
    const selected = provider.selected;
    const signal = limited(remaining());
    try {
      const report = accept({ results: await serviceSearch(runtime, 'gateway', signal, authorize,
        onStatus => runtime.webSearch!.search(selected, args, signal, onStatus)) }, 'gateway');
      if (report.results.length) return report;
      empty ??= report;
    } catch {
      parent.throwIfAborted();
      if (denied) throw denied.error;
      if (!failure || failure instanceof ExaSearchError) failure = new SearchSourceError('gateway-unavailable');
    }
  }

  if (empty) return empty;
  throw failure ?? new BrowserSearchError('timeout');
}

const searchIssues = {
  'edge-missing': 'Microsoft Edge is unavailable. Check Settings → Model → Search.',
  'engine-blocked': 'The selected search engine blocked the request or its results could not be read. Check Settings → Model → Search.',
  consent: 'The search engine requires consent. Check Settings → Model → Search.',
  challenge: 'The search engine returned an unusual-traffic or verification challenge.',
  'redirect-blocked': 'The search engine redirected away from its permitted results page.',
  layout: 'The results page did not contain readable search sources.',
  timeout: 'Local browser search timed out.',
  network: 'Microsoft Edge could not connect to the search engine.',
  'engine-http': 'The search engine answered with an HTTP error.',
  'proxy-unreachable': 'This network sends web traffic through a proxy (Windows Internet Options), but OEP could not connect to that proxy. Check the network or VPN connection.',
  'proxy-auth': 'The network proxy asked for sign-in. OEP could not sign in with the current Windows account, or the proxy refused it.',
  'proxy-blocked': 'The network proxy refused the connection to the search engine: the site is blocked on this network.',
  'proxy-upstream': 'The network proxy could not reach the search engine.',
  dns: 'The search engine’s name could not be resolved on this network (DNS).',
  'rate-limit': 'The local search queue is full or timed out. Try again shortly.',
  'exa-quota': 'Exa has reached its search quota or rate limit. Check Settings → Model → Search.',
  'exa-unavailable': 'Exa web search did not respond. Check Settings → Model → Search.',
  'gateway-unavailable': 'The configured Gateway search tool did not respond. Check Settings → Model → Search.',
  'browser-unavailable': 'Local search could not reach the selected search engine. Check Settings → Model → Search.',
  'searxng-unavailable': 'The local SearXNG search source did not respond. Check Settings → Model → Search.',
  'no-results': 'The search returned no usable results. Try a more specific query or other search terms.',
} as const;
export type WebSearchIssue = keyof typeof searchIssues;

export function webSearchFailure(provider: SearchProvider | undefined, error: unknown): WebSearchIssue {
  if (error instanceof BrowserSearchRateLimit) return 'rate-limit';
  if (error instanceof BrowserSearchError) return error.reason;
  if (error instanceof SearchSourceError || error instanceof ExaSearchError) return error.reason;
  if (!provider || error instanceof BrowserSearchEdgeMissing) return 'edge-missing';
  return 'browser-unavailable';
}

/** Told to the model after a failed search, so it answers at once instead of waiting for another failure. */
export const searchUnavailableAdvice = 'Web search is unavailable for the rest of this turn. Do not call web search again in this turn; answer from your own knowledge and say that web search was unavailable.';

export function searchToolFailure(issue: WebSearchIssue, report?: SearchReport) {
  // OpenCode forwards completed tool output to the model. Keep unavailable lookups actionable.
  return { ...report, results: [], searchIssue: issue,
    message: issue === 'no-results' || issue === 'rate-limit' ? searchIssues[issue] : `${searchIssues[issue]} ${searchUnavailableAdvice}` };
}

export function failedSearchFallback(error: unknown): SearchReport | undefined {
  if (error instanceof BrowserSearchError && error.fallback) return { searchFallback: error.fallback };
}

export function reportedSearch(text: string): SearchReport | undefined {
  try {
    const report = objectRecord(JSON.parse(text));
    if (!report) return;
    const { searchIssue, searchEngine: engine } = report;
    const { from, to, reason } = objectRecord(report.searchFallback) ?? {};
    return {
      ...(typeof searchIssue === 'string' && Object.hasOwn(searchIssues, searchIssue) &&
        { searchIssue: searchIssue as WebSearchIssue }),
      ...(searchSource(engine) && { searchEngine: engine }),
      ...(searchSource(from) && searchSource(to) && fallbackReasons.includes(reason as string) &&
        { searchFallback: { from, to, reason: reason as SearchFallbackReason } }),
    };
  } catch { /* Earlier tool results may be plain references. */ }
}
