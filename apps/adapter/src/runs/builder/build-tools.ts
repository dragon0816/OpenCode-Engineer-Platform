import { randomUUID } from 'node:crypto';
import { ProjectLocks } from '../turn-routing.ts';
// Broker MCP tools for the capability builder (design OEP_AGENT_CAPABILITY_BUILDER A.2) and sandbox Python.
// Every tool is proposal-only: there is no tool that approves, installs, enables or grants anything.
import { readFileSync } from 'node:fs';
import type { WorkflowRound } from '../../../../../packages/contracts/src/run.ts';
import type { DocumentOcr } from '../../bi/document-ocr.ts';
import { atRepo } from '../../../../launcher/src/paths.ts';
import { HttpError } from '../../http/errors.ts';
import { objectRecord } from '../../opencode/tool-transport.ts';
import { boundedWorkflowValue } from '../workflow-definition.ts';
import { workflowRoundIssue } from '../workflow-conclusions.ts';
import { sandboxPath, type PythonSandbox } from '../python-sandbox.ts';
import { BuildError, buildKind, buildName, legacyBuildKinds } from './build-store.ts';
import { patchOperationProblem } from './patch.ts';
import { planArgsProblem, planSources, planTemplates, type ConversationFile } from './plan.ts';
import { salesWorkbookFolder } from '../workflow-sales-workbook.ts';
import type { Builder, BuilderContext } from './builder.ts';

import { builderToolNames as names, pythonTool } from '../../opencode/permissions.ts';

export const [catalogTool, formatTool, buildWriteTool, buildCheckTool, buildTrialTool, buildSubmitTool, buildStatusTool,
  buildTemplateTool, buildPatchTool, buildPlanTool, buildAssembleTool] = names;
export const templateKinds = ['sales-orders'] as const;
export { pythonTool };
// `sales-orders` is a complete Sales OI Workflow template (CRM browser read, owner mapping, Owner x month EUR workbook).
export const formatKinds = ['workflow', 'skill', 'application', 'python', 'sales-orders'] as const;
// Wall-clock cap of one sandbox call from chat. It must stay below the broker MCP tool timeout (80 s floor).
export const sandboxChatSeconds = 75;

type Args = Record<string, unknown>;
const uuid = /^[a-f\d]{8}-[a-f\d]{4}-4[a-f\d]{3}-[89ab][a-f\d]{3}-[a-f\d]{12}$/;
const only = (args: Args, keys: string[]) => Object.keys(args).every(key => keys.includes(key));
const str = (value: unknown, max: number, min = 1) => typeof value === 'string' && value.length >= min && value.length <= max && value.isWellFormed();
const optional = (value: unknown, check: (value: unknown) => boolean) => value === undefined || check(value);
// A short trial case name in any language; only control characters are refused.
const caseName = (value: unknown) => typeof value === 'string' && value.trim().length > 0 && value.length <= 80 && value.isWellFormed() &&
  !/[\p{Cc}]/u.test(value);
const contentLimit = 256 * 1024;
const uuidText = (value: unknown) => typeof value === 'string' && uuid.test(value);

/** Fields a tool call carried that the tool does not take. */
function unknownFields(args: Args, keys: string[]) {
  const extra = Object.keys(args).filter(key => !keys.includes(key));
  return extra.length ? `Unknown fields: ${extra.join(', ')}. This tool takes ${keys.join(', ') || 'no fields'}.` : undefined;
}
const buildProblem = (args: Args, required = true) => args.build === undefined
  ? required ? 'Pass build: the build ID returned by oep_build_write.' : undefined
  : uuidText(args.build) ? undefined : 'build must be the build ID (a UUID) returned by oep_build_write; oep_build_status lists your builds.';

const isoDate = (value: unknown) => typeof value === 'string' && /^\d{4}-\d\d-\d\d$/.test(value);
const rate = (value: unknown) => typeof value === 'number' && Number.isFinite(value) && value > 0 ||
  typeof value === 'string' && /^\d+(?:\.\d+)?$/.test(value) && Number(value) > 0;
/** Default values oep_build_from_template sets in the sales-orders template. */
function templateValues(value: unknown) {
  const values = objectRecord(value);
  return !!values && only(values, ['date_from', 'date_to', 'crm_from', 'crm_to', 'usd', 'twd']) &&
    optional(values.date_from, isoDate) && optional(values.date_to, isoDate) &&
    optional(values.crm_from, item => str(item, 20)) && optional(values.crm_to, item => str(item, 20)) &&
    optional(values.usd, rate) && optional(values.twd, rate);
}
/** A session attachment for a trial upload: its ID, or its file name as shown in the conversation. */
const attachmentRef = (value: unknown) => uuidText(value) ||
  typeof value === 'string' && value.trim().length > 0 && value.length <= 150 && value.isWellFormed() && !/[\\/\p{Cc}]/u.test(value);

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
  description: 'List what this OEP can use to build: installed Workflows and Skills enabled for you, the Workflow capability catalog with effects and inputs, templates to adapt, and your builds with their state. Start here.',
  validate: (args: Args) => !Object.keys(args).length,
  explain: (args: Args) => unknownFields(args, []),
}, {
  name: formatTool, readOnly: true, required: ['kind'], properties: { kind: { type: 'string', enum: [...formatKinds] } },
  description: 'Return the exact file format and rules for a workflow, skill, application or python build. kind "sales-orders" returns a complete Sales OI Workflow (CRM browser read, owner mapping, Owner x month EUR workbook) to adapt for an SOP.',
  validate: (args: Args) => only(args, ['kind']) && (formatKinds.includes(args.kind as typeof formatKinds[number]) || args.kind === 'plugin'),
  explain: (args: Args) => unknownFields(args, ['kind']) ?? `kind must be one of ${formatKinds.join(', ')}.`,
}, {
  name: buildWriteTool, readOnly: false, required: ['path'],
  properties: { build: buildId, kind: { type: 'string', enum: ['workflow', 'skill', 'application'] }, name: string(50, 'lowercase-kebab-case name for a new build'),
    revise: string(64, 'Name of an installed Skill to revise (with kind "skill")'), path: string(200, 'Relative file path in the build'),
    content: string(contentLimit, 'UTF-8 file content: the full file, or with append the next part. For workflow.json it is the JSON text.'),
    append: { type: 'boolean', description: 'Add content to the end of the file instead of replacing it. Write a large file in parts: the first call without append, each further part with append: true.' },
    delete: { type: 'boolean' } },
  description: 'Create, replace or extend one file in a build draft. Omit build to start a new draft (give kind and name, or kind "skill" with revise). To continue a draft from an earlier turn, pass its build ID (oep_build_status lists your drafts) instead of starting a new one. A Workflow build uses workflow.json with metadata.identity set to the returned workflowId. Write large files in parts of up to about 8 KB with append: true; a part may end anywhere, the file is checked as a whole by oep_build_check. For a Sales OI Workflow use oep_build_from_template and oep_build_patch instead of writing the file. Any change resets checks and trials. Drafts never change installed capabilities.',
  validate: (args: Args) => only(args, ['build', 'kind', 'name', 'revise', 'path', 'content', 'append', 'delete']) &&
    optional(args.build, uuidText) &&
    optional(args.kind, value => buildKind(value) !== undefined) &&
    optional(args.name, value => typeof value === 'string' && buildName.test(value)) &&
    optional(args.revise, value => typeof value === 'string' && /^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(value) && value.length <= 64) &&
    str(args.path, 200) && optional(args.content, value => str(value, contentLimit, 0)) &&
    optional(args.append, value => typeof value === 'boolean') && optional(args.delete, value => typeof value === 'boolean') &&
    (args.delete === true ? args.content === undefined && args.append === undefined : args.content !== undefined) &&
    (args.append !== true || args.build !== undefined) &&
    (args.build !== undefined ? args.kind === undefined && args.name === undefined && args.revise === undefined :
      args.kind !== undefined && (args.name !== undefined) !== (args.revise !== undefined)),
  explain: (args: Args) => unknownFields(args, ['build', 'kind', 'name', 'revise', 'path', 'content', 'append', 'delete']) ??
    buildProblem(args, false) ??
    (args.build !== undefined && (args.kind !== undefined || args.name !== undefined || args.revise !== undefined)
      ? 'To change an existing draft pass build, path and content (append or delete); leave out kind, name and revise.' : undefined) ??
    (args.build === undefined && args.append === true ? 'append adds to a file of an existing draft: pass its build ID.' : undefined) ??
    (args.build === undefined && (args.kind === undefined || (args.name === undefined) === (args.revise === undefined))
      ? 'To start a new draft pass kind ("workflow", "skill" or "application") and name (or kind "skill" with revise). To change a draft pass build.' : undefined) ??
    (args.name !== undefined && !(typeof args.name === 'string' && buildName.test(args.name))
      ? 'name must be lowercase kebab-case: a letter, then letters, digits or hyphens, 2 to 50 characters (for example sales-orders-report).' : undefined) ??
    (!str(args.path, 200) ? 'path must be a relative file path, for example workflow.json.' : undefined) ??
    (args.delete === true ? (args.content !== undefined || args.append !== undefined ? 'delete takes no content or append.' : undefined)
      : args.content === undefined ? 'Pass content with the file text (or delete: true).' : undefined) ??
    (typeof args.content === 'string' && args.content.length > contentLimit
      ? `content is over ${contentLimit / 1024} KiB in one call. Write the file in parts: the first part without append, each further part with append: true.` : undefined) ??
    (args.content !== undefined && typeof args.content !== 'string'
      ? 'content must be text: for workflow.json, the JSON as a string.' : undefined),
}, {
  name: buildCheckTool, readOnly: false, required: ['build'], properties: { build: buildId },
  description: 'Run the static checks on a build: format, Workflow capabilities and fixed code, Skill fields and tool names, Application package validation, Python syntax and sandbox rules, and secrets. Fix every error before a trial.',
  validate: (args: Args) => only(args, ['build']) && typeof args.build === 'string' && uuid.test(args.build),
  explain: (args: Args) => unknownFields(args, ['build']) ?? buildProblem(args),
}, {
  name: buildTrialTool, readOnly: false, required: ['build', 'case'],
  properties: { build: buildId, case: string(80, 'Short test case name (any language)'), parameters: { type: 'object', description: 'Workflow test values' },
    uploads: { type: 'object', additionalProperties: { type: 'string' },
      description: 'Map Workflow upload parameter names to attachments of this conversation: the attachment ID or its file name. ' +
        'Attachments from earlier messages stay usable.' },
    inputs: { type: 'array', maxItems: 20, items: { type: 'object', properties: { name: string(400), content: string(contentLimit) }, required: ['name', 'content'] },
      description: 'Synthetic test files staged under input/ (Skill and Application tests)' },
    expect: string(500, 'Text that must appear in the outputs for the case to pass') },
  description: 'Trial a checked build with synthetic or test inputs. A Workflow runs as a preview (writes are only planned). ' +
    'When the owner has already supplied Workflow parameters for the trial, pass those values so the inline Test run form can start with them. ' +
    'A Skill or Application runs its tests/test_*.py in the sandbox with the build under input/build/. Results go into the proof bundle.',
  validate: (args: Args) => only(args, ['build', 'case', 'parameters', 'uploads', 'inputs', 'expect']) && typeof args.build === 'string' && uuid.test(args.build) &&
    caseName(args.case) &&
    optional(args.parameters, value => !!objectRecord(value) && boundedWorkflowValue(value, 64 * 1024)) &&
    optional(args.uploads, value => !!objectRecord(value) && Object.keys(value as Args).length <= 4 &&
      Object.entries(value as Args).every(([name, id]) => /^[a-z][a-z\d_-]{0,63}$/.test(name) && attachmentRef(id))) &&
    optional(args.inputs, inlineInputs) && optional(args.expect, value => str(value, 500)),
  explain: (args: Args) => unknownFields(args, ['build', 'case', 'parameters', 'uploads', 'inputs', 'expect']) ?? buildProblem(args) ??
    (!caseName(args.case) ? 'case must be a short name of up to 80 characters.' : undefined) ??
    (args.parameters !== undefined && !(objectRecord(args.parameters) && boundedWorkflowValue(args.parameters, 64 * 1024))
      ? 'parameters must be an object of Workflow test values, up to 64 KiB.' : undefined) ??
    (args.uploads !== undefined && !(objectRecord(args.uploads) && Object.keys(args.uploads as Args).length <= 4 &&
      Object.entries(args.uploads as Args).every(([name, id]) => /^[a-z][a-z\d_-]{0,63}$/.test(name) && attachmentRef(id)))
      ? 'uploads maps up to 4 upload parameter names to attachments of this conversation (ID or file name), for example {"mapping": "<attachment ID>"}.'
      : undefined) ??
    (args.inputs !== undefined && !inlineInputs(args.inputs) ? 'inputs is up to 20 {name, content} synthetic files.' : undefined) ??
    (args.expect !== undefined && !str(args.expect, 500) ? 'expect is text of up to 500 characters.' : undefined),
}, {
  name: buildSubmitTool, readOnly: false, required: ['build', 'summary'],
  properties: { build: buildId, summary: string(2000, 'What it does, for the owner'),
    notCovered: { type: 'array', maxItems: 12, items: string(300), description: 'Cases the trials did not cover' } },
  description: 'Submit a checked and trialed build for owner review with its proof bundle. This only prepares a review card: the owner approves or declines on the local OEP screen. You cannot approve, install or enable it.',
  validate: (args: Args) => only(args, ['build', 'summary', 'notCovered']) && typeof args.build === 'string' && uuid.test(args.build) &&
    str(args.summary, 2000) && optional(args.notCovered, value => Array.isArray(value) && value.length <= 12 && value.every(item => str(item, 300))),
  explain: (args: Args) => unknownFields(args, ['build', 'summary', 'notCovered']) ?? buildProblem(args) ??
    (!str(args.summary, 2000) ? 'summary is text of up to 2000 characters.' : undefined) ??
    (args.notCovered !== undefined ? 'notCovered is a list of up to 12 texts of up to 300 characters each.' : undefined),
}, {
  name: buildStatusTool, readOnly: true, required: [], properties: { build: buildId },
  description: 'Show the state of one build or all your builds, including whether the owner review is pending, applied or declined.',
  validate: (args: Args) => only(args, ['build']) && optional(args.build, value => typeof value === 'string' && uuid.test(value)),
  explain: (args: Args) => unknownFields(args, ['build']) ?? buildProblem(args, false),
}, {
  name: buildTemplateTool, readOnly: false, required: ['kind'],
  properties: { kind: { type: 'string', enum: [...templateKinds] }, name: string(50, 'lowercase-kebab-case name for a new build'),
    build: buildId, folder: string(2048, 'Absolute output folder for the workbook, for example C:/Reports (leave out for a download)'),
    title: string(120, 'Workflow title'),
    parameters: { type: 'object', description: 'Defaults to set: date_from and date_to (YYYY-MM-DD), crm_from and crm_to ' +
      '(as typed in the CRM filter, default DD.MM.YYYY of the dates), usd and twd (EUR rates)' } },
  description: 'Create a complete Workflow draft from a template on the OEP side: you send only a few values, never the whole file. ' +
    'kind "sales-orders" is the Sales OI Workflow (checkpoint, signed-in CRM browser read of every page, Owner x month EUR workbook). ' +
    'Give name for a new build, or build to replace the workflow.json of an existing draft. Then check it with oep_build_check and ' +
    'change it with oep_build_patch.',
  validate: (args: Args) => only(args, ['kind', 'name', 'build', 'folder', 'title', 'parameters']) && args.kind === 'sales-orders' &&
    (args.build === undefined ? typeof args.name === 'string' && buildName.test(args.name) : uuidText(args.build) && args.name === undefined) &&
    optional(args.folder, value => !!salesWorkbookFolder(value)) && optional(args.title, value => str(value, 120)) &&
    optional(args.parameters, templateValues),
  explain: (args: Args) => unknownFields(args, ['kind', 'name', 'build', 'folder', 'title', 'parameters']) ??
    (args.kind !== 'sales-orders' ? `kind must be one of ${templateKinds.join(', ')}.` : undefined) ??
    (args.build === undefined && !(typeof args.name === 'string' && buildName.test(args.name))
      ? 'Give name (lowercase kebab-case, for example sales-oi-report) for a new build, or build to replace an existing draft.' : undefined) ??
    (args.build !== undefined && args.name !== undefined ? 'Give either name (new build) or build (existing draft), not both.' : undefined) ??
    buildProblem(args, false) ??
    (args.folder !== undefined && !salesWorkbookFolder(args.folder) ? 'folder must be an absolute local folder, for example C:/Reports.' : undefined) ??
    (args.parameters !== undefined && !templateValues(args.parameters) ? 'parameters takes date_from and date_to (YYYY-MM-DD), crm_from and ' +
      'crm_to (text up to 20 characters), usd and twd (positive numbers).' : undefined),
}, {
  name: buildPatchTool, readOnly: false, required: ['build', 'operations'],
  properties: { build: buildId, operations: { type: 'array', minItems: 1, maxItems: 20, items: { type: 'object' },
    description: 'Edits applied in order, all or none. Steps are 0-based. ' +
      '{"op":"set_step_input","step":1,"input":"actions","value":{"source":"fixed","value":[...]}} (value null removes the input); ' +
      '{"op":"set_step","step":1,"value":{"capability":"...","inputs":{...}}}; {"op":"add_step","value":{...},"at":1}; ' +
      '{"op":"remove_step","step":1}; {"op":"set_parameter","name":"date_from","default":"2026-07-01"} or with "value" (the whole ' +
      'parameter, null removes it); {"op":"set","path":["web","origins"],"value":["https://crm.example.com"]} (value null removes).' } },
  description: 'Change a Workflow draft with small edits instead of writing workflow.json again: set one step input, replace, add or ' +
    'remove one step, set a parameter or its default, or set any field by path. Adding or removing a step does not renumber ' +
    'step_index bindings; oep_build_check names any that no longer fit. Any change resets checks and trials.',
  validate: (args: Args) => only(args, ['build', 'operations']) && uuidText(args.build) && Array.isArray(args.operations) &&
    args.operations.length >= 1 && args.operations.length <= 20 && args.operations.every(operation => !patchOperationProblem(operation)) &&
    boundedWorkflowValue(args.operations, contentLimit),
  explain: (args: Args) => unknownFields(args, ['build', 'operations']) ?? buildProblem(args) ??
    (!Array.isArray(args.operations) || !args.operations.length || args.operations.length > 20
      ? 'operations is a list of 1 to 20 edit operations.' : undefined) ??
    (Array.isArray(args.operations) ? args.operations.map((operation, index) => {
      const problem = patchOperationProblem(operation);
      return problem && `Operation ${index}: ${problem}`;
    }).find(Boolean) : undefined) ??
    (!boundedWorkflowValue(args.operations, contentLimit) ? `operations are over ${contentLimit / 1024} KiB; split them into several calls.` : undefined),
}, {
  name: buildPlanTool, readOnly: false, required: ['title', 'steps'],
  properties: { build: buildId, name: string(50, 'lowercase-kebab-case name for a new build'), title: string(120, 'Workflow title in the owner\'s words'),
    template: { type: 'string', enum: [...planTemplates], description: 'The template the Workflow starts from (oep_capability_catalog templates); leave out when none fits' },
    steps: { type: 'array', minItems: 1, maxItems: 20, description: 'The procedure in order, in the owner\'s words',
      items: { type: 'object', properties: { text: string(300, 'What the step does, for example "Open the CRM and filter the orders by fiscal year"'),
        capability: string(80, 'The capability from oep_capability_catalog that does it'),
        template_step: { type: 'integer', minimum: 0, description: '0-based Workflow step of the template this part belongs to ' +
          '(sales-orders: 0 checkpoint, 1 CRM browser step, 2 mapping and workbook). Several plan steps may share one Workflow step; ' +
          'the card groups them under it, as in the run log' } }, required: ['text', 'capability'] } },
    parameters: { type: 'array', maxItems: 20, description: 'Values the Workflow needs. Give value when the SOP, an attachment or the ' +
      'owner states it; leave value out when unknown (OEP lists it as missing). For a template, OEP adds its other parameters ' +
      'with their defaults and picks the attached mapping.',
      items: { type: 'object', properties: { name: string(64), label: string(120), value: { type: ['string', 'number', 'boolean'] },
        source: { type: 'string', enum: [...planSources] } }, required: ['name'] } },
    questions: { type: 'array', maxItems: 10, items: string(300), description: 'What the SOP leaves unclear, as short questions to the owner' },
    folder: string(2048, 'Absolute output folder when the owner gave one'),
    operations: { type: 'array', maxItems: 20, items: { type: 'object' }, description: 'SOP-specific oep_build_patch operations applied ' +
      'after the template (for example step 1 actions with the SOP\'s labels). Left out on a revised plan, the previous ones stay.' },
    build_directly: { type: 'boolean', description: 'true only when the owner\'s own message says to build directly (for example ' +
      '直接建, "build directly", 不用確認). OEP checks the owner\'s message; a plain request to build a Workflow is not that' } },
  description: 'Plan a Workflow from an SOP before building it. Send the steps (each with its capability and template step), the ' +
    'values the Workflow needs (known or missing) and the open questions. OEP fills template defaults and the attached files and ' +
    'shows the plan to the owner as a card with 「照這個計畫建置」. Then stop and wait for the owner: the owner presses the button, ' +
    'replies to confirm, or replies with changes (call it again with build and the whole updated plan). After that, ' +
    'oep_build_assemble builds it. Only when the owner\'s message explicitly says to build directly, assemble in the same turn.',
  validate: (args: Args) => !planArgsProblem(args) && optional(args.build, uuidText) && boundedWorkflowValue(args, contentLimit),
  explain: (args: Args) => buildProblem(args, false) ?? planArgsProblem(args) ??
    (!boundedWorkflowValue(args, contentLimit) ? `The plan is over ${contentLimit / 1024} KiB; send the SOP edits with oep_build_assemble operations.` : undefined),
}, {
  name: buildAssembleTool, readOnly: false, required: ['build'],
  properties: { build: buildId, operations: { type: 'array', maxItems: 20, items: { type: 'object' },
    description: 'oep_build_patch operations that replace the plan\'s SOP-specific edits' } },
  description: 'Build the Workflow from its plan on the OEP side: the template with the plan\'s values, the plan\'s edits, the check ' +
    'and a trial with this conversation\'s attachments. Call it after the owner confirmed the plan (or said to build directly); ' +
    'in the turn that made the plan it answers result "waiting" otherwise. The result names the exact problem when a step fails ' +
    '(the patch operation, the check findings, or the trial step, action, target and page); fix it and call again. A passing draft ' +
    'can be run by the owner at once.',
  validate: (args: Args) => only(args, ['build', 'operations']) && uuidText(args.build) && optional(args.operations, value =>
    Array.isArray(value) && value.length <= 20 && value.every(operation => !patchOperationProblem(operation)) &&
    boundedWorkflowValue(value, contentLimit)),
  explain: (args: Args) => unknownFields(args, ['build', 'operations']) ?? buildProblem(args) ??
    (args.operations !== undefined && !(Array.isArray(args.operations) && args.operations.length <= 20)
      ? 'operations is a list of up to 20 oep_build_patch operations.' : undefined) ??
    (Array.isArray(args.operations) ? args.operations.map((operation, index) => {
      const problem = patchOperationProblem(operation);
      return problem && `Operation ${index}: ${problem}`;
    }).find(Boolean) : undefined),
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

export type BuilderInvocation = BuilderContext & { readAttachment: (id: string, original?: boolean) => { name: string; data: Buffer; id?: string };
  /** The conversation's attachments (ID and file name, oldest first) for build plans and their trial. */
  attachments?: () => ConversationFile[];
  /** OCR for sandbox Python (documents.ocr), built for this turn's assistant and classification. */
  ocr?: () => DocumentOcr };

function formatText(kind: string) {
  if (Object.hasOwn(legacyBuildKinds, kind)) kind = legacyBuildKinds[kind];
  return readFileSync(atRepo(`apps/adapter/src/runs/builder/formats/${kind}.md`), 'utf8');
}

// What each builder error means and what to do next, for the model.
const buildErrorMessages: Record<string, string> = {
  'build-missing': 'No such build for this assistant and project. oep_build_status lists your builds.',
  'build-kind-invalid': 'Start a draft with kind ("workflow", "skill" or "application") and name, or kind "skill" with revise.',
  'build-check-required': 'Run oep_build_check on the current draft and fix every finding until the result is pass.',
  'build-trial-required': 'Run at least one passing oep_build_trial on the checked draft before submitting.',
  'build-trial-upload-invalid': 'uploads must name an upload parameter of the Workflow (single file) that parameters does not also set.',
  'build-attachment-missing': 'No attachment of this conversation has that ID or file name.',
  'build-patch-invalid': 'The patch was not applied.',
  'build-plan-invalid': 'The plan was not saved.',
  'build-plan-missing': 'This build has no plan yet: call oep_build_plan first (with build to add a plan to this draft).',
  'build-plan-template-missing': 'This plan has no template, so OEP cannot assemble it. Write workflow.json with oep_build_write ' +
    'following the plan steps, then oep_build_check and oep_build_trial.',
  'build-secret': 'Remove the credential or secret from the content.',
  'build-workflow-missing': 'Write workflow.json (UTF-8 JSON) first.',
  'build-append-missing': 'append adds to an existing file: write its first part without append.',
  'build-file-too-large': 'The file is over the 2 MiB build file limit.',
  'build-too-large': 'The build is over its 16 MiB total size.',
  'build-limit': 'The build has too many files (up to 200).',
  'build-file-invalid': 'path must be a relative file path inside the build, without .. or a drive letter.',
  'build-file-missing': 'That file is not in the build.',
  'build-name-invalid': 'name must be lowercase kebab-case: a letter, then letters, digits or hyphens, 2 to 50 characters.',
  'build-changed': 'The build changed while this call ran. Read oep_build_status and try again.',
  'build-revision-skill-md-only': 'A Skill revision changes only SKILL.md.',
  'build-revise-unavailable': 'That Skill is not installed or not enabled for you.',
  'workflows-disabled': 'Workflows are turned off on this OEP.',
  owner_ui_required: 'Submitting needs the owner\'s paired OEP browser that sent this message.',
};

const failure = (error: unknown) => {
  if (error instanceof BuildError) {
    const message = [buildErrorMessages[error.code], error.detail].filter(Boolean).join(' ');
    return { isError: true, error: error.code, ...(message && { message }) };
  }
  if (error instanceof HttpError) return { isError: true, error: error.detail.code, message: error.detail.text };
  throw error;
};

/** Runs one builder or sandbox tool for the current turn. Unknown names return undefined. */
const draftWriters = new ProjectLocks();

const workflowStages = new Map<string, WorkflowRound['stage']>([
  [buildWriteTool, 'draft'], [buildTemplateTool, 'draft'], [buildPatchTool, 'patch'], [buildCheckTool, 'check'],
  [buildTrialTool, 'trial'], [buildAssembleTool, 'assembly'], [buildSubmitTool, 'submit'],
]);

function workflowRound(stage: WorkflowRound['stage'], value: Args): WorkflowRound | undefined {
  if (value.result === 'waiting') return; // A saved plan is waiting for a reply; no verification has run.
  if (stage === 'assembly' && (value.stage === 'check' || value.stage === 'trial' || value.stage === 'patch')) stage = value.stage;
  if (value.result === 'skipped') return { stage, result: 'waiting', issue: 'missing-inputs' };
  if (value.result !== 'fail' && !value.isError) return { stage: stage === 'patch' ? 'draft' : stage, result: 'pass' };
  const finding = Array.isArray(value.findings) && value.findings.map(objectRecord).find(item => item?.severity === 'error');
  const failed = objectRecord(value.failure) ?? (Array.isArray(value.log) ?
    value.log.map(objectRecord).findLast(entry => entry?.state === 'failed') : undefined);
  const issue = workflowRoundIssue((finding || undefined)?.id ?? value.error ?? failed?.reason) ??
    (value.status === 'succeeded' ? 'expected-output' : value.status === 'cancelled' ? 'cancelled' : undefined);
  const step = (finding || undefined)?.step ?? failed?.step;
  return { stage, result: 'fail', ...(issue && { issue }), ...(Number.isSafeInteger(step) && { step: Number(step) }) };
}

export async function invokeBuilderTool(name: string, args: Args, context: BuilderInvocation, builder?: Builder,
  sandbox?: PythonSandbox, environment?: string): Promise<unknown> {
  const invoke = async () => {
    const value = await invokeBuilderOperation(name, args, context, builder, sandbox, environment);
    const stage = workflowStages.get(name);
    if (context.progress && stage && builder) {
      const result = objectRecord(value);
      const build = result?.build ?? args.build;
      if (result && uuidText(build) && builder.buildKind(context.owner, String(build)) === 'workflow') {
        const round = workflowRound(stage, result);
        if (round) context.progress(String(build).toLowerCase(), round);
      }
    }
    return value;
  };
  if (builder && uuidText(args.build) && name !== buildStatusTool) {
    return draftWriters.run((args.build as string).toLowerCase(), randomUUID(), context.signal, invoke);
  }
  return invoke();
}

async function invokeBuilderOperation(name: string, args: Args, context: BuilderInvocation, builder?: Builder,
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
    // A draft whose plan was made in this turn waits for the owner, whichever build tool the model reaches for.
    if (typeof args.build === 'string' && ([buildWriteTool, buildTrialTool, buildTemplateTool, buildPatchTool] as string[]).includes(name)) {
      const waiting = builder.planWaiting(context, args.build);
      if (waiting) return waiting;
    }
    switch (name) {
      case catalogTool: return builder.catalog(context.owner);
      case formatTool: return args.kind === 'sales-orders' ? { kind: args.kind, ...builder.salesOrdersExample(context.locale) }
        : { kind: buildKind(args.kind) ?? args.kind, format: formatText(args.kind as string) };
      case buildWriteTool: return builder.write(context, { ...args, ...(args.kind !== undefined && { kind: buildKind(args.kind) }) } as
        Parameters<Builder['write']>[1]);
      case buildCheckTool: return builder.check(context, args.build as string);
      case buildTrialTool: return await builder.trial(context, args as Parameters<Builder['trial']>[1], id => context.readAttachment(id, true));
      case buildSubmitTool: return builder.submit(context, args as Parameters<Builder['submit']>[1]);
      case buildStatusTool: return builder.statuses(context.owner, args.build as string | undefined);
      case buildTemplateTool: return builder.fromTemplate(context, args as Parameters<Builder['fromTemplate']>[1]);
      case buildPatchTool: return builder.patch(context, args as Parameters<Builder['patch']>[1]);
      case buildPlanTool: return builder.plan(context, args as Parameters<Builder['plan']>[1], context.attachments?.() ?? []);
      case buildAssembleTool: return await builder.assemble(context, args as Parameters<Builder['assemble']>[1],
        context.attachments?.() ?? [], id => context.readAttachment(id, true));
    }
  } catch (error) { return failure(error); }
}
