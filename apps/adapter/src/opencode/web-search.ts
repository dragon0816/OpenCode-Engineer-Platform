import { BrowserSearchError, BrowserSearchEdgeMissing, BrowserSearchRateLimit,
  browserSearchReasons, networkSearchReason, type BrowserSearchReason } from '../../../launcher/src/browser-search.ts';
import { searxngLanguage } from '../../../launcher/src/searxng.ts';
import type { Runtime } from '../../../launcher/src/runtime.ts';
import type { WebStore } from '../runs/web-store.ts';
import { fallbackEngine, searchEngine, type SearchEngine, type SearchFallbackOrder } from './search-engines.ts';
import { objectRecord } from './tool-transport.ts';
import { searchResults, type SearchArgs } from './web-tools.ts';

type SearchRuntime = Partial<Pick<Runtime, 'webSearch' | 'browserSearch' | 'searxng' | 'redact'>>;
/** searxng is true when the bundled SearXNG may serve as the fallback source. */
export type SearchProvider = ({ kind: 'gateway'; selected: string } |
  { kind: 'browser'; selected?: string; engine: SearchEngine; fallbackOrder: SearchFallbackOrder } |
  { kind: 'searxng'; selected?: string }) & { searxng?: boolean };
export type SearchSource = SearchEngine | 'searxng' | 'gateway';
export type SearchFallbackReason = BrowserSearchReason | 'no-results' | 'gateway-unavailable' | 'searxng-unavailable';
export type SearchFallback = { from: SearchSource; to: SearchSource; reason: SearchFallbackReason };
export type SearchReport = { searchEngine?: SearchSource; searchFallback?: SearchFallback; searchIssue?: WebSearchIssue };
const sources = ['bing', 'duckduckgo', 'google', 'searxng', 'gateway'];
const fallbackReasons: readonly string[] = [...browserSearchReasons, 'no-results', 'gateway-unavailable', 'searxng-unavailable'];
const searchSource = (value: unknown): value is SearchSource => sources.includes(value as string);

export async function activeWebSearch(runtime: SearchRuntime, store: WebStore, signal?: AbortSignal):
  Promise<SearchProvider | undefined> {
  const selected = store.gatewaySearchDefault();
  const tools = selected ? await runtime.webSearch?.discover(signal) : undefined;
  signal?.throwIfAborted();
  // Settings may change while discovery is in flight.
  if (store.gatewaySearchDefault() !== selected) return;
  const searxng = store.searxngFallback() && Boolean(runtime.searxng?.available());
  if (selected && tools?.includes(selected)) return { kind: 'gateway', selected, searxng };
  if (runtime.browserSearch?.available()) return { kind: 'browser', selected, engine: store.browserSearchEngine(),
    fallbackOrder: store.browserSearchFallbackOrder(), searxng };
  // Without Edge or a Gateway search tool, the local SearXNG is the only source.
  if (searxng) return { kind: 'searxng', selected, searxng };
}

export function publicSearchProvider(provider: SearchProvider | undefined) {
  if (!provider) return null;
  return provider.kind === 'browser' ? { kind: provider.kind, engine: provider.engine, searxng: Boolean(provider.searxng) } :
    provider.kind === 'gateway' ? { kind: provider.kind, selected: provider.selected, searxng: Boolean(provider.searxng) } :
      { kind: provider.kind, searxng: true };
}

/** Searches the bundled SearXNG and filters its rows like every other source. */
export async function searxngSearch(runtime: SearchRuntime, args: SearchArgs, signal: AbortSignal, beforeRequest: () => void) {
  if (!runtime.searxng?.available()) throw new SearchSourceError('searxng-unavailable');
  beforeRequest();
  const query = args.domains?.length ? `${args.query} ${args.domains.map(domain => 'site:' + domain).join(' OR ')}` : args.query;
  try {
    const { rows } = await runtime.searxng.search(query, searxngLanguage(args.query), signal);
    return searchResults(rows, args, runtime.redact ?? (value => value), Date.now(), true);
  } catch (error) {
    signal.throwIfAborted();
    throw new SearchSourceError('searxng-unavailable', error);
  }
}

export class SearchSourceError extends Error {
  readonly reason: 'searxng-unavailable';
  constructor(reason: 'searxng-unavailable', cause?: unknown) {
    super(reason, { cause });
    this.reason = reason;
  }
}

async function primarySearch(runtime: SearchRuntime, provider: SearchProvider, args: SearchArgs, signal: AbortSignal,
  beforeRequest: () => void): Promise<SearchReport & { results: ReturnType<typeof searchResults> }> {
  if (provider.kind === 'browser') {
    return runtime.browserSearch!.searchWithFallback(provider.engine, args, signal, beforeRequest,
      fallbackEngine(provider.engine, provider.fallbackOrder));
  }
  if (provider.kind === 'searxng') return { searchEngine: 'searxng', results: await searxngSearch(runtime, args, signal, beforeRequest) };
  beforeRequest();
  return { results: await runtime.webSearch!.search(provider.selected, args, signal) };
}

/**
 * Runs the primary search. When it fails or finds nothing and SearXNG is allowed, the bundled SearXNG is tried once
 * and the report says so in searchFallback.
 */
export async function runWebSearch(runtime: SearchRuntime, provider: SearchProvider, args: SearchArgs, signal: AbortSignal,
  beforeRequest: () => void): Promise<SearchReport & { results: ReturnType<typeof searchResults> }> {
  signal.throwIfAborted();
  const from: SearchSource = provider.kind === 'browser' ? provider.engine : provider.kind;
  const canFallBack = provider.kind !== 'searxng' && provider.searxng === true && Boolean(runtime.searxng?.available());
  let primary: SearchReport & { results: ReturnType<typeof searchResults> };
  try {
    primary = await primarySearch(runtime, provider, args, signal, beforeRequest);
  } catch (error) {
    signal.throwIfAborted();
    // SearXNG connects directly with the same DNS, so a proxy or DNS failure would only repeat after its own timeout.
    if (!canFallBack || error instanceof BrowserSearchError && networkSearchReason(error.reason)) throw error;
    const reason: SearchFallbackReason = error instanceof BrowserSearchError ? error.reason :
      provider.kind === 'gateway' ? 'gateway-unavailable' : 'network';
    // A browser fallback that already ran (Bing to DuckDuckGo) reports its last engine as the source that failed.
    const failed = error instanceof BrowserSearchError && error.fallback ? error.fallback.to : from;
    try {
      const results = await searxngSearch(runtime, args, signal, beforeRequest);
      if (!results.length) throw error;
      return { searchEngine: 'searxng', searchFallback: { from: failed, to: 'searxng', reason }, results };
    } catch (fallback) {
      signal.throwIfAborted();
      throw fallback instanceof SearchSourceError ? error : fallback;
    }
  }
  if (primary.results.length || !canFallBack) return primary;
  try {
    const results = await searxngSearch(runtime, args, signal, beforeRequest);
    if (results.length) {
      return { searchEngine: 'searxng', searchFallback: { from: primary.searchEngine ?? from, to: 'searxng', reason: 'no-results' }, results };
    }
  } catch (error) {
    signal.throwIfAborted();
    if (!(error instanceof SearchSourceError)) throw error;
  }
  return primary;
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
  'gateway-unavailable': 'The configured Gateway search tool did not respond. Check Settings → Model → Search.',
  'browser-unavailable': 'Local search could not reach the selected search engine. Check Settings → Model → Search.',
  'searxng-unavailable': 'The local SearXNG search source did not respond. Check Settings → Model → Search.',
  'no-results': 'The search returned no usable results. Try a more specific query or other search terms.',
} as const;
export type WebSearchIssue = keyof typeof searchIssues;

export function webSearchFailure(provider: SearchProvider | undefined, error: unknown): WebSearchIssue {
  if (error instanceof BrowserSearchRateLimit) return 'rate-limit';
  if (error instanceof BrowserSearchError) return error.reason;
  if (error instanceof SearchSourceError) return error.reason;
  if (!provider || error instanceof BrowserSearchEdgeMissing) return 'edge-missing';
  return provider.kind === 'gateway' ? 'gateway-unavailable' : provider.kind === 'searxng' ? 'searxng-unavailable' : 'browser-unavailable';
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
      ...((searchEngine(engine) || engine === 'searxng') && { searchEngine: engine as SearchSource }),
      ...(searchSource(from) && searchSource(to) && fallbackReasons.includes(reason as string) &&
        { searchFallback: { from, to, reason: reason as SearchFallbackReason } }),
    };
  } catch { /* Earlier tool results may be plain references. */ }
}
