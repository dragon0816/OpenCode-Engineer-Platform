import { uuid } from '../runs/attachments.ts';
import { delegateTool, delegationResultTool, listSpecialistsTool } from './permissions.ts';
import { externalProvider } from '../runs/external-ledger.ts';

export type DelegationInput = { specialistId: string; task: string; requestKey: string; attachmentIds?: string[] };
export type ExternalDelegationInput = { specialistId: string; publicInputId: string; requestKey: string };

const agentPattern = '^[a-z0-9][a-z0-9_-]{0,79}$';
const agentId = new RegExp(agentPattern);
const bounded = (value: unknown, max: number): value is string => typeof value === 'string' &&
  value.isWellFormed() && value.length > 0 && [...value].length <= max;

export function delegationArgs(args: Record<string, unknown>): args is DelegationInput {
  return Object.keys(args).every((key) => ['specialistId', 'task', 'requestKey', 'attachmentIds'].includes(key)) &&
    typeof args.specialistId === 'string' && agentId.test(args.specialistId) &&
    bounded(args.task, 4000) && bounded(args.requestKey, 64) &&
    (!Object.hasOwn(args, 'attachmentIds') || Array.isArray(args.attachmentIds) &&
      args.attachmentIds.length <= 4 && new Set(args.attachmentIds).size === args.attachmentIds.length &&
      args.attachmentIds.every((id) => typeof id === 'string' && uuid.test(id)));
}

export function externalDelegationArgs(args: Record<string, unknown>): args is ExternalDelegationInput {
  return Object.keys(args).length === 3 && Boolean(externalProvider(args.specialistId)) &&
    typeof args.publicInputId === 'string' && uuid.test(args.publicInputId) && bounded(args.requestKey, 64);
}

export function delegationResultArgs(args: Record<string, unknown>): args is { delegationId: string } {
  return Object.keys(args).length === 1 && typeof args.delegationId === 'string' && uuid.test(args.delegationId);
}

export const delegationTools = [{
  name: listSpecialistsTool,
  description: 'List OEP specialists and their availability for work requested by the user.',
  properties: {},
  required: [],
  validate: (args: Record<string, unknown>) => Object.keys(args).length === 0,
  readOnly: true,
}, {
  name: delegateTool,
  description: 'Queue a specialist task with task and optional attachmentIds. In a shared project you can write tasks for helper specialists, and specialists with write access follow the project edit setting; run their tests with oep_terminal cwd project and the files listed. For an external selection, pass publicInputId for this message instead. Reuse requestKey when retrying.',
  properties: {
    specialistId: { type: 'string', pattern: agentPattern },
    task: { type: 'string', minLength: 1, maxLength: 4000 },
    attachmentIds: { type: 'array', maxItems: 4, uniqueItems: true, items: { type: 'string', pattern: uuid.source } },
    requestKey: { type: 'string', minLength: 1, maxLength: 64 },
    publicInputId: { type: 'string', pattern: uuid.source },
  },
  required: ['specialistId', 'requestKey'],
  oneOf: [
    { required: ['task'], not: { required: ['publicInputId'] } },
    { required: ['publicInputId'], not: { anyOf: [{ required: ['task'] }, { required: ['attachmentIds'] }] } },
  ],
  validate: (args: Record<string, unknown>) => externalDelegationArgs(args) || delegationArgs(args),
  readOnly: false,
}, {
  // Offered once the conversation has a finished delegation (see tool-groups.ts), so a plain turn does not carry it.
  name: delegationResultTool,
  description: 'Read a delegation from this conversation by ID: full reply, applied project paths, exported files, or failure reason.',
  properties: { delegationId: { type: 'string', pattern: uuid.source } },
  required: ['delegationId'],
  validate: delegationResultArgs,
  readOnly: true,
}];
