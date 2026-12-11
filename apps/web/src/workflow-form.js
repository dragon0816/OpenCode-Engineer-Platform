// AEP generated field rendering adapted from src/common/workflow_forms.py.
// Source: dragon0816/agentic-engineering-platform@861d0c0ca0813073f3944d4aff88818980beff2a
import { message, setText } from './i18n.js';

// Run parameters the owner entered are remembered per Workflow in this browser (per viewer) and prefill the next run.
// Secret-looking fields and values, granted paths and uploads are never stored, and neither is the preview-only switch.
// localStorage is shared by everyone who uses this browser profile; the help page says so.
const unremembered = new RegExp(['secret', 'password', 'passwd', 'token', 'credential', 'authorization', 'api[-_]?key',
  'private[-_]?key', 'access[-_]?key', 'cookie', 'session', '(?:^|[^a-z])pat(?:[^a-z]|$)',
  '密碼', '金鑰', '密鑰', '權杖', '憑證', '認證', '驗證碼'].join('|'), 'i');
// A URL that carries a user name, password or token (scheme://user:pass@ or scheme://token@), and common token shapes.
const secretValue = new RegExp(['[a-z][a-z0-9+.-]*://[^/?#\\s@]+@', '\\bgh[pousr]_[A-Za-z0-9]{20,}', '\\bgithub_pat_[A-Za-z0-9_]{20,}',
  '\\bglpat-[A-Za-z0-9_-]{16,}', '\\bxox[bp]-[A-Za-z0-9-]{10,}', '\\bsk-[A-Za-z0-9_-]{20,}', '\\bAKIA[0-9A-Z]{16}\\b'].join('|'), 'i');
const rememberKey = id => 'oep.workflowParameters.' + String(id).split('@')[0];

/** Whether a value looks like a credential, anywhere in a string or a list of strings. */
export const looksSecret = value => Array.isArray(value) ? value.some(looksSecret) : typeof value === 'string' && secretValue.test(value);

/** Whether a field may be remembered at all, whatever its value. */
export const rememberable = field => !unremembered.test(field.name) && !unremembered.test(field.label ?? '') &&
  !['file', 'folder', 'upload', 'password', 'secret'].includes(field.kind) && field.secret !== true && field.name !== 'dry_run';

export function rememberedWorkflowValues(id) {
  try {
    const values = JSON.parse(localStorage.getItem(rememberKey(id)) ?? '{}');
    return values && typeof values === 'object' && !Array.isArray(values)
      ? Object.fromEntries(Object.entries(values).filter(([, value]) => !looksSecret(value))) : {};
  } catch { return {}; }
}

/** Stores the values worth remembering and returns the fields it kept. */
export function rememberWorkflowValues(id, fields, values) {
  const kept = fields.filter(field => Object.hasOwn(values, field.name) && rememberable(field) && !looksSecret(values[field.name]));
  try {
    const previous = rememberedWorkflowValues(id);
    for (const field of fields) delete previous[field.name];
    localStorage.setItem(rememberKey(id), JSON.stringify({ ...previous,
      ...Object.fromEntries(kept.map(field => [field.name, values[field.name]])) }));
  } catch { return []; }
  return kept;
}

export function workflowRuntimeFields({ fields = [], trialFiles = [] }) {
  const uploads = new Map(trialFiles.map(({ parameter, name }) => [parameter, name]));
  return fields.filter(field => field.scope === 'runtime' && field.channels.includes('web')).map(field =>
    field.kind === 'upload' && !field.multiple && uploads.has(field.name)
      ? { ...field, default: 'trial-attachment:' + field.name, trialFile: uploads.get(field.name) } : field);
}

export function renderWorkflowFields(container, fields, values, chooseFolder, uploadFiles, resolveChoices) {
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
    const { control, put, read, updateChoices, loading, suggestions, note } = controlFor(field, uploadFiles);
    control.required = field.required && field.kind !== 'upload';
    control.dataset.workflowField = field.name;
    put(values[field.name] ?? field.default);
    label.append(title, control);
    if (suggestions) label.append(suggestions);
    if (note) label.append(note);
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
      setText(button, field.access === 'output' ? message('capabilities.workflow-select-output') :
        field.kind === 'file' ? message('capabilities.workflow-select-file') : message('capabilities.workflow-select-workspace'));
      button.addEventListener('click', () => chooseFolder(value => {
        put(field.multiple ? [...(read() ?? []), value] : value);
        void refreshChoices();
      }, field.access === 'output' ? 'output-folder' : field.kind === 'file' ? 'file' : 'folder'));
      container.append(button);
    }
    controls.set(field.name, { field, control, read, updateChoices, loading });
    control.addEventListener('change', () => void refreshChoices());
  }
  function readValues(validate = false) {
    const settings = {};
    for (const [name, { field, control, read, loading }] of controls) {
      if (validate && field.kind === 'upload') {
        control.setCustomValidity(loading?.() || field.required && !read()
          ? message('capabilities.workflow-upload-required')() : '');
      }
      if (validate && !control.reportValidity()) return undefined;
      const value = read();
      if (value !== undefined) settings[name] = value;
    }
    return settings;
  }
  let revision = 0;
  async function refreshChoices() {
    if (!resolveChoices || !fields.some(field => field.choicesSource)) return;
    const attempt = ++revision;
    const choices = await resolveChoices(readValues());
    if (!choices || attempt !== revision) return;
    for (const [name, options] of Object.entries(choices)) controls.get(name)?.updateChoices?.(options);
  }
  if (Object.keys(values).length) void refreshChoices();
  return readValues;
}

function controlFor(field, uploadFiles) {
  const list = field.multiple || ['text_list', 'emails'].includes(field.kind);
  if (field.kind === 'upload' && uploadFiles) {
    const control = document.createElement('input');
    control.type = 'file';
    control.multiple = field.multiple;
    control.accept = field.accept?.join(',') ?? '';
    let current;
    let pending = false;
    // The conversation attachment the assistant's trial used is the default until the owner picks a file.
    const note = field.trialFile ? document.createElement('small') : undefined;
    if (note) {
      note.dataset.workflowTrialFile = field.name;
      note.setAttribute('data-ui-content', '');
      setText(note, message('capabilities.workflow-trial-file', { name: field.trialFile }));
    }
    control.addEventListener('change', async () => {
      current = undefined;
      if (note) note.hidden = Boolean(control.files.length);
      control.setCustomValidity('');
      if (!control.files.length) {
        if (field.trialFile) current = field.default;
        return;
      }
      pending = true;
      control.disabled = true;
      try {
        const files = await uploadFiles([...control.files]);
        if (files?.length) current = field.multiple ? files.map(file => file.id) : files[0].id;
      } finally {
        pending = false;
        control.disabled = false;
        if (!current) {
          control.value = '';
          if (field.trialFile) {
            current = field.default;
            note.hidden = false;
          }
        }
      }
    });
    return { control, note, put(value) { current = value; }, read: () => current, loading: () => pending };
  }
  if (field.kind === 'boolean' || field.kind === 'select' && !field.allowOther) {
    const control = document.createElement('select');
    let pendingChoice;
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
      control, updateChoices(choices) {
        const previous = pendingChoice ?? (control.multiple ? [...control.selectedOptions].map(option => option.value) : control.value);
        pendingChoice = undefined;
        control.replaceChildren(...(control.multiple ? [] : [new Option('', '')]),
          ...choices.map(choice => new Option(choice.label, choice.value)));
        if (control.multiple) {
          for (const option of control.options) option.selected = previous.includes(option.value);
        } else control.value = previous;
      }, put(value) {
        if (field.choicesSource && value != null && !field.choices.length) pendingChoice = value;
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
  let suggestions;
  if (field.kind === 'select' && field.allowOther && field.choicesSource && !list) {
    suggestions = document.createElement('datalist');
    suggestions.id = 'workflow-choices-' + crypto.randomUUID();
    control.setAttribute('list', suggestions.id);
  }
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
    control, suggestions,
    updateChoices(choices) { suggestions?.replaceChildren(...choices.map(choice => new Option(choice.label, choice.value))); },
    put(value) { control.value = Array.isArray(value) ? value.join('\n') : String(value ?? ''); },
    read() {
      if (!control.value) return undefined;
      if (numeric) return control.valueAsNumber;
      return list ? control.value.split(/\r?\n/).map(value => value.trim()).filter(Boolean) : control.value;
    },
  };
}
