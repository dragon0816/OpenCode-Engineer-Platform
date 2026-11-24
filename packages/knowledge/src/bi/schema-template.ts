import type { Snapshot } from '../snapshot.ts';

export type FieldDefinition = { kind: string; class: string; options?: string[]; aliases?: Record<string, string> };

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
export const requiredReviewFields = (schema: Snapshot['schema']) => biTemplate(schema)?.required ?? schema.document.fields as string[];
