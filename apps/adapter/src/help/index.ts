import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { helpLanguages, helpPath, helpTerms, type HelpBundle, type HelpLanguage } from './format.ts';

export function loadHelp(root: string, release: string, edition?: HelpBundle['edition']): HelpBundle | undefined {
  try {
    const bundle: HelpBundle = JSON.parse(readFileSync(join(root, helpPath), 'utf8'));
    if (bundle.format === 1 && bundle.release === release && (!edition || edition === bundle.edition) && Array.isArray(bundle.topics) &&
        (bundle.edition === 'company' || bundle.edition === 'public' && bundle.topics.every(topic => topic.edition === 'public'))) {
      return bundle;
    }
  } catch { /* A source checkout or older release can lack the compiled help. */ }
}

function summary(topic: HelpBundle['topics'][number]) {
  const { id, title, appliesTo, edition, category, paths } = topic;
  return { id, title, appliesTo, edition, category, paths };
}

const labelText = (value: string) => value.normalize('NFKC').toLowerCase().replace(/[^\p{L}\p{N}]+/gu, ' ').trim();
const labelName = (label: string) => labelText(label.replace(/\s*[(（][^()（）]+[)）]$/, ''));

function labelMatch(text: string, label: string) {
  if (label.length < 2) return false;
  const start = /^[a-z0-9]/.test(label) ? '(?<![a-z0-9])' : '';
  const end = /[a-z0-9]$/.test(label) ? '(?![a-z0-9])' : '';
  return new RegExp(start + label + end, 'u').test(text);
}

/** Resolve a UI reference using the labels compiled from both web locale catalogs. */
export function matchHelpTopic(bundle: HelpBundle | undefined, query: string) {
  const text = labelText(query);
  let best: { id: string; path: string; score: number } | undefined;
  let tied = false;
  for (const topic of bundle?.topics ?? []) {
    if (topic.edition !== 'public') continue;
    for (const lang of helpLanguages) {
      for (const path of topic.paths[lang]) {
        const labels = path.split(' → ');
        const names = labels.map(labelName);
        const matched = [...new Set(names.filter(label => labelMatch(text, label)))];
        if (!matched.length) continue;
        const score = matched.length * 1000 + Math.max(...matched.map(label => label.length));
        if (!best || score > best.score) {
          const lastMatch = names.findLastIndex(label => matched.includes(label));
          best = { id: topic.id, path: labels.slice(0, lastMatch + 1).join(' → '), score };
          tied = false;
        } else if (score === best.score && topic.id !== best.id) tied = true;
      }
    }
  }
  if (best) return tied ? { id: undefined } : { id: best.id, path: best.path };
}

export function searchHelp(bundle: HelpBundle | undefined, query: string, lang: HelpLanguage) {
  const searched = { source: 'OEP help', query, lang };
  if (!bundle) return { state: 'error', code: 'help-unavailable', searched };
  const uiMatch = matchHelpTopic(bundle, query);
  const terms = helpTerms(query);
  const hits = bundle.topics.map(topic => {
    const index = new Map(topic.terms[lang]);
    const matches = [...terms].filter(term => index.has(term));
    const score = matches.reduce((sum, term) => sum + index.get(term)!, 0);
    return { topic, score, matches, uiMatch: Number(uiMatch?.id === topic.id) };
  }).filter(hit => hit.score > 0 || hit.uiMatch).sort((a, b) => b.uiMatch - a.uiMatch || b.score - a.score).slice(0, 3);
  return { release: bundle.release, edition: bundle.edition, searched, topics: hits.map(({ topic, matches }) => {
    const paragraphs = topic.body[lang].split(/\n(?=\S)/).filter(line => line.trim() && !line.startsWith('#'));
    const top = paragraphs.map(text => {
      const words = helpTerms(text);
      return { text, score: matches.filter(term => words.has(term)).length };
    }).sort((a, b) => b.score - a.score)[0]?.text ?? topic.body[lang];
    const snippet = top.length > 320 ? top.slice(0, 319) + '…' : top;
    return { ...summary(topic), snippet };
  }) };
}

export function readHelp(bundle: HelpBundle | undefined, id: string) {
  if (!bundle) return { state: 'error', code: 'help-unavailable' };
  const topic = bundle.topics.find(topic => topic.id === id);
  return topic ? { release: bundle.release, ...summary(topic), body: topic.body } : { state: 'error', code: 'help-topic-not-found' };
}
