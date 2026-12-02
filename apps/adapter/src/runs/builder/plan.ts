// Build plans for SOP requests (docs/design/PROPOSAL_SOP_PLAN_THEN_BUILD.md). The model reads the SOP and the conversation's
// attachments and states a structured plan: steps with their capability and template step, the values the Workflow needs
// (known or missing) and its open questions. OEP fills what it knows (template defaults, the attached mapping), shows the
// plan as a card in the chat and later assembles the Workflow from it on the server. The plan is not an approval gate: when
// the owner said to build directly, the model assembles right away.
import { objectRecord } from '../../opencode/tool-transport.ts';
import { salesWorkbookFolder } from '../workflow-sales-workbook.ts';
import type { BuildPlan, PlanParameter, PlanStep, TrialRecord } from './build-store.ts';
import { patchOperationProblem } from './patch.ts';

export const planTemplates = ['sales-orders'] as const;
export type PlanTemplate = typeof planTemplates[number];
export const planSources = ['sop', 'attachment', 'owner', 'template'] as const;
/** What the model sends to oep_build_plan (checked by planArgsProblem first). */
export type PlanArgs = { build?: string; name?: string; title: string; template?: PlanTemplate;
  steps: { text: string; capability: string; template_step?: number }[];
  parameters?: { name: string; label?: string; value?: string | number | boolean; source?: PlanParameter['source'] }[];
  questions?: string[]; folder?: string; operations?: unknown[]; build_directly?: boolean };
export type ConversationFile = { id: string; name: string };
/** A template parameter as the template defines it (name, label, kind, default). */
export type TemplateParameter = { name: string; label?: string; kind: string; default?: unknown; accept?: string[] };

const text = (value: unknown, max: number) => typeof value === 'string' && value.trim().length > 0 && value.length <= max &&
  value.isWellFormed() && !/[\p{Cc}--[\n]]/v.test(value);
const parameterName = /^[a-z][a-z\d_]{0,63}$/;
const keys = (value: Record<string, unknown>, allowed: string[]) => Object.keys(value).filter(key => !allowed.includes(key));
const isoDate = (value: unknown) => typeof value === 'string' && /^\d{4}-\d\d-\d\d$/.test(value) && !Number.isNaN(Date.parse(value));
const positive = (value: unknown) => {
  const number = typeof value === 'number' ? value : typeof value === 'string' && /^\d+(?:\.\d+)?$/.test(value.trim()) ? Number(value) : NaN;
  return Number.isFinite(number) && number > 0 ? number : undefined;
};
const crmDate = (iso: string) => `${iso.slice(8, 10)}.${iso.slice(5, 7)}.${iso.slice(0, 4)}`;

/** What is wrong with the shape of oep_build_plan arguments, or undefined. Values are checked against the template later. */
export function planArgsProblem(value: Record<string, unknown>): string | undefined {
  const allowed = ['build', 'name', 'title', 'template', 'steps', 'parameters', 'questions', 'folder', 'operations', 'build_directly'];
  const extra = keys(value, allowed);
  if (extra.length) return `Unknown fields: ${extra.join(', ')}. This tool takes ${allowed.join(', ')}.`;
  if (value.build !== undefined && value.name !== undefined) return 'Give name for a new plan or build to update a plan, not both.';
  if (value.build === undefined && !(typeof value.name === 'string' && /^[a-z][a-z\d-]{1,49}$/.test(value.name))) {
    return 'Give name (lowercase kebab-case, for example sales-oi-report) for a new plan, or build to update the plan of a draft.';
  }
  if (!text(value.title, 120)) return 'title is the Workflow title in the owner\'s words, up to 120 characters.';
  if (value.template !== undefined && !planTemplates.includes(value.template as PlanTemplate)) {
    return `template must be one of ${planTemplates.join(', ')}, or left out when no template fits.`;
  }
  if (!Array.isArray(value.steps) || !value.steps.length || value.steps.length > 20) return 'steps is a list of 1 to 20 plan steps.';
  for (const [index, item] of value.steps.entries()) {
    const step = objectRecord(item);
    if (!step || keys(step, ['text', 'capability', 'template_step']).length || !text(step.text, 300) ||
        !(typeof step.capability === 'string' && step.capability.length <= 80) ||
        step.template_step !== undefined && !(Number.isSafeInteger(step.template_step) && Number(step.template_step) >= 0 && Number(step.template_step) < 64)) {
      return `Step ${index}: each step is {text (what it does, up to 300 characters), capability (from oep_capability_catalog), ` +
        'template_step? (0-based step of the template it uses)}.';
    }
  }
  if (value.parameters !== undefined) {
    if (!Array.isArray(value.parameters) || value.parameters.length > 20) return 'parameters is a list of up to 20 values the Workflow needs.';
    for (const [index, item] of value.parameters.entries()) {
      const parameter = objectRecord(item);
      if (!parameter || keys(parameter, ['name', 'label', 'value', 'source']).length || typeof parameter.name !== 'string' ||
          !parameterName.test(parameter.name) || parameter.label !== undefined && !text(parameter.label, 120) ||
          parameter.value !== undefined && !(typeof parameter.value === 'boolean' || typeof parameter.value === 'number' &&
            Number.isFinite(parameter.value) || text(parameter.value, 2048)) ||
          parameter.source !== undefined && !planSources.includes(parameter.source as typeof planSources[number])) {
        return `Parameter ${index}: each parameter is {name (lowercase, letters, digits, _), label?, value? (leave out when ` +
          `unknown: OEP lists it as missing), source? (${planSources.join(', ')})}.`;
      }
    }
  }
  if (value.questions !== undefined && !(Array.isArray(value.questions) && value.questions.length <= 10 &&
      value.questions.every(item => text(item, 300)))) return 'questions is a list of up to 10 questions of up to 300 characters.';
  if (value.folder !== undefined && !salesWorkbookFolder(value.folder)) return 'folder must be an absolute local folder, for example C:/Reports.';
  if (value.operations !== undefined) {
    if (!Array.isArray(value.operations) || value.operations.length > 20) return 'operations is a list of up to 20 oep_build_patch operations.';
    for (const [index, operation] of value.operations.entries()) {
      const problem = patchOperationProblem(operation);
      if (problem) return `Operation ${index}: ${problem}`;
    }
  }
  if (value.build_directly !== undefined && typeof value.build_directly !== 'boolean') return 'build_directly is true or false.';
  return undefined;
}

/** The conversation attachment a value names (ID or file name, newest first), or undefined. */
export function conversationFile(files: readonly ConversationFile[], reference: string) {
  const name = reference.trim().toLowerCase();
  return files.find(file => file.id === reference) ?? files.findLast(file => file.name.toLowerCase() === name);
}

/**
 * The plan OEP keeps and shows: steps checked against the capabilities the builder may use, and for a template every
 * template parameter with its value (given, the template default, or the conversation's attachment) or marked missing.
 * Returns a problem text when a value cannot be used.
 */
export function normalizePlan(args: PlanArgs, context: { capabilities: ReadonlySet<string>; templateParameters?: TemplateParameter[];
  files: readonly ConversationFile[]; revision: number; now: number; templateSteps?: readonly string[]; buildDirectly?: boolean }):
  { plan: BuildPlan } | { problem: string } {
  const steps: PlanStep[] = [];
  const templateSteps = context.templateSteps;
  const stepList = templateSteps?.map((capability, index) => `${index} ${capability}`).join(', ');
  for (const [index, step] of args.steps.entries()) {
    if (!context.capabilities.has(step.capability)) {
      return { problem: `Step ${index} uses ${step.capability}, which the builder cannot use. Use one of: ${[...context.capabilities].join(', ')}.` };
    }
    if (step.template_step !== undefined && (templateSteps === undefined || step.template_step >= templateSteps.length)) {
      return { problem: `Step ${index}: template_step ${step.template_step} is not a step of ${args.template ? 'the template' : 'a template; ' +
        'leave it out without a template'}${templateSteps?.length ? ` (0 to ${templateSteps.length - 1})` : ''}.` };
    }
    // With a template every plan step belongs to the Workflow step that does it, so the card shows the same steps as the run
    // log. A step without template_step belongs to the only template step with its capability.
    let templateStep = step.template_step;
    if (templateSteps && templateStep === undefined) {
      const matches = templateSteps.flatMap((capability, position) => capability === step.capability ? [position] : []);
      if (matches.length !== 1) {
        return { problem: `Step ${index}: give template_step, the Workflow step this part belongs to (${stepList}). The Workflow runs ` +
          `${templateSteps.length} steps; several plan steps may belong to the same Workflow step.` };
      }
      templateStep = matches[0];
    }
    steps.push({ text: step.text.trim(), capability: step.capability, ...(templateStep !== undefined && { templateStep }) });
  }
  const given = new Map((args.parameters ?? []).map(parameter => [parameter.name, parameter]));
  const parameters: PlanParameter[] = [];
  const templateParameters = context.templateParameters;
  if (templateParameters) {
    const known = new Set(templateParameters.map(({ name }) => name));
    const unknown = [...given.keys()].filter(name => !known.has(name));
    if (unknown.length) {
      return { problem: `The template has no parameter ${unknown.join(', ')}. Its parameters are ${[...known].join(', ')}; put other ` +
        'needs in steps, questions or operations.' };
    }
    const value = (name: string) => parameters.find(item => item.name === name)?.value;
    for (const field of templateParameters) {
      const item = given.get(field.name);
      const label = item?.label ?? field.label;
      const entry = (found: PlanParameter['value'], source: PlanParameter['source']): PlanParameter =>
        ({ name: field.name, ...(label && { label }), value: found, source, missing: false });
      if (item?.value !== undefined) {
        const raw = item.value;
        if (field.kind === 'date' && !isoDate(raw)) return { problem: `${field.name} must be a date YYYY-MM-DD.` };
        if (field.kind === 'number' && positive(raw) === undefined) return { problem: `${field.name} must be a positive number.` };
        if (field.kind === 'text' && !(typeof raw === 'string' && raw.length <= 20)) return { problem: `${field.name} is text up to 20 characters.` };
        if (field.kind === 'upload') {
          const file = typeof raw === 'string' ? conversationFile(context.files, raw) : undefined;
          if (!file) {
            return { problem: `${field.name}: no attachment of this conversation is called ${JSON.stringify(raw)}. ` + (context.files.length
              ? 'Attachments of this conversation: ' + context.files.map(({ id, name }) => `${id} · ${JSON.stringify(name)}`).join('; ') + '.'
              : 'This conversation has no attachments; leave the value out (it is listed as missing) and ask the owner to attach the file.') };
          }
          parameters.push(entry(file.name, item.source ?? 'attachment'));
          continue;
        }
        parameters.push(entry(field.kind === 'number' ? positive(raw)! : raw, item.source ?? 'owner'));
        continue;
      }
      if (field.kind === 'text' && /^crm_(?:from|to)$/.test(field.name)) {
        const iso = value(field.name === 'crm_from' ? 'date_from' : 'date_to');
        if (typeof iso === 'string') { parameters.push(entry(crmDate(iso), 'template')); continue; }
      }
      if (field.default !== undefined && field.default !== null && typeof field.default !== 'object') {
        parameters.push(entry(field.default as PlanParameter['value'], 'template'));
        continue;
      }
      if (field.kind === 'upload') {
        const accept = field.accept ?? [];
        const file = context.files.findLast(({ name }) => !accept.length || accept.some(suffix => name.toLowerCase().endsWith(suffix)));
        if (file) { parameters.push(entry(file.name, 'attachment')); continue; }
      }
      parameters.push({ name: field.name, ...(label && { label }), missing: true });
    }
  } else {
    for (const item of given.values()) {
      parameters.push({ name: item.name, ...(item.label && { label: item.label }), ...(item.value !== undefined && { value: item.value }),
        ...(item.value !== undefined && { source: item.source ?? 'owner' }), missing: item.value === undefined });
    }
  }
  return { plan: { revision: context.revision, at: context.now, title: args.title.trim(), ...(args.template && { template: args.template }),
    steps, parameters, questions: (args.questions ?? []).map(question => question.trim()),
    ...(args.folder && { folder: salesWorkbookFolder(args.folder) }), buildDirectly: context.buildDirectly ?? args.build_directly === true,
    ...(templateSteps && { workflowSteps: [...templateSteps] }), operations: args.operations ?? [] } };
}

/** The failed step of a trial in plain words: step, capability, browser action, its target and the page. */
export function trialFailure(trial: Pick<TrialRecord, 'log' | 'error' | 'status'>) {
  const failed = trial.log?.findLast(entry => entry.state === 'failed');
  if (!failed) return { ...(trial.error && { reason: trial.error }), ...(trial.status && { status: trial.status }) };
  const detail = failed.detail;
  const text = [`Step ${failed.step} (${failed.target}) failed`,
    failed.action !== undefined && `at browser action ${failed.action}${detail ? ` (${detail.do}${detail.target ? ' ' + detail.target : ''})` : ''}`,
    detail?.page && `on ${detail.page}`].filter(Boolean).join(' ') + (failed.reason ?? trial.error ? `: ${failed.reason ?? trial.error}` : '');
  return { step: failed.step, target: failed.target, ...(failed.reason ?? trial.error ? { reason: failed.reason ?? trial.error } : {}),
    ...(failed.action !== undefined && { action: failed.action }), ...(detail && { detail }),
    ...(failed.limit !== undefined && { limit: failed.limit }), ...(trial.status && { status: trial.status }), text };
}
