import { errorText, request, serverText } from './api.js';
import { formatDate, message, optionText, setText } from './i18n.js';
import { renderWorkflowFields } from './workflow-form.js';

const endpoint = '/api/jobs/agent-tasks';
const send = (action, data = {}, signal) => request(endpoint, { data: { action, ...data }, signal });
const kinds = {
  once: message('scheduledTasks.once'), daily: message('scheduledTasks.daily'), weekly: message('scheduledTasks.weekly'),
  monthly: message('scheduledTasks.monthly'), interval: message('scheduledTasks.interval'),
};
const capabilities = {
  skills: message('scheduledTasks.skills'), mcp: message('scheduledTasks.mcp'), knowledge: message('scheduledTasks.knowledge'),
};
const days = [
  message('scheduledTasks.sun'), message('scheduledTasks.mon'), message('scheduledTasks.tue'),
  message('scheduledTasks.wed'), message('scheduledTasks.thu'), message('scheduledTasks.fri'),
  message('scheduledTasks.sat'),
];
const runLabels = {
  queued: message('scheduledTasks.run-queued'), running: message('scheduledTasks.run-running'),
  awaiting_approval: message('scheduledTasks.run-awaiting_approval'), awaiting_input: message('scheduledTasks.run-awaiting_input'),
  succeeded: message('scheduledTasks.run-succeeded'), failed: message('scheduledTasks.run-failed'),
  cancelled: message('scheduledTasks.run-cancelled'), timed_out: message('scheduledTasks.run-timed_out'),
  indeterminate: message('scheduledTasks.run-indeterminate'), missed: message('scheduledTasks.run-missed'),
  expired: message('scheduledTasks.run-expired'),
};
const choices = map => Object.entries(map).map(([id, name]) => ({ id, name }));

function element(tag, value) {
  const node = document.createElement(tag);
  if (value !== undefined) setText(node, value);
  node.toggleAttribute('data-ui-content', typeof value === 'string');
  return node;
}

function button(value, action) {
  const node = element('button', value);
  node.type = 'button';
  node.addEventListener('click', () => action(node));
  return node;
}

function field(parent, title, control) {
  const row = element('label', title);
  row.append(control);
  parent.append(row);
  return control;
}

function input(parent, title, type, value, required = false) {
  const control = element('input');
  control.type = type;
  control.value = value ?? '';
  control.required = required;
  return field(parent, title, control);
}

function select(parent, title, values, value) {
  const control = element('select');
  control.append(...values.map(({ id, name }) => {
    const option = optionText(name, id);
    option.toggleAttribute('data-ui-content', typeof name === 'string');
    return option;
  }));
  control.value = value ?? values[0]?.id ?? '';
  return field(parent, title, control);
}

function group(parent, title) {
  const node = element('fieldset');
  node.className = 'workflow-fields';
  node.append(element('legend', title));
  parent.append(node);
  return node;
}

function checkbox(parent, title, checked) {
  const wrapper = element('label');
  const control = element('input');
  control.type = 'checkbox';
  control.checked = checked;
  wrapper.append(control, element('span', title));
  parent.append(wrapper);
  return control;
}

export function effectLabel({ kind, name, tool }) {
  switch (kind) {
    case 'files': return message('scheduledTasks.effect-files');
    case 'workbook': return message('scheduledTasks.effect-workbook');
    case 'workflow': return message('scheduledTasks.effect-workflow', { name });
    case 'mcp': return message('scheduledTasks.effect-mcp', { name, tool });
  }
}
const workflowApi = (id, action, data, signal) =>
  request('/api/capabilities/workflows/' + action, { data: { id, ...data }, signal });

export async function scheduleEditor(body, row, { signal, updated, openWorkflow }) {
  const status = element('p');
  status.setAttribute('role', 'status');
  setText(status, message('ui.loading'));
  body.append(status);
  try {
    const { assistants } = await send('options', {}, signal);
    if (signal?.aborted) return;
    if (!assistants.some(item => item.gateway)) {
      setText(status, message('scheduledTasks.no-assistants'));
      return;
    }
    const form = element('form');
    form.className = 'workflow-fields';
    const saved = row?.definition;
    const name = input(form, message('jobs.schedule-name'), 'text', row?.name, true);
    name.maxLength = 160;
    const assistant = select(form, message('scheduledTasks.assistant'), assistants.map(item => ({
      id: item.id, name: item.name || (item.builtin === 'bi' ? message('scheduledTasks.bi-assistant') : message('scheduledTasks.main-assistant')),
    })), saved?.assistantId ?? assistants.find(item => item.gateway).id);
    for (const item of assistant.options) item.disabled = !assistants.find(entry => entry.id === item.value)?.gateway;
    const grants = group(form, message('scheduledTasks.capabilities'));
    const task = group(form, message('scheduledTasks.task'));
    const type = select(task, message('scheduledTasks.task-type'), choices({ instruction: message('scheduledTasks.instruction'), workflow: message('scheduledTasks.workflow') }),
      saved?.workflow ? 'workflow' : 'instruction');
    const fields = element('div');
    task.append(fields);
    const timing = group(form, message('scheduledTasks.when'));
    const rule = saved?.recurrence;
    const kind = select(timing, message('scheduledTasks.repeat'), choices(kinds), rule?.kind ?? 'daily');
    const date = input(timing, message('scheduledTasks.date'), 'date', rule?.date, true);
    const time = input(timing, message('jobs.local-time'), 'time', rule?.time ?? '09:00', true);
    const weekdayGroup = group(timing, message('scheduledTasks.weekdays'));
    const weekdays = days.map((day, index) => checkbox(weekdayGroup, day, rule?.days?.includes(index) ?? false));
    const monthDay = input(timing, message('scheduledTasks.day'), 'number', rule?.day ?? 1, true);
    monthDay.min = '1';
    monthDay.max = '31';
    const monthHelp = element('small', message('scheduledTasks.last-day'));
    timing.append(monthHelp);
    const hours = input(timing, message('scheduledTasks.hours'), 'number', rule?.hours ?? 1, true);
    hours.min = '1';
    hours.max = '8760';
    const zone = select(timing, message('jobs.time-zone'), [], '');
    const defaultZone = rule?.zone ?? Intl.DateTimeFormat().resolvedOptions().timeZone;
    zone.append(...[...new Set([defaultZone, 'UTC', ...Intl.supportedValuesOf('timeZone')])].map(id => {
      const option = optionText(id, id);
      option.dataset.uiContent = '';
      return option;
    }));
    zone.value = defaultZone;
    const start = input(timing, message('scheduledTasks.start'), 'date', rule?.start);
    const end = input(timing, message('scheduledTasks.end'), 'date', rule?.end);
    const approvals = group(form, message('scheduledTasks.effects'));
    approvals.hidden = true;
    const actions = element('div');
    actions.className = 'plugin-actions';
    const save = button(message('scheduledTasks.review-and-save'), () => void submit());
    actions.append(save);
    form.append(actions);
    body.append(form);

    let options;
    let selected = {};
    let readTask;
    let instruction = saved?.instruction ?? '';
    let formRevision = 0;
    let approvalToken;
    let effectChecks = [];
    let busy = false;
    function showTiming() {
      for (const [control, visible] of [[date, kind.value === 'once'], [time, kind.value !== 'interval'],
        [monthDay, kind.value === 'monthly'], [hours, kind.value === 'interval']]) {
        control.parentElement.hidden = control.disabled = !visible;
      }
      monthHelp.hidden = kind.value !== 'monthly';
      weekdayGroup.hidden = kind.value !== 'weekly';
    }
    function resetApproval() {
      approvalToken = undefined;
      approvals.hidden = true;
      setText(save, message('scheduledTasks.review-and-save'));
    }
    function report(error) {
      if (!signal?.aborted) setText(status, errorText(error));
    }
    async function workflowFields(id, container, firstValues) {
      const details = await workflowApi(id, 'inspect', {}, signal);
      if (signal?.aborted || !container.isConnected) return;
      const runtime = details.fields.filter(item => item.scope === 'runtime' && item.channels.includes('web'));
      const local = item => ['file', 'folder', 'upload'].includes(item.kind);
      const supported = runtime.filter(item => !local(item));
      if (runtime.some(local)) container.before(element('p', message('scheduledTasks.workflow-local-input')));
      if (details.fields.some(item => item.scope === 'static')) {
        container.before(button(message('capabilities.workflow-settings'), opener => openWorkflow(id, opener, { assistant: assistant.value, prefill: {} })));
      }
      const read = renderWorkflowFields(container, supported, firstValues, undefined, undefined,
        parameters => workflowApi(id, 'choices', { parameters }, signal).catch(report));
      if (details.missingSettings.length) container.before(element('p', message('scheduledTasks.workflow-missing-settings')));
      return () => {
        const values = read(true);
        if (!values || runtime.some(item => local(item) && item.required && item.default == null)) return;
        return { workflow: id, input: values };
      };
    }
    function showTask() {
      readTask = undefined;
      fields.replaceChildren();
      if (type.value === 'instruction') {
        const control = field(fields, message('scheduledTasks.instruction'), element('textarea'));
        control.value = instruction;
        control.required = true;
        control.maxLength = 12_000;
        control.addEventListener('input', () => { instruction = control.value; });
        readTask = () => ({ instruction: control.value });
        return;
      }
      if (!options?.workflows.length) {
        fields.append(element('p', message('scheduledTasks.no-workflows')));
        return;
      }
      const chooser = select(fields, message('scheduledTasks.workflow'), options.workflows,
        options.workflows.some(({ id }) => id === saved?.workflow) ? saved.workflow : undefined);
      const area = element('div');
      fields.append(area);
      const load = async () => {
        readTask = undefined;
        const container = element('div');
        area.replaceChildren(container);
        const id = chooser.value;
        try {
          const read = await workflowFields(id, container, id === saved?.workflow ? saved.input : {});
          if (container.isConnected) readTask = read;
        } catch (error) { report(error); }
      };
      chooser.addEventListener('change', () => void load());
      void load();
    }
    async function loadAssistant() {
      const revision = ++formRevision;
      options = undefined;
      grants.replaceChildren(element('legend', message('scheduledTasks.capabilities')));
      showTask();
      try {
        const settings = await send('options', { assistantId: assistant.value }, signal);
        if (revision !== formRevision || signal?.aborted) return;
        options = settings;
        selected = {};
        for (const [key, title] of Object.entries(capabilities)) {
          const section = group(grants, title);
          selected[key] = options[key].map(({ id, name: title }) => [id,
            checkbox(section, title, saved?.assistantId === assistant.value && saved.capabilities[key].includes(id))]);
          if (!options[key].length) section.append(element('p', message('jobs.none')));
        }
        const rag = checkbox(grants, message('scheduledTasks.rag'), false);
        rag.disabled = true;
        rag.nextElementSibling.prepend(element('span', 'RAG'));
        showTask();
      } catch (error) { report(error); }
    }
    async function submit() {
      if (busy || !options || !form.reportValidity()) return;
      const taskValue = readTask?.();
      if (!taskValue) { setText(status, message('scheduledTasks.workflow-input-required')); return; }
      const recurrence = { kind: kind.value, zone: zone.value, start: start.value || undefined, end: end.value || undefined };
      if (kind.value === 'interval') recurrence.hours = hours.valueAsNumber;
      else recurrence.time = time.value;
      if (kind.value === 'once') recurrence.date = date.value;
      if (kind.value === 'monthly') recurrence.day = monthDay.valueAsNumber;
      if (kind.value === 'weekly') {
        recurrence.days = weekdays.flatMap((control, index) => control.checked ? [index] : []);
        if (!recurrence.days.length) { setText(status, message('scheduledTasks.choose-day')); weekdays[0].focus(); return; }
      }
      const data = { id: row?.id, revision: row?.revision, name: name.value, assistantId: assistant.value, ...taskValue, recurrence,
        capabilities: Object.fromEntries(Object.entries(selected).map(([key, values]) =>
          [key, values.filter(([, control]) => control.checked).map(([id]) => id)])) };
      busy = save.disabled = true;
      setText(status, message('ui.loading'));
      try {
        if (!approvalToken) {
          const plan = await send('preview', data, signal);
          if (plan.required) {
            approvalToken = plan.token;
            approvals.replaceChildren(element('legend', message('scheduledTasks.effects')), element('p', message('scheduledTasks.approval-help')));
            effectChecks = plan.effects.map(effect => [effect.id, checkbox(approvals, effectLabel(effect), true)]);
            if (!effectChecks.length) approvals.append(element('p', message('scheduledTasks.no-effects')));
            approvals.hidden = false;
            setText(save, message('scheduledTasks.approve-and-save'));
            setText(status, '');
            return;
          }
        }
        await send('save', { ...data, token: approvalToken, approvedEffects: effectChecks
          .filter(([, control]) => control.checked).map(([id]) => id) }, signal);
        form.remove();
        setText(status, message('jobs.updated'));
        await updated();
      } catch (error) { resetApproval(); report(error); }
      finally { busy = save.disabled = false; }
    }
    form.addEventListener('input', event => { if (!approvals.contains(event.target)) resetApproval(); });
    form.addEventListener('submit', event => { event.preventDefault(); void submit(); });
    kind.addEventListener('change', showTiming);
    assistant.addEventListener('change', () => void loadAssistant());
    type.addEventListener('change', showTask);
    showTiming();
    setText(status, '');
    void loadAssistant();
  } catch (error) {
    if (!signal?.aborted) setText(status, errorText(error));
  }
}

export function setScheduleState(id, state) {
  return send('state', { id, state });
}

export async function scheduleHistory(body, task, { signal, openConversation, openWorkflow, updated, pendingOnly = false }) {
  const status = element('p');
  status.setAttribute('role', 'status');
  const list = element('ul');
  const refresh = button(message('jobs.refresh'), () => void load());
  body.append(refresh, status, list);
  async function load() {
    refresh.disabled = true;
    setText(status, message('ui.loading'));
    try {
      const path = pendingOnly ? '/reviews' : '/history' + (task ? '/' + task : '');
      const { history } = await request(endpoint + path, { signal });
      if (signal?.aborted || !list.isConnected) return;
      if (pendingOnly) body.hidden = history.length === 0;
      const time = date => formatDate(date, { dateStyle: 'medium', timeStyle: 'short' });
      list.replaceChildren(...history.map(row => {
        const item = element('li');
        item.append(element('strong', row.taskName), element('p', runLabels[row.state]),
          element('p', message('scheduledTasks.scheduled-at', { time: time(row.dueAt) })));
        if (row.startedAt != null) item.append(element('p', message('scheduledTasks.started-at', { time: time(row.startedAt) })));
        if (row.finishedAt != null) item.append(element('p', message('scheduledTasks.finished-at', { time: time(row.finishedAt) })));
        if (row.reason) item.append(element('p', serverText(row.reason)));
        if (row.sessionId && row.assistantId && row.workspaceId) {
          const link = element('a', message('scheduledTasks.conversation'));
          link.href = '#conversation-' + row.sessionId;
          link.addEventListener('click', event => { event.preventDefault(); void openConversation(row).catch(report); });
          item.append(link);
        }
        if (row.state === 'awaiting_input' && row.workflow) {
          item.append(button(message('scheduledTasks.review-workflow'), opener => openWorkflow(row.workflow, opener,
            { assistant: row.assistantId, prefill: {}, run: row.workflowRunId })));
        }
        if (row.review) {
          const review = group(item, message('scheduledTasks.review-run'));
          review.append(element('p', effectLabel(row.review.effect)));
          if (row.review.effect.detail) review.append(element('p', row.review.effect.detail));
          const answer = async decision => {
            try {
              await send('review', { id: row.review.id, decision }, signal);
              await updated();
              await load();
            } catch (error) { report(error); }
          };
          review.append(button(message('scheduledTasks.allow-once'), () => void answer(true)), button(message('jobs.reject'), () => void answer(false)));
        }
        if (row.verification) {
          const verify = group(item, message('scheduledTasks.verify-run'));
          const resolve = async outcome => {
            try {
              await request('/api/work-items', { data: { id: row.id, leaseId: row.verification, outcome }, signal });
              await updated();
              await load();
            } catch (error) { report(error); }
          };
          verify.append(button(message('scheduledTasks.verify-completed'), () => void resolve('succeeded')),
            button(message('scheduledTasks.verify-stopped'), () => void resolve('cancelled')));
        }
        return item;
      }));
      setText(status, history.length ? '' : message('jobs.no-run-history-yet'));
    } catch (error) { report(error); }
    finally { refresh.disabled = false; }
  }
  const report = error => { if (!signal?.aborted) setText(status, errorText(error)); };
  await load();
}
