import type { ChatService } from '../http/chat.ts';
import type { WebSession, WebStore } from '../runs/web-store.ts';
import { workflowFields } from '../runs/workflow-definition.ts';
import type { WorkflowService } from '../runs/workflow-service.ts';
import { PluginError, requirePlugin } from './zip.ts';

export type AgentTask = {
  assistantId: string;
  skill?: string;
  workflow?: string;
  instruction: string;
  input: Record<string, unknown>;
  origin: { kind: 'plugin-event'; pluginId: string; eventId: string };
};

export function bindAgentTaskDispatch(store: WebStore, chat: ChatService, workflows: WorkflowService,
  defaultModel: () => string, registerSession: (session: WebSession) => void) {
  return async function dispatchAgentTask(task: AgentTask, signal: AbortSignal, installed: () => boolean) {
    const { assistantId, skill, workflow, instruction, input, origin } = task;
    const agent = store.agents().find(({ id, state }) => id === assistantId && state === 'active');
    const workspaceID = store.defaultWorkspace(assistantId);
    const current = () => !signal.aborted && installed() && store.defaultWorkspace(assistantId) === workspaceID &&
      store.agentModelSource(assistantId) === 'gateway' &&
      (!skill || store.capabilityLibrary().grants(assistantId).some(({ name }) => name === skill)) &&
      (!workflow || store.workflowStore().grants(assistantId).includes(workflow));
    requirePlugin(agent && workspaceID && current(), 'handler-unavailable');
    if (workflow) {
      const definition = workflows.get(workflow);
      const allowed = new Set(workflowFields(definition)
        .filter(field => field.scope === 'runtime' && field.channels.includes('agent') &&
          !['file', 'folder', 'upload'].includes(field.kind))
        .map(({ name }) => name));
      if (!Object.keys(input).every(key => allowed.has(key))) throw new PluginError('handler-unavailable');
      const { done } = workflows.start(definition, 'run', input, undefined,
        { assistant: assistantId, model: agent.defaultModel ?? defaultModel(), gateway: true, channel: origin.pluginId, pluginEvent: true,
          current, signal }, 'chat');
      const result = await done;
      return result.status === 'succeeded' ? undefined : signal.aborted ? 'outcome-unknown' as const : 'dispatch-failed' as const;
    }
    const session = await chat.create('inspector', 'default', undefined, undefined, { agentId: assistantId, workspaceID }, signal);
    registerSession(session);
    requirePlugin(current(), 'handler-unavailable');
    const outcome = await chat.runPluginEvent(session, instruction, JSON.stringify({ origin, payload: input }), skill, signal, current);
    return outcome === 'succeeded' ? undefined : outcome === 'indeterminate' || signal.aborted ? 'outcome-unknown' as const : 'dispatch-failed' as const;
  };
}
