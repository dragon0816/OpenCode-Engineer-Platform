import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { helpPath, helpTerms, type HelpBundle, type HelpLanguage } from './format.ts';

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

export function searchHelp(bundle: HelpBundle | undefined, query: string, lang: HelpLanguage) {
  if (!bundle) return { state: 'error', code: 'help-unavailable' };
  const terms = helpTerms(query);
  const hits = bundle.topics.map(topic => {
    const index = new Map(topic.terms[lang]);
    const matches = [...terms].filter(term => index.has(term));
    const score = matches.reduce((sum, term) => sum + index.get(term)!, 0);
    return { topic, score, matches };
  }).filter(hit => hit.score > 0).sort((a, b) => b.score - a.score).slice(0, 3);
  return { release: bundle.release, edition: bundle.edition, topics: hits.map(({ topic, matches }) => {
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
