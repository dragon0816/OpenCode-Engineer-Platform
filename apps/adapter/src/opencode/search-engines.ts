const engines = ['bing', 'duckduckgo', 'google'] as const;
export type SearchEngine = typeof engines[number];
export const defaultSearchEngine: SearchEngine = 'bing';
export const searchEngine = (value: unknown): value is SearchEngine =>
  engines.some(engine => engine === value);
