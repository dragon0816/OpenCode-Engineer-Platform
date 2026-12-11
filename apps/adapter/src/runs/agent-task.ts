import { createHash, randomUUID } from 'node:crypto';
import type { ChatService } from '../http/chat.ts';
import { HttpError } from '../http/errors.ts';
import type { Runtime } from '../../../launcher/src/runtime.ts';
import { writeFileTool, writeWorkbookTool, workflowTool } from '../opencode/permissions.ts';
import { objectRecord } from '../opencode/tool-transport.ts';
import { assistantMcpPaused, customMcpName } from './custom-mcp.ts';
import type { WebSession, WebStore } from './web-store.ts';
import type { WorkflowService } from './workflow-service.ts';
import type { WorkflowStatus } from './workflow-store.ts';
import type { WorkOutcome } from './work-items.ts';

export type AgentTaskCapabilities = { skills: string[]; mcp: string[]; knowledge: string[] };
export type AgentTaskRequest = {
  assistantId: string; capabilities: AgentTaskCapabilities;
  origin: { kind: 'plugin'; id: string; pluginId?: string; skill?: string };
  approvedEffects: string[];
} & ({ workflow: string; input?: Record<string, unknown>; instruction?: never } |
     { instruction: string; workflow?: never; input?: Record<string, unknown> });
export type AgentTaskResult = { sessionId: string; state: WorkOutcome | WorkflowStatus; workflowRunId?: string;
  reason?: string; result?: unknown };

export type AgentTaskEffect = { id: string; kind: 'files' | 'workbook' | 'workflow' | 'mcp'; name?: string; tool?: string; detail?: string };
export type AgentTaskPolicy = {
  capabilities: AgentTaskCapabilities;
  pluginEventData?: string;
  eventSkill?: string;
  current: () => boolean;
  tool: (name: string, args: Record<string, unknown>, signal: AbortSignal) => Promise<boolean>;
  waiting: () => boolean;
};
export type AgentTaskExecution = {
  id: string; signal: AbortSignal; start: () => void; current?: () => boolean;
  conversation?: (session: WebSession, workspace: string) => void;
  review?: (effect: AgentTaskEffect, signal: AbortSignal) => Promise<boolean>;
  waiting?: () => boolean;
};

const invalid = () => new HttpError(422, 'scheduled-task-invalid');
const unavailable = () => new HttpError(409, 'scheduled-task-access-changed');
const digest = (value: unknown) => createHash('sha256').update(JSON.stringify(value)).digest('hex');
const text = (value: unknown, max: number): value is string =>
  typeof value === 'string' && value.length <= max && value.isWellFormed() && value.trim().length > 0;

function taskCapabilities(value: unknown): AgentTaskCapabilities {
  const input = objectRecord(value);
  if (!input) throw invalid();
  const ids = (key: keyof AgentTaskCapabilities) => {
    const list = input[key];
    if (!Array.isArray(list) || list.length > 200 || !list.every(id => text(id, 338))) throw invalid();
    return [...new Set<string>(list)].sort();
  };
  return { skills: ids('skills'), mcp: ids('mcp'), knowledge: ids('knowledge') };
}

export async function authorizeAgentTaskEffect(effect: AgentTaskEffect | undefined, approved: readonly string[],
  current: () => boolean, signal: AbortSignal, review?: AgentTaskExecution['review']) {
  signal.throwIfAborted();
  if (!current()) return false;
  if (effect && !approved.includes(effect.id) && !(await review?.(effect, signal))) return false;
  signal.throwIfAborted();
  return current();
}

export class AgentTaskRunner {
  private readonly store: WebStore;
  private readonly runtime: Pick<Runtime, 'remoteMcp' | 'redact'> & Partial<Pick<Runtime, 'knowledge'>>;
  private readonly chat: ChatService;
  private readonly workflows: WorkflowService;
  private readonly onConversation: (session: WebSession) => void;

  constructor(store: WebStore, runtime: AgentTaskRunner['runtime'], chat: ChatService,
    workflows: WorkflowService, onConversation: (session: WebSession) => void) {
    this.store = store;
    this.runtime = runtime;
    this.chat = chat;
    this.workflows = workflows;
    this.onConversation = onConversation;
  }

  assistants() {
    return this.store.agents().filter(({ state }) => state === 'active').map(({ id, name, builtin, modelSource }) =>
      ({ id, name, builtin, gateway: modelSource === 'gateway' && !!this.store.defaultWorkspace(id) }));
  }

  options(assistant: string) {
    const workspace = this.store.defaultWorkspace(assistant);
    if (!workspace || !this.store.executionProfile(assistant, workspace)) throw unavailable();
    const skills = this.store.capabilityLibrary().grants(assistant).map(({ name }) => ({ id: name, name }));
    const mcp = this.store.executionMcpGrants(assistant, workspace).filter(server =>
      !assistantMcpPaused(server) && server.appliesToProjects.includes('default'))
      .map(({ id, name }) => ({ id, name }));
    // The form shows each knowledge base by its title; the ID stays the stored value.
    const titles = new Map((this.runtime.knowledge?.overview() ?? []).map(({ id, title }) => [id, this.runtime.redact(title)]));
    const knowledge = this.store.knowledgeSettings().toolbox ? this.store.executionKnowledgeReads(assistant, workspace)
      .map(id => ({ id, name: titles.get(id) || id })) : [];
    const grants = this.store.workflowStore().grants(assistant);
    const workflows = this.workflows.libraryEntries().filter(({ id }) => grants.includes(id))
      .filter(({ id }) => this.store.workflowStore().approved(this.workflows.get(id)))
      .map(({ id, title }) => ({ id, name: title ?? id }));
    return { workspace, skills, mcp, knowledge, workflows };
  }

  private workflowEffect(id: string): AgentTaskEffect | undefined {
    const workflow = this.workflows.get(id);
    const plan = this.workflows.check(workflow);
    if (!plan.effects.some(({ effect }) => effect === 'write' || effect === 'stage')) return;
    return { id: 'workflow:' + digest([id, plan.digest, this.store.workflowStore().settings(id)]), kind: 'workflow',
      name: typeof workflow.definition.title === 'string' ? workflow.definition.title : id };
  }

  private mcpEffects(assistant: string, workspace: string, selected: string[]) {
    const servers = this.store.executionMcpGrants(assistant, workspace).filter(({ id }) => selected.includes(id));
    const available = this.runtime.remoteMcp?.names(servers, 'default') ?? [];
    return new Map<string, AgentTaskEffect>(available.flatMap(tool => {
      const server = servers.find(({ id }) => tool.startsWith(customMcpName(id) + '_'));
      if (!server) return [];
      const effect: AgentTaskEffect = { id: 'mcp:' + digest([tool, server.updatedAt]), kind: 'mcp',
        name: server.name, tool: tool.slice(customMcpName(server.id).length + 1) };
      return [[tool, effect]];
    }));
  }

  validate(task: Pick<AgentTaskRequest, 'assistantId' | 'capabilities' | 'workflow' | 'instruction' | 'input'>, session?: WebSession) {
    if (!text(task.assistantId, 338) || this.store.conversationSource(task.assistantId, session) !== 'gateway') throw unavailable();
    const options = this.options(task.assistantId);
    for (const key of ['skills', 'mcp', 'knowledge'] as const) {
      if (!task.capabilities[key].every(id => options[key].some(item => item.id === id))) throw unavailable();
    }
    if (task.input !== undefined && !objectRecord(task.input)) throw invalid();
    if (task.workflow !== undefined ? !options.workflows.some(({ id }) => id === task.workflow) || task.instruction !== undefined :
        !text(task.instruction, 12_000)) throw invalid();
    const serialized = JSON.stringify([task.instruction, task.input]);
    if (!serialized || Buffer.byteLength(serialized) > 128_000 || this.runtime.redact(serialized) !== serialized) throw invalid();
    return options;
  }

  validateScheduledInstruction(assistantId: string, instruction: string, session?: WebSession) {
    if (!text(instruction, 12_000) || this.runtime.redact(instruction) !== instruction) throw invalid();
    const workspace = this.store.defaultWorkspace(assistantId);
    if (!text(assistantId, 338) || !workspace || this.store.conversationSource(assistantId, session) !== 'gateway' ||
        !this.store.executionProfile(assistantId, workspace)) throw unavailable();
    return workspace;
  }

  /**
   * Opens the conversation of an unattended run. Every agent task and scheduled run comes through here, so each such
   * conversation is marked unattended before it is shown: its terminal cards offer no 「執行」 (review 2026-12-11).
   */
  private async conversation(assistantId: string, workspace: string, origin: string, execution: AgentTaskExecution,
    policy?: AgentTaskPolicy, check?: (session: WebSession) => void) {
    const session = await this.chat.create('inspector', 'default', undefined, undefined,
      { agentId: assistantId, workspaceID: workspace }, execution.signal, policy);
    this.store.markUnattendedConversation(session.id, origin);
    check?.(session);
    this.onConversation(session);
    execution.conversation?.(session, workspace);
    return session;
  }

  async runScheduledInstruction(assistantId: string, instruction: string, execution: AgentTaskExecution) {
    const workspace = this.validateScheduledInstruction(assistantId, instruction);
    const session = await this.conversation(assistantId, workspace, 'scheduled:' + execution.id, execution, undefined,
      created => this.validateScheduledInstruction(assistantId, instruction, created));
    return this.chat.runAgentInstruction(session, instruction, undefined, execution);
  }

  /**
   * Run a verified plugin event in its own owner-visible conversation.
   * The caller owns durable admission, the work lease, duplicate suppression and the review UI.
   * Pass only effect IDs approved for this exact task. Optional review authorizes one invocation.
   * For instructions, optional input is untrusted event data. For Workflows, input binds declared parameters.
   * A Workflow awaiting input has a durable Workflow run ID; continue it in the existing Workflow UI.
   */
  async runAgentTask(task: AgentTaskRequest, execution: AgentTaskExecution = {
    id: randomUUID(), signal: new AbortController().signal, start: () => {},
  }): Promise<AgentTaskResult> {
    if (task.origin?.kind !== 'plugin' || !text(task.origin.id, 338) ||
        !Array.isArray(task.approvedEffects) || !task.approvedEffects.every(id => text(id, 100))) throw invalid();
    const { workspace } = this.validate(task);
    const capabilities = taskCapabilities(task.capabilities);
    let conversationId: string | undefined;
    const current = () => {
      if (execution.current?.() === false) return false;
      const session = conversationId ? this.store.sessions(false, conversationId)[0] : undefined;
      if (conversationId && !session) return false;
      try { return this.validate(task, session).workspace === workspace; }
      catch { return false; }
    };
    let pending: Promise<boolean> | undefined;
    const approve = async (effect: AgentTaskEffect | undefined, signal: AbortSignal) => {
      while (effect && pending) {
        await pending.catch(() => false);
        signal.throwIfAborted();
      }
      const decision = authorizeAgentTaskEffect(effect, task.approvedEffects, current, signal, execution.review);
      if (!effect || task.approvedEffects.includes(effect.id)) return decision;
      pending = decision;
      try { return await decision; }
      finally { pending = undefined; }
    };
    const plugin = task.origin;
    const policy: AgentTaskPolicy = { capabilities, current,
      ...(task.instruction !== undefined && { pluginEventData: JSON.stringify(task.input ?? {}), eventSkill: plugin.skill }),
      waiting: () => execution.waiting?.() ?? false,
      tool: async (name, args, signal) => {
        if (name === writeFileTool) return approve({ id: 'files', kind: 'files', detail: this.runtime.redact(String(args.name ?? args.path)) }, signal);
        if (name === writeWorkbookTool) return approve({ id: 'workbook', kind: 'workbook' }, signal);
        if (name === workflowTool) {
          const id = String(args.id);
          if (!this.options(task.assistantId).workflows.some(workflow => workflow.id === id)) return false;
          const effect = this.workflowEffect(id);
          return await approve(effect, signal) && this.workflowEffect(id)?.id === effect?.id;
        }
        if (!name.startsWith('oep_custom_')) return current();
        const effect = this.mcpEffects(task.assistantId, workspace, capabilities.mcp).get(name);
        return !!effect && await approve(effect, signal) &&
          this.mcpEffects(task.assistantId, workspace, capabilities.mcp).get(name)?.id === effect.id;
      } };
    const session = await this.conversation(task.assistantId, workspace, task.origin.kind + ':' + task.origin.id, execution, policy,
      created => { conversationId = created.id; });
    if (task.instruction !== undefined) {
      const result = await this.chat.runAgentInstruction(session, task.instruction, policy, execution);
      return { sessionId: session.id, ...result };
    }
    this.store.renameSession(session.id, task.workflow);
    this.store.beginAgentTaskConversation(session.id, task.origin.kind + ':' + task.origin.id, task.workflow, task.input ?? {});
    const effect = this.workflowEffect(task.workflow);
    if (!await approve(effect, execution.signal) || this.workflowEffect(task.workflow)?.id !== effect?.id) {
      return { sessionId: session.id, state: 'failed' as const, reason: 'scheduled-effect-not-approved' };
    }
    execution.start();
    const job = this.workflows.start(this.workflows.get(task.workflow), 'run', task.input, undefined,
      { assistant: task.assistantId, model: session.alias, gateway: true, current, signal: execution.signal, skills: capabilities.skills,
        channel: plugin.pluginId ?? plugin.id, pluginEvent: true }, 'chat');
    this.store.linkAgentTaskWorkflow(session.id, job.id);
    const result = await job.done;
    return { sessionId: session.id, workflowRunId: job.id, state: result.status, reason: result.error ?? undefined, result: result.outputs };
  }
}
