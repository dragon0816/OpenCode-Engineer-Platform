// What the owner's own message says about a build plan (DECISIONS 2026-12-02, field report on 1.0.38). A plan is shown and
// the model waits for the owner, unless the owner's message explicitly asks to build directly, or confirms a plan that an
// earlier message showed (the 「照這個計畫建置」 button sends such a sentence). The model's own claim never counts.
// The phrase lists ship in build-phrases.json; `<data>/build-phrases.json` with the same keys replaces a list.
import { readFileSync } from 'node:fs';
import { atRepo } from '../../../../launcher/src/paths.ts';
import { objectRecord } from '../../opencode/tool-transport.ts';
import { openWorkspaceFile } from '../workspace.ts';

export type BuildPhrases = { direct: string[]; confirm: string[] };
export type OwnerIntent = 'direct' | 'confirm' | undefined;
const phraseFile = 'build-phrases.json';

const list = (value: unknown) => Array.isArray(value) && value.length <= 200 &&
  value.every(item => typeof item === 'string' && item.trim().length > 0 && item.length <= 80) ? value as string[] : undefined;

/** The shipped phrase lists, replaced per key by a valid `build-phrases.json` in the data folder. */
export function buildPhrases(root?: string): BuildPhrases {
  const shipped = JSON.parse(readFileSync(atRepo('apps/adapter/src/runs/builder/' + phraseFile), 'utf8')) as BuildPhrases;
  if (!root) return shipped;
  let custom: Record<string, unknown> | undefined;
  try { custom = objectRecord(JSON.parse(openWorkspaceFile(root, phraseFile, 64 * 1024).data.toString('utf8'))); }
  catch { return shipped; }
  return { direct: list(custom?.direct) ?? shipped.direct, confirm: list(custom?.confirm) ?? shipped.confirm };
}

const normalize = (text: string) => text.normalize('NFKC').toLowerCase().replace(/[’‘`]/g, '\'').replace(/\s+/g, ' ');
// A phrase right after a negation ("don't build directly", 「不要直接建」) does not count.
const negated = (before: string) => /(?:不要|別|勿|先不|不想)\s*$/.test(before) || /\b(?:don't|do not|not|never)\s+$/.test(before);

function said(text: string, phrases: readonly string[]) {
  for (const phrase of phrases) {
    const target = normalize(phrase.trim());
    for (let index = text.indexOf(target); index >= 0; index = text.indexOf(target, index + 1)) {
      if (!negated(text.slice(Math.max(0, index - 12), index))) return true;
    }
  }
  return false;
}

/** Whether the owner's message asks to build directly, confirms a plan, or neither. */
export function ownerIntent(message: string, phrases: BuildPhrases): OwnerIntent {
  const text = normalize(message);
  return said(text, phrases.direct) ? 'direct' : said(text, phrases.confirm) ? 'confirm' : undefined;
}
