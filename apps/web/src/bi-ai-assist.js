import { errorText } from './api.js';
import { formatDate, message, optionText, setText } from './i18n.js';

// Adapted from dragon0816/agentic-engineering-platform feature_plugins/bi_knowledge/python/aep_bi/host/bi_page.py @ 861d0c0ca0813073f3944d4aff88818980beff2a, used with the rights holder's permission
const providersById = {
  gateway: message('biAssist.gateway'), codex_cli: message('biAssist.codex'),
  claude_code: message('biAssist.claude'), cursor_agent: message('biAssist.cursor'), gemini_cli: message('biAssist.gemini'),
};
const classifications = {
  unclassified: message('biAssist.unclassified'), public: message('biAssist.public'), confidential: message('biAssist.confidential'),
};
const auditActions = {
  baseline: message('biAssist.baseline'), accepted: message('biAssist.accepted'), rejected: message('biAssist.rejected'),
  reverted: message('biAssist.reverted'), proposed: message('biAssist.proposed'), refined: message('biAssist.refined'),
  invalid: message('biAssist.invalid'), failed: message('biAssist.failed'), blocked: message('biAssist.blocked'),
  applied: message('biAssist.appliedToEditor'),
};
const changeLabels = {
  name: message('biAssist.field-name'), description: message('biAssist.field-description'), instructions: message('biAssist.field-instructions'),
  method: message('biAssist.field-method'), model: message('biAssist.field-model'), labels: message('biBuilder.fieldRules'),
  duplicates: message('biBuilder.duplicates'), minEvidence: message('biBuilder.minEvidence'), questions: message('biAssist.field-questions'),
  threshold: message('biAssist.field-threshold'), evidenceChecks: message('biAssist.field-evidenceChecks'), views: message('biAssist.field-views'),
  analyses: message('biAssist.field-analyses'), definitions: message('biAssist.field-definitions'),
};
const failureLabels = {
  'invalid-skill': message('biAssist.issue-invalid-skill'), 'invalid-questions': message('biAssist.issue-invalid-questions'),
  'invented-quote': message('biAssist.issue-invented-quote'), 'unsafe-analysis': message('biAssist.issue-unsafe-analysis'),
  confidential: message('biAssist.issue-confidential'), 'helper-unavailable': message('biAssist.issue-helper-unavailable'),
  'model-unavailable': message('biAssist.issue-model-unavailable'), 'invalid-output': message('biAssist.issue-invalid-output'),
  stale: message('biAssist.issue-stale'), busy: message('biAssist.issue-busy'), 'turn-limit': message('biAssist.issue-turn-limit'),
  'input-limit': message('biAssist.issue-input-limit'), unchanged: message('biAssist.issue-unchanged'),
};

function renderLines(value) {
  if (typeof value === 'string') return value.split('\n');
  if (value === undefined) return [];
  return JSON.stringify(value, null, 2).split('\n');
}

function changedLines(before, after) {
  const removed = renderLines(before);
  const added = renderLines(after);
  let start = 0;
  let end = 0;
  while (start < removed.length && start < added.length && removed[start] === added[start]) start++;
  while (end < removed.length - start && end < added.length - start &&
    removed[removed.length - end - 1] === added[added.length - end - 1]) end++;
  return [removed.slice(start, removed.length - end), added.slice(start, added.length - end)];
}

export function biAiAssist({ stage, api, element, button, field, scope, draft, perform, saved, editor }) {
  const prefix = 'ai-' + (editor?.panelId ?? stage) + '-';
  const el = (tag, text, id) => element(tag, text, id && prefix + id);
  const section = el('section', undefined, 'assist');
  section.className = 'bi-ai-assist';
  if (editor) section.dataset.biSkillAssist = '';
  section.hidden = true;
  const fields = el('fieldset');
  const composer = el('fieldset');
  composer.className = 'bi-ai-composer';
  const provider = el('select', undefined, 'provider');
  const confirm = el('input', undefined, 'confirm');
  confirm.type = 'checkbox';
  const confirmField = field(message('biAssist.confirmExternal'), confirm);
  confirmField.className = 'bi-ai-confirm';
  const classification = el('select', undefined, 'classification');
  const classificationPanel = el('details');
  classificationPanel.className = 'bi-ai-classification';
  const protection = el('p', message('biAssist.gatewayOnly'));
  const instruction = el('input', undefined, 'instruction');
  instruction.type = 'text';
  instruction.maxLength = 600;
  const status = el('p', undefined, 'status');
  status.setAttribute('role', 'status');
  const transcript = el('ol', undefined, 'turns');
  transcript.className = 'bi-ai-transcript';
  transcript.setAttribute('role', 'log');
  const history = el('details', undefined, 'history');
  const revisions = el('ul');
  const audit = el('ul');
  const actions = el('div');
  actions.className = 'bi-actions';
  let key;
  let info;
  let conversation;
  let conversationProvider;
  let proposal;
  let editorBase;
  let pendingHistory;
  let enabled = false;
  let busy = false;

  const call = (action, params) => api.call('bi.assist', {
    stage, ...scope(), action, ...(editor && { editor: editor.skill }), ...params,
  }, editor?.signal);
  const act = action => perform(action, { status, pending: message('biAssist.working'), fallback: message('biAssist.issue-invalid-output') });
  const action = (name, text, work) => button(text, prefix + name, () => act(work));
  const edited = () => editorBase !== undefined && editorBase !== JSON.stringify(draft());
  const send = action('generate', message('biAssist.send'), async () => {
    if (!instruction.value.trim() || provider.value !== 'gateway' && !confirm.checked) return;
    if (editor && edited()) { setText(status, message('biAssist.editorChanged')); return; }
    const response = await call('turn', { provider: provider.value, ...(confirm.checked && { confirm: true }),
      instruction: instruction.value.trim(), conversation, ...(!conversation && { draft: draft() }) });
    if (response.conversation) {
      instruction.value = '';
      confirm.checked = false;
    }
    setText(status, response.issue ? failureLabels[response.issue] : message('biAssist.ready'));
    await refresh();
  });
  const accept = action('accept', editor ? message('biAssist.applyToEditor') : message('biAssist.accept'), async () => {
    if (edited()) {
      setText(status, message(editor ? 'biAssist.editorChanged' : 'biAssist.issue-stale'));
      return;
    }
    const result = await call(editor ? 'apply-editor' : 'accept', { conversation, proposal, ...(editor && { draft: draft() }) });
    if (result.issue) {
      setText(status, failureLabels[result.issue]);
      await refresh();
      return;
    }
    if (editor?.signal.aborted) return;
    renderHistory(result);
    if (editor) {
      editor.apply(result.markdown);
      setText(status, message('biAssist.editorApplied'));
    } else {
      await saved(stage);
      setText(status, message('biAssist.accepted'));
    }
  });
  const reject = action('reject', message('biAssist.reject'), async () => {
    const result = await call('reject', { conversation, proposal });
    if (result.issue) await refresh();
    else renderHistory(result);
    setText(status, result.issue ? failureLabels[result.issue] : message('biAssist.rejected'));
  });
  const refine = button(message('biAssist.refine'), prefix + 'refine', () => instruction.focus());
  actions.append(accept, reject, refine);
  const classify = action('classify', message('biAssist.classify'), async () => {
    renderHistory(await call('classify', { label: classification.value }));
    setText(status, message('biAssist.classificationSaved'));
  });
  instruction.addEventListener('keydown', event => {
    if (event.key === 'Enter' && !event.isComposing) {
      event.preventDefault();
      send.click();
    }
  });
  instruction.addEventListener('input', controls);
  for (const input of [provider, confirm]) input.addEventListener('change', controls);
  history.append(el('summary', message('biAssist.history')), revisions, el('h4', message('biAssist.audit')), audit);
  classificationPanel.append(el('summary', message('biAssist.dataHandling')), field(message('biAssist.classification'), classification), classify);
  fields.append(field(message('biAssist.provider'), provider), confirmField, protection, classificationPanel);
  composer.append(field(message('biAssist.instruction'), instruction), send);
  const title = el('h4', editor ? message('biAssist.skillTitle') : message('biAssist.title'), 'title');
  section.setAttribute('aria-labelledby', title.id);
  section.append(title, fields, history, transcript, status, composer, actions);

  function drawDiff(before, after, active) {
    const diff = el('div', undefined, active ? 'diff' : undefined);
    diff.className = 'bi-ai-diff';
    diff.append(el('h4', message('biAssist.diff')));
    for (const key of editor ? ['instructions'] : new Set([...Object.keys(before), ...Object.keys(after)])) {
      const [removed, added] = changedLines(before[key], after[key]);
      if (!removed.length && !added.length) continue;
      const group = el('section');
      group.append(el('h5', changeLabels[key]));
      const lines = el('pre');
      if (removed.length) lines.append(el('del', removed.map(text => '- ' + text).join('\n')));
      if (added.length) lines.append(el('ins', added.map(text => '+ ' + text).join('\n')));
      group.append(lines);
      diff.append(group);
    }
    return diff;
  }

  function drawTranscript(turns) {
    const latest = turns.findLastIndex(({ conversation: id, proposal: turnProposal }) => id === conversation && turnProposal === proposal);
    const rows = turns.map(({ instruction, reply, before, after, issue }, index) => {
      const row = el('li');
      const user = el('p', instruction);
      user.className = 'bi-ai-user';
      const response = el('div');
      response.className = 'bi-ai-reply';
      if (reply) response.append(el('p', reply));
      if (issue && failureLabels[issue]) response.append(el('p', failureLabels[issue]));
      if (before && after) response.append(drawDiff(before, after, index === latest));
      if (index === latest) response.append(actions);
      row.append(user, response);
      return row;
    });
    if (latest === -1) composer.after(actions);
    transcript.replaceChildren(...rows);
    transcript.scrollTop = transcript.scrollHeight;
  }

  function renderHistory(next) {
    const selected = provider.value;
    info = next;
    ({ id: conversation, provider: conversationProvider, proposal, editorBase } = info.active ?? {});
    drawTranscript(info.transcript ?? []);
    classification.replaceChildren(...Object.entries(classifications).map(([value, text]) => optionText(text, value)));
    classification.value = info.classification;
    const providers = ['gateway', ...(info.externalAllowed ? info.providers : [])];
    const choices = conversationProvider && !providers.includes(conversationProvider) ? [...providers, conversationProvider] : providers;
    provider.replaceChildren(...choices.map(value => optionText(providersById[value], value)));
    provider.value = conversationProvider ?? (providers.includes(selected) ? selected : 'gateway');
    revisions.replaceChildren(...info.revisions.map(({ revision, action: reason, at }) => {
      const item = el('li', message('biAssist.revision', { revision, action: auditActions[reason], time: formatDate(at) }));
      if (revision !== info.revision) item.append(action('revert', message('biAssist.revert'), async () => {
        const result = await call('revert', { revision });
        if (result.issue) {
          setText(status, failureLabels[result.issue]);
          return;
        }
        renderHistory(result);
        await saved(stage);
        setText(status, message('biAssist.reverted'));
      }));
      const control = item.querySelector('button');
      if (control) control.id += '-' + revision;
      return item;
    }));
    audit.replaceChildren(...info.audit.map(({ action, provider, at }) =>
      el('li', message('biAssist.auditEntry', { action: auditActions[action], provider: provider ? providersById[provider] : '', time: formatDate(at) }))));
    controls();
  }

  async function refresh() {
    if (!enabled || editor?.signal.aborted || !section.checkVisibility()) return;
    const request = pendingHistory = Symbol();
    try {
      const next = await call('history');
      if (request === pendingHistory && !editor?.signal.aborted) renderHistory(next);
    } catch (error) {
      if (request === pendingHistory) setText(status, errorText(error));
    }
  }

  function controls() {
    fields.disabled = composer.disabled = busy || !enabled || !info;
    const external = provider.value !== 'gateway' && Boolean(provider.value);
    protection.hidden = info?.externalAllowed !== false;
    confirmField.hidden = !external;
    provider.disabled = Boolean(conversation);
    classification.disabled = classify.disabled = info?.classification === 'confidential';
    send.disabled = !instruction.value.trim() || external && (!confirm.checked || !info?.externalAllowed || !info.providers.includes(provider.value));
    accept.hidden = !proposal;
    reject.hidden = !conversation;
    refine.hidden = !proposal;
    accept.disabled = reject.disabled = refine.disabled = busy;
    for (const revert of revisions.querySelectorAll('button')) revert.disabled = busy;
  }

  return {
    section,
    open: refresh,
    update(allowed, waiting) {
      enabled = allowed;
      busy = waiting;
      section.hidden = !enabled;
      const { schema, domain } = scope();
      const current = JSON.stringify([schema, domain]);
      if (current !== key) {
        key = current;
        info = pendingHistory = undefined;
        setText(status, '');
        instruction.value = '';
        confirm.checked = false;
        revisions.replaceChildren();
        audit.replaceChildren();
        conversation = conversationProvider = proposal = editorBase = undefined;
        drawTranscript([]);
        void refresh();
      }
      controls();
    },
  };
}
