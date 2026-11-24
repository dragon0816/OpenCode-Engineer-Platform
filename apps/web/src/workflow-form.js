// AEP generated field rendering adapted from src/common/workflow_forms.py.
// Source: dragon0816/agentic-engineering-platform@861d0c0ca0813073f3944d4aff88818980beff2a
import { message, setText } from './i18n.js';

export function renderWorkflowFields(container, fields, values, chooseFolder) {
  container.replaceChildren();
  const ordered = fields.map((field, index) => ({ field, index })).sort((a, b) =>
    Number(b.field.group === 'identity') - Number(a.field.group === 'identity') ||
    (a.field.order ?? a.index) - (b.field.order ?? b.index) || a.index - b.index);
  const controls = new Map();
  for (const { field } of ordered) {
    const label = document.createElement('label');
    const title = document.createElement('span');
    title.textContent = field.label;
    title.setAttribute('data-ui-content', '');
    const { control, put, read } = controlFor(field);
    control.required = field.required;
    control.dataset.workflowField = field.name;
    put(values[field.name] ?? field.default);
    label.append(title, control);
    container.append(label);
    if (field.help) {
      const help = document.createElement('small');
      help.textContent = field.help;
      help.setAttribute('data-ui-content', '');
      container.append(help);
    }
    if (chooseFolder && (field.kind === 'file' || field.kind === 'folder' || ['workspace', 'repository'].includes(field.name))) {
      const button = document.createElement('button');
      button.type = 'button';
      setText(button, field.kind === 'file' ? message('capabilities.workflow-select-file') : message('capabilities.workflow-select-workspace'));
      button.addEventListener('click', () => chooseFolder(put, field.kind === 'file' ? 'file' : 'folder'));
      container.append(button);
    }
    controls.set(field.name, { control, read });
  }
  return (validate = false) => {
    const settings = {};
    for (const [name, { control, read }] of controls) {
      if (validate && !control.reportValidity()) return undefined;
      const value = read();
      if (value !== undefined) settings[name] = value;
    }
    return settings;
  };
}

function controlFor(field) {
  const list = field.multiple || ['text_list', 'emails'].includes(field.kind);
  if (field.kind === 'boolean' || field.kind === 'select' && !field.allowOther) {
    const control = document.createElement('select');
    control.multiple = field.multiple;
    if (!control.multiple) control.append(new Option('', ''));
    if (field.kind === 'boolean') {
      const yes = new Option('', 'true');
      const no = new Option('', 'false');
      setText(yes, field.trueLabel ?? field.label);
      setText(no, field.falseLabel ?? message('capabilities.workflow-negative-choice', { label: field.label }));
      control.append(yes, no);
    } else for (const choice of field.choices) control.append(new Option(choice.label, choice.value));
    return {
      control, put(value) {
        if (control.multiple) {
          for (const option of control.options) option.selected = Array.isArray(value) && value.includes(option.value);
        } else control.value = value === undefined || value === null ? '' : String(value);
      },
      read() {
        if (control.multiple) {
          const selected = [...control.selectedOptions].map(option => option.value);
          return selected.length ? selected : undefined;
        }
        if (!control.value) return undefined;
        return field.kind === 'boolean' ? control.value === 'true' : control.value;
      },
    };
  }
  const numeric = field.kind === 'integer' || field.kind === 'number';
  const multiline = list || field.name === 'script';
  const control = document.createElement(multiline ? 'textarea' : 'input');
  if (multiline) control.rows = field.name === 'script' ? 10 : 4;
  else {
    control.type = numeric ? 'number' : field.kind === 'date' ? 'date' : 'text';
    if (numeric) {
      control.step = field.kind === 'integer' ? '1' : 'any';
      if (field.minimum != null) control.min = String(field.minimum);
      if (field.maximum != null) control.max = String(field.maximum);
    } else if (field.minLength) control.minLength = field.minLength;
  }
  return {
    control,
    put(value) { control.value = Array.isArray(value) ? value.join('\n') : String(value ?? ''); },
    read() {
      if (!control.value) return undefined;
      if (numeric) return control.valueAsNumber;
      return list ? control.value.split(/\r?\n/).map(value => value.trim()).filter(Boolean) : control.value;
    },
  };
}
