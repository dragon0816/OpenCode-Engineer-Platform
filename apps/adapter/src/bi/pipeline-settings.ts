import { parseAsk } from '../../../../packages/knowledge/src/ask.ts';
import { string } from '../../../../packages/knowledge/src/snapshot.ts';
import { dashboardViews, isDashboardLayout, type DashboardView } from '../../../../packages/knowledge/src/bi/dashboard.ts';
import type { Analysis, Skill } from './domain-packs.ts';
import { defaultOcr, parseOcr, type OcrOptions } from './document-ocr.ts';

export type Question = { question: string; expect: string | null; must?: string[]; mustNot?: string[]; check?: 'coverage' };
export type PipelineSettings = {
  convert: { reader: 'auto' | 'text' | 'html' | 'pdf' | 'image'; ocr: OcrOptions; removeClutter: boolean };
  ingest: { method: 'model' | 'rules' | 'assistant'; model: string; assistant?: string; labels: Record<string, string>;
    duplicates: 'hold' | 'update'; minEvidence: number; skill?: string; authoredSkill?: Skill; skillInstructions?: string };
  testing: { name: string; model: string; questions: Question[]; threshold: number; evidenceChecks: boolean };
  dashboard: DashboardView[];
  analysisLayout?: string[];
  analysisDefinitions?: Analysis[];
  schemaTemplate?: string;
};
export type PipelineMode = 'automatic' | 'step';
export const defaults: PipelineSettings = {
  convert: { reader: 'auto', ocr: defaultOcr, removeClutter: true },
  ingest: { method: 'model', model: '', labels: {}, duplicates: 'hold', minEvidence: 1 },
  testing: { name: 'Default', model: '', questions: [], threshold: 100, evidenceChecks: true },
  dashboard: [...dashboardViews],
};

function record(value: unknown): Record<string, unknown> {
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error('Invalid BI stage settings');
  return value as Record<string, unknown>;
}

function oneOf<const T extends string>(value: unknown, options: readonly T[]): T {
  const match = options.find(option => option === value);
  if (match === undefined) throw new Error('Invalid BI option');
  return match;
}

function integer(value: unknown, min: number, max: number) {
  if (typeof value !== 'number' || !Number.isInteger(value) || value < min || value > max) throw new Error('Invalid BI threshold');
  return value;
}

function bool(value: unknown) {
  if (typeof value !== 'boolean') throw new Error('Invalid BI option');
  return value;
}

export function ingestSkillSettings(value: unknown, skills: readonly string[]) {
  const input = record(value);
  return {
    ...(input.skill ? { skill: oneOf(input.skill, skills) } : {}),
    ...(input.skillInstructions ? { skillInstructions: string(input.skillInstructions, 'Skill instructions', 18_000).trim() } : {}),
  };
}

export function stageSettings(stage: unknown, value: unknown, fields: string[], aliases: readonly string[],
  skills: readonly string[] = [''], analyses: readonly string[] = [], assistants: readonly string[] = []): Partial<PipelineSettings> {
  if (stage === 'dashboard') {
    const input = Array.isArray(value) ? { views: value } : record(value);
    const panels = input.analyses ?? [];
    if (!isDashboardLayout(input.views) || !Array.isArray(panels) || new Set(panels).size !== panels.length ||
        !panels.every(panel => analyses.includes(panel))) throw new Error('Invalid BI Dashboard layout');
    return { dashboard: input.views, ...(input.analyses !== undefined && { analysisLayout: panels }) };
  }
  const input = record(value);
  const model = () => oneOf(input.model, ['', ...aliases]);
  switch (stage) {
    case 'convert': {
      const ocr = input.ocr === undefined ? defaultOcr : parseOcr(input.ocr);
      if (!ocr) throw new Error('Invalid BI OCR settings');
      return { convert: { reader: oneOf(input.reader, ['auto', 'text', 'html', 'pdf', 'image']), ocr,
        removeClutter: input.removeClutter === undefined ? defaults.convert.removeClutter : bool(input.removeClutter) } };
    }
    case 'ingest': {
      const labels = Object.entries(record(input.labels));
      if (labels.some(([field]) => field !== 'name' && !fields.includes(field))) {
        throw new Error('Field rules must match the selected schema');
      }
      const method = oneOf(input.method, ['model', 'rules', 'assistant']);
      // 助理擷取 names one of the helpers offered under 轉換助理; it is chosen separately from conversion.
      const assistant = method === 'assistant' ? oneOf(input.assistant, assistants) : undefined;
      return { ingest: { method, model: model(), ...(assistant && { assistant }),
        ...ingestSkillSettings(input, skills),
        labels: Object.fromEntries(labels.map(([field, label]) => [field, string(label, 'rule', 500).trim()])),
        duplicates: oneOf(input.duplicates, ['hold', 'update']), minEvidence: integer(input.minEvidence, 1, fields.length) } };
    }
    case 'testing': {
      if (!Array.isArray(input.questions) || input.questions.length > 24) throw new Error('Expected up to 24 benchmark questions');
      const questions = input.questions.map(value => {
        const row = record(value);
        const query = parseAsk({ vault: 'benchmark', question: row.question });
        if (!query) throw new Error('Invalid benchmark question');
        const words = (value: unknown) => {
          if (!Array.isArray(value) || value.length > 24) throw new Error('Invalid BI benchmark terms');
          return value.map(term => string(term, 'benchmark term', 300).trim()).filter(Boolean);
        };
        return { question: query.question, expect: row.expect === null ? null : string(row.expect, 'expected answer', 300).trim(),
          ...(row.must !== undefined && { must: words(row.must) }), ...(row.mustNot !== undefined && { mustNot: words(row.mustNot) }),
          ...(row.check === 'coverage' && { check: 'coverage' as const }) };
      });
      return { testing: { name: string(input.name, 'question set', 80).trim(), model: model(), questions,
        threshold: integer(input.threshold, 1, 100), evidenceChecks: bool(input.evidenceChecks) } };
    }
    default: throw new Error('Unknown BI stage');
  }
}
