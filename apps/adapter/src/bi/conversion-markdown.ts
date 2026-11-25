import type { Segment } from './document-worker.ts';

export const conversionMarkdownLimit = 164_000;

export function convertedMarkdown(segments: Segment[]) {
  return segments.map(({ text }) => text.replace(/\r\n?/g, '\n')).join('\n\n');
}

export function editedSegments(markdown: string, scope: string, revision: number): Segment[] {
  const result: Segment[] = [];
  function append(start: number, limit: number) {
    if (!markdown.slice(start, limit).trim()) return;
    while (start < limit) {
      let end = Math.min(start + 6000, limit);
      if (!markdown.slice(start, end).isWellFormed()) end--;
      result.push({ locator: `owner-markdown:${scope}:${revision}:${start}-${end}`, text: markdown.slice(start, end) });
      start = end;
    }
  }
  let start = 0;
  for (const gap of markdown.matchAll(/\n(?:[ \t]*\n)+/g)) {
    append(start, gap.index);
    start = gap.index + gap[0].length;
  }
  append(start, markdown.length);
  return result;
}
