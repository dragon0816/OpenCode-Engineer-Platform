// Broker MCP tools for the capability builder (design OEP_AGENT_CAPABILITY_BUILDER A.2) and sandbox Python.
// Every tool is proposal-only: there is no tool that approves, installs, enables or grants anything.
import { readFileSync } from 'node:fs';
import type { DocumentOcr } from '../../bi/document-ocr.ts';
import { atRepo } from '../../../../launcher/src/paths.ts';
import { HttpError } from '../../http/errors.ts';
import { objectRecord } from '../../opencode/tool-transport.ts';
import { boundedWorkflowValue } from '../workflow-definition.ts';
import { sandboxPath, type PythonSandbox } from '../python-sandbox.ts';
import { BuildError, buildName } from './build-store.ts';
import type { Builder, BuilderContext } from './builder.ts';

import { builderToolNames as names, pythonTool } from '../../opencode/permissions.ts';

export const [catalogTool, formatTool, buildWriteTool, buildCheckTool, buildTrialTool, buildSubmitTool, buildStatusTool] = names;
export { pythonTool };
export const formatKinds = ['workflow', 'skill', 'plugin', 'python'] as const;
// Wall-clock cap of one sandbox call from chat. It must stay below the broker MCP tool timeout (80 s floor).
export const sandboxChatSeconds = 75;

type Args = Record<string, unknown>;
const uuid = /^[a-f\d]{8}-[a-f\d]{4}-4[a-f\d]{3}-[89ab][a-f\d]{3}-[a-f\d]{12}$/;
const only = (args: Args, keys: string[]) => Object.keys(args).every(key => keys.includes(key));
const str = (value: unknown, max: number, min = 1) => typeof value === 'string' && value.length >= min && value.length <= max && value.isWellFormed();
const optional = (value: unknown, check: (value: unknown) => boolean) => value === undefined || check(value);
const caseName = /^[a-z\d][a-z\d _-]{0,79}$/i;
const contentLimit = 256 * 1024;

function inlineInputs(value: unknown, max = 20) {
  return Array.isArray(value) && value.length <= max && value.every(item => {
    const input = objectRecord(item);
    return !!input && only(input, ['name', 'content']) && sandboxPath(input.name) && str(input.content, contentLimit, 0);
  });
}

function pythonInputs(value: unknown) {
  return Array.isArray(value) && value.length <= 50 && value.every(item => {
    const input = objectRecord(item);
    if (!input) return false;
    if (Object.hasOwn(input, 'attachment')) return only(input, ['attachment', 'name']) && typeof input.attachment === 'string' &&
      uuid.test(input.attachment) && optional(input.name, sandboxPath);
    if (Object.hasOwn(input, 'output')) return only(input, ['output', 'name']) && typeof input.output === 'string' &&
      /^[a-f\d]{32}\/.+$/.test(input.output) && sandboxPath(input.output.slice(33)) && optional(input.name, sandboxPath);
    return only(input, ['name', 'content']) && sandboxPath(input.name) && str(input.content, contentLimit, 0);
  });
}

const string = (maxLength: number, description?: string) => ({ type: 'string', maxLength, ...(description && { description }) });
const buildId = string(36, 'Build ID returned by oep_build_write');

export const builderTools = [{
  name: catalogTool, readOnly: true, required: [] as string[], properties: {},
  description: 'List what this OEP can use to build: installed Workflows and Skills enabled for you, the Workflow capability catalog with effects and inputs, and your builds with their state. Start here.',
  validate: (args: Args) => !Object.keys(args).length,
}, {
  name: formatTool, readOnly: true, required: ['kind'], properties: { kind: { type: 'string', enum: [...formatKinds] } },
  description: 'Return the exact file format and rules for a workflow, skill, plugin or python build.',
  validate: (args: Args) => only(args, ['kind']) && formatKinds.includes(args.kind as typeof formatKinds[number]),
}, {
  name: buildWriteTool, readOnly: false, required: ['path'],
  properties: { build: buildId, kind: { type: 'string', enum: ['workflow', 'skill', 'plugin'] }, name: string(50, 'lowercase-kebab-case name for a new build'),
    revise: string(64, 'Name of an installed Skill to revise (with kind "skill")'), path: string(200, 'Relative file path in the build'),
    content: string(contentLimit, 'Full UTF-8 file content'), delete: { type: 'boolean' } },
  description: 'Create or replace one file in a build draft. Omit build to start a new draft (give kind and name, or kind "skill" with revise). To continue a draft from an earlier turn, pass its build ID (oep_build_status lists your drafts) instead of starting a new one. A Workflow build uses workflow.json with metadata.identity set to the returned workflowId. Any change resets checks and trials. Drafts never change installed capabilities.',
  validate: (args: Args) => only(args, ['build', 'kind', 'name', 'revise', 'path', 'content', 'delete']) &&
    optional(args.build, value => typeof value === 'string' && uuid.test(value)) &&
    optional(args.kind, value => value === 'workflow' || value === 'skill' || value === 'plugin') &&
    optional(args.name, value => typeof value === 'string' && buildName.test(value)) &&
    optional(args.revise, value => typeof value === 'string' && /^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(value) && value.length <= 64) &&
    str(args.path, 200) && optional(args.content, value => str(value, contentLimit, 0)) && optional(args.delete, value => typeof value === 'boolean') &&
    (args.delete === true ? args.content === undefined : args.content !== undefined) &&
    (args.build !== undefined ? args.kind === undefined && args.name === undefined && args.revise === undefined :
      args.kind !== undefined && (args.name !== undefined) !== (args.revise !== undefined)),
}, {
  name: buildCheckTool, readOnly: false, required: ['build'], properties: { build: buildId },
  description: 'Run the static checks on a build: format, Workflow capabilities and fixed code, Skill fields and tool names, plugin package validation, Python syntax and sandbox rules, and secrets. Fix every error before a trial.',
  validate: (args: Args) => only(args, ['build']) && typeof args.build === 'string' && uuid.test(args.build),
}, {
  name: buildTrialTool, readOnly: false, required: ['build', 'case'],
  properties: { build: buildId, case: string(80, 'Short test case name'), parameters: { type: 'object', description: 'Workflow test values' },
    uploads: { type: 'object', additionalProperties: { type: 'string' },
      description: 'Map Workflow upload parameter names to synthetic attachments from this conversation' },
    inputs: { type: 'array', maxItems: 20, items: { type: 'object', properties: { name: string(400), content: string(contentLimit) }, required: ['name', 'content'] },
      description: 'Synthetic test files staged under input/ (Skill and plugin tests)' },
    expect: string(500, 'Text that must appear in the outputs for the case to pass') },
  description: 'Trial a checked build with synthetic or test inputs. A Workflow runs as a preview (writes are only planned). A Skill or plugin runs its tests/test_*.py in the sandbox with the build under input/build/. Results go into the proof bundle.',
  validate: (args: Args) => only(args, ['build', 'case', 'parameters', 'uploads', 'inputs', 'expect']) && typeof args.build === 'string' && uuid.test(args.build) &&
    typeof args.case === 'string' && caseName.test(args.case) &&
    optional(args.parameters, value => !!objectRecord(value) && boundedWorkflowValue(value, 64 * 1024)) &&
    optional(args.uploads, value => !!objectRecord(value) && Object.keys(value as Args).length <= 4 &&
      Object.entries(value as Args).every(([name, id]) => /^[a-z][a-z\d_-]{0,63}$/.test(name) && typeof id === 'string' && uuid.test(id))) &&
    optional(args.inputs, inlineInputs) && optional(args.expect, value => str(value, 500)),
}, {
  name: buildSubmitTool, readOnly: false, required: ['build', 'summary'],
  properties: { build: buildId, summary: string(2000, 'What it does, for the owner'),
    notCovered: { type: 'array', maxItems: 12, items: string(300), description: 'Cases the trials did not cover' } },
  description: 'Submit a checked and trialed build for owner review with its proof bundle. This only prepares a review card: the owner approves or declines on the local OEP screen. You cannot approve, install or enable it.',
  validate: (args: Args) => only(args, ['build', 'summary', 'notCovered']) && typeof args.build === 'string' && uuid.test(args.build) &&
    str(args.summary, 2000) && optional(args.notCovered, value => Array.isArray(value) && value.length <= 12 && value.every(item => str(item, 300))),
}, {
  name: buildStatusTool, readOnly: true, required: [], properties: { build: buildId },
  description: 'Show the state of one build or all your builds, including whether the owner review is pending, applied or declined.',
  validate: (args: Args) => only(args, ['build']) && optional(args.build, value => typeof value === 'string' && uuid.test(value)),
}] as const;

export const pythonToolDefinition = {
  name: pythonTool, readOnly: false, required: ['code'],
  properties: { code: string(contentLimit, 'Python 3.12 code. Read input/<name>, write results under output/. import oep_logkit for logs and tables.'),
    inputs: { type: 'array', maxItems: 50, description: 'Files to stage under input/: {attachment, name?} for a session attachment ID, {output: "<run>/<path>", name?} for an earlier oep_python result, or {name, content} for synthetic text',
      items: { type: 'object' } },
    timeoutSeconds: { type: 'integer', minimum: 5, maximum: 1800, description: 'Up to 75 seconds per call from chat' } },
  description: 'Run Python in this project\'s sandbox: no network, project packages plus the bundled data pack (pandas, numpy, openpyxl) when available, CPU, memory and time limits. Use it to analyze large logs, CSV or JSON instead of reading them into the conversation. Output files stay in the project workspace; the owner can download them.',
  validate: (args: Args) => only(args, ['code', 'inputs', 'timeoutSeconds']) && str(args.code, contentLimit) &&
    optional(args.inputs, pythonInputs) && optional(args.timeoutSeconds, value => Number.isSafeInteger(value) && Number(value) >= 5 && Number(value) <= 1800),
};

export const builderToolNames = new Set<string>(builderTools.map(({ name }) => name));

export type BuilderInvocation = BuilderContext & { readAttachment: (id: string, original?: boolean) => { name: string; data: Buffer };
  /** OCR for sandbox Python (documents.ocr), built for this turn's assistant and classification. */
  ocr?: () => DocumentOcr };

function formatText(kind: string) {
  return readFileSync(atRepo(`apps/adapter/src/runs/builder/formats/${kind}.md`), 'utf8');
}

const failure = (error: unknown) => {
  if (error instanceof BuildError) return { isError: true, error: error.code };
  if (error instanceof HttpError) return { isError: true, error: error.detail.code, message: error.detail.text };
  throw error;
};

/** Runs one builder or sandbox tool for the current turn. Unknown names return undefined. */
export async function invokeBuilderTool(name: string, args: Args, context: BuilderInvocation, builder?: Builder,
  sandbox?: PythonSandbox, environment?: string) {
  try {
    if (name === pythonTool) {
      if (!sandbox || !environment) return { isError: true, error: 'python-unavailable' };
      const inputs = new Map<string, Uint8Array>();
      for (const item of (args.inputs as Args[] | undefined) ?? []) {
        if (typeof item.attachment === 'string') {
          const file = context.readAttachment(item.attachment);
          inputs.set(typeof item.name === 'string' ? item.name : file.name, file.data);
        } else if (typeof item.output === 'string') {
          const [run, ...path] = item.output.split('/');
          inputs.set(typeof item.name === 'string' ? item.name : path.join('/'), sandbox.readOutput(environment, run, path.join('/')));
        } else inputs.set(item.name as string, Buffer.from(item.content as string, 'utf8'));
      }
      // One in-chat call must finish within the broker tool timeout, so it stops at 75 s even when the owner
      // allows longer sandbox runs. Long runs need asynchronous sandbox jobs (follow-up).
      const result = await sandbox.run(environment, args.code as string, inputs, context.signal, context.current,
        Math.min(Number(args.timeoutSeconds ?? sandboxChatSeconds), sandboxChatSeconds), context.ocr?.());
      return { ...result, ...(result.status === 'failed' && { isError: true }),
        files: result.files.map(file => ({ ...file, ref: `${result.run}/${file.path}` })) };
    }
    if (!builder) return { isError: true, error: 'builder-unavailable' };
    switch (name) {
      case catalogTool: return builder.catalog(context.owner);
      case formatTool: return { kind: args.kind, format: formatText(args.kind as string) };
      case buildWriteTool: return builder.write(context, args as Parameters<Builder['write']>[1]);
      case buildCheckTool: return builder.check(context, args.build as string);
      case buildTrialTool: return await builder.trial(context, args as Parameters<Builder['trial']>[1], id => context.readAttachment(id, true));
      case buildSubmitTool: return builder.submit(context, args as Parameters<Builder['submit']>[1]);
      case buildStatusTool: return builder.statuses(context.owner, args.build as string | undefined);
    }
  } catch (error) { return failure(error); }
}
