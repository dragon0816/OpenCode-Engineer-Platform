// Ported from dragon0816/agentic-engineering-platform feature_plugins/bi_knowledge/python/aep_bi/host/bi_bench.py @ 861d0c0ca0813073f3944d4aff88818980beff2a, used with the rights holder's permission
import { randomUUID } from 'node:crypto';
import { verifyKnowledgeAnswer, type ModelResult } from '../../../../packages/knowledge/src/ask.ts';
import { normalizedPassage, searchTerms } from '../../../../packages/knowledge/src/retrieval.ts';
import { sha256, type Snapshot } from '../../../../packages/knowledge/src/snapshot.ts';
import { knowledgeInstructions } from '../opencode/knowledge-model.ts';
import type { PipelineSettings, Question } from './pipeline-settings.ts';

type TestSettings = PipelineSettings['testing'];
type Completion = (prompt: string, input: unknown, signal: AbortSignal, alias?: string) => Promise<ModelResult>;
type Outcome = Question & { passed: boolean; state: 'verified' | 'abstain' | 'unavailable' | 'invalid';
  answer?: string; harnessComplete?: boolean;
  citations?: { source: string; locator: string; quote: string; text: string; card?: { id: string; key: string; title: string } }[] };
export type BenchmarkRating = 'good' | 'fair' | 'poor';
export type BenchmarkRatings = { choices: BenchmarkRating[]; good: number; fair: number; poor: number; score: number };
export type BenchmarkReport = { id?: string; completedAt?: string; name: string; state: 'passed' | 'failed' | 'skipped'; threshold: number;
  passed: number; total: number; evidence?: boolean; results: Outcome[] };

const benchmarkInstructions = knowledgeInstructions +
  '\nFor this benchmark, add an "answer" string to the answer object. Use the string for the response to the user and the citations for its supporting excerpts. Use only facts supported by the cited excerpts. Keep the abstention format.';

function modelAnswer(content: string): { answer?: string; citationResponse: string } {
  try {
    const value = JSON.parse(content.trim().replace(/^\x60{3}(?:json)?\s*([\s\S]*?)\s*\x60{3}$/i, '$1'));
    if (value?.state === 'answer' && typeof value.answer === 'string') {
      const { answer, ...citationResponse } = value as { answer: string; state: string; citations?: unknown };
      return { answer: answer.trim().slice(0, 4000).toWellFormed(), citationResponse: JSON.stringify(citationResponse) };
    }
  } catch {
    return { answer: content.trim().slice(0, 4000).toWellFormed(), citationResponse: content };
  }
  return { citationResponse: content };
}

export async function runBenchmark(snapshot: Snapshot, settings: TestSettings, complete: Completion | undefined,
  signal: AbortSignal): Promise<BenchmarkReport> {
  const sources = new Map(snapshot.sources.map(({ id, ref }) => [id, ref]));
  const passages = snapshot.passages.map(({ sourceId, ...passage }) => ({ ...passage, source: sources.get(sourceId) ?? '' }));
  const cards = new Map(snapshot.cards.map(({ id, key, title }) => [id, { id, key, title }]));
  const citation = ({ source, locator, cardId, text }: typeof passages[number], quote: string) => ({
    source, locator, quote, text, card: cardId ? cards.get(cardId) : undefined,
  });
  const evidence = settings.evidenceChecks ? passages.length > 0 && passages.every(passage =>
    Boolean(passage.source && passage.locator && passage.text.trim()) && sha256(passage.text) === passage.sha256) : undefined;
  const results: Outcome[] = [];
  for (const row of settings.questions) {
    const { question, expect, must, mustNot, check } = row;
    signal.throwIfAborted();
    if (check === 'coverage') {
      const covered = passages.filter(passage => passage.cardId && passage.source && passage.locator && sha256(passage.text) === passage.sha256);
      results.push({ ...row, state: covered.length ? 'verified' : 'abstain', passed: covered.length > 0,
        citations: covered.slice(0, 3).map(passage => citation(passage, passage.text)) });
      continue;
    }
    const { words, parts, specs } = searchTerms(question);
    const terms = new Set([...words, ...parts, ...specs]);
    const selected = passages.map(passage => {
      const tokens = searchTerms(passage.text);
      return { passage, score: [...tokens.words, ...tokens.parts, ...tokens.specs].filter(token => terms.has(token)).length };
    }).filter(({ score }) => score).sort((a, b) => b.score - a.score).slice(0, 12).map(({ passage }) => passage);
    if (!complete) {
      results.push({ ...row, state: 'unavailable', passed: false });
      continue;
    }
    if (!selected.length) {
      results.push({ ...row, state: 'abstain', passed: expect === null && must === undefined && mustNot === undefined });
      continue;
    }
    const response = await complete(benchmarkInstructions,
      { question, evidence: selected.map(({ id, text }) => ({ id, text })) }, signal, settings.model || undefined);
    signal.throwIfAborted();
    const model = 'content' in response ? modelAnswer(response.content) : undefined;
    const answer = model && verifyKnowledgeAnswer({ question, revision: snapshot.publication.revision,
      passages: selected }, model.citationResponse);
    const state = answer?.state ?? ('failure' in response ? 'unavailable' : 'invalid');
    const byPassage = new Map(selected.map(passage => [passage.id, passage]));
    const citations = answer?.state === 'verified' ?
      answer.citations.map(({ passageID, quote }) => citation(byPassage.get(passageID)!, quote)) : undefined;
    const output: Omit<Outcome, 'passed'> = { ...row, state, citations, answer: model?.answer || citations?.map(({ quote }) => quote).join('\n'),
      harnessComplete: Boolean(answer) };
    const contains = (text: string, wanted: string) => normalizedPassage(text).toLowerCase().includes(normalizedPassage(wanted).toLowerCase());
    if (must !== undefined || mustNot !== undefined) {
      const text = citations?.map(({ quote }) => quote).join('\n');
      results.push({ ...output, passed: Boolean(text && (must ?? []).every(term => contains(text, term)) &&
        (mustNot ?? []).every(term => !contains(text, term))) });
      continue;
    }
    results.push({ ...output, passed: expect === null ? state === 'abstain' : Boolean(citations?.some(({ quote }) => contains(quote, expect))) });
  }
  const passed = results.filter(result => result.passed).length;
  const total = results.length;
  const state = evidence === false || total && passed * 100 < total * settings.threshold ? 'failed' : total ? 'passed' : 'skipped';
  return { id: randomUUID(), completedAt: new Date().toISOString(), name: settings.name, state, threshold: settings.threshold,
    passed, total, evidence, results };
}
