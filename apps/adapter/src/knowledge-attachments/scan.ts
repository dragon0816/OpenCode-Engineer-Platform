// The credential check applied to HTML attachments. It is the same check a Git or Knowledge Service push applies to
// outgoing files (`SourceGit`): the runtime's own secrets, the knowledge credential rules and the repository secret
// scan without the network rules. It runs when a page is attached or replaced, so the author can fix a match in the HTML
// right away, and again at push time for the pages that would be sent (DECISIONS 2026-12-08, review follow-up).
import { detect } from '../../../../scripts/phase0/secret-scan.mjs';
import { sensitiveKnowledgeText } from '../../../../packages/knowledge/src/portable.ts';

/** Where a match was found. Line and column count from 1; line 0 means the attachment's file name. */
export type AttachmentFinding = { line: number; column: number; excerpt: string };

/** A page refused when it is attached or replaced, with the place to edit. */
export class AttachmentSecretFound extends Error {
  readonly attachment: { name: string } & AttachmentFinding;
  constructor(attachment: AttachmentSecretFound['attachment']) {
    super('attachment-secret');
    this.attachment = attachment;
  }
}

export function attachmentSecret(text: string, secret?: (text: string) => boolean, known: readonly string[] = []) {
  return Boolean(secret?.(text)) || sensitiveKnowledgeText(text) ||
    detect(text, known.filter(value => value.length >= 4), { network: false }).length > 0;
}

// Context shown around a match. The match itself, up to the end of the word it ends in, is masked.
const before = 24;
const after = 16;

function mask(match: string) {
  // Keep a keyword such as "password:" readable and hide the value after it.
  const split = /^(.*[\s:=]["']?)(\S.*)$/s.exec(match);
  const [shown, hidden] = split ? [split[1], split[2]] : [match.slice(0, 4), match.slice(4)];
  const keep = split ? Math.min(2, hidden.length - 1) : 0;
  return shown + hidden.slice(0, Math.max(0, keep)) + '•'.repeat(Math.min(8, Math.max(3, hidden.length - keep)));
}

const flat = (value: string) => value.replace(/\s+/g, ' ');

/** Checks an attachment's file name, then its text. The name is reported as line 0. */
export function findAttachmentProblem(name: string, text: string, secret?: (text: string) => boolean, known: readonly string[] = []) {
  const named = findAttachmentSecret(name, secret, known);
  return named ? { ...named, line: 0, column: 0 } : findAttachmentSecret(text, secret, known);
}

/**
 * Finds the first match of the attachment check and returns its line, column and a short excerpt with the match masked.
 * Returns undefined when the text passes. The search narrows the smallest span that still matches, so the location also
 * holds for matches the rules find only after decoding.
 */
export function findAttachmentSecret(text: string, secret?: (text: string) => boolean, known: readonly string[] = [])
  : AttachmentFinding | undefined {
  const check = (value: string) => attachmentSecret(value, secret, known);
  if (!check(text)) return;
  const lines = text.split('\n');
  for (const [index, line] of lines.entries()) {
    if (check(line)) {
      // The shortest prefix that matches ends the match; the latest start that still matches begins it.
      let low = 1;
      let high = line.length;
      while (low < high) {
        const middle = (low + high) >> 1;
        if (check(line.slice(0, middle))) high = middle;
        else low = middle + 1;
      }
      const end = low;
      let start = 0;
      let top = end - 1;
      while (start < top) {
        const middle = (start + top + 1) >> 1;
        if (check(line.slice(middle, end))) start = middle;
        else top = middle - 1;
      }
      const wordEnd = end + (/^\S*/.exec(line.slice(end))?.[0].length ?? 0);
      const head = Math.max(0, start - before);
      const excerpt = (head > 0 ? '…' : '') + flat(line.slice(head, start)) + mask(line.slice(start, wordEnd)) +
        flat(line.slice(wordEnd, wordEnd + after)) + (wordEnd + after < line.length ? '…' : '');
      return { line: index + 1, column: [...line.slice(0, start)].length + 1, excerpt: excerpt.trim() };
    }
  }
  // The match spans lines (for example an encoded value split across them): point to the start of the page.
  return { line: 1, column: 1, excerpt: '…' };
}
