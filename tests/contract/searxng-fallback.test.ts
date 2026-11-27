import assert from 'node:assert/strict';
import { test } from 'node:test';
import { BrowserSearchError } from '../../apps/launcher/src/browser-search.ts';
import { activeWebSearch, reportedSearch, runWebSearch, searxngSearch, webSearchFailure } from '../../apps/adapter/src/opencode/web-search.ts';
import type { WebStore } from '../../apps/adapter/src/runs/web-store.ts';

type Rows = { title: string; url: string; snippet: string; date: string | null; engines: string[] }[];
const rows: Rows = [{ title: 'Synthetic Taipei weather', url: 'https://weather.example.org/taipei', snippet: '24 degrees', date: null, engines: ['bing'] },
  { title: 'Synthetic index', url: 'https://index.example.org/twii', snippet: 'Index', date: null, engines: ['bing'] }];

function setup(options: { primary: 'fail' | 'empty' | 'ok'; searxng?: 'ok' | 'empty' | 'fail' | 'missing'; enabled?: boolean }) {
  const queries: { source: string; query: string; language?: string }[] = [];
  const runtime = {
    redact: (value: string) => value,
    browserSearch: {
      available: () => true,
      searchWithFallback: async (engine: string, args: { query: string }) => {
        queries.push({ source: engine, query: args.query });
        if (options.primary === 'fail') throw new BrowserSearchError('challenge', { from: 'bing', to: 'duckduckgo', reason: 'challenge' });
        return { results: options.primary === 'ok' ? [{ title: 'Primary', url: 'https://primary.example.org/', snippet: '', date: null }] : [] };
      },
    },
    searxng: {
      available: () => options.searxng !== 'missing',
      search: async (query: string, language: string) => {
        queries.push({ source: 'searxng', query, language });
        if (options.searxng === 'fail') throw new Error('synthetic SearXNG failure');
        return { rows: options.searxng === 'empty' ? [] : rows, unresponsive: [] };
      },
    },
  };
  const store = {
    gatewaySearchDefault: () => undefined, browserSearchEngine: () => 'bing', browserSearchFallbackOrder: () => 'bing',
    searxngFallback: () => options.enabled ?? true,
  } as unknown as WebStore;
  return { runtime: runtime as unknown as Parameters<typeof runWebSearch>[0], store, queries };
}

const never = () => new AbortController().signal;
let authorized = 0;
const authorize = () => { authorized++; };

test('a failed primary search falls back to the local SearXNG and reports it', async () => {
  const { runtime, store, queries } = setup({ primary: 'fail', searxng: 'ok' });
  const provider = await activeWebSearch(runtime, store);
  assert.deepEqual(provider, { kind: 'browser', selected: undefined, engine: 'bing', fallbackOrder: 'bing', searxng: true });
  const before = authorized;
  const report = await runWebSearch(runtime, provider!, { query: '台北市 今天 天氣' }, never(), authorize);
  assert.equal(report.searchEngine, 'searxng');
  // The browser had already moved from Bing to DuckDuckGo, so DuckDuckGo is the source that failed last.
  assert.deepEqual(report.searchFallback, { from: 'duckduckgo', to: 'searxng', reason: 'challenge' });
  assert.deepEqual(report.results.map(result => result.url), rows.map(row => row.url));
  assert.deepEqual(queries.at(-1), { source: 'searxng', query: '台北市 今天 天氣', language: 'zh-TW' });
  assert.equal(authorized - before, 1, 'the SearXNG request is authorized and audited like any search');
  assert.deepEqual(reportedSearch(JSON.stringify(report)), { searchEngine: 'searxng', searchFallback: report.searchFallback });
});

test('an empty primary search tries SearXNG; a disabled or missing SearXNG keeps the primary result', async () => {
  const empty = setup({ primary: 'empty', searxng: 'ok' });
  const provider = (await activeWebSearch(empty.runtime, empty.store))!;
  const report = await runWebSearch(empty.runtime, provider, { query: 'synthetic', domains: ['example.org'] }, never(), authorize);
  assert.deepEqual(report.searchFallback, { from: 'bing', to: 'searxng', reason: 'no-results' });
  assert.equal(empty.queries.at(-1)!.query, 'synthetic site:example.org');
  for (const options of [{ enabled: false }, { searxng: 'missing' as const }]) {
    const off = setup({ primary: 'fail', searxng: 'ok', ...options });
    const offProvider = (await activeWebSearch(off.runtime, off.store))!;
    assert.equal(offProvider.searxng, false);
    await assert.rejects(runWebSearch(off.runtime, offProvider, { query: 'synthetic' }, never(), authorize), { reason: 'challenge' });
    assert.ok(!off.queries.some(query => query.source === 'searxng'));
  }
  // When SearXNG fails too, the primary failure is reported.
  const both = setup({ primary: 'fail', searxng: 'fail' });
  const bothProvider = (await activeWebSearch(both.runtime, both.store))!;
  await assert.rejects(runWebSearch(both.runtime, bothProvider, { query: 'synthetic' }, never(), authorize), { reason: 'challenge' });
  const quiet = setup({ primary: 'empty', searxng: 'empty' });
  const quietReport = await runWebSearch(quiet.runtime, (await activeWebSearch(quiet.runtime, quiet.store))!, { query: 'synthetic' }, never(), authorize);
  assert.deepEqual(quietReport, { results: [] });
});

test('SearXNG serves alone without Edge, and the explicit search reports an unavailable source', async () => {
  const { runtime, store } = setup({ primary: 'ok', searxng: 'ok' });
  const alone = { ...runtime, browserSearch: { available: () => false } } as unknown as typeof runtime;
  const provider = await activeWebSearch(alone, store);
  assert.deepEqual(provider, { kind: 'searxng', selected: undefined, searxng: true });
  const report = await runWebSearch(alone, provider!, { query: 'synthetic' }, never(), authorize);
  assert.equal(report.searchEngine, 'searxng');
  assert.equal(report.searchFallback, undefined);
  const missing = setup({ primary: 'ok', searxng: 'missing' });
  await assert.rejects(searxngSearch(missing.runtime, { query: 'synthetic' }, never(), authorize), (error: unknown) =>
    webSearchFailure(undefined, error) === 'searxng-unavailable');
});
