import { errorText, request, serverText } from './api.js';
import { getLocale, joinText, message, setText } from './i18n.js';
import { renderWorkflowFields, workflowRuntimeFields } from './workflow-form.js';

const capabilities = '/api/capabilities/workflows/';
const stateLabel = state => message('capabilities.workflow-state-' + state);

export function bindChatWorkflows({ node, refresh }) {
  function form(context, fields, prefill, label, submit, workflow, complete) {
    const form = node('form', undefined, 'chat-workflow-form');
    form.dataset.workflowForm = 'preview';
    const inputs = node('fieldset');
    const status = node('p');
    status.setAttribute('role', 'status');
    const button = node('button', label);
    button.type = 'submit';
    const signal = context.abort.signal;
    const operation = async (run) => {
      try { return await run(); }
      catch (error) { if (!signal.aborted) setText(status, errorText(error)); }
    };
    const choose = (put, kind) => void operation(async () => {
      const selected = await request(capabilities + 'workspace', { data: { kind, locale: getLocale() }, signal });
      if (selected) {
        put(selected.id);
        setText(status, message('capabilities.workflow-workspace-selected', { name: selected.name }));
      }
    });
    const upload = files => operation(() => Promise.all(files.map(async file => request(capabilities + 'upload', {
      file: { name: file.name, type: 'application/octet-stream', content: await file.arrayBuffer() }, signal,
    }))));
    const choices = workflow && (parameters => operation(() => request(capabilities + 'choices', {
      data: { id: workflow, parameters }, signal,
    })));
    const values = renderWorkflowFields(inputs, fields, prefill, choose, upload, choices);
    inputs.hidden = !fields.length;
    form.append(inputs, button, status);
    form.addEventListener('submit', async event => {
      event.preventDefault();
      if (button.disabled) return;
      const parameters = values(true);
      if (!parameters) return;
      button.disabled = true;
      setText(status, stateLabel('running'));
      const result = await operation(() => submit(parameters));
      button.disabled = false;
      if (result) {
        form.hidden = true;
        complete?.();
        setText(status, '');
        refresh(context);
      }
    });
    return form;
  }

  function offer(context, workflow, key) {
    const cache = context.workflowPreviewOffers ??= new Map();
    const signature = JSON.stringify(workflow);
    const previous = cache.get(key);
    if (previous?.signature === signature) return previous.card;
    const card = node('div', undefined, 'chat-workflow-offer');
    const open = node('button', message('chat.workflow-test-run'));
    open.type = 'button';
    open.dataset.buildPlanAction = 'test-run';
    open.setAttribute('aria-expanded', 'false');
    const status = node('p');
    status.setAttribute('role', 'status');
    let editor;
    open.addEventListener('click', async () => {
      if (editor) {
        editor.hidden = !editor.hidden;
        open.setAttribute('aria-expanded', String(!editor.hidden));
        return;
      }
      open.disabled = true;
      setText(status, '');
      const signal = context.abort.signal;
      try {
        const state = await request(capabilities + 'inspect', { data: { id: workflow.id }, signal });
        const current = !workflow.digest || workflow.digest === state.digest;
        const fields = workflowRuntimeFields(state);
        editor = form(context, fields, current ? workflow.prefill : {}, message('chat.workflow-start-test'), parameters =>
          request(`${context.path}/workflow-preview`, { data: { action: 'start', id: workflow.id, digest: state.digest, parameters }, signal }), workflow.id,
          () => { editor.remove(); editor = undefined; open.setAttribute('aria-expanded', 'false'); });
        card.append(editor);
        open.setAttribute('aria-expanded', 'true');
        editor.querySelector('fieldset:not([hidden]) input, fieldset:not([hidden]) select, fieldset:not([hidden]) textarea, button').focus();
      } catch (error) { if (!signal.aborted) setText(status, errorText(error)); }
      finally { open.disabled = false; }
    });
    card.append(open, status);
    cache.set(key, { signature, card });
    return card;
  }

  function result(context, job, readOnly) {
    const cache = context.workflowPreviewCards ??= new Map();
    const signature = JSON.stringify([job, readOnly]);
    const previous = cache.get(job.id);
    if (previous?.signature === signature) return previous.card;
    const card = node('section', undefined, 'chat-workflow-result');
    card.dataset.workflowPreview = job.id;
    card.dataset.workflowResult = job.status;
    card.append(node('h3', joinText([message('chat.workflow-test-run'), job.workflow])));
    const status = node('p', job.issue ? joinText([stateLabel(job.status), serverText(job.issue)]) : stateLabel(job.status));
    status.setAttribute('role', 'status');
    card.append(status);
    if (job.steps.length) {
      const steps = node('ul');
      for (const step of job.steps) {
        const words = [message('capabilities.workflow-step', { step: step.step }), step.target, stateLabel(step.state)];
        if (step.state === 'failed' && step.detail) words.push(...[step.detail.do, step.detail.target, step.detail.page].filter(Boolean));
        steps.append(node('li', joinText(words)));
      }
      card.append(steps);
    }
    if (job.outputs !== undefined) {
      const output = node('details');
      output.open = true;
      output.append(node('summary', message('chat.output')),
        node('pre', typeof job.outputs === 'string' ? job.outputs : JSON.stringify(job.outputs, null, 2)));
      card.append(output);
    }
    if (job.files.length) {
      const files = node('ul');
      for (const { name } of job.files) {
        const row = node('li');
        const link = node('a', name);
        link.href = `${context.path}/workflow-preview/${job.id}/${encodeURIComponent(name)}`;
        link.download = name;
        row.append(link);
        files.append(row);
      }
      card.append(files);
    }
    const send = data => request(`${context.path}/workflow-preview`, { data: { run: job.id, ...data }, signal: context.abort.signal });
    if (job.checkpoint && !readOnly) {
      const { title, fields, id: prompt, summary } = job.checkpoint;
      card.append(node('h4', title));
      if (summary) {
        const details = node('details');
        details.append(node('summary', message('capabilities.workflow-advanced-summary')), node('pre', JSON.stringify(summary, null, 2)));
        card.append(details);
      }
      card.append(form(context, fields, {}, message('capabilities.workflow-resume'), parameters => send({ action: 'resume', prompt, parameters })));
    }
    if (job.canApprove && !readOnly) {
      const approve = node('button', message('capabilities.workflow-approve'));
      approve.type = 'button';
      approve.dataset.workflowAction = 'approve';
      approve.addEventListener('click', async () => {
        approve.disabled = true;
        try { await send({ action: 'approve' }); refresh(context); }
        catch (error) { if (!context.abort.signal.aborted) setText(status, errorText(error)); }
        finally { approve.disabled = false; }
      });
      card.append(approve);
    }
    cache.set(job.id, { signature, card });
    return card;
  }

  return { offer, result };
}
