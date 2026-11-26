import { request } from './api.js';
import { joinText, message } from './i18n.js';

export function sourceSegment(sourceId) {
  const match = /^source-extract-[a-f0-9]{64}-(\d+)$/.exec(sourceId ?? '');
  return match ? Number(match[1]) : undefined;
}

export function highlightQuote(excerpt, text, quote = '', offset) {
  const start = offset >= 0 && text.slice(offset, offset + quote.length) === quote ? offset : text.indexOf(quote);
  if (!quote || start < 0) {
    excerpt.textContent = text;
    return;
  }
  const mark = document.createElement('mark');
  mark.textContent = quote;
  excerpt.replaceChildren(text.slice(0, start), mark, text.slice(start + quote.length));
  return mark;
}

export function sourceLocation(locator = '', { segment, sourceId, ocr } = {}) {
  const recognized = /^(.*) \[OCR: (.+)\]$/.exec(locator);
  const place = recognized?.[1] ?? locator;
  const engine = ocr?.engine ?? recognized?.[2];
  const paragraph = Number.isSafeInteger(segment) && segment > 0 ? segment : sourceSegment(sourceId);
  const edited = /^owner-markdown:[a-f0-9]{64}:\d+:(\d+)-(\d+)$/.exec(place);
  const row = /#row=(\d+)$/.exec(place);
  const original = message('biMarkdown.originalVersion');
  let location;
  if (edited) {
    location = joinText([message('biMarkdown.editedVersion'), paragraph && message('biMarkdown.paragraph', { number: paragraph }),
      message('biMarkdown.characters', { first: Number(edited[1]) + 1, last: Number(edited[2]) })]);
  } else if (/^paragraph:\d+$/.test(place)) {
    location = joinText([original, message('biMarkdown.paragraph', { number: Number(place.slice(10)) })]);
  } else if (/^page:\d+$/.test(place)) {
    location = joinText([original, message('biMarkdown.page', { number: Number(place.slice(5)) })]);
  } else if (/^image:\d+$/.test(place)) {
    location = joinText([original, message('biMarkdown.image', { number: Number(place.slice(6)) })]);
  } else if (/^#L\d+(?:-L\d+)?$/.test(place)) {
    const [first, last = first] = place.slice(2).split('-L');
    location = first === last ? message('biMarkdown.lineNumber', { number: first }) : message('biMarkdown.lines', { first, last });
  } else if (row) {
    location = message('biMarkdown.rowNumber', { number: Number(row[1]) });
  } else if (/^markdown:\d+-\d+$/.test(place)) {
    const [first, last] = place.slice(9).split('-').map(Number);
    location = message('biMarkdown.characters', { first: first + 1, last });
  } else if (/^#[\p{L}][\p{L} -]{0,60}$/u.test(place) && !/[a-f0-9]{40,}/i.test(place)) {
    location = message('biMarkdown.section', { title: place.slice(1) });
  } else if (paragraph) {
    location = joinText([original, message('biMarkdown.paragraph', { number: paragraph })]);
  } else {
    location = message('cards.source-passage');
  }
  return joinText([location, engine && message('biOcr.evidence', { engine })]);
}

export async function loadEditedPassage(locator, quote, signal) {
  if (!locator.startsWith('owner-markdown:')) return { text: quote };
  try {
    const passage = await request('/api/knowledge/conversion-passage', { data: { locator }, signal });
    if (typeof passage.text === 'string' && passage.text.includes(quote)) return passage;
  } catch { /* Portable editions can open their frozen excerpt without the local conversion. */ }
  return { text: quote };
}
