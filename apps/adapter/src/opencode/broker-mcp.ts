import { startLoopbackMcp } from './loopback-mcp.ts';
import { biQueryTool, brokerMcpName, builderToolNames, knowledgeTool, readFileTool, statusTool, workflowPreviewTool, workflowTool, writeFileTool, writeWorkbookTool } from './permissions.ts';
import { stripTransport, transportField } from './tool-transport.ts';
import type { RejectedCall, ToolTickets } from './tool-tickets.ts';
import { fileReadArgs, fileWriteArgs, fileWriteLimit, workbookInput } from '../runs/controlled-files.ts';
import { handoffFields, parseDocsOperation, projectDocumentsTool, taskStatuses } from '../runs/project-memory-format.ts';
import { referenceReadSchema } from '../runs/local-references.ts';
import { parseAsk } from '../../../../packages/knowledge/src/ask.ts';
import { parseBiQuery } from '../../../../packages/knowledge/src/bi/query.ts';
import { objectRecord } from './tool-transport.ts';
import { withMcpTicket } from './remote-mcp-broker.ts';
import type { RemoteMcpBroker } from './remote-mcp-broker.ts';
import { delegationTools } from './delegation-tools.ts';
import { boundedWorkflowValue, workflowId } from '../runs/workflow-definition.ts';
import { searxngToolDefinition, webTools } from './web-tools.ts';
import { browserTools } from './browser-tools.ts';
import { productTools } from './product-tools.ts';
import { builderTools, pythonToolDefinition } from '../runs/builder/build-tools.ts';
import { secretToolDefinition } from '../runs/secret-entry.ts';
import { officeTools } from './office-tools.ts';
import { outlookTools } from './outlook-tools.ts';
import { teamsTools } from './teams-tools.ts';
import { salesInterviewToolDefinition } from './sales-interview-tools.ts';
import { terminalToolDefinition } from './terminal-tools.ts';
import { helpTools } from '../help/tools.ts';
import { runPluginAgentDefinition } from './subagent-tools.ts';
import { brokerToolBudget } from './tool-budget.ts';

const localName = (name: string) => name.slice(brokerMcpName.length + 1);
const ticket = { [transportField]: { type: 'string' } };
const schema = (properties: Record<string, unknown>, required: string[] = []) => ({
  type: 'object', properties: { ...properties, ...ticket }, required: [...required, transportField], additionalProperties: false,
});
const readOnly = { readOnlyHint: true, destructiveHint: false };

const builderTool = (tool: string) => (builderToolNames as readonly string[]).includes(tool);
const toolError = (error: string, message: string) => ({ isError: true,
  content: [{ type: 'text', text: JSON.stringify({ isError: true, error, message }) }] });

/** The tool result for a call OEP did not run because its arguments could not be used. It tells the model how to fix it. */
export function rejectedToolResult(tool: string, rejected: RejectedCall, inputSchema?: unknown) {
  const schema = objectRecord(inputSchema);
  const fields = Object.keys(objectRecord(schema?.properties) ?? {}).filter(name => name !== transportField);
  const required = (Array.isArray(schema?.required) ? schema.required : []).filter(name => name !== transportField);
  // The same call cut off again: say exactly what to do instead (live A4 on 1.0.34 resent one oversized call 51 times).
  if (rejected.issue === 'arguments-truncated' && (rejected.repeat ?? 1) >= 2) {
    const guidance = builderTool(tool) ? `your call was cut at ${rejected.bytes ?? 0} bytes; use oep_build_from_template or append parts ≤ 8 KB`
      : `your call was cut at ${rejected.bytes ?? 0} bytes; send a smaller call`;
    return { isError: true, error: 'tool-arguments-invalid', tool, message: `OEP did not run ${tool}: ${guidance}`, guidance };
  }
  const reason = rejected.issue === 'arguments-truncated'
    ? `The arguments were cut off at the model output limit after ${rejected.bytes ?? 0} bytes, so they are not complete JSON. ` +
      'Send a smaller call; for a large build file, write it in parts of up to 8 KB (oep_build_write with append: true for each ' +
      'further part), or create a Sales OI draft with oep_build_from_template.'
    : rejected.issue === 'arguments-unreadable' ? 'The arguments are not valid JSON. Send one JSON object with the fields below.'
    : 'The arguments do not fit this tool.' + (rejected.detail ? ' ' + rejected.detail : '');
  const shape = fields.length ? ` Fields: ${fields.join(', ')}.` + (required.length ? ` Required: ${required.join(', ')}.` : '') : '';
  return { isError: true, error: 'tool-arguments-invalid', tool,
    message: `OEP did not run ${tool}. ${reason}${shape} Correct the call and try again.` };
}

export { brokerToolBudget } from './tool-budget.ts';

/** One Application agent tool as the broker lists it; name is the full oep_* tool name. */
export type ApplicationToolDefinition = { name: string; description: string; inputSchema: Record<string, unknown>;
  validate: (args: Record<string, unknown>) => boolean };

export async function startBrokerMcp(tickets: ToolTickets, initial: RemoteMcpBroker) {
  // Custom MCP tools can change while OEP runs (the owner adds or edits a server); OEP's own tools stay fixed.
  let remote = initial;
  const capabilityTools = [...builderTools, pythonToolDefinition, ...officeTools, ...outlookTools, ...teamsTools, salesInterviewToolDefinition, terminalToolDefinition];
  tickets.register(readFileTool, fileReadArgs);
  tickets.register(writeFileTool, fileWriteArgs);
  tickets.register(projectDocumentsTool, args => {
    try { parseDocsOperation(args); return true; }
    catch { return false; }
  });
  tickets.register(writeWorkbookTool, args => Object.keys(args).length === 1 && fileWriteArgs({ name: workbookInput, content: args.content }));
  tickets.register(knowledgeTool, (args) => Boolean(parseAsk(args)));
  tickets.register(biQueryTool, (args) => Boolean(parseBiQuery(args)));
  tickets.register(workflowTool, args => Object.keys(args).length === 2 && workflowId(args.id) &&
    !!objectRecord(args.parameters) && boundedWorkflowValue(args.parameters));
  tickets.register(workflowPreviewTool, args => Object.keys(args).length === 2 && workflowId(args.id) &&
    !!objectRecord(args.parameters) && boundedWorkflowValue(args.parameters));
  for (const { name, validate } of delegationTools) tickets.register(name, validate);
  for (const { name, validate } of [...webTools, searxngToolDefinition]) tickets.register(name, validate);
  for (const { name, validate } of browserTools) tickets.register(name, validate);
  for (const { name, validate } of [...productTools, secretToolDefinition, runPluginAgentDefinition]) tickets.register(name, validate);
  for (const { name, validate } of helpTools) if (name !== statusTool) tickets.register(name, validate);
  for (const tool of capabilityTools) tickets.register(tool.name, tool.validate, 'explain' in tool ? tool.explain : undefined);
  for (const { name, validate } of remote.tools) tickets.register(name, validate);
  // Keep the broker's tool timeout unchanged: raising it to 620 s broke external-helper delegation turns
  // (web-browser e2e). In-chat sandbox calls are capped below it instead (sandboxChatSeconds).
  const customTools = () => remote.tools.map(({ name, description, inputSchema }) => ({
    name: localName(name), description, inputSchema: withMcpTicket(inputSchema),
  }));
  // Read-only Application tools (manifest agentTools of enabled apps); swapped when apps are enabled, disabled or removed.
  let appTools: ApplicationToolDefinition[] = [];
  const applicationTools = () => appTools.map(({ name, description, inputSchema }) => ({
    name: localName(name), description, inputSchema: withMcpTicket(inputSchema), annotations: readOnly,
  }));
  const ownTools = [...helpTools.map(({ name, description, properties, required }) => ({
      name: localName(name), description, inputSchema: schema(properties, required), annotations: readOnly,
    })), {
      name: localName(readFileTool),
      description: 'Read a session attachment, artifact, current output or Skill resource. In a bound project, pass projectPath to read a relative file. Under the project document root, use history to list archives, a listed path to read an archive, or historyQuery to search. Use historyAfter with the returned next offset to continue. For local references pass reference and optional byte offset and length. Folder references accept list:true and optional path and after cursor. For PDF extraction use page (1-based). To read a file or list a folder outside the project, pass path with its absolute path: OEP asks the owner once per path.',
      inputSchema: schema({ attachment: { type: 'string' }, artifact: { type: 'string' }, name: { type: 'string' },
        skill: { type: 'string', maxLength: 64 }, resource: { type: 'string', maxLength: 200 },
        projectPath: { type: 'string', maxLength: 240 }, historyQuery: { type: 'string', maxLength: 200 },
        historyAfter: { type: 'integer', minimum: 0 }, ...referenceReadSchema }),
      annotations: readOnly,
    }, {
      name: localName(projectDocumentsTool),
      description: 'Record concise project facts when this turn verifies. Read the target document first for its revision. task requires id, status and text. decision appends id, title, decision, reason and alternatives. plan and requirements set markdown. architecture sets one named section with markdown. handoff sets one field with markdown. Use done only for verified work. Keep transcripts, tool output, attachments and secrets out of these documents.',
      inputSchema: schema({ action: { type: 'string', enum: ['task', 'decision', 'plan', 'requirements', 'architecture', 'handoff'] },
        revision: { type: 'string' }, id: { type: 'string' }, status: { type: 'string', enum: taskStatuses }, text: { type: 'string' },
        title: { type: 'string' }, decision: { type: 'string' }, reason: { type: 'string' }, alternatives: { type: 'string' },
        section: { type: 'string' }, field: { type: 'string', enum: handoffFields }, markdown: { type: 'string' } }, ['action', 'revision']),
    }, {
      name: localName(writeFileTool), description: 'Create a new UTF-8 file in the current run output with name. To write a file outside the project instead, pass path with its absolute path: OEP asks the owner once per path.',
      inputSchema: schema({ name: { type: 'string', maxLength: 96 }, path: { type: 'string', maxLength: 1024 },
        content: { type: 'string', maxLength: fileWriteLimit } }, ['content']),
      annotations: { readOnlyHint: false, destructiveHint: false },
    }, {
      name: localName(writeWorkbookTool),
      description: 'Generate an Excel (.xlsx) file when the task calls for one. Call once with strict JSON text containing an array of sheets, each with a name and rows of cell arrays. For example: [{"name":"Example","rows":[["Label","Value"],["Sample",1]]}]. Up to four sheets, 20 rows per sheet and 12 columns per row. OEP validates and publishes the workbook after the turn.',
      inputSchema: schema({ content: { type: 'string', maxLength: fileWriteLimit } }, ['content']),
      annotations: { readOnlyHint: false, destructiveHint: false },
    }, {
      name: localName(knowledgeTool), description: 'Ask an authorized published OEP knowledge vault by ID. Report verified excerpts and citations, or relay the abstention. ' +
        'When the result has edition, the vault is only on this OEP: write edition.label (edition.labelEn in English) next to each of its citations.',
      inputSchema: schema({ vault: { type: 'string' }, question: { type: 'string', maxLength: 500 } }, ['vault', 'question']),
      annotations: readOnly,
    }, {
      name: localName(biQueryTool), description: 'Search published BI cards with text, type, domain and category filters. Read a card with card ID, or follow links using from and optional relation. Card evidence includes source and locator.',
      inputSchema: schema({ ...Object.fromEntries(['vault', 'text', 'type', 'domain', 'category', 'card', 'from', 'relation']
        .map(key => [key, { type: 'string', maxLength: 300 }])), offset: { type: 'integer', minimum: 0, maximum: 100_000 } }, ['vault']),
      annotations: readOnly,
    }, ...delegationTools.map(({ name, description, properties, required, readOnly, oneOf }) => ({
      name: localName(name), description, inputSchema: { ...schema(properties, required), ...(oneOf && { oneOf }) },
      annotations: { readOnlyHint: readOnly, destructiveHint: false },
    })), {
      name: localName(workflowTool), description: 'Run an owner-approved Workflow enabled for this assistant. Supply the exact Workflow ID and declared parameter values.',
      inputSchema: schema({ id: { type: 'string', maxLength: 338 }, parameters: { type: 'object' } }, ['id', 'parameters']),
      annotations: { readOnlyHint: false, destructiveHint: false },
    }, {
      name: localName(workflowPreviewTool), description: 'Offer the owner an inline Test run form for an existing Workflow or draft. ' +
        'Supply the exact ID and the parameter values the owner has already given. This only offers the form. The owner submits it to start Preview.',
      inputSchema: schema({ id: { type: 'string', maxLength: 338 }, parameters: { type: 'object' } }, ['id', 'parameters']),
      annotations: readOnly,
    }, ...[...webTools, searxngToolDefinition].map(({ name, description, properties, required }) => ({
      name: localName(name), description, inputSchema: schema(properties, required), annotations: readOnly,
    })), ...browserTools.map(({ name, description, properties, required, readOnly }) => ({
      name: localName(name), description, inputSchema: schema(properties, required), annotations: { readOnlyHint: readOnly, destructiveHint: false },
    })), ...productTools.map(({ name, description, properties, required }) => ({
      name: localName(name), description, inputSchema: schema(properties, required), annotations: readOnly,
    })), {
      name: localName(secretToolDefinition.name), description: secretToolDefinition.description,
      inputSchema: schema(secretToolDefinition.properties, secretToolDefinition.required),
      annotations: { readOnlyHint: false, destructiveHint: false },
    }, {
      name: localName(runPluginAgentDefinition.name), description: runPluginAgentDefinition.description,
      inputSchema: schema(runPluginAgentDefinition.properties, runPluginAgentDefinition.required),
      annotations: { readOnlyHint: false, destructiveHint: false },
    }, ...capabilityTools.map(({ name, description, properties, required, readOnly }) => ({
      name: localName(name), description, inputSchema: schema(properties, [...required]),
      annotations: { readOnlyHint: readOnly, destructiveHint: false },
    }))];
  const server = await startLoopbackMcp({ name: brokerMcpName, timeout: initial.timeout, maxInput: 448 * 1024,
    invalidArguments: 'Tool authorization unavailable', failed: 'Tool authorization unavailable',
    tools: () => [...ownTools, ...customTools(), ...applicationTools()],
    async invoke(name, args, signal) {
      if (typeof name !== 'string' || signal.aborted) return;
      const tool = `${brokerMcpName}_${name}`;
      const grant = tickets.consume(tool, args);
      const turn = AbortSignal.any([signal, grant.signal]);
      turn.throwIfAborted();
      if (grant.rejected) {
        const definition = [...ownTools, ...customTools(), ...applicationTools()].find(item => item.name === name);
        return { content: [{ type: 'text', text: JSON.stringify(rejectedToolResult(tool, grant.rejected, definition?.inputSchema)) }],
          isError: true };
      }
      // Return a tool result before OpenCode's existing MCP request deadline, including when a tool ignores cancellation.
      const budget = AbortSignal.timeout(brokerToolBudget(initial.timeout));
      const active = AbortSignal.any([turn, budget]);
      const interrupted = Promise.withResolvers<never>();
      const abort = () => interrupted.reject(active.reason);
      active.addEventListener('abort', abort, { once: true });
      const execute = async () => {
        const result = await grant.invoke?.(tool, grant.args, active);
        active.throwIfAborted();
        if (tool === statusTool) return result ?? { agent: grant.scope.name || 'OEP', workspace: grant.scope.workspaceName };
        return result ?? await remote.invoke(tool, grant.args, active);
      };
      try {
        const result = await Promise.race([execute(), interrupted.promise]);
        active.throwIfAborted();
        grant.assertCurrent();
        if (result === undefined) return toolError('tool-unavailable', 'This tool is currently unavailable. Continue with the information you have.');
        return { content: [{ type: 'text', text: JSON.stringify(stripTransport(result)) }],
          ...((objectRecord(result)?.state === 'error' || objectRecord(result)?.isError === true) && { isError: true }) };
      } catch (error) {
        turn.throwIfAborted();
        grant.assertCurrent();
        return budget.aborted || error instanceof DOMException && error.name === 'TimeoutError'
          ? toolError('tool-execution-timeout', 'The tool timed out. Continue with the information you have or use another authorized tool.')
          : toolError('tool-execution-failed', 'The tool failed. Continue with the information you have or use another authorized tool.');
      } finally { active.removeEventListener('abort', abort); }
    },
  });
  return {
    ...server,
    /** Milliseconds a tool call has before the broker answers it with a timeout (fixed for this broker's lifetime). */
    toolBudgetMs: brokerToolBudget(initial.timeout),
    /** Serves a newly discovered set of custom MCP tools from the next tools/list on. */
    replace(next: RemoteMcpBroker) {
      tickets.replaceCustom(remote.tools.map(({ name }) => name), next.tools);
      remote = next;
    },
    /** Serves the enabled Applications' agent tools from the next tools/list on; names OEP or a custom server already uses are skipped. */
    setApplicationTools(next: readonly ApplicationToolDefinition[]) {
      const previous = appTools.map(({ name }) => name);
      tickets.replaceCustom(previous, []);
      appTools = next.filter(({ name }, index) => next.findIndex(other => other.name === name) === index && !tickets.brokered(name));
      tickets.replaceCustom([], appTools);
    },
  };
}
