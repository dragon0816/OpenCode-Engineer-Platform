// The 業務訪談 bot's one write tool (owner request 2026-12-11): saves a finished interview record to the Sales 筆記 vault
// through the same knowledge-card path as the Telegram photo notes. The user's explicit yes in chat is the consent; the
// tool adds no review or approval step. It is offered only to the owner's own desktop and Telegram turns of an assistant
// that has the sales-interview Skill enabled.
import { randomUUID } from 'node:crypto';
import { salesInterviewFields, salesNotesVault, salesSource } from '../runs/sales-notes-workflow.ts';
import { workflowNoteId } from '../runs/workflow-note.ts';
import type { WorkflowCardWrite } from '../../../../packages/knowledge/src/workflow-cards.ts';

export const salesInterviewSkill = 'sales-interview';
export const salesInterviewTool = 'oep_sales_interview_save';
const valueLimit = 1000;
const notesLimit = 12_000;
const fieldKeys: readonly string[] = salesInterviewFields;

const textValue = (value: unknown, limit: number) => typeof value === 'string' && value.length <= limit && value.isWellFormed() &&
  ![...value].some(char => /\p{Cc}/u.test(char) && !'\n\r\t'.includes(char));

function fieldsOf(value: unknown) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return;
  const entries = Object.entries(value as Record<string, unknown>);
  if (!entries.length || entries.some(([key, item]) => !fieldKeys.includes(key) || item !== null && !textValue(item, valueLimit))) return;
  return Object.fromEntries(entries.filter(([, item]) => typeof item === 'string' && item.trim())
    .map(([key, item]) => [key, (item as string).trim()]));
}

export const salesInterviewToolDefinition = {
  name: salesInterviewTool, readOnly: false,
  description: 'Save the confirmed sales interview record to Sales 筆記. Call only after the user explicitly said yes to saving. ' +
    `fields: keys ${fieldKeys.join(', ')}; values copied from the user (待確認 when unknown). notes: the user's interview text.`,
  properties: { fields: { type: 'object' }, notes: { type: 'string' } },
  required: ['fields'],
  validate: (args: Record<string, unknown>) => Object.keys(args).every(key => key === 'fields' || key === 'notes') &&
    Boolean(fieldsOf(args.fields) && Object.keys(fieldsOf(args.fields)!).length) && (args.notes === undefined || textValue(args.notes, notesLimit)),
};

export type SalesInterviewOrigin = { conversation: string; caller: string; channel: boolean; now?: Date };

/** The knowledge-card write for one saved interview. Every call makes a new card. */
export function salesInterviewCard(args: Record<string, unknown>, origin: SalesInterviewOrigin): WorkflowCardWrite {
  const fields = fieldsOf(args.fields);
  if (!fields || !Object.keys(fields).length) throw new Error('sales-interview-invalid');
  const now = origin.now ?? new Date();
  if (!fields.Date) fields.Date = now.toISOString().slice(0, 10);
  const operation = JSON.stringify(['sales-interview', origin.caller, origin.conversation, randomUUID()]);
  const id = workflowNoteId(operation);
  const notes = typeof args.notes === 'string' ? args.notes.trim() : '';
  const record = salesInterviewFields.filter(key => fields[key]).map(key => `${key}: ${fields[key]}`).join('\n');
  const title = (fields['Customer/company'] || fields.Application || salesNotesVault.title).slice(0, 512).toWellFormed();
  return { vault: salesNotesVault, id, operation, title,
    fields: Object.fromEntries(salesInterviewFields.map(key => [key, fields[key] ?? null])),
    confidence: Object.fromEntries(salesInterviewFields.map(key => [key, fields[key] ? 1 : null])),
    provenance: Object.fromEntries(Object.entries(fields).map(([key, value]) => [key,
      { source: salesSource(id), basis: 'sales-interview', evidence: value }])),
    raw: { text: notes ? `${record}\n\n${notes}` : record, photos: [],
      metadata: { origin: origin.channel ? 'telegram-interview' : 'chat-interview', assistant: origin.caller,
        conversation: origin.conversation, receivedAt: now.toISOString() } } };
}
