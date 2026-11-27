import type { Snapshot } from '../snapshot.ts';

export type FieldDefinition = { kind: string; class: string; options?: string[]; aliases?: Record<string, string>;
  range?: [number, number]; basis?: 'inference' | 'assessment' | 'metadata' };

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
  return fieldPolicy(field, definition, template?.cardType === 'Trend');
}

function fieldPolicy(field: string, definition: FieldDefinition | undefined, trend: boolean): FieldDefinition | undefined {
  // AEP stores the domain alongside entity fields. OEP assigns it separately.
  if (field === 'domain') return { kind: 'list', class: 'derived', ...definition, basis: 'metadata' };
  if (field === 'body' || field === 'summary') return { kind: 'str', class: 'judgement', ...definition, basis: 'inference' };
  const assessments: Record<string, Partial<FieldDefinition>> = {
    stage: { kind: 'enum', options: ['watch', 'emerging', 'accelerating', 'peak', 'fading'] },
    time_to_demand: { kind: 'enum', options: ['0-6m', '6-18m', '18-36m', '36m+'] },
    our_fit: { kind: 'int', range: [1, 5] },
    confidence: { kind: 'enum', options: ['verified', 'assumed'] },
    review_due: { kind: 'date' },
  };
  if (Object.hasOwn(assessments, field) || definition?.class === 'judgement' || definition?.class === 'judgment') {
    return { kind: 'str', class: 'judgement', ...(trend && assessments[field]), ...definition, basis: 'assessment' };
  }
  return definition;
}

export const requiredReviewFields = (schema: Snapshot['schema']) =>
  (biTemplate(schema)?.required ?? schema.document.fields as string[])
    .filter(field => biFieldDefinition(schema, field)?.basis !== 'metadata');

export function requiresFieldQuote(schema: Snapshot['schema'], field: string) {
  const basis = biFieldDefinition(schema, field)?.basis;
  return basis !== 'metadata' && basis !== 'assessment';
}
