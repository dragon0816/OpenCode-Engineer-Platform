import { docsTool, ownerProductTools } from './product-tools.ts';
import { secretRequestTool } from '../runs/secret-entry.ts';
import { officeToolNames } from './office-tools.ts';
import { outlookCalendarTool, outlookReadTools, outlookSendTool, outlookToolNames } from './outlook-tools.ts';
import { teamsToolNames } from './teams-tools.ts';
import { salesInterviewTool } from './sales-interview-tools.ts';
import { terminalTool } from './terminal-tools.ts';
import { projectDocumentsTool } from '../runs/project-memory-format.ts';
import { helpReadTool, helpSearchTool, statusTool } from '../help/tools.ts';
export { statusTool } from '../help/tools.ts';

export type SessionOrigin = 'web' | 'channel' | 'delegation' | 'schedule';
export type Permission = { action: string; resource: string; effect: 'allow' | 'deny' };
export const brokerMcpName = 'oep';
export const readFileTool = 'oep_file_read';
export const writeFileTool = 'oep_file_write';
export const writeWorkbookTool = 'oep_workbook_write';
export const knowledgeTool = 'oep_knowledge_ask';
export const biQueryTool = 'oep_bi_query';
export const workflowTool = 'oep_workflow_run';
export const workflowPreviewTool = 'oep_workflow_preview';
export const listSpecialistsTool = 'oep_list_specialists';
export const delegateTool = 'oep_delegate_to_specialist';
export const delegationResultTool = 'oep_delegation_result';
export const webReadTool = 'oep_web_read';
export const webSearchTool = 'oep_web_search';
export const browserTool = 'oep_browser';
export const webTestTool = 'oep_web_test';
export const searxngTool = 'oep_searxng_search';
// Capability builder (proposal-only) and sandbox Python. Never granted to delegated, scheduled or plugin-event turns;
// builder tools need a paired web turn.
export const builderToolNames = ['oep_capability_catalog', 'oep_capability_format', 'oep_build_write', 'oep_build_check',
  'oep_build_trial', 'oep_build_submit', 'oep_build_status', 'oep_build_from_template', 'oep_build_patch', 'oep_build_plan',
  'oep_build_assemble'] as const;
export const pythonTool = 'oep_python';
// Runs a plugin's agent template as a run-scoped sub-agent (PROPOSAL_APPLICATIONS_AND_PLUGINS C.5, phase 3b). Only paired
// web turns of a Gateway agent with an enabled plugin agent get it; a sub-agent never does (no nesting).
export const runPluginAgentTool = 'oep_run_plugin_agent';
export const brokerToolNames: readonly string[] = [statusTool, readFileTool, writeFileTool, writeWorkbookTool, knowledgeTool, biQueryTool,
  workflowTool, workflowPreviewTool, listSpecialistsTool, delegateTool, delegationResultTool, webReadTool, webSearchTool, browserTool, webTestTool, searxngTool, ...builderToolNames, pythonTool,
  docsTool, ...ownerProductTools.map(({ name }) => name), secretRequestTool, ...officeToolNames, ...outlookToolNames, ...teamsToolNames, salesInterviewTool, terminalTool, helpSearchTool, helpReadTool, projectDocumentsTool, runPluginAgentTool];

type PermissionScope = { origin: SessionOrigin; agentID: string; status?: boolean; help?: boolean;
  files?: boolean; readOnlyFiles?: boolean; workbook?: boolean; knowledge?: boolean; biQuery?: boolean; workflow?: boolean; delegation?: boolean;
  webRead?: boolean; webSearch?: boolean; browser?: boolean; webTest?: boolean; searxng?: boolean; builder?: boolean; python?: boolean;
  custom?: readonly string[]; skills?: readonly string[]; productDocs?: boolean; ownerProductTools?: boolean;
  secretEntry?: boolean; office?: boolean; terminal?: boolean; projectDelegation?: boolean; workflowPreview?: boolean; projectDocuments?: boolean;
  /** Paired web turn whose agent has plugin agents enabled. */ pluginAgents?: boolean;
  /** A run-scoped sub-agent turn: delegation origin of the parent's own agent, Main included. */ subagent?: boolean;
  /** The owner's Outlook modes (Settings → Local workbench) for this turn; only owner web and channel turns get them. */
  outlook?: { read: boolean; calendar: boolean; send: boolean };
  /** The owner's Teams switch for this turn; given to exactly the turns that get the Outlook modes (DECISIONS 2026-12-11). */
  teams?: { read: boolean };
  /** The sales-interview Skill is enabled for this assistant (owner request 2026-12-11). */ salesInterview?: boolean;
  /** Agent tools of enabled Applications that granted this agent a repository (Knowledge pipeline design §5). */
  applicationTools?: readonly string[] };

/** The shape of an Application agent tool name; OEP's own broker tool names and prefixes are never one. */
export function applicationToolName(name: string) {
  return /^oep_[a-z\d]+(?:_[a-z\d]+){1,6}$/.test(name) && name.length <= 64 && !brokerToolNames.includes(name) &&
    !/^oep_(?:custom|knowledge|help)(?:_|$)/.test(name);
}

// The separate Phase 1 acceptance runner still exercises the pinned native Workbook template.
export function nativeContractPermissions(workbook: boolean): Permission[] {
  return [...sessionPermissions(),
    { action: 'read', resource: 'sop.md', effect: 'allow' },
    { action: 'read', resource: 'marker.txt', effect: 'allow' },
    ...(workbook ? [{ action: 'edit', resource: 'program.js', effect: 'allow' } as const] : [])];
}

export function sessionPermissions(scope?: PermissionScope): Permission[] {
  const rules: Permission[] = [{ action: '*', resource: '*', effect: 'deny' }];
  if (!scope) return rules;
  const allow = (action: string, resource = '*') => rules.push({ action, resource, effect: 'allow' });
  if (scope.help) {
    allow(helpSearchTool);
    allow(helpReadTool);
    allow(statusTool);
  }
  if (scope.origin !== 'web' && scope.origin !== 'channel' &&
      !(scope.origin === 'delegation' && (scope.agentID !== 'main' || scope.subagent))) return rules;
  if (scope.status && !scope.help) allow(statusTool);
  if (scope.files || scope.readOnlyFiles) allow(readFileTool);
  if (scope.files) allow(writeFileTool);
  if (scope.projectDocuments) allow(projectDocumentsTool);
  if (scope.workbook) allow(writeWorkbookTool);
  if (scope.knowledge) allow(knowledgeTool);
  for (const name of scope.skills ?? []) allow('skill', name);
  if (scope.biQuery) allow(biQueryTool);
  if (scope.workflow) allow(workflowTool);
  if (scope.workflowPreview && scope.origin === 'web') allow(workflowPreviewTool);
  if (scope.webRead) allow(webReadTool);
  if (scope.webSearch) allow(webSearchTool);
  if (scope.browser) allow(browserTool);
  if (scope.webTest) allow(webTestTool);
  if (scope.searxng) allow(searxngTool);
  if (scope.productDocs && scope.agentID === 'main' && scope.origin === 'web') allow(docsTool);
  if (scope.ownerProductTools && scope.agentID === 'main' && scope.origin === 'web') {
    for (const { name } of ownerProductTools) allow(name);
  }
  // Builder submissions are bound to the paired owner browser that sent the turn, so channel turns get sandbox Python only.
  if (scope.builder && scope.origin === 'web') for (const name of builderToolNames) allow(name);
  if (scope.office && scope.origin === 'web') for (const name of officeToolNames) allow(name);
  // Outlook mail stays with the owner's own turns on the company Gateway (DECISIONS 2026-12-10): desktop chat and Telegram,
  // never delegated, scheduled or sub-agent turns. External helpers never reach these broker tools.
  if (scope.outlook && (scope.origin === 'web' || scope.origin === 'channel') && !scope.subagent) {
    if (scope.outlook.read) for (const name of outlookReadTools) allow(name);
    if (scope.outlook.calendar) allow(outlookCalendarTool);
    if (scope.outlook.send) allow(outlookSendTool);
  }
  // Teams (read-only) mirrors the Outlook read rule exactly (DECISIONS 2026-12-11).
  if (scope.teams?.read && (scope.origin === 'web' || scope.origin === 'channel') && !scope.subagent) {
    for (const name of teamsToolNames) allow(name);
  }
  // Saving a confirmed interview to Sales 筆記: the owner's own desktop and Telegram turns of an assistant with the
  // sales-interview Skill (owner request 2026-12-11).
  if (scope.salesInterview && (scope.origin === 'web' || scope.origin === 'channel') && !scope.subagent) allow(salesInterviewTool);
  // The owner's own desktop and Telegram turns (owner decision 2026-12-10), and project delegations in the sandbox copy.
  if (scope.terminal && ((scope.origin === 'web' || scope.origin === 'channel') && !scope.subagent ||
      scope.origin === 'delegation' && scope.projectDelegation)) allow(terminalTool);
  if (scope.python && (scope.origin === 'web' || scope.origin === 'channel')) allow(pythonTool);
  // Secret entry shows a masked dialog in the paired browser that sent the turn, so only paired web turns get it.
  if (scope.secretEntry && scope.origin === 'web') allow(secretRequestTool);
  if (scope.pluginAgents && scope.origin === 'web' && !scope.subagent) allow(runPluginAgentTool);
  if (scope.delegation && (scope.origin === 'web' && (scope.agentID === 'main' || scope.projectDelegation) ||
      scope.origin === 'channel' && scope.agentID === 'main')) {
    allow(listSpecialistsTool);
    allow(delegateTool);
    allow(delegationResultTool);
  }
  for (const name of scope.applicationTools ?? []) if (applicationToolName(name)) allow(name);
  for (const name of scope.custom ?? []) {
    if (/^oep_custom_[a-f0-9]{32}_[a-z0-9_]{1,120}$/.test(name)) allow(name);
  }
  return rules;
}

export function allowedModelTool(permissions: readonly Permission[], name: string) {
  // OpenCode's write/edit tools both use the edit permission. Keep its exact resource check in OpenCode.
  const action = name === 'write' ? 'edit' : name;
  const rule = permissions.findLast(({ action: pattern }) => pattern === '*' || pattern === action ||
    pattern.endsWith('*') && action.startsWith(pattern.slice(0, -1)));
  return rule?.effect === 'allow';
}

/** Whether OpenCode already holds exactly these rules, in this order. */
export function samePermissions(current: unknown, wanted: readonly Permission[]) {
  return Array.isArray(current) && current.length === wanted.length && current.every((rule, index) => {
    const { action, resource, effect } = (rule ?? {}) as Partial<Permission>;
    return action === wanted[index].action && resource === wanted[index].resource && effect === wanted[index].effect;
  });
}

export function retainsPermissions(admitted: readonly Permission[], current: readonly Permission[]) {
  return admitted.every((rule) => rule.effect === 'deny' || current.some((next) => next.effect === 'allow' &&
    next.action === rule.action && next.resource === rule.resource)) &&
    current.every((rule) => rule.effect === 'allow' || rule.action === '*' || !allowedModelTool(admitted, rule.action));
}
