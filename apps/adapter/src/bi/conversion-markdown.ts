import type { Segment } from './document-worker.ts';
import { conversionMarkers, escapeSourceMarkers } from '../../../web/src/conversion-markers.js';
export { stripConversionMarkers } from '../../../web/src/conversion-markers.js';

export const conversionMarkdownLimit = 164_000;

export function convertedMarkdown(segments: Segment[]) {
  return segments.map(({ text }) => text.replace(/\r\n?/g, '\n')).join('\n\n');
}

const editorSection = (locator: string) => `<!-- oep:section ${encodeURIComponent(locator)} -->`;

export function conversionEditorMarkdown(segments: Segment[]) {
  return segments.map(({ locator, text }, index) => {
    const body = escapeSourceMarkers(text.replace(/\r\n?/g, '\n'), index < segments.length - 1);
    return segments.length <= 1 ? body : `${editorSection(locator)}\n\n${body}`;
  }).join('\n\n');
}

export function conversionEditSections(markdown: string, original: Segment[]) {
  const changed = (segment: Segment, text: string) => ({ ...segment, text,
    ...(segment.unit === 'unsupported' && text.trim() && text.trim() !== segment.text.trim() && { unit: undefined, empty: false }) });
  if (original.length === 1) return [changed(original[0], markdown)];
  const markers = [...conversionMarkers(markdown)];
  const byMarker = new Map(original.map(segment => [encodeURIComponent(segment.locator), segment]));
  return markers.map((marker, index) => {
    const segment = byMarker.get(marker.locator) ?? { locator: marker.locator, text: '' };
    const body = markdown.slice(marker.end, markers[index + 1]?.start);
    return changed(segment, ((index ? '' : markdown.slice(0, marker.start)) + body).replace(/^\n+|\n+$/g, ''));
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
  const gaps = [
    ...Array.from(markdown.matchAll(/\n(?:[ \t]*\n)+/g), gap => ({ start: gap.index, end: gap.index + gap[0].length })),
    ...conversionMarkers(markdown),
  ].sort((a, b) => a.start - b.start);
  for (const gap of gaps) {
    append(start, gap.start);
    start = gap.end;
  }
  append(start, markdown.length);
  return result;
}
