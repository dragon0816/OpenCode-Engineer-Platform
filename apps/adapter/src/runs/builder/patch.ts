// Small edit operations on a Workflow draft (oep_build_patch). They let the capability builder change one value, step or
// parameter of workflow.json instead of sending the whole file again in a tool call, which a model can cut off at its
// output limit (live A4 on 1.0.34). Step indexes are 0-based, like step_index bindings.
import { objectRecord } from '../../opencode/tool-transport.ts';

export type PatchOperation =
  | { op: 'set_step_input'; step: number; input: string; value: unknown }
  | { op: 'set_step'; step: number; value: unknown }
  | { op: 'add_step'; value: unknown; at?: number }
  | { op: 'remove_step'; step: number }
  | { op: 'set_parameter'; name: string; value?: unknown; default?: unknown }
  | { op: 'set'; path: (string | number)[]; value: unknown };

export const patchOperationNames = ['set_step_input', 'set_step', 'add_step', 'remove_step', 'set_parameter', 'set'] as const;
const fields: Record<PatchOperation['op'], { required: string[]; optional: string[] }> = {
  set_step_input: { required: ['step', 'input', 'value'], optional: [] },
  set_step: { required: ['step', 'value'], optional: [] },
  add_step: { required: ['value'], optional: ['at'] },
  remove_step: { required: ['step'], optional: [] },
  set_parameter: { required: ['name'], optional: ['value', 'default'] },
  set: { required: ['path', 'value'], optional: [] },
};
const unsafeKeys = new Set(['__proto__', 'constructor', 'prototype']);
const index = (value: unknown) => Number.isSafeInteger(value) && Number(value) >= 0 && Number(value) < 64;
const key = (value: unknown) => typeof value === 'string' && value.length > 0 && value.length <= 128 && !unsafeKeys.has(value);

/** What is wrong with one operation's shape, or undefined when it can be applied. */
export function patchOperationProblem(value: unknown): string | undefined {
  const operation = objectRecord(value);
  const op = operation?.op as PatchOperation['op'] | undefined;
  if (!operation || !op || !Object.hasOwn(fields, op)) return `op must be one of ${patchOperationNames.join(', ')}.`;
  const { required, optional } = fields[op];
  const extra = Object.keys(operation).filter(name => name !== 'op' && !required.includes(name) && !optional.includes(name));
  const missing = required.filter(name => !Object.hasOwn(operation, name));
  if (extra.length || missing.length) {
    return `${op} takes ${[...required, ...optional.map(name => name + '?')].join(', ')}` +
      (extra.length ? `; remove ${extra.join(', ')}` : '') + (missing.length ? `; missing ${missing.join(', ')}` : '') + '.';
  }
  if ('step' in operation && !index(operation.step)) return 'step is the 0-based step index.';
  if (op === 'add_step' && operation.at !== undefined && !index(operation.at)) return 'at is the 0-based position of the new step.';
  if (op === 'set_step_input' && !key(operation.input)) return 'input is the input name, for example actions.';
  if (op === 'set_parameter') {
    if (!key(operation.name)) return 'name is the parameter name.';
    if (Object.hasOwn(operation, 'value') === Object.hasOwn(operation, 'default')) {
      return 'set_parameter takes either value (the whole parameter object, or null to remove it) or default.';
    }
    if (Object.hasOwn(operation, 'value') && operation.value !== null && !objectRecord(operation.value)) {
      return 'value is the whole parameter object, for example {"name":"date_from","label":"Start","kind":"date","required":true}.';
    }
  }
  if ((op === 'set_step' || op === 'add_step') && !objectRecord(operation.value)) return 'value is one step object {capability, inputs}.';
  if (op === 'set' && !(Array.isArray(operation.path) && operation.path.length >= 1 && operation.path.length <= 8 &&
      operation.path.every(part => key(part) || index(part)))) return 'path is 1 to 8 object keys or array indexes, for example ["web","origins"].';
  return undefined;
}

function steps(definition: Record<string, unknown>) {
  if (!Array.isArray(definition.steps)) definition.steps = [];
  return definition.steps as unknown[];
}

const stepAt = (list: unknown[], step: number) =>
  step < list.length ? undefined : `There is no step ${step}; the draft has ${list.length} steps (0 to ${list.length - 1}).`;

/** Applies one operation in place. Returns the problem when it cannot be applied. */
export function applyPatch(definition: Record<string, unknown>, operation: PatchOperation): string | undefined {
  const shape = patchOperationProblem(operation);
  if (shape) return shape;
  switch (operation.op) {
    case 'set_step_input': {
      const list = steps(definition);
      const missing = stepAt(list, operation.step);
      if (missing) return missing;
      const step = objectRecord(list[operation.step]);
      if (!step) return `Step ${operation.step} is not an object; replace it with set_step.`;
      const inputs = objectRecord(step.inputs) ?? {};
      if (operation.value === null) delete inputs[operation.input];
      else inputs[operation.input] = operation.value;
      step.inputs = inputs;
      return undefined;
    }
    case 'set_step': {
      const list = steps(definition);
      const missing = stepAt(list, operation.step);
      if (missing) return missing;
      list[operation.step] = operation.value;
      return undefined;
    }
    case 'add_step': {
      const list = steps(definition);
      const at = operation.at ?? list.length;
      if (at > list.length) return `at must be 0 to ${list.length}.`;
      list.splice(at, 0, operation.value);
      return undefined;
    }
    case 'remove_step': {
      const list = steps(definition);
      const missing = stepAt(list, operation.step);
      if (missing) return missing;
      list.splice(operation.step, 1);
      return undefined;
    }
    case 'set_parameter': {
      if (definition.parameters === undefined) definition.parameters = [];
      if (!Array.isArray(definition.parameters)) return 'parameters is not an array; set it with op set and path ["parameters"].';
      const list = definition.parameters as unknown[];
      const position = list.findIndex(item => objectRecord(item)?.name === operation.name);
      if (Object.hasOwn(operation, 'default')) {
        if (position < 0) return `There is no parameter ${operation.name}. Add it with value (the whole parameter).`;
        const parameter = objectRecord(list[position])!;
        if (operation.default === null) delete parameter.default;
        else parameter.default = operation.default;
        return undefined;
      }
      if (operation.value === null) {
        if (position < 0) return `There is no parameter ${operation.name}.`;
        list.splice(position, 1);
        return undefined;
      }
      const value = { ...objectRecord(operation.value)!, name: operation.name };
      if (position < 0) list.push(value);
      else list[position] = value;
      return undefined;
    }
    case 'set': {
      let parent: unknown = definition;
      for (const part of operation.path.slice(0, -1)) {
        const container = parent as Record<string | number, unknown>;
        let next = Array.isArray(parent) || objectRecord(parent) ? container[part] : undefined;
        if (next === undefined && objectRecord(parent) && typeof part === 'string') container[part] = next = {};
        if (!Array.isArray(next) && !objectRecord(next)) return `${JSON.stringify(operation.path)} does not lead to an object or array.`;
        parent = next;
      }
      const last = operation.path.at(-1)!;
      if (Array.isArray(parent)) {
        if (typeof last !== 'number' || last > parent.length) return 'The last path part must be an index of that array (or its length to add).';
        if (operation.value === null) parent.splice(last, 1);
        else parent[last] = operation.value;
      } else if (typeof last === 'string') {
        const container = parent as Record<string, unknown>;
        if (operation.value === null) delete container[last];
        else container[last] = operation.value;
      } else return 'The last path part must be an object key there.';
      return undefined;
    }
  }
}

/** A short view of a draft for the model: what to patch without reading the whole file back. */
export function workflowOutline(definition: Record<string, unknown>) {
  const metadata = objectRecord(definition.metadata);
  return {
    identity: metadata?.identity, title: metadata?.title,
    parameters: (Array.isArray(definition.parameters) ? definition.parameters : []).map(item => {
      const parameter = objectRecord(item);
      return { name: parameter?.name, kind: parameter?.kind, ...(parameter && Object.hasOwn(parameter, 'default') && { default: parameter.default }) };
    }),
    steps: (Array.isArray(definition.steps) ? definition.steps : []).map((item, position) => {
      const step = objectRecord(item);
      const inputs = objectRecord(step?.inputs) ?? {};
      const actions = objectRecord(inputs.actions)?.value;
      return { step: position, capability: step?.capability, inputs: Object.keys(inputs),
        ...(Array.isArray(actions) && { actions: actions.map(action => objectRecord(action)?.do) }) };
    }),
    ...(definition.web !== undefined && { web: definition.web }),
    outputs: Object.keys(objectRecord(definition.outputs) ?? {}),
  };
}
