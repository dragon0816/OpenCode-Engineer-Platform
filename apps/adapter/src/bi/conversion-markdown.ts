import type { Segment } from './document-worker.ts';

export const conversionMarkdownLimit = 164_000;

export function convertedMarkdown(segments: Segment[]) {
  return segments.map(({ text }) => text.replace(/\r\n?/g, '\n')).join('\n\n');
}

const sectionMarker = /^<!-- oep:section (\S+) -->[ \t]*$/gm;
const editorSection = (locator: string) => `<!-- oep:section ${encodeURIComponent(locator)} -->`;

export function conversionEditorMarkdown(segments: Segment[]) {
  return segments.length <= 1 ? convertedMarkdown(segments) :
    segments.map(({ locator, text }) => `${editorSection(locator)}\n\n${text}`).join('\n\n');
}

export const stripConversionMarkers = (markdown: string) =>
  markdown.replace(/^<!-- oep:section \S+ -->[ \t]*(?:\n[ \t]*\n|\n|$)/gm, '');

export function conversionEditSections(markdown: string, original: Segment[]) {
  const changed = (segment: Segment, text: string) => ({ ...segment, text,
    ...(segment.unit === 'unsupported' && text.trim() && text.trim() !== segment.text.trim() && { unit: undefined, empty: false }) });
  if (original.length === 1) return [changed(original[0], markdown)];
  const markers = [...markdown.matchAll(sectionMarker)];
  const byMarker = new Map(original.map(segment => [encodeURIComponent(segment.locator), segment]));
  return markers.map((match, index) => {
    const segment = byMarker.get(match[1]) ?? { locator: match[1], text: '' };
    const start = match.index + match[0].length;
    const body = markdown.slice(start, markers[index + 1]?.index);
    return changed(segment, ((index ? '' : markdown.slice(0, match.index)) + body).replace(/^\n+|\n+$/g, ''));
  });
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
  for (const gap of markdown.matchAll(/\n(?:[ \t]*\n)+|^<!-- oep:section \S+ -->[ \t]*$/gm)) {
    append(start, gap.index);
    start = gap.index + gap[0].length;
  }
  append(start, markdown.length);
  return result;
}
