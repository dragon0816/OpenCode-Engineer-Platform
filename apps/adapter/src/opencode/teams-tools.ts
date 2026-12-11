// Microsoft Teams tools, read-only (owner decisions 2026-12-11). Offered to the same turns as the Outlook read tools: the
// owner's own desktop chat and Telegram turns of the main assistant and Gateway assistants; never to external helpers,
// sub-agents, delegated or scheduled turns. The schemas are kept small (the group is only sent on Teams turns, about 550
// estimated tokens): lengths and the other Outlook range presets are checked by TeamsWeb, not described here.
import type { TeamsTool } from '../runs/teams-web.ts';

const range = { type: 'string', enum: ['today', 'yesterday', 'this-week', 'last-week', 'last-7-days', 'last-30-days', 'this-month'] };
const date = { type: 'string' };
const when = 'range or from/to dates (2026-12-09, 12月9日; to inclusive)';

export const teamsTools = [
  { tool: 'chats', name: 'oep_teams_chats', readOnly: true,
    description: "List the owner's recent Teams chats, newest first (meeting: true for meeting chats). kind: all, chat or meeting.",
    properties: { kind: { type: 'string', enum: ['all', 'chat', 'meeting'] }, limit: { type: 'integer', maximum: 50 } }, required: [] },
  { tool: 'read', name: 'oep_teams_read', readOnly: true,
    description: `Read a Teams chat or meeting chat (chat: id from oep_teams_chats, or a chat or person name). ${when}, default last-7-days. person: only that author.`,
    properties: { chat: { type: 'string' }, range, from: date, to: date, person: { type: 'string' }, limit: { type: 'integer', maximum: 100 } },
    required: ['chat'] },
  { tool: 'search', name: 'oep_teams_search', readOnly: true,
    description: `Search Teams messages by query words and/or person (author). ${when}, default last-30-days.`,
    properties: { query: { type: 'string' }, person: { type: 'string' }, range, from: date, to: date, limit: { type: 'integer', maximum: 50 } },
    required: [] },
  { tool: 'meetings', name: 'oep_teams_meetings', readOnly: true,
    description: `List Teams meetings (times from the Outlook calendar when available) with meeting chat ids. ${when}, default today.`,
    properties: { range, from: date, to: date, limit: { type: 'integer', maximum: 50 } }, required: [] },
].map(definition => ({ ...definition, tool: definition.tool as TeamsTool,
  validate: (args: Record<string, unknown>) => Object.keys(args).every(key => Object.hasOwn(definition.properties, key)) &&
    definition.required.every(key => args[key] !== undefined) }));

export const teamsToolNames = teamsTools.map(({ name }) => name);
export const teamsTool = (name: string): TeamsTool | undefined => teamsTools.find(tool => tool.name === name)?.tool;
