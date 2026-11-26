import type { Snapshot } from '../snapshot.ts';

export type FieldDefinition = { kind: string; class: string; options?: string[]; aliases?: Record<string, string>;
  range?: [number, number]; basis?: 'inference' | 'metadata' };

export type BiSchemaTemplate = {
  file: string;
  reference: string;
  version: string;
  cardType: string;
  label: string;
  rules: Record<string, string>;
  required: string[];
  definitions?: Record<string, FieldDefinition>;
};

export function biTemplate(schema: Snapshot['schema']) {
  const template = schema.document.template as Partial<BiSchemaTemplate> | undefined;
  if (!template || typeof template.file !== 'string' || typeof template.reference !== 'string' ||
      typeof template.version !== 'string' || typeof template.cardType !== 'string' || typeof template.label !== 'string' ||
      !Array.isArray(template.required) || !template.required.every(field => typeof field === 'string') ||
      !template.rules || typeof template.rules !== 'object' || Array.isArray(template.rules) ||
      !Object.values(template.rules).every(rule => typeof rule === 'string')) return;
  return template as BiSchemaTemplate;
}
export function biFieldDefinition(schema: Snapshot['schema'], field: string): FieldDefinition | undefined {
  const template = biTemplate(schema);
  const definition = template?.definitions && Object.hasOwn(template.definitions, field) ? template.definitions[field] : undefined;
  if (!template || template.cardType === 'record') return definition;
  // AEP stores the domain alongside entity fields. OEP assigns it separately.
  if (field === 'domain') return { kind: 'list', class: 'derived', ...definition, basis: 'metadata' };
  // AEP Trend v5 labels these two fields sourced. They represent an internal
  // assessment and explanatory prose in the extraction workflow.
  if (template.cardType === 'Trend') {
    if (field === 'our_fit') return { kind: 'int', class: 'judgement', range: [1, 5], ...definition, basis: 'inference' };
    if (field === 'body') return { kind: 'str', class: 'judgement', ...definition, basis: 'inference' };
    // Older projected templates may only carry field names and display rules.
    if (!definition) {
      const legacy: Record<string, FieldDefinition> = {
        stage: { kind: 'enum', class: 'judgement', options: ['watch', 'emerging', 'accelerating', 'peak', 'fading'] },
        time_to_demand: { kind: 'enum', class: 'judgement', options: ['0-6m', '6-18m', '18-36m', '36m+'] },
        confidence: { kind: 'enum', class: 'judgement', options: ['verified', 'assumed'] },
        summary: { kind: 'str', class: 'judgement' },
        review_due: { kind: 'date', class: 'judgement' },
      };
      if (Object.hasOwn(legacy, field)) return legacy[field];
    }
  }
  return definition;
}

export const requiredReviewFields = (schema: Snapshot['schema']) =>
  (biTemplate(schema)?.required ?? schema.document.fields as string[])
    .filter(field => biFieldDefinition(schema, field)?.basis !== 'metadata');
