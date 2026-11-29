import { objectRecord } from './tool-transport.ts';
import { doctorArea, doctorAreas } from '../runs/doctor.ts';
import { isProvider } from '../runs/external-ledger.ts';
import { parseProposal, proposalActions, proposalVariants, type ProposalAction } from '../runs/chat-proposals.ts';

export const docsTool = 'oep_docs_search';
export const docsToolDefinition = {
  name: docsTool, description: 'Search bundled OEP product documentation offline. Cite the returned title, heading, release and local href.',
  properties: { query: { type: 'string', minLength: 1, maxLength: 500 }, locale: { enum: ['zh-TW', 'en'] },
    limit: { type: 'integer', minimum: 1, maximum: 8 } },
  required: ['query'],
  validate(args: unknown) {
    const input = objectRecord(args);
    if (!input || Object.keys(input).some(name => !['query', 'locale', 'limit'].includes(name))) return false;
    const { query, locale, limit } = input;
    return typeof query === 'string' && query.length <= 500 && Boolean(query.trim()) &&
      (locale === undefined || locale === 'en' || locale === 'zh-TW') &&
      (limit === undefined || typeof limit === 'number' && Number.isInteger(limit) && limit >= 1 && limit <= 8);
  },
};
export const doctorTool = 'oep_doctor_status';
export const helperCommandTool = 'oep_doctor_prepare_helper_command';
export const proposalStatusTool = 'oep_proposal_status';
const doctorTools = [{
  name: doctorTool, description: 'Read the latest redacted OEP diagnostic observation. Report the time, reason and Settings target.',
  properties: { area: { enum: doctorAreas }, itemRef: { type: 'string', maxLength: 36 } },
  required: ['area'],
  validate(args: unknown) {
    const input = objectRecord(args);
    return !!input && Object.keys(input).every(name => name === 'area' || name === 'itemRef') && doctorArea(input.area) &&
      (input.itemRef === undefined || typeof input.itemRef === 'string' && /^[a-f0-9-]{36}$/.test(input.itemRef));
  },
}, {
  name: helperCommandTool, description: 'Return the owner-only External Helpers setup target for a provider. No local pins are returned.',
  properties: { provider: { enum: ['codex_cli', 'claude_code', 'cursor_agent', 'gemini_cli'] } }, required: ['provider'],
  validate(args: unknown) {
    const input = objectRecord(args);
    return !!input && Object.keys(input).length === 1 && isProvider(input.provider);
  },
}];
const toolName = (action: ProposalAction) => 'oep_prepare_' + action + (action === 'project' ? '' : '_install');
export const proposalAction = (name: string) => proposalActions.find(action => toolName(action) === name);
const string = (maxLength: number) => ({ type: 'string', minLength: 1, maxLength });
const variantSchemas = {
  new: {}, existing: { folder: string(128) }, git: { url: string(2048) }, 'git-folder': { folder: string(128) },
  local: { file: string(128) }, folder: { folder: string(128) }, download: { url: string(2048) }, remote: { url: string(2048) },
  marketplace: { namespace: string(128), name: string(128), version: string(128) },
};
export const proposalTools = proposalActions.map(action => {
  const sources = { oneOf: proposalVariants[action].map(type => ({
    type: 'object', additionalProperties: false,
    properties: { type: { const: type }, ...variantSchemas[type],
      ...(type === 'git' && action === 'project' && { folder: string(128) }) },
    required: ['type', ...Object.keys(variantSchemas[type])],
  })) };
  return { name: toolName(action), description: action === 'project' ?
    'Prepare a project for owner review. Use the projects root by default or provide an owner-selected folder reference or Git URL.' :
    'Prepare a ' + action + ' install for owner review. For local packages use the owner-selected attachment or folder reference. Marketplace requires an exact catalog identity. The owner must review and confirm in OEP.',
  properties: action === 'project' ? { name: string(80), target: sources } : { source: sources },
  required: [action === 'project' ? 'name' : 'source'],
  validate: (input: unknown) => Boolean(parseProposal(action, input)) };
});
export const ownerProductTools = [...doctorTools, ...proposalTools, {
  name: proposalStatusTool, description: 'Read the redacted state of a proposal from this conversation. Treat review_required as pending the owner.',
  properties: { requestId: { type: 'string', maxLength: 36 } }, required: ['requestId'],
  validate(args: unknown) {
    const input = objectRecord(args);
    return !!input && Object.keys(input).length === 1 && typeof input.requestId === 'string' && /^[a-f0-9-]{36}$/.test(input.requestId);
  },
}];
export const productTools = [docsToolDefinition, ...ownerProductTools];
