import { randomUUID } from 'node:crypto';
import type { AgentTaskExecution, AgentTaskRunner } from '../runs/agent-task.ts';
import { workflowFields } from '../runs/workflow-definition.ts';
import type { WorkflowService } from '../runs/workflow-service.ts';
import { requirePlugin } from './zip.ts';

export type AgentTask = {
  assistantId: string;
  skill?: string;
  workflow?: string;
  instruction: string;
  input: Record<string, unknown>;
  approvedEffects?: readonly string[];
  origin: { kind: 'plugin-event'; pluginId: string; eventId: string };
};

export function bindAgentTaskDispatch(runner: Pick<AgentTaskRunner, 'options' | 'runAgentTask'>,
  workflows: Pick<WorkflowService, 'get'>) {
  return async function dispatchAgentTask(task: AgentTask, signal: AbortSignal, installed: () => boolean,
    approval?: Pick<AgentTaskExecution, 'review' | 'waiting'>) {
    const { assistantId, skill, workflow, instruction, input, origin } = task;
    const current = () => !signal.aborted && installed();
    requirePlugin(current(), 'handler-unavailable');
    const options = runner.options(assistantId);
    requirePlugin(!skill || options.skills.some(({ id }) => id === skill), 'handler-unavailable');
    if (workflow) {
      requirePlugin(options.workflows.some(({ id }) => id === workflow), 'handler-unavailable');
      const allowed = new Set(workflowFields(workflows.get(workflow))
        .filter(field => field.scope === 'runtime' && field.channels.includes('agent') &&
          !['file', 'folder', 'upload'].includes(field.kind))
        .map(({ name }) => name));
      requirePlugin(Object.keys(input).every(key => allowed.has(key)), 'handler-unavailable');
    }
    const result = await runner.runAgentTask({
      assistantId,
      capabilities: {
        skills: options.skills.map(({ id }) => id),
        mcp: options.mcp.map(({ id }) => id),
        knowledge: options.knowledge.map(({ id }) => id),
      },
      origin: { kind: 'plugin', pluginId: origin.pluginId, id: origin.eventId, skill },
      approvedEffects: [...task.approvedEffects ?? []],
      ...(workflow ? { workflow, input } : { instruction, input: { origin, payload: input } }),
    }, { id: randomUUID(), signal, current, start: () => {}, ...approval });
    return result.state === 'succeeded' ? undefined
      : result.state === 'indeterminate' || signal.aborted ? 'outcome-unknown' as const : 'dispatch-failed' as const;
  };
}
