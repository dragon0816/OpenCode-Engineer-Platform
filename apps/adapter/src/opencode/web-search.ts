import { BrowserSearchBlocked, BrowserSearchEdgeMissing, BrowserSearchRateLimit } from '../../../launcher/src/browser-search.ts';
import type { Runtime } from '../../../launcher/src/runtime.ts';
import type { WebStore } from '../runs/web-store.ts';
import type { SearchEngine } from './search-engines.ts';
import type { SearchArgs } from './web-tools.ts';

type SearchRuntime = Partial<Pick<Runtime, 'webSearch' | 'browserSearch'>>;
export type SearchProvider = { kind: 'gateway'; selected: string } |
  { kind: 'browser'; selected?: string; engine: SearchEngine };

export async function activeWebSearch(runtime: SearchRuntime, store: WebStore, signal?: AbortSignal):
  Promise<SearchProvider | undefined> {
  const selected = store.gatewaySearchDefault();
  const tools = selected ? await runtime.webSearch?.discover(signal) : undefined;
  signal?.throwIfAborted();
  // Settings may change while discovery is in flight.
  if (store.gatewaySearchDefault() !== selected) return;
  if (selected && tools?.includes(selected)) return { kind: 'gateway', selected };
  if (runtime.browserSearch?.available()) return { kind: 'browser', selected, engine: store.browserSearchEngine() };
}

export function publicSearchProvider(provider: SearchProvider | undefined) {
  if (!provider) return null;
  return provider.kind === 'browser' ? { kind: provider.kind, engine: provider.engine } : provider;
}

export function runWebSearch(runtime: SearchRuntime, provider: SearchProvider, args: SearchArgs, signal: AbortSignal,
  beforeRequest: () => void) {
  signal.throwIfAborted();
  if (provider.kind === 'browser') return runtime.browserSearch!.search(provider.engine, args, signal, beforeRequest);
  beforeRequest();
  return runtime.webSearch!.search(provider.selected, args, signal);
}

const searchIssues = {
  'edge-missing': 'Microsoft Edge is unavailable. Check Settings → Model → Search.',
  'engine-blocked': 'The selected search engine blocked the request or its results could not be read. Check Settings → Model → Search.',
  'rate-limit': 'The local search queue is full or timed out. Try again shortly.',
  'gateway-unavailable': 'The configured Gateway search tool did not respond. Check Settings → Model → Search.',
  'browser-unavailable': 'Local search could not reach the selected search engine. Check Settings → Model → Search.',
  'no-results': 'The search returned no usable results. Try a more specific query or other search terms.',
} as const;
export type WebSearchIssue = keyof typeof searchIssues;

export function webSearchFailure(provider: SearchProvider | undefined, error: unknown): WebSearchIssue {
  if (error instanceof BrowserSearchRateLimit) return 'rate-limit';
  if (error instanceof BrowserSearchBlocked) return 'engine-blocked';
  if (!provider || error instanceof BrowserSearchEdgeMissing) return 'edge-missing';
  return provider.kind === 'gateway' ? 'gateway-unavailable' : 'browser-unavailable';
}

export function searchToolFailure(issue: WebSearchIssue) {
  // OpenCode forwards completed tool output to the model. Keep unavailable lookups actionable.
  return { results: [], searchIssue: issue, message: searchIssues[issue] };
}

export function reportedSearchIssue(text: string): WebSearchIssue | undefined {
  const issue = /"searchIssue"\s*:\s*"([a-z-]+)"/.exec(text)?.[1];
  return issue && Object.hasOwn(searchIssues, issue) ? issue as WebSearchIssue : undefined;
}
