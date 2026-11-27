import { BrowserSearchError, BrowserSearchEdgeMissing, BrowserSearchRateLimit,
  browserSearchReasons, type BrowserSearchReason, type SearchFallback } from '../../../launcher/src/browser-search.ts';
import type { Runtime } from '../../../launcher/src/runtime.ts';
import type { WebStore } from '../runs/web-store.ts';
import { fallbackEngine, searchEngine, type SearchEngine, type SearchFallbackOrder } from './search-engines.ts';
import { objectRecord } from './tool-transport.ts';
import type { SearchArgs, searchResults } from './web-tools.ts';

type SearchRuntime = Partial<Pick<Runtime, 'webSearch' | 'browserSearch'>>;
export type SearchProvider = { kind: 'gateway'; selected: string } |
  { kind: 'browser'; selected?: string; engine: SearchEngine; fallbackOrder: SearchFallbackOrder };
export type SearchReport = { searchEngine?: SearchEngine; searchFallback?: SearchFallback; searchIssue?: WebSearchIssue };

export async function activeWebSearch(runtime: SearchRuntime, store: WebStore, signal?: AbortSignal):
  Promise<SearchProvider | undefined> {
  const selected = store.gatewaySearchDefault();
  const tools = selected ? await runtime.webSearch?.discover(signal) : undefined;
  signal?.throwIfAborted();
  // Settings may change while discovery is in flight.
  if (store.gatewaySearchDefault() !== selected) return;
  if (selected && tools?.includes(selected)) return { kind: 'gateway', selected };
  if (runtime.browserSearch?.available()) return { kind: 'browser', selected, engine: store.browserSearchEngine(),
    fallbackOrder: store.browserSearchFallbackOrder() };
}

export function publicSearchProvider(provider: SearchProvider | undefined) {
  if (!provider) return null;
  return provider.kind === 'browser' ? { kind: provider.kind, engine: provider.engine } : provider;
}

export async function runWebSearch(runtime: SearchRuntime, provider: SearchProvider, args: SearchArgs, signal: AbortSignal,
  beforeRequest: () => void): Promise<SearchReport & { results: ReturnType<typeof searchResults> }> {
  signal.throwIfAborted();
  if (provider.kind === 'browser') {
    return runtime.browserSearch!.searchWithFallback(provider.engine, args, signal, beforeRequest,
      fallbackEngine(provider.engine, provider.fallbackOrder));
  }
  beforeRequest();
  return { results: await runtime.webSearch!.search(provider.selected, args, signal) };
}

const searchIssues = {
  'edge-missing': 'Microsoft Edge is unavailable. Check Settings → Model → Search.',
  'engine-blocked': 'The selected search engine blocked the request or its results could not be read. Check Settings → Model → Search.',
  consent: 'The search engine requires consent. Check Settings → Model → Search.',
  challenge: 'The search engine returned an unusual-traffic or verification challenge.',
  'redirect-blocked': 'The search engine redirected away from its permitted results page.',
  layout: 'The results page did not contain readable search sources.',
  timeout: 'Local browser search timed out.',
  network: 'Microsoft Edge could not reach the search engine or the engine returned an HTTP error.',
  'rate-limit': 'The local search queue is full or timed out. Try again shortly.',
  'gateway-unavailable': 'The configured Gateway search tool did not respond. Check Settings → Model → Search.',
  'browser-unavailable': 'Local search could not reach the selected search engine. Check Settings → Model → Search.',
  'no-results': 'The search returned no usable results. Try a more specific query or other search terms.',
} as const;
export type WebSearchIssue = keyof typeof searchIssues;

export function webSearchFailure(provider: SearchProvider | undefined, error: unknown): WebSearchIssue {
  if (error instanceof BrowserSearchRateLimit) return 'rate-limit';
  if (error instanceof BrowserSearchError) return error.reason;
  if (!provider || error instanceof BrowserSearchEdgeMissing) return 'edge-missing';
  return provider.kind === 'gateway' ? 'gateway-unavailable' : 'browser-unavailable';
}

export function searchToolFailure(issue: WebSearchIssue, report?: SearchReport) {
  // OpenCode forwards completed tool output to the model. Keep unavailable lookups actionable.
  return { ...report, results: [], searchIssue: issue, message: searchIssues[issue] };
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
      ...(searchEngine(engine) && { searchEngine: engine }),
      ...(searchEngine(from) && searchEngine(to) && (browserSearchReasons as readonly unknown[]).includes(reason) &&
        { searchFallback: { from, to, reason: reason as BrowserSearchReason } }),
    };
  } catch { /* Earlier tool results may be plain references. */ }
}
