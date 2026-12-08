// oep_run_plugin_agent: runs one of the agent's plugin agents as a sub-agent (PROPOSAL_APPLICATIONS_AND_PLUGINS C.5).
// The agents an agent can run differ per agent, so each model request lists them in the description and as an enum
// (see pluginAgentToolDefinition in scoped-completion.ts); the broker's own definition is the generic one below.
import { runPluginAgentTool } from './permissions.ts';

const taskLimit = 4_000;

export const runPluginAgentDefinition = {
  name: runPluginAgentTool,
  description: 'Run one of your plugin agents as a sub-agent for one task and get its reply. Pass the plugin agent name ' +
    '(plugin:agent) and the whole task: the sub-agent sees only the task text, not this conversation. It runs up to 70 ' +
    'seconds with tools narrowed to what its template allows of yours, and cannot start sub-agents.',
  properties: {
    agent: { type: 'string', minLength: 3, maxLength: 200, description: 'The plugin agent, as plugin:agent.' },
    task: { type: 'string', minLength: 1, maxLength: taskLimit, description: 'The complete task for the sub-agent.' },
  },
  required: ['agent', 'task'],
  validate: (args: Record<string, unknown>) => Object.keys(args).length === 2 && typeof args.agent === 'string' &&
    args.agent.length >= 3 && args.agent.length <= 200 && typeof args.task === 'string' && args.task.trim().length > 0 &&
    args.task.length <= taskLimit,
};

/** The description the model sees for this turn: the plugin agents this agent can run, with their descriptions. */
export function pluginAgentDescription(agents: readonly { id: string; description: string }[]) {
  const listed = agents.slice(0, 50).map(({ id, description }) => `- ${id}: ${description.replace(/\s+/g, ' ').slice(0, 200)}`).join('\n');
  return `${runPluginAgentDefinition.description}\nPlugin agents you can run:\n${listed}`;
}
