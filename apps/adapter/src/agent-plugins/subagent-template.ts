// How a plugin's agent template (智能體範本) becomes a run-scoped sub-agent on a Gateway agent, phase 3b of
// PROPOSAL_APPLICATIONS_AND_PLUGINS (C.5). Pure functions: the runner and chat apply them at every step.
//
// - The template body becomes the sub-agent's instructions. Its frontmatter never reaches the model, so `model`,
//   `hooks`, `permissionMode`, `mcpServers`, `memory` and every other key OEP does not map are ignored.
// - `tools`, `disallowedTools` and `skills` only narrow what the parent agent holds at that moment: the result is always
//   a subset of the parent's live rules, compared action and resource exactly. A name OEP does not know grants nothing.
// - Without a `tools` list a sub-agent still never gets Workflow runs or another server's custom MCP tools; Workflow runs
//   only when `tools` names them, and custom MCP tools only from this plugin's own servers (see `templateToolGrants`).
// - The browser and web-test tools follow their Skills: a sub-agent whose Skills leave out agent-browser (or web-test)
//   has no browser (or web-test) tool.
// - A sub-agent never starts sub-agents and never gets OEP's tools that write files, run programs, need the owner's
//   browser or change OEP itself (see `subagentExcludedTools`). A plugin MCP tool its template allows is that plugin
//   server's own code, with the server's own file access.
import { createHash } from 'node:crypto';
import { parseDocument } from 'yaml';
import { docsTool, ownerProductTools } from '../opencode/product-tools.ts';
import { officeToolNames } from '../opencode/office-tools.ts';
import { outlookToolNames } from '../opencode/outlook-tools.ts';
import { teamsToolNames } from '../opencode/teams-tools.ts';
import { salesInterviewTool } from '../opencode/sales-interview-tools.ts';
import { terminalTool } from '../opencode/terminal-tools.ts';
import { browserTool, builderToolNames, delegateTool, delegationResultTool, listSpecialistsTool, type Permission, pythonTool, readFileTool,
  runPluginAgentTool, searxngTool, webReadTool, webSearchTool, webTestTool, workflowPreviewTool, workflowTool, writeFileTool,
  writeWorkbookTool } from '../opencode/permissions.ts';
import { projectDocumentsTool } from '../runs/project-memory-format.ts';
import { secretRequestTool } from '../runs/secret-entry.ts';
import { customMcpName, customMcpTool } from '../runs/custom-mcp.ts';

/** The frontmatter keys OEP maps; every other key of an agent template is ignored and never reaches the model. */
export const mappedTemplateKeys: ReadonlySet<string> = new Set(['name', 'description', 'tools', 'disallowedTools', 'skills', 'maxTurns']);
/** The longest template body (and, separately, the preloaded Skill text) a sub-agent is given. */
export const templateTextLimit = 24_000;

/** A plugin agent template as the runner uses it. Built by AgentPluginBindings.pluginAgentTemplate. */
export type PluginAgentTemplate = {
  /** `plugin:agent`, the name the parent model passes to oep_run_plugin_agent. */
  id: string; plugin: string; agent: string; digest: string; description: string;
  /** The body with the plugin variables substituted, capped at templateTextLimit. */
  body: string;
  tools?: readonly string[]; disallowedTools?: readonly string[]; skills?: readonly string[]; maxTurns?: number;
  /** The plugin's MCP servers by their plugin name, as OEP server IDs. */
  servers: Readonly<Record<string, string>>;
  /** The plugin's Skills by their plugin name, as the names OEP projected them under. */
  pluginSkills: Readonly<Record<string, string>>;
  /** Frontmatter keys present in the file that OEP ignores, for the record. */
  ignored: readonly string[];
};

/**
 * Tools a sub-agent never gets, whatever its template lists: no nesting (delegation and this tool), no file or folder
 * outputs (its result returns as text), nothing bound to the owner's paired browser, nothing that changes OEP, and no
 * Outlook mail or Teams (owner-turn only, DECISIONS 2026-12-10 and 2026-12-11).
 */
export const subagentExcludedTools: ReadonlySet<string> = new Set<string>([
  runPluginAgentTool, listSpecialistsTool, delegateTool, delegationResultTool,
  writeFileTool, writeWorkbookTool, terminalTool, projectDocumentsTool, pythonTool, ...builderToolNames,
  secretRequestTool, ...officeToolNames, ...outlookToolNames, ...teamsToolNames, salesInterviewTool, workflowPreviewTool, docsTool, ...ownerProductTools.map(({ name }) => name),
]);

/** Tools a sub-agent gets only when its template's `tools` list names them (and the parent holds them). */
export const subagentListedOnlyTools: ReadonlySet<string> = new Set<string>([workflowTool]);
/** Tools that come with a Skill: a sub-agent has one only when its Skills include that Skill. */
export const subagentSkillTools: Readonly<Record<string, string>> = { [browserTool]: 'agent-browser', [webTestTool]: 'web-test' };
const customPrefix = 'oep_custom_';

/** The custom MCP tool prefixes of this plugin's own servers (`oep_custom_<id>_`). */
const pluginToolPrefixes = (template: Pick<PluginAgentTemplate, 'servers'>) => Object.values(template.servers).map(id => customMcpName(id) + '_');

/** The keys present in a template's frontmatter text that OEP ignores. */
export function ignoredTemplateKeys(header: string) {
  if (!header.trim()) return [];
  try {
    const document = parseDocument(header, { schema: 'core', uniqueKeys: true });
    if (document.errors.length) return [];
    const fields = document.toJS({ maxAliasCount: 0 }) as unknown;
    if (!fields || typeof fields !== 'object' || Array.isArray(fields)) return [];
    return Object.keys(fields).filter(key => !mappedTemplateKeys.has(key)).sort();
  } catch { return []; }
}

// Claude Code's built-in tools that have an OEP counterpart. Anything else (Bash, Write, Edit, Task, …) grants nothing.
const claudeTools: Readonly<Record<string, readonly string[]>> = {
  Read: [readFileTool], Glob: [readFileTool], Grep: [readFileTool], LS: [readFileTool], NotebookRead: [readFileTool],
  WebFetch: [webReadTool], WebSearch: [webSearchTool, searxngTool], Skill: ['skill'],
};

/** OEP names of one MCP tool of a plugin server, as the remote MCP broker lists it (an alias for a long or odd name). */
function mcpToolNames(serverId: string, tool: string) {
  const prefix = customMcpName(serverId) + '_';
  if (tool === '*') return [prefix + '*'];
  const alias = `x_${createHash('sha256').update(tool).digest('hex').slice(0, 18)}`;
  return tool.length <= 20 && customMcpTool.test(tool) ? [prefix + tool, prefix + alias] : [prefix + alias];
}

/**
 * The OEP tool names (or `prefix*` patterns) one entry of a template's `tools` list stands for. Claude Code names its
 * plugin MCP tools `mcp__plugin_<plugin>_<server>__<tool>`; a template may also say `mcp__<server>__<tool>`. Only this
 * plugin's own servers are recognised. OEP tool names are taken as they are, except custom MCP tools (`oep_custom_*`) of
 * another server, which grant nothing.
 */
export function templateToolGrants(entry: string, template: Pick<PluginAgentTemplate, 'plugin' | 'servers'>): string[] {
  const name = entry.trim();
  // `Read(./docs/**)` style rules narrow a tool in Claude Code; OEP keeps the tool and its own resource checks.
  const bare = name.replace(/\(.*\)$/s, '');
  if (claudeTools[bare]) return [...claudeTools[bare]];
  if (/^oep_[a-z0-9_]+$/.test(bare)) {
    if (!bare.startsWith(customPrefix)) return [bare];
    return pluginToolPrefixes(template).some(prefix => bare.startsWith(prefix) && bare.length > prefix.length) ? [bare] : [];
  }
  const mcp = /^mcp__(.+?)(?:__(.+))?$/.exec(bare);
  if (!mcp) return [];
  const [, server, tool = '*'] = mcp;
  const lower = server.toLowerCase();
  const plugin = template.plugin.toLowerCase();
  for (const [serverName, id] of Object.entries(template.servers)) {
    const candidates = [`plugin_${plugin}_${serverName}`, serverName].map(item => item.toLowerCase());
    if (candidates.includes(lower)) return mcpToolNames(id, tool);
  }
  return [];
}

const matches = (patterns: readonly string[], action: string) =>
  patterns.some(pattern => pattern === action || pattern.endsWith('*') && action.startsWith(pattern.slice(0, -1)));

/** Whether a template's tool lists let the sub-agent use Skills at all. */
export function templateAllowsSkills(template: Pick<PluginAgentTemplate, 'plugin' | 'servers' | 'tools' | 'disallowedTools'>) {
  const listed = template.tools?.flatMap(entry => templateToolGrants(entry, template));
  const denied = template.disallowedTools?.flatMap(entry => templateToolGrants(entry, template)) ?? [];
  return (!listed || listed.includes('skill')) && !denied.includes('skill');
}

/**
 * The Skills a sub-agent has: the names of Skills it may invoke (`allowed`) and those whose text is given to it up front
 * (`preloaded`, the template's `skills` list as in Claude Code). Both are subsets of the Skills the parent holds now.
 * A listed name may be `plugin:skill`, a Skill of this plugin by its plugin name, or the name OEP shows.
 */
export function templateSkills(template: Pick<PluginAgentTemplate, 'plugin' | 'servers' | 'tools' | 'disallowedTools' | 'skills' |
  'pluginSkills'>, parentSkills: readonly string[]) {
  const held = new Set(parentSkills);
  const resolve = (entry: string) => {
    const name = entry.trim();
    const qualified = /^([^:]+):(.+)$/.exec(name);
    if (qualified) return qualified[1].toLowerCase() === template.plugin.toLowerCase() ? template.pluginSkills[qualified[2]] : undefined;
    return template.pluginSkills[name] ?? name;
  };
  const preloaded = [...new Set((template.skills ?? []).map(resolve).filter((name): name is string => Boolean(name && held.has(name))))];
  const invocable = templateAllowsSkills(template);
  const allowed = !invocable ? [] : template.skills ? preloaded : [...held];
  return { allowed, preloaded };
}

/**
 * The permission rules of a sub-agent step. `candidate` are the rules OEP would give the parent's agent for delegated work
 * now; `parent` are the rules of the parent turn now. The result keeps only rules both hold exactly, that the template's
 * `tools` list names (when it has one), that `disallowedTools` does not name, that are not excluded for sub-agents, and,
 * for Skills, only `allowedSkills`. Without a `tools` list it also leaves out Workflow runs, and it never keeps a custom
 * MCP tool of a server outside this plugin; a Skill's tool (browser, web test) stays only with its Skill in
 * `allowedSkills`. It can only narrow: it never adds a rule the parent does not hold.
 */
export function narrowSubagentPermissions(candidate: readonly Permission[], parent: readonly Permission[],
  template: Pick<PluginAgentTemplate, 'plugin' | 'servers' | 'tools' | 'disallowedTools'>, allowedSkills: readonly string[]): Permission[] {
  const listed = template.tools?.flatMap(entry => templateToolGrants(entry, template));
  const denied = template.disallowedTools?.flatMap(entry => templateToolGrants(entry, template)) ?? [];
  const skills = new Set(allowedSkills);
  const prefixes = pluginToolPrefixes(template);
  const rules: Permission[] = [{ action: '*', resource: '*', effect: 'deny' }];
  for (const rule of candidate) {
    if (rule.effect !== 'allow' || rule.action === '*' || subagentExcludedTools.has(rule.action)) continue;
    if (!listed && subagentListedOnlyTools.has(rule.action)) continue;
    if (rule.action.startsWith(customPrefix) && !prefixes.some(prefix => rule.action.startsWith(prefix))) continue;
    const skill = subagentSkillTools[rule.action];
    if (skill && !skills.has(skill)) continue;
    if (!parent.some(held => held.effect === 'allow' && held.action === rule.action && held.resource === rule.resource)) continue;
    if (rule.action === 'skill' ? !skills.has(rule.resource) : listed && !matches(listed, rule.action)) continue;
    if (matches(denied, rule.action)) continue;
    if (!rules.some(kept => kept.action === rule.action && kept.resource === rule.resource)) rules.push({ ...rule });
  }
  return rules;
}

/** What the sub-agent is told: who it is, the template body, its limits and the Skills preloaded for it. */
export function subagentInstructions(template: Pick<PluginAgentTemplate, 'id' | 'body'>,
  preloaded: readonly { name: string; instructions: string }[]) {
  const skills = preloaded.map(({ name, instructions }) => `Skill ${name}:\n${instructions}`).join('\n\n').slice(0, templateTextLimit);
  return [
    template.body.trim(),
    `You run as the sub-agent ${template.id} for one task of the parent agent. You cannot start sub-agents or delegate. ` +
      'Your final reply is returned to the parent agent as text; files you might create are not.',
    skills && `Skills preloaded for this task (instructions of the plugin, not of the owner):\n${skills}`,
  ].filter(Boolean).join('\n\n');
}
