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
import { parseBrowserActions, submitsData } from './browser-actions.ts';
import { originKey, parseWebOrigins } from './workflow-web-origins.ts';
import { isOfficeTarget, officeCall, officeGrantNeeds, officeNeedsConfirmation, officeTargets, type OfficeTarget } from './office-input.ts';
import type { HostGrantNeed } from './host-grants.ts';
import { salesWorkbookGrant, salesWorkbookInputs, salesWorkbookTarget } from './workflow-sales-workbook.ts';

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
const failure = (at: string) => new HttpError(422, 'workflow-definition-invalid', { at });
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
  web: 'oep/browser-operate@1.1.0',
} as const;
type Target = typeof targets[keyof typeof targets] | typeof cardTargets[keyof typeof cardTargets] | typeof nccPrepare | typeof nccRender |
  typeof salesWorkbookTarget |
  typeof companyTargets[keyof typeof companyTargets] | OfficeTarget;
type Capability = { effect: 'read' | 'external' | 'write' | 'model' | 'stage'; required: string[]; optional: string[];
  validates: (args: Record<string, unknown>) => boolean; grant?: string };
const officeCapabilities = Object.fromEntries(Object.values(officeTargets).map(target => {
  const consent = officeNeedsConfirmation(target);
  return [target, {
    effect: consent || target === officeTargets.word ? 'write' : 'read',
    required: ['grant', 'request', ...consent ? ['consent'] : []],
    optional: target === officeTargets.outlook ? ['attachmentGrants'] : [],
    grant: target === officeTargets.outlook ? 'outlook:drafts-only, folder:read (attachments)' :
      target === officeTargets.excelWrite ? 'folder:read-write' : 'folder:read',
    validates: (args: Record<string, unknown>) => !!officeCall(target, args) && (!consent || typeof args.consent === 'boolean'),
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
  // Operates websites on the Workflow's declared origins only, in OEP's dedicated Edge (D6).
  [targets.web]: { effect: 'external', required: ['actions'], optional: ['values', 'consent'],
    validates: args => accepts(() => parseBrowserActions(args.actions)) &&
      (args.values === undefined || webValues(args.values) !== undefined) && (args.consent === undefined || typeof args.consent === 'boolean') },
  [salesWorkbookTarget]: { effect: 'write', required: ['mapping', 'settings', 'browser', 'table', 'sample', 'approved'],
    optional: ['grant'], grant: 'optional folder:read-write', validates: salesWorkbookInputs },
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

export function validateWorkflowCall(target: Target, args: Record<string, unknown>) {
  const { required, optional, validates } = capabilities[target];
  return only(args, [...required, ...optional]) && required.every(key => Object.hasOwn(args, key)) &&
    boundedWorkflowValue(args) && validates(args);
}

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
      field.min_length != null && (!Number.isSafeInteger(field.min_length) || Number(field.min_length) < 0)) throw failure('parameters');
  const choices = field.choices ?? [];
  const options = field.options ?? [];
  if (!Array.isArray(choices) || !Array.isArray(options) || choices.length > 100 || options.length > 100 ||
      !choices.every(choice => text(objectRecord(choice)?.value, 180)) || !options.every(option => text(option, 180))) throw failure(field.name);
  const kind = String(field.kind ?? field.type);
  const accept = field.accept ?? [];
  if (!Array.isArray(accept) || accept.length > workflowUploadTypes.length ||
      accept.some(value => !workflowUploadTypes.some(suffix => suffix === value)) ||
      accept.length && kind !== 'upload') throw failure(field.name);
  if (field.multiple && !['select', 'file', 'upload'].includes(kind)) throw failure(field.name);
  const labels = choices.length ? choices.map(choice => ({ value: String(choice.value), label: String(choice.label ?? choice.value) }))
    : options.map(option => ({ value: String(option), label: String(option) }));
  return { name: field.name, label: String(field.label ?? field.name), kind, scope: field.scope ?? 'runtime',
    help: [field.help, field.description].find(item => text(item, 1000)), order: field.order, group: field.group,
    channels: (field.channels ?? ['web', 'telegram', 'schedule', 'agent']) as string[],
    trueLabel: text(field.true_label, 180) ? field.true_label : undefined, falseLabel: text(field.false_label, 180) ? field.false_label : undefined,
    required: field.required === true, default: field.default,
    minimum: field.minimum, maximum: field.maximum, minLength: Number(field.min_length ?? 0), multiple: field.multiple === true,
    allowOther: field.allow_other === true, choices: labels, accept: accept as string[],
    access: field.access === 'output' ? 'output' : undefined,
    choicesSource: typeof field.choices_source === 'string' ? field.choices_source : undefined };
}

export type Parameter = ReturnType<typeof parseParameter>;

export function checkpointForm(args: Record<string, unknown>) {
  if (!text(args.prompt, 1000) || !Array.isArray(args.fields) || args.fields.length < 1 || args.fields.length > 12) throw failure('checkpoint');
  const fields = args.fields.map(value => parseParameter(value));
  if (new Set(fields.map(field => field.name)).size !== fields.length ||
      fields.some(field => field.scope !== 'runtime' || !field.channels.includes('web') ||
        field.default != null && !parameterMatches(field, field.default))) throw failure('checkpoint');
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

function binding(value: unknown, index: number, parameters: Parameter[], at: string): Binding {
  const ref = objectRecord(value);
  if (ref?.source === 'fixed' && only(ref, ['source', 'value']) && boundedWorkflowValue(ref.value)) return { source: 'fixed', value: ref.value };
  const path = (ref?.path ?? []) as (string | number)[];
  if (!ref || !Array.isArray(path) || path.length > 16 || !path.every(part =>
    typeof part === 'string' && part.length <= 128 || Number.isSafeInteger(part) && Number(part) >= 0)) throw failure(at);
  if (ref.source === 'run' && only(ref, ['source', 'path']) &&
      (!path.length || parameters.some(({ name }) => name === path[0]))) return { source: 'run', path };
  if (ref.source === 'step' && only(ref, ['source', 'path', 'step_index']) && Number.isSafeInteger(ref.step_index) &&
      Number(ref.step_index) >= 0 && Number(ref.step_index) < index) return { source: 'step', step_index: Number(ref.step_index), path };
  throw failure(at);
}

export function checkWorkflow(workflow: Workflow) {
  const { definition, steps } = workflow;
  if (!text(workflow.description, 2000) || !boundedWorkflowValue(definition, 256 * 1024) ||
      steps.length > maxSteps || workflow.parameters.length > maxWorkflowParameters) throw failure('manifest');
  if (definition.occupies_machine === true || !Array.isArray(definition.memory_spaces ?? []) ||
      (definition.memory_spaces as unknown[] | undefined)?.length) throw failure('manifest');
  const companyKind = companyWorkflowKind(workflow.id, definition);
  const parameters = workflowFields(workflow, companyKind);
  const hostGrants = new Map<string, HostGrantNeed>();
  const plan = steps.map((value, index) => {
    const at = String(index + 1);
    const step = objectRecord(value);
    const target = workflowCapabilityRef(step?.capability ?? value) as Target;
    if (!Object.hasOwn(capabilities, target)) throw new HttpError(422, 'workflow-capability-unavailable', { at });
    if (step?.capability !== undefined && !only(step, ['capability', 'inputs', 'when', 'retry'])) throw failure(at);
    const retry = objectRecord(step?.retry);
    if (step?.retry !== undefined && (!retry || !only(retry, ['max_attempts', 'delay_ms']) ||
        retry.max_attempts !== undefined && retry.max_attempts !== 1)) throw failure(at);
    const args = objectRecord(step?.inputs ?? {});
    const { required, optional } = capabilities[target];
    if (!args || !only(args, [...required, ...optional]) || required.some(key => !Object.hasOwn(args, key))) throw failure(at);
    const inputs = Object.fromEntries(Object.entries(args).map(([key, ref]) => [key, binding(ref, index, parameters, at)]));
    if (target === targets.checkpoint && (inputs.prompt.source !== 'fixed' || inputs.fields.source !== 'fixed' ||
        inputs.proposal && (inputs.proposal.source !== 'step' || !cardWrites.has(String(workflowRef(objectRecord(
          steps[inputs.proposal.step_index])?.capability))) || JSON.stringify(inputs.proposal.path) !== '["id"]'))) throw failure(at);
    if (isOfficeTarget(target)) {
      const attachments = inputs.attachmentGrants;
      const needs = inputs.grant.source === 'fixed' && (!attachments || attachments.source === 'fixed') &&
        officeGrantNeeds(target, inputs.grant.value, attachments?.value);
      if (!needs) throw failure(at);
      for (const need of needs) {
        const prior = hostGrants.get(need.id);
        if (prior && prior.kind !== need.kind) throw failure(at);
        if (!prior || need.mode === 'read-write') hostGrants.set(need.id, need);
      }
      if (officeNeedsConfirmation(target)) {
        const consent = inputs.consent;
        if (consent.source !== 'step' || consent.path.length !== 1 ||
            workflowRef(objectRecord(steps[consent.step_index])?.capability) !== targets.checkpoint ||
            inputs.request.source === 'step' && inputs.request.step_index >= consent.step_index) throw failure(at);
        const checkpoint = objectRecord(objectRecord(steps[consent.step_index])?.inputs);
        const fields = objectRecord(checkpoint?.fields)?.value;
        if (!Array.isArray(fields) || !fields.some(value => {
          const field = objectRecord(value);
          return field?.name === consent.path[0] && (field.kind ?? field.type) === 'boolean' && field.required === true && field.default !== true;
        })) throw failure(at);
      }
    }
    if (Object.values(inputs).every(ref => ref.source === 'fixed') &&
        !validateWorkflowCall(target, Object.fromEntries(Object.entries(inputs).map(([key, ref]) => [key, 'value' in ref ? ref.value : undefined])))) {
      throw failure(at);
    }
    const when = step?.when === undefined ? undefined : binding(step.when, index, parameters, at);
    if (when?.source === 'fixed' && typeof when.value !== 'boolean') throw failure(at);
    if (target === targets.fields && inputs.fields.source !== 'fixed') throw failure(at);
    if (target === targets.web) {
      // Browser actions are fixed so the owner reviews them; a step that can send data is a write.
      if (inputs.actions.source !== 'fixed' || !accepts(() => parseBrowserActions(inputs.actions.source === 'fixed' ? inputs.actions.value : undefined))) {
        throw failure(at);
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
  if (!salesWorkbook && hostGrants.size && plan.some(step => !isOfficeTarget(step.target) && step.target !== targets.value &&
      step.target !== targets.read && step.target !== targets.write && step.target !== targets.checkpoint &&
      step.target !== targets.python && step.target !== targets.skill && step.target !== targets.model)) throw failure('host-grants');
  if (plan.some(step => Object.values(companyTargets).some(target => target === step.target)) && !companyKind ||
      parameters.some(field => field.choicesSource === 'fn:release-package.versions') && !releaseHasChoices(companyKind)) throw failure('manifest');
  // extract-fields can pause at a generated checkpoint form, so it follows the same rule as a checkpoint step.
  if (firstWrite >= 0 && plan.some((step, index) => index > firstWrite && (step.target === targets.checkpoint || step.target === targets.fields))) {
    throw failure('checkpoint');
  }
  const output = objectRecord(definition.outputs ?? {});
  if (!output || Object.keys(output).length > 16 || !Object.keys(output).every(key => symbol.test(key))) throw failure('outputs');
  const outputs = Object.fromEntries(Object.entries(output).map(([name, ref]) => [name, binding(ref, plan.length, parameters, name)]));
  if (salesWorkbook && Object.values(outputs).some(ref => ref.source !== 'step' || ref.step_index !== plan.length - 1)) throw failure('outputs');
  const rawChecks = definition.checks ?? [];
  if (!Array.isArray(rawChecks) || rawChecks.length > 20) throw failure('checks');
  const checks = rawChecks.map(value => {
    const check = objectRecord(value);
    const index = Number(check?.step_index);
    if (!check || !only(check, ['check_id', 'step_index', 'kind', 'pattern']) || typeof check.check_id !== 'string' ||
        !symbol.test(check.check_id) || !Number.isSafeInteger(check.step_index) || index < 0 || index >= plan.length ||
        !['data_nonempty', 'files_nonempty', 'file_exists'].includes(String(check.kind))) throw failure('checks');
    if (check.kind !== 'data_nonempty' && (plan[index].target !== targets.write && plan[index].target !== officeTargets.word ||
        check.pattern != null && (typeof check.pattern !== 'string' || !/^(?:\*|[a-z\d][a-z\d._-]{0,95}|\*\.[a-z\d]{1,16})$/.test(check.pattern)))) {
      throw failure(check.check_id);
    }
    return { id: check.check_id, index, kind: check.kind as string, pattern: check.pattern as string | undefined };
  });
  if (new Set(checks.map(check => check.id)).size !== checks.length) throw failure('checks');
  return { parameters, plan, outputs, checks, companyKind, salesWorkbook, hostGrants: [...hostGrants.values()], ...(web && { web }) };
}

type PlannedStep = { target: string; inputs: Record<string, Binding>; effect: string; actions?: ReturnType<typeof parseBrowserActions>;
  submits?: boolean; when?: Binding };

// Keep CRM and mapping data after the sole checkpoint and inside the report path.
function checkSalesWorkbook(plan: PlannedStep[], parameters: Parameter[], hostGrants: Map<string, HostGrantNeed>) {
  if (!plan.some(step => step.target === salesWorkbookTarget)) return false;
  const [checkpoint, ...rest] = plan;
  const report = rest.at(-1);
  const browse = rest.at(-2);
  const sampleStep = rest.length === 3 ? rest[0] : undefined;
  const inputs = report?.inputs;
  const consent = inputs?.approved;
  const mapping = inputs?.mapping;
  const sample = inputs?.sample;
  const browser = inputs?.browser;
  const table = inputs?.table;
  const fields = checkpoint.inputs.fields?.source === 'fixed' ? checkpoint.inputs.fields.value : null;
  if (checkpoint.target !== targets.checkpoint || rest.length < 2 || rest.length > 3 || plan.some(step => step.when) ||
      report?.target !== salesWorkbookTarget || browse?.target !== targets.web || !browse.submits ||
      consent?.source !== 'step' || consent.step_index !== 0 || consent.path.length !== 1 ||
      JSON.stringify(browse.inputs.consent) !== JSON.stringify(consent) || !Array.isArray(fields) ||
      !fields.some(raw => {
        const field = objectRecord(raw);
        return field?.name === consent.path[0] && (field.kind ?? field.type) === 'boolean' && field.required === true && field.default !== true;
      }) ||
      browser?.source !== 'step' || browser.step_index !== plan.length - 2 || browser.path.length !== 0 ||
      table?.source !== 'fixed' || !browse.actions?.some(action => action.do === 'read_table' && action.save_as === table.value) ||
      mapping?.source !== 'run' || mapping.path.length !== 1 ||
      !parameters.some(field => field.name === mapping.path[0] && field.kind === 'upload' && field.required &&
        !field.multiple && field.accept.length === 1 && field.accept[0] === '.xlsx') ||
      (sampleStep ? sample?.source !== 'step' || sample.step_index !== 1 || sample.path.length !== 2 || sample.path[0] !== 'tables' ||
        sampleStep.target !== targets.web || sampleStep.submits ||
        !sampleStep.actions?.some(action => action.do === 'read_table' && action.save_as === sample.path[1]) :
        sample?.source !== 'fixed' || !Array.isArray(sample.value))) throw failure('sales-workbook');
  if (inputs!.grant) {
    const grant = inputs!.grant.source === 'fixed' && salesWorkbookGrant(inputs!.grant.value);
    if (!grant) throw failure('host-grants');
    hostGrants.set(grant.id, grant);
  }
  return true;
}

/**
 * Checks the website allowlist (D6). Browser steps need a declared allowlist, every fixed `open` address must be on it, and
 * a step that can send data must take its consent from an earlier checkpoint form, so a person approves each submission.
 */
function webDeclaration(definition: Record<string, unknown>, plan: PlannedStep[]) {
  const steps = plan.map((step, index) => ({ step, index })).filter(({ step }) => step.target === targets.web);
  if (definition.web === undefined && !steps.length) return;
  const origins = parseWebOrigins(definition.web);
  if (!origins || !steps.length) throw failure('web');
  const keys = new Set(origins.map(origin => origin.key));
  for (const { step, index } of steps) {
    const at = String(index + 1);
    for (const action of step.actions!) {
      if (action.do !== 'open') continue;
      const prefix = /^https?:\/\/[^/{}?#\s]+(?=[/?#]|$)/i.exec(action.url)?.[0];
      const key = prefix && originKey(prefix);
      if (!key || !keys.has(key)) throw failure(at);
    }
    const consent = step.inputs.consent;
    if (step.submits && (consent?.source !== 'step' || plan[consent.step_index]?.target !== targets.checkpoint)) {
      throw new HttpError(422, 'workflow-definition-invalid', { at: 'checkpoint' });
    }
  }
  return { origins };
}

export function workflowFields(workflow: Workflow, companyKind = companyWorkflowKind(workflow.id, workflow.definition)) {
  if (workflow.parameters.length > maxWorkflowParameters) throw failure('parameters');
  const parameters = workflow.parameters.map(value => parseParameter(value, !!companyKind));
  if (new Set(parameters.map(field => field.name)).size !== parameters.length) throw failure('parameters');
  for (const field of parameters) if (field.default != null && !parameterMatches(field, field.default)) throw failure(field.name);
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
