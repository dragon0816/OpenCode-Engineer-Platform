import { request } from './api.js';

export async function loadEditedPassage(locator, quote, signal) {
  if (!locator.startsWith('owner-markdown:')) return quote;
  try {
    const { text } = await request('/api/knowledge/conversion-passage', { data: { locator }, signal });
    if (typeof text === 'string' && text.includes(quote)) return text;
  } catch { /* Portable editions can open their frozen excerpt without the local conversion. */ }
  return quote;
}
