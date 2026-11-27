const engines = ['bing', 'duckduckgo', 'google'] as const;
export type SearchEngine = typeof engines[number];
export const defaultSearchEngine: SearchEngine = 'bing';
export const searchEngine = (value: unknown): value is SearchEngine =>
  engines.some(engine => engine === value);

export type SearchFallbackOrder = 'bing' | 'duckduckgo';
export const searchFallbackOrder = (value: unknown): value is SearchFallbackOrder =>
  value === 'bing' || value === 'duckduckgo';

export function fallbackEngine(engine: SearchEngine, first: SearchFallbackOrder): SearchFallbackOrder {
  if (engine !== first) return first;
  return first === 'bing' ? 'duckduckgo' : 'bing';
}
