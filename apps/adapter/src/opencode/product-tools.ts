import { objectRecord } from './tool-transport.ts';

export const docsTool = 'oep_docs_search';
export const docsToolDefinition = {
  name: docsTool, description: 'Search bundled OEP product documentation offline. Cite the returned title, heading, release and local href.',
  properties: { query: { type: 'string', minLength: 1, maxLength: 500 }, locale: { enum: ['zh-TW', 'en'] },
    limit: { type: 'integer', minimum: 1, maximum: 8 } },
  required: ['query'],
  validate(args: unknown) {
    const input = objectRecord(args);
    if (!input || Object.keys(input).some(name => !['query', 'locale', 'limit'].includes(name))) return false;
    const { query, locale, limit } = input;
    return typeof query === 'string' && query.length <= 500 && Boolean(query.trim()) &&
      (locale === undefined || locale === 'en' || locale === 'zh-TW') &&
      (limit === undefined || typeof limit === 'number' && Number.isInteger(limit) && limit >= 1 && limit <= 8);
  },
};
export const productTools = [docsToolDefinition];
