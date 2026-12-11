// AEP workflow manifest contract adapted from src/common/assets.py and src/common/workflow_parameters.py.
// Source: dragon0816/agentic-engineering-platform@861d0c0ca0813073f3944d4aff88818980beff2a
import { createHash } from 'node:crypto';
import { HttpError } from '../http/errors.ts';
import { objectRecord } from '../opencode/tool-transport.ts';
import { workflowCapabilityRef, workflowRef, type readWorkflow } from './capability-library.ts';
import { fileReadArgs, fileWriteArgs, validOutputName } from './controlled-files.ts';
import { uuid } from './attachments.ts';
import { codingArgs, codingTarget } from './workflow-coding.ts';
import { pythonTarget } from './workflow-python.ts';
import { cardTargets, cardWrites } from './business-card-workflows.ts';
import { workflowUploadTypes } from './workflow-uploads.ts';
import { nccPrepare, nccRender } from './ncc-workflow.ts';
import { companyTargets, companyWorkflowKind, releaseHasChoices } from './company-workflows.ts';
import { parseFieldDefinitions, parseThreshold } from './extract-fields.ts';
import { parseOcrRequest } from './document-recognition.ts';
import { browserActionsProblem, parseBrowserActions, parseWebSession, submitsData } from './browser-actions.ts';
import { parseWebOrigin, parseWebOrigins } from './workflow-web-origins.ts';
import { isOfficeTarget, officeCall, officeChanges, officeGrantNeeds, officeTargets, type OfficeTarget } from './office-input.ts';
import type { HostGrantNeed } from './host-grants.ts';
import { salesWorkbookGrant, salesWorkbookInputs, salesWorkbookTarget } from './workflow-sales-workbook.ts';
import { workflowNoteArgs, workflowPhotoRefs } from './workflow-note.ts';

export type Workflow = ReturnType<typeof readWorkflow>;
const symbol = /^[a-z][a-z\d_-]{0,63}$/;
const companyParameter = /^[a-z][a-zA-Z\d_-]{0,63}$/;
const maxSteps = 32;
export const maxWorkflowParameters = 32;
export const workflowValueLimit = 96 * 1024;
export const workflowId = (value: unknown): value is string => typeof value === 'string' && workflowRef(value) === value;
export const workflowDigest = (workflow: Workflow) => createHash('sha256').update(JSON.stringify(workflow.definition)).digest('hex');
const only = (object: Record<string, unknown>, fields: string[]) => Object.keys(object).every(key => fields.includes(key));
const text = (value: unknown, limit = 8192): value is string =>
  typeof value === 'string' && value.isWellFormed() && value.length <= limit && !!value.trim();
/** `reason` is a short English explanation for the capability builder's check; the owner UI shows the place (`at`). */
const failure = (at: string, reason?: string) => new HttpError(422, 'workflow-definition-invalid', { at, ...(reason && { reason }) });
const bindingShape = '{"source":"fixed","value":...}, {"source":"run","path":["<parameter>"]} or ' +
  '{"source":"step","step_index":N,"path":["<field>"]} (N is the 0-based index of an earlier step)';
const parameterKinds = ['text', 'integer', 'number', 'date', 'boolean', 'select', 'text_list', 'emails', 'file', 'folder', 'upload'];
const parameterFailure = (at: string) => new HttpError(422, 'workflow-parameters-invalid', { at });

export function boundedWorkflowValue(value: unknown, limit = workflowValueLimit) {
  const json = JSON.stringify(value);
  return json !== undefined && Buffer.byteLength(json) <= limit;
}

export const targets = {
  value: 'oep/value@1.0.0',
  read: 'oep/file-read@1.0.0',
  write: 'oep/file-write@1.0.0',
  skill: 'oep/skill-instructions@1.0.0',
  model: 'oep/model-complete@1.0.0',
  python: pythonTarget,
  coding: codingTarget,
  checkpoint: 'oep/request-input@1.0.0',
  ocr: 'oep/ocr@1.0.0',
  fields: 'oep/extract-fields@1.0.0',
  vision: 'oep/vision-complete@1.0.0',
  knowledgeCard: 'oep/knowledge-card-upsert@1.0.0',
  web: 'oep/browser-operate@1.1.0',
} as const;
type Target = typeof targets[keyof typeof targets] | typeof cardTargets[keyof typeof cardTargets] | typeof nccPrepare | typeof nccRender |
  typeof salesWorkbookTarget |
  typeof companyTargets[keyof typeof companyTargets] | OfficeTarget;
type Capability = { effect: 'read' | 'external' | 'write' | 'model' | 'stage'; required: string[]; optional: string[];
  validates: (args: Record<string, unknown>) => boolean; grant?: string };
// Office steps take absolute local paths and run without a confirmation (owner directive 2026-11-30). A fixed legacy
// `grant` ID from 1.0.21 still resolves a relative path; an optional `consent` of false skips a change.
const officeCapabilities = Object.fromEntries(Object.values(officeTargets).map(target => {
  const changes = officeChanges(target);
  return [target, {
    effect: changes || target === officeTargets.word ? 'write' : 'read',
    required: ['request'],
    optional: ['grant', ...changes ? ['consent'] : [], ...target === officeTargets.outlook ? ['attachmentGrants'] : []],
    validates: (args: Record<string, unknown>) => !!officeCall(target, args) && (args.consent === undefined || typeof args.consent === 'boolean'),
  } satisfies Capability];
}));
const cardCapabilities = Object.fromEntries(Object.values(cardTargets).map(target => [target, {
  effect: cardWrites.has(target) ? 'stage' : target === cardTargets.chart ? 'write' : 'read',
  required: ['request'], optional: [], validates: (args: Record<string, unknown>) => !!objectRecord(args.request),
} satisfies Capability]));
const capabilities: Record<string, Capability> = {
  [targets.value]: { effect: 'read', required: ['value'], optional: [], validates: (_args: Record<string, unknown>) => true },
  [targets.read]: { effect: 'read', required: [],
    optional: ['reference', 'attachment', 'artifact', 'name', 'path', 'offset', 'length', 'page', 'list', 'after'],
    validates: fileReadArgs },
  [targets.write]: { effect: 'write', required: ['name', 'content'], optional: [], validates: fileWriteArgs },
  [targets.skill]: { effect: 'read', required: ['name'], optional: [],
    validates: (args: Record<string, unknown>) => typeof args.name === 'string' && symbol.test(args.name) },
  [targets.model]: { effect: 'model', required: ['prompt'], optional: ['input'],
    validates: (args: Record<string, unknown>) => text(args.prompt, 4000) && boundedWorkflowValue(args.input ?? null, 48 * 1024) },
  [targets.vision]: { effect: 'model', required: ['prompt', 'photos'], optional: ['input'],
    validates: args => text(args.prompt, 4000) && workflowPhotoRefs(args.photos) && boundedWorkflowValue(args.input ?? null, 16 * 1024) },
  [targets.knowledgeCard]: { effect: 'write', required: ['destination', 'photos', 'result', 'fields'], optional: ['caption', 'title_field'],
    validates: args => workflowNoteArgs(args) && (args.title_field === undefined || (args.fields as unknown[]).includes(args.title_field)) },
  [targets.python]: { effect: 'write', required: ['request'], optional: ['arguments'],
    validates: (args: Record<string, unknown>) => {
      const request = objectRecord(args.request);
      return !!request && only(request, ['workspace', 'script']) && text(request.script) &&
        (request.workspace === 'workflow' || typeof request.workspace === 'string' && uuid.test(request.workspace)) &&
        (args.arguments == null || !!objectRecord(args.arguments) && boundedWorkflowValue(args.arguments, 48 * 1024));
    } },
  [targets.coding]: { effect: 'write', required: ['request'], optional: [], validates: (args: Record<string, unknown>) => codingArgs(args.request) },
  [targets.checkpoint]: { effect: 'read', required: ['prompt', 'fields'], optional: ['proposal', 'summary'],
    validates: (args: Record<string, unknown>) => {
      try {
        checkpointForm(args);
        return (args.proposal === undefined || typeof args.proposal === 'string' && uuid.test(args.proposal)) &&
          (args.summary === undefined || !!objectRecord(args.summary) && boundedWorkflowValue(args.summary, 16 * 1024));
      }
      catch { return false; }
    } },
  // Image or PDF to text lines with positions. The file is an upload chosen for this run.
  [targets.ocr]: { effect: 'read', required: ['file'], optional: ['language', 'engine'],
    validates: args => typeof args.file === 'string' && uuid.test(args.file) && accepts(() => parseOcrRequest(args.language, args.engine)) },
  // Field values with positions and confidence. Low-confidence fields pause the run at a generated checkpoint form.
  [targets.fields]: { effect: 'model', required: ['ocr', 'fields'], optional: ['threshold', 'use_model'],
    validates: args => !!objectRecord(args.ocr) && Array.isArray(objectRecord(args.ocr)!.pages) &&
      accepts(() => parseFieldDefinitions(args.fields)) && accepts(() => parseThreshold(args.threshold)) &&
      (args.use_model === undefined || typeof args.use_model === 'boolean') },
  // Operates websites in OEP's dedicated Edge, or with `session` in the signed-in profile of the hand-built CRM read.
  [targets.web]: { effect: 'external', required: ['actions'], optional: ['values', 'consent', 'session'],
    validates: args => accepts(() => parseBrowserActions(args.actions)) &&
      (args.values === undefined || webValues(args.values) !== undefined) && (args.consent === undefined || typeof args.consent === 'boolean') &&
      (args.session === undefined || accepts(() => parseWebSession(args.session))) },
  [salesWorkbookTarget]: { effect: 'write', required: ['mapping', 'settings', 'browser', 'table', 'sample', 'approved'],
    optional: ['grant', 'folder'], validates: salesWorkbookInputs },
  [nccPrepare]: { effect: 'read', required: ['request'], optional: [], validates: args => !!objectRecord(args.request) },
  [nccRender]: { effect: 'write', required: ['plan', 'consent'], optional: [],
    validates: args => !!objectRecord(args.plan) && typeof args.consent === 'boolean' },
  [companyTargets.prepare]: { effect: 'read', required: ['request'], optional: [], validates: args => !!objectRecord(args.request) },
  [companyTargets.apply]: { effect: 'write', required: ['plan', 'consent'], optional: [],
    validates: args => !!objectRecord(args.plan) && typeof args.consent === 'boolean' },
  [companyTargets.mail]: { effect: 'write', required: ['plan', 'consent', 'workbook'], optional: [],
    validates: args => !!objectRecord(args.plan) && !!objectRecord(args.workbook) && typeof args.consent === 'boolean' },
  [companyTargets.export]: { effect: 'write', required: ['plan', 'consent'], optional: [],
    validates: args => !!objectRecord(args.plan) && typeof args.consent === 'boolean' },
  // Reads an external website with the owner's browser profile. Installation approval covers it, like other reads.
  [companyTargets.browse]: { effect: 'external', required: ['request'], optional: [], validates: args => !!objectRecord(args.request) },
  [companyTargets.salesReport]: { effect: 'write', required: ['read'], optional: [], validates: args => !!objectRecord(args.read) },
  ...cardCapabilities,
  ...officeCapabilities,
} as const;

const sessionShape = 'session must be a fixed value {"profile":"signed-in","identity_origins":["https://sign-in.example"],' +
  '"headless":false,"action_timeout_seconds":60}; identity_origins are exact origins, action_timeout_seconds is 5-300.';

function accepts(check: () => unknown) {
  try { check(); return true; } catch { return false; }
}

/** Values a browser step substitutes into its actions: up to 32 short strings. */
export function webValues(value: unknown) {
  const values = objectRecord(value ?? {});
  if (!values || Object.keys(values).length > 32 || !Object.keys(values).every(key => /^[a-z][a-z\d_]{0,63}$/.test(key)) ||
      !Object.values(values).every(item => typeof item === 'string' && item.length <= 1024 && item.isWellFormed() ||
        typeof item === 'number' && Number.isFinite(item))) return undefined;
  return Object.fromEntries(Object.entries(values).map(([key, item]) => [key, String(item)]));
}

export const workflowCatalog = Object.entries(capabilities).map(([target, { effect, required, optional, grant }]) =>
  ({ target, effect, required, optional, ...(grant && { grant }) }));

/** `limit` is the run's data budget; a step input may carry an earlier step's whole result (for example a CRM table). */
export function validateWorkflowCall(target: Target, args: Record<string, unknown>, limit = workflowValueLimit) {
  const { required, optional, validates } = capabilities[target];
  return only(args, [...required, ...optional]) && required.every(key => Object.hasOwn(args, key)) &&
    boundedWorkflowValue(args, limit) && validates(args);
}

function parameterProblem(field: Record<string, unknown> | undefined, company: boolean) {
  if (!field) return 'Each parameter must be an object.';
  const name = typeof field.name === 'string' ? field.name : '';
  const at = `Parameter "${name || '?'}": `;
  if (!(company ? companyParameter : symbol).test(name)) {
    return at + 'name must start with a lowercase letter and use only lowercase letters, digits, _ or - (up to 64).';
  }
  if (!text(field.label ?? field.name, 180)) return at + 'label must be text up to 180 characters.';
  if (!parameterKinds.includes(String(field.kind ?? field.type))) return at + `kind must be one of ${parameterKinds.join(', ')}.`;
  if (field.pattern != null) return at + 'pattern is not supported.';
  if (field.confirm === true) return at + 'confirm is not supported.';
  if (field.access !== undefined && (field.access !== 'output' || (field.kind ?? field.type) !== 'folder')) {
    return at + 'access is only "output" on a folder parameter.';
  }
  if (field.choices_source != null) return at + 'choices_source is not available to built Workflows.';
  for (const key of ['required', 'multiple', 'allow_other']) {
    if (field[key] !== undefined && typeof field[key] !== 'boolean') return at + `${key} must be true or false.`;
  }
  return at + 'a field has the wrong type (scope runtime or static, order 0-99999, channels web, telegram, schedule or agent, ' +
    'minimum and maximum numbers, min_length an integer).';
}

/** Help text that says what happens when the field is left empty, such as "defaults to the current week". */
export const documentsDefault = (help: unknown) => typeof help === 'string' &&
  /\bdefaults?\s+to\b|\b(?:if|when)\s+(?:left\s+)?(?:empty|blank)\b|留空|預設(?:為|是|使用|值)/i.test(help);

/**
 * Company weekly reports compute the current week themselves (weeklyWindow), so their week field is optional even where the
 * fixed definition marks it required. OEP overrides that metadata for runs instead of changing the installed definition.
 */
const companyDefaults: Partial<Record<string, Record<string, string>>> = {
  weekly: { week: '留空時使用本週 / Defaults to the current week when left empty.' },
  weeklyV2: { week: '留空時使用本週 / Defaults to the current week when left empty.' },
};

function parseParameter(value: unknown, company = false) {
  const field = objectRecord(value);
  if (!field || typeof field.name !== 'string' || !(company ? companyParameter : symbol).test(field.name) || !text(field.label ?? field.name, 180) ||
      typeof (field.kind ?? field.type) !== 'string' ||
      !['text', 'integer', 'number', 'date', 'boolean', 'select', 'text_list', 'emails', 'file', 'folder', 'upload'].includes(String(field.kind ?? field.type)) ||
      field.scope !== undefined && !['runtime', 'static'].includes(String(field.scope)) ||
      field.required !== undefined && typeof field.required !== 'boolean' ||
      field.multiple !== undefined && typeof field.multiple !== 'boolean' ||
      field.allow_other !== undefined && typeof field.allow_other !== 'boolean' ||
      field.confirm !== undefined && typeof field.confirm !== 'boolean' ||
      field.order != null && (!Number.isSafeInteger(field.order) || Number(field.order) < 0 || Number(field.order) > 99999) ||
      field.channels != null && (!Array.isArray(field.channels) || field.channels.some(channel =>
        !['web', 'telegram', 'schedule', 'agent'].includes(channel))) ||
      field.pattern != null || field.confirm === true ||
      field.access !== undefined && (field.access !== 'output' || (field.kind ?? field.type) !== 'folder') ||
      field.choices_source != null && ((field.kind ?? field.type) !== 'select' ||
        !['fn:business-cards.people', 'fn:ncc-plan.stations', 'fn:release-package.versions'].includes(String(field.choices_source))) ||
      ['minimum', 'maximum'].some(key => field[key] != null && (typeof field[key] !== 'number' || !Number.isFinite(field[key]))) ||
      typeof field.minimum === 'number' && typeof field.maximum === 'number' && field.maximum < field.minimum ||
      field.min_length != null && (!Number.isSafeInteger(field.min_length) || Number(field.min_length) < 0)) {
    throw failure('parameters', parameterProblem(field, company));
  }
  const choices = field.choices ?? [];
  const options = field.options ?? [];
  if (!Array.isArray(choices) || !Array.isArray(options) || choices.length > 100 || options.length > 100 ||
      !choices.every(choice => text(objectRecord(choice)?.value, 180)) || !options.every(option => text(option, 180))) {
    throw failure(field.name, `Parameter "${field.name}": options are up to 100 texts (or choices of {value, label}), each up to 180 characters.`);
  }
  const kind = String(field.kind ?? field.type);
  const accept = field.accept ?? [];
  if (!Array.isArray(accept) || accept.length > workflowUploadTypes.length ||
      accept.some(value => !workflowUploadTypes.some(suffix => suffix === value)) ||
      accept.length && kind !== 'upload') {
    throw failure(field.name, `Parameter "${field.name}": accept is only for an upload parameter and lists suffixes from ` +
      `${workflowUploadTypes.join(', ')}.`);
  }
  if (field.multiple && !['select', 'file', 'upload'].includes(kind)) {
    throw failure(field.name, `Parameter "${field.name}": multiple is only for select, file or upload.`);
  }
  const labels = choices.length ? choices.map(choice => ({ value: String(choice.value), label: String(choice.label ?? choice.value) }))
    : options.map(option => ({ value: String(option), label: String(option) }));
  const help = [field.help, field.description].find(item => text(item, 1000)) as string | undefined;
  return { name: field.name, label: String(field.label ?? field.name), kind, scope: field.scope ?? 'runtime',
    help, order: field.order, group: field.group,
    channels: (field.channels ?? ['web', 'telegram', 'schedule', 'agent']) as string[],
    trueLabel: text(field.true_label, 180) ? field.true_label : undefined, falseLabel: text(field.false_label, 180) ? field.false_label : undefined,
    // A field with a default, or whose help documents what an empty value means, may be left empty: the default applies.
    required: field.required === true && field.default == null && !documentsDefault(help), default: field.default,
    minimum: field.minimum, maximum: field.maximum, minLength: Number(field.min_length ?? 0), multiple: field.multiple === true,
    allowOther: field.allow_other === true, choices: labels, accept: accept as string[],
    access: field.access === 'output' ? 'output' : undefined,
    choicesSource: typeof field.choices_source === 'string' ? field.choices_source : undefined };
}

export type Parameter = ReturnType<typeof parseParameter>;

export function checkpointForm(args: Record<string, unknown>) {
  if (!text(args.prompt, 1000) || !Array.isArray(args.fields) || args.fields.length < 1 || args.fields.length > 12) {
    throw failure('checkpoint', 'A checkpoint needs a fixed prompt (up to 1000 characters) and 1 to 12 fixed fields, each shaped like a parameter.');
  }
  const fields = args.fields.map(value => parseParameter(value));
  if (new Set(fields.map(field => field.name)).size !== fields.length ||
      fields.some(field => field.scope !== 'runtime' || !field.channels.includes('web') ||
        field.default != null && !parameterMatches(field, field.default))) {
    throw failure('checkpoint', 'Checkpoint field names must be unique runtime fields shown on the web, with defaults of their kind.');
  }
  return { prompt: args.prompt, fields };
}

export function parameterMatches(field: Parameter, value: unknown) {
  const item = (part: unknown) => {
    switch (field.kind) {
      case 'boolean': return typeof part === 'boolean';
      case 'integer':
      case 'number':
        return typeof part === 'number' && Number.isFinite(part) &&
          (field.kind !== 'integer' || Number.isSafeInteger(part)) &&
          (typeof field.minimum !== 'number' || part >= field.minimum) &&
          (typeof field.maximum !== 'number' || part <= field.maximum);
      case 'date': {
        if (typeof part !== 'string' || !/^\d{4}-\d\d-\d\d$/.test(part)) return false;
        const date = new Date(part);
        return Number.isFinite(date.getTime()) && date.toISOString().slice(0, 10) === part;
      }
      case 'select': return text(part, 180) && (field.allowOther || field.choices.some(choice => choice.value === part));
      case 'emails': return text(part, 254) && /^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(part);
      // These values identify already granted sources. A parameter never grants a path.
      case 'file':
      case 'folder':
      case 'upload': return typeof part === 'string' && uuid.test(part);
      default: return typeof part === 'string' && part.length >= field.minLength && part.length <= 8192 && part.isWellFormed();
    }
  };
  return field.multiple || ['text_list', 'emails'].includes(field.kind)
    ? Array.isArray(value) && (!field.required || value.length > 0) && value.length <= 50 && value.every(item)
    : item(value);
}

type Binding = { source: 'fixed'; value: unknown } |
  { source: 'run'; path: (string | number)[] } |
  { source: 'step'; step_index: number; path: (string | number)[] };

function bindingProblem(ref: Record<string, unknown> | undefined, index: number, parameters: Parameter[]) {
  if (!ref) return 'it is not a binding object';
  if (ref.source === 'fixed') return only(ref, ['source', 'value']) ? 'the fixed value is too large' : 'a fixed binding has only source and value';
  const path = ref.path ?? [];
  if (!Array.isArray(path) || path.length > 16) return 'path must be an array of up to 16 names or indexes';
  if (ref.source === 'run') {
    if (!only(ref, ['source', 'path'])) return 'a run binding has only source and path';
    return `run path starts with "${String(path[0])}", which is not a declared parameter (declared: ` +
      `${parameters.map(({ name }) => name).join(', ') || 'none'})`;
  }
  if (ref.source === 'step') {
    if (!only(ref, ['source', 'path', 'step_index'])) return 'a step binding has only source, step_index and path';
    return index > 0 ? `step_index must be the 0-based index of an earlier step (0 to ${index - 1})` : 'the first step cannot use a step binding';
  }
  return 'source must be fixed, run or step';
}

function binding(value: unknown, index: number, parameters: Parameter[], at: string, label = ''): Binding {
  const ref = objectRecord(value);
  const fail = () => failure(at, `${label || at}: ${bindingProblem(ref, index, parameters)}. Use ${bindingShape}.`);
  if (ref?.source === 'fixed' && only(ref, ['source', 'value']) && boundedWorkflowValue(ref.value)) return { source: 'fixed', value: ref.value };
  const path = (ref?.path ?? []) as (string | number)[];
  if (!ref || !Array.isArray(path) || path.length > 16 || !path.every(part =>
    typeof part === 'string' && part.length <= 128 || Number.isSafeInteger(part) && Number(part) >= 0)) throw fail();
  if (ref.source === 'run' && only(ref, ['source', 'path']) &&
      (!path.length || parameters.some(({ name }) => name === path[0]))) return { source: 'run', path };
  if (ref.source === 'step' && only(ref, ['source', 'path', 'step_index']) && Number.isSafeInteger(ref.step_index) &&
      Number(ref.step_index) >= 0 && Number(ref.step_index) < index) return { source: 'step', step_index: Number(ref.step_index), path };
  throw fail();
}

export function checkWorkflow(workflow: Workflow) {
  const { definition, steps } = workflow;
  if (!text(workflow.description, 2000) || !boundedWorkflowValue(definition, 256 * 1024) ||
      steps.length > maxSteps || workflow.parameters.length > maxWorkflowParameters) {
    throw failure('manifest', `description is text up to 2000 characters; the definition is up to 256 KiB with up to ${maxSteps} steps ` +
      `and ${maxWorkflowParameters} parameters.`);
  }
  if (definition.occupies_machine === true || !Array.isArray(definition.memory_spaces ?? []) ||
      (definition.memory_spaces as unknown[] | undefined)?.length) throw failure('manifest', 'occupies_machine and memory_spaces are not supported.');
  const companyKind = companyWorkflowKind(workflow.id, definition);
  const parameters = workflowFields(workflow, companyKind);
  const hostGrants = new Map<string, HostGrantNeed>();
  const plan = steps.map((value, index) => {
    const at = String(index + 1);
    const step = objectRecord(value);
    const target = workflowCapabilityRef(step?.capability ?? value) as Target;
    if (!Object.hasOwn(capabilities, target)) throw new HttpError(422, 'workflow-capability-unavailable', { at });
    const name = `Step ${at} (${target})`;
    if (step?.capability !== undefined && !only(step, ['capability', 'inputs', 'when', 'retry'])) {
      throw failure(at, `${name}: a step has only capability, inputs, when and retry; remove ` +
        `${Object.keys(step).filter(key => !['capability', 'inputs', 'when', 'retry'].includes(key)).join(', ')}.`);
    }
    const retry = objectRecord(step?.retry);
    if (step?.retry !== undefined && (!retry || !only(retry, ['max_attempts', 'delay_ms']) ||
        retry.max_attempts !== undefined && retry.max_attempts !== 1)) throw failure(at, `${name}: retry takes only max_attempts 1 and delay_ms.`);
    const args = objectRecord(step?.inputs ?? {});
    const { required, optional } = capabilities[target];
    if (!args || !only(args, [...required, ...optional]) || required.some(key => !Object.hasOwn(args, key))) {
      const unknown = args ? Object.keys(args).filter(key => !required.includes(key) && !optional.includes(key)) : [];
      const missing = args ? required.filter(key => !Object.hasOwn(args, key)) : required;
      throw failure(at, `${name}: ${args ? '' : 'inputs must be an object. '}` +
        (unknown.length ? `unknown inputs ${unknown.join(', ')}. ` : '') + (missing.length ? `missing required inputs ${missing.join(', ')}. ` : '') +
        `Required: ${required.join(', ') || 'none'}; optional: ${optional.join(', ') || 'none'}.`);
    }
    const inputs = Object.fromEntries(Object.entries(args).map(([key, ref]) =>
      [key, binding(ref, index, parameters, at, `${name} input ${key}`)]));
    if (target === targets.checkpoint && (inputs.prompt.source !== 'fixed' || inputs.fields.source !== 'fixed' ||
        inputs.proposal && (inputs.proposal.source !== 'step' || !cardWrites.has(String(workflowRef(objectRecord(
          steps[inputs.proposal.step_index])?.capability))) || JSON.stringify(inputs.proposal.path) !== '["id"]'))) {
      throw failure(at, `${name}: prompt and fields must be fixed values.`);
    }
    if (isOfficeTarget(target)) {
      // Legacy permission IDs are fixed values so their folders can be listed in the review.
      const attachments = inputs.attachmentGrants;
      const needs = (!inputs.grant || inputs.grant.source === 'fixed') && (!attachments || attachments.source === 'fixed') &&
        officeGrantNeeds(target, inputs.grant && 'value' in inputs.grant ? inputs.grant.value : undefined, attachments?.value);
      if (!needs) throw failure(at, `${name}: request paths must be absolute local paths; a legacy grant must be a fixed permission ID.`);
      for (const need of needs) {
        const prior = hostGrants.get(need.id);
        if (prior && prior.kind !== need.kind) throw failure(at, `${name}: one permission ID is used for both a file and a folder.`);
        if (!prior || need.mode === 'read-write') hostGrants.set(need.id, need);
      }
    }
    if (Object.values(inputs).every(ref => ref.source === 'fixed') &&
        !validateWorkflowCall(target, Object.fromEntries(Object.entries(inputs).map(([key, ref]) => [key, 'value' in ref ? ref.value : undefined])))) {
      throw failure(at, `${name}: the fixed input values do not fit the capability.` +
        (target === targets.web ? ' ' + (accepts(() => parseBrowserActions((inputs.actions as { value?: unknown }).value))
          ? sessionShape : browserActionsProblem((inputs.actions as { value?: unknown }).value)) : '') +
        ' See its inputs in oep_capability_catalog and the format.');
    }
    const when = step?.when === undefined ? undefined : binding(step.when, index, parameters, at, `${name} when`);
    if (when?.source === 'fixed' && typeof when.value !== 'boolean') throw failure(at, `${name}: a fixed when is true or false.`);
    if (target === targets.fields && inputs.fields.source !== 'fixed') throw failure(at, `${name}: fields must be a fixed value.`);
    if (target === targets.knowledgeCard && (inputs.destination.source !== 'fixed' || inputs.fields.source !== 'fixed')) {
      throw failure(at, `${name}: destination and fields must be fixed values.`);
    }
    if (target === targets.web) {
      // Browser actions are fixed so the owner reviews them; a step that can send data is a write.
      if (inputs.actions.source !== 'fixed' || !accepts(() => parseBrowserActions(inputs.actions.source === 'fixed' ? inputs.actions.value : undefined))) {
        throw failure(at, `${name}: ` + (inputs.actions.source !== 'fixed' ? 'actions must be a fixed value so the owner reviews them.'
          : browserActionsProblem(inputs.actions.value)));
      }
      if (inputs.session && (inputs.session.source !== 'fixed' || !accepts(() => parseWebSession((inputs.session as { value?: unknown }).value)))) {
        throw failure(at, `${name}: ${sessionShape}`);
      }
      const actions = parseBrowserActions((inputs.actions as { value: unknown }).value);
      const submits = actions.some(submitsData);
      return { target, inputs, when, effect: submits ? 'write' as const : capabilities[target].effect, actions, submits };
    }
    const request = inputs.request;
    const wordExtraction = target === officeTargets.word && request?.source === 'fixed' &&
      objectRecord(request.value)?.fields === undefined;
    return { target, inputs, when, effect: wordExtraction ? 'read' as const : capabilities[target].effect };
  });
  const web = webDeclaration(definition, plan);
  const salesWorkbook = checkSalesWorkbook(plan, parameters, hostGrants);
  const firstWrite = plan.findIndex(step => step.effect === 'write');
  if (plan.some(step => Object.values(companyTargets).some(target => target === step.target)) && !companyKind ||
      parameters.some(field => field.choicesSource === 'fn:release-package.versions') && !releaseHasChoices(companyKind)) {
    throw failure('manifest', 'Company steps are only for the built-in company Workflows.');
  }
  // extract-fields can pause at a generated checkpoint form, so it follows the same rule as a checkpoint step.
  if (firstWrite >= 0 && plan.some((step, index) => index > firstWrite && (step.target === targets.checkpoint || step.target === targets.fields))) {
    throw failure('checkpoint', `A checkpoint or extract-fields step must come before the first step that writes or sends data (step ${firstWrite + 1}).`);
  }
  const output = objectRecord(definition.outputs ?? {});
  if (!output || Object.keys(output).length > 16 || !Object.keys(output).every(key => symbol.test(key))) {
    throw failure('outputs', 'outputs is an object of up to 16 bindings with lowercase names.');
  }
  const outputs = Object.fromEntries(Object.entries(output).map(([name, ref]) =>
    [name, binding(ref, plan.length, parameters, name, `Output ${name}`)]));
  if (salesWorkbook && Object.values(outputs).some(ref => ref.source !== 'step' || ref.step_index !== plan.length - 1)) {
    throw failure('outputs', `With the Sales OI workbook step, every output is {"source":"step","step_index":${plan.length - 1},"path":[]} ` +
      '(the workbook receipt).');
  }
  const rawChecks = definition.checks ?? [];
  if (!Array.isArray(rawChecks) || rawChecks.length > 20) throw failure('checks', 'checks is an array of up to 20 checks.');
  const checks = rawChecks.map(value => {
    const check = objectRecord(value);
    const index = Number(check?.step_index);
    if (!check || !only(check, ['check_id', 'step_index', 'kind', 'pattern']) || typeof check.check_id !== 'string' ||
        !symbol.test(check.check_id) || !Number.isSafeInteger(check.step_index) || index < 0 || index >= plan.length ||
        !['data_nonempty', 'files_nonempty', 'file_exists'].includes(String(check.kind))) {
      throw failure('checks', 'Each check is {check_id, step_index (0-based), kind: data_nonempty, files_nonempty or file_exists, pattern?}.');
    }
    if (check.kind !== 'data_nonempty' && (plan[index].target !== targets.write && plan[index].target !== officeTargets.word ||
        check.pattern != null && (typeof check.pattern !== 'string' || !/^(?:\*|[a-z\d][a-z\d._-]{0,95}|\*\.[a-z\d]{1,16})$/.test(check.pattern)))) {
      throw failure(check.check_id, `Check ${check.check_id}: file checks apply to a file-write or Word step; use data_nonempty otherwise.`);
    }
    return { id: check.check_id, index, kind: check.kind as string, pattern: check.pattern as string | undefined };
  });
  if (new Set(checks.map(check => check.id)).size !== checks.length) throw failure('checks', 'check_id values must be unique.');
  return { parameters, plan, outputs, checks, companyKind, salesWorkbook, hostGrants: [...hostGrants.values()], ...(web && { web }) };
}

type PlannedStep = { target: string; inputs: Record<string, Binding>; effect: string; actions?: ReturnType<typeof parseBrowserActions>;
  submits?: boolean; when?: Binding };

// Keep CRM and mapping data after the sole checkpoint and inside the report path.
function checkSalesWorkbook(plan: PlannedStep[], parameters: Parameter[], hostGrants: Map<string, HostGrantNeed>) {
  if (!plan.some(step => step.target === salesWorkbookTarget)) return false;
  const problem = salesWorkbookProblem(plan, parameters);
  if (problem) throw failure('sales-workbook', problem + ' Start from oep_capability_format kind "sales-orders".');
  const inputs = plan.at(-1)!.inputs;
  if (inputs.grant) {
    const grant = inputs.grant.source === 'fixed' && salesWorkbookGrant(inputs.grant.value);
    if (!grant) throw failure('host-grants', 'grant must be a fixed folder permission ID; use folder with an absolute path instead.');
    hostGrants.set(grant.id, grant);
  }
  return true;
}

/** The first rule of the Sales OI graph the plan breaks, in words the capability builder can act on. */
function salesWorkbookProblem(plan: PlannedStep[], parameters: Parameter[]) {
  const [checkpoint, ...rest] = plan;
  const report = rest.at(-1);
  const browse = rest.at(-2);
  const sampleStep = rest.length === 3 ? rest[0] : undefined;
  const layout = 'The Sales OI graph is: step 0 an oep/request-input@1.0.0 checkpoint with a required boolean field; optionally ' +
    'step 1 a read-only oep/browser-operate@1.1.0 preview read; then the oep/browser-operate@1.1.0 step that searches the CRM ' +
    `and reads the orders with read_table; and ${salesWorkbookTarget} last.`;
  if (checkpoint.target !== targets.checkpoint) return `Step 1 must be the checkpoint. ${layout}`;
  if (rest.length < 2 || rest.length > 3) return `The graph has ${plan.length} steps; it must have 3 or 4. ${layout}`;
  if (plan.some(step => step.when)) return 'Sales OI steps cannot use when.';
  if (report?.target !== salesWorkbookTarget) return `${salesWorkbookTarget} must be the last step. ${layout}`;
  if (browse?.target !== targets.web) {
    return `Step ${plan.length - 1} (just before the workbook) must be the oep/browser-operate@1.1.0 step that opens the CRM, sets the ` +
      'date filters, searches and reads the orders with read_table. A fixed sample alone is not a data source. ' + layout;
  }
  if (!browse.submits) {
    return `The CRM step (step ${plan.length - 1}) must search the CRM (fill the date filters and click Search), so it runs only after ` +
      'the checkpoint answer. A read-only CRM read belongs in the optional preview step 1.';
  }
  const inputs = report.inputs;
  const consent = inputs.approved;
  if (consent?.source !== 'step' || consent.step_index !== 0 || consent.path.length !== 1) {
    return 'The workbook input approved must be {"source":"step","step_index":0,"path":["<checkpoint boolean field>"]}.';
  }
  if (JSON.stringify(browse.inputs.consent) !== JSON.stringify(consent)) {
    return `The CRM step needs input consent bound exactly like approved: ${JSON.stringify(consent)}.`;
  }
  const fields = checkpoint.inputs.fields?.source === 'fixed' ? checkpoint.inputs.fields.value : null;
  if (!Array.isArray(fields) || !fields.some(raw => {
    const field = objectRecord(raw);
    return field?.name === consent.path[0] && (field.kind ?? field.type) === 'boolean' && field.required === true && field.default !== true;
  })) {
    return `The checkpoint needs a field {"name":"${String(consent.path[0])}","kind":"boolean","required":true} without default true.`;
  }
  const browser = inputs.browser;
  if (browser?.source !== 'step' || browser.step_index !== plan.length - 2 || browser.path.length !== 0) {
    return `The workbook input browser must be the whole CRM step result: {"source":"step","step_index":${plan.length - 2},"path":[]}.`;
  }
  const table = inputs.table;
  if (table?.source !== 'fixed' || !browse.actions?.some(action => action.do === 'read_table' && action.save_as === table.value)) {
    const saved = browse.actions?.flatMap(action => action.do === 'read_table' ? [action.save_as] : []) ?? [];
    return 'The workbook input table must be a fixed name that a read_table action of the CRM step saves with save_as ' +
      `(saved now: ${saved.join(', ') || 'none'}).`;
  }
  const mapping = inputs.mapping;
  if (mapping?.source !== 'run' || mapping.path.length !== 1 ||
      !parameters.some(field => field.name === mapping.path[0] && field.kind === 'upload' && field.required &&
        !field.multiple && field.accept.length === 1 && field.accept[0] === '.xlsx')) {
    return 'The workbook input mapping must be {"source":"run","path":["mapping"]} for a parameter ' +
      '{"name":"mapping","kind":"upload","required":true,"accept":[".xlsx"]}.';
  }
  const sample = inputs.sample;
  if (sampleStep) {
    if (sampleStep.target !== targets.web || sampleStep.submits) return 'Step 2 of a 4-step graph is the read-only preview read: open and read_table only.';
    if (sample?.source !== 'step' || sample.step_index !== 1 || sample.path.length !== 2 || sample.path[0] !== 'tables' ||
        !sampleStep.actions?.some(action => action.do === 'read_table' && action.save_as === sample.path[1])) {
      return 'The workbook input sample must be {"source":"step","step_index":1,"path":["tables","<save_as of the preview read>"]}.';
    }
  } else if (sample?.source !== 'fixed' || !Array.isArray(sample.value)) {
    return 'The workbook input sample must be a fixed array of synthetic rows (used only by previews).';
  }
}

/**
 * The sites a Workflow uses, for the install review. Since the owner directive of 2026-11-30 the optional `web.origins`
 * list is informational: website steps may open any site, and steps that send data need no earlier checkpoint. The
 * review lists the declared sites plus the sites of fixed `open` addresses.
 */
function webDeclaration(definition: Record<string, unknown>, plan: PlannedStep[]) {
  const steps = plan.filter(step => step.target === targets.web);
  if (definition.web === undefined && !steps.length) return;
  const declared = definition.web === undefined ? [] : parseWebOrigins(definition.web);
  if (!declared) throw failure('web', 'web is {"origins": ["https://host[:port]"]} with up to 16 exact origins (scheme, host and port).');
  const origins = new Map(declared.map(origin => [origin.key, origin]));
  for (const action of steps.flatMap(step => step.actions!)) {
    if (action.do !== 'open') continue;
    const prefix = /^https?:\/\/[^/{}?#\s]+(?=[/?#]|$)/i.exec(action.url)?.[0];
    const origin = prefix ? parseWebOrigin(prefix) : undefined;
    if (origin && !origins.has(origin.key)) origins.set(origin.key, origin);
  }
  return { origins: [...origins.values()] };
}

export function workflowFields(workflow: Workflow, companyKind = companyWorkflowKind(workflow.id, workflow.definition)) {
  if (workflow.parameters.length > maxWorkflowParameters) throw failure('parameters', `Up to ${maxWorkflowParameters} parameters.`);
  const overrides = companyKind ? companyDefaults[companyKind] : undefined;
  const parameters = workflow.parameters.map(value => parseParameter(value, !!companyKind)).map(field =>
    overrides?.[field.name] ? { ...field, required: false, help: field.help ?? overrides[field.name] } : field);
  if (new Set(parameters.map(field => field.name)).size !== parameters.length) throw failure('parameters', 'Parameter names must be unique.');
  for (const field of parameters) {
    if (field.default != null && !parameterMatches(field, field.default)) {
      throw failure(field.name, `Parameter "${field.name}": the default does not fit kind ${field.kind}` +
        (field.kind === 'date' ? ' (use YYYY-MM-DD)' : field.kind === 'number' || field.kind === 'integer' ? ' (use a JSON number, not text)' : '') + '.');
    }
  }
  return parameters;
}

export function bindWorkflowParameters(fields: Parameter[], input: unknown, limit: number, settings: Record<string, unknown> = {}) {
  const values = objectRecord(input);
  if (!values || !boundedWorkflowValue(values, limit) ||
      !Object.keys(values).every(key => fields.some(field => field.scope === 'runtime' && field.name === key))) {
    throw parameterFailure('parameters');
  }
  return Object.fromEntries(fields.flatMap(field => {
    const scope = field.scope === 'static' ? settings : values;
    const value = Object.hasOwn(scope, field.name) ? scope[field.name] : field.default;
    if (value == null && !Object.hasOwn(scope, field.name) && !field.required) return [];
    if (!parameterMatches(field, value)) throw parameterFailure(field.name);
    return [[field.name, value]];
  }));
}

export function validateWorkflowSettings(fields: Parameter[], input: unknown) {
  const values = objectRecord(input);
  if (!values || !boundedWorkflowValue(values, 24_000)) throw parameterFailure('settings');
  for (const [name, value] of Object.entries(values)) {
    const field = fields.find(item => item.name === name && item.scope === 'static');
    if (!field || !parameterMatches(field, value) || /secret|password|token|credential|authorization/i.test(name)) {
      throw parameterFailure(name);
    }
  }
  return values;
}

export function selectWorkflowValue(ref: Binding, parameters: Record<string, unknown>, results: Map<number, unknown>) {
  if (ref.source === 'fixed') return ref.value;
  let value: unknown = ref.source === 'run' ? parameters : results.get(ref.step_index);
  for (const key of ref.path) {
    if ((Array.isArray(value) && typeof key === 'number' && Object.hasOwn(value, key)) ||
        (typeof key === 'string' && objectRecord(value) && Object.hasOwn(value as object, key))) {
      value = (value as Record<string, unknown>)[key];
    } else return undefined;
  }
  return value;
}

export function plannedWrite(args: Record<string, unknown>) {
  const { name, content } = args;
  if (!validOutputName(name) || typeof content !== 'string') throw new Error('Malformed workflow write');
  return { name, bytes: Buffer.byteLength(content), sha256: createHash('sha256').update(content).digest('hex') };
}
