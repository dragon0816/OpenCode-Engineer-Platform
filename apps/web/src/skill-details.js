// Installed Skill details and draft review follow AEP Agent Web's capability browser.
// Source: dragon0816/agentic-engineering-platform@861d0c0ca0813073f3944d4aff88818980beff2a, src/host_runtime/web_page.py.
import { errorText, request } from './api.js';
import { proofSection } from './builder-review.js';
import { message, setText, t } from './i18n.js';
import { capabilityAction as action, capabilityBadge, capabilityText as element } from './capability-cards.js';

const endpoint = '/api/capabilities/skills/';
const badgeText = {
  draft: message('capabilities.workflow-state-draft'),
  checked: message('capabilities.workflow-needs-approval'),
  installed: message('capabilities.workflow-state-approved'),
  previous: message('capabilities.skill-previous-revision'),
};
const identity = (name, revision) => {
  const label = element('small', name + '@' + revision, 'capability-identity');
  label.dataset.uiContent = '';
  return label;
};

export function bindSkillDetails(openPanel, openChat, refreshList) {
  async function detail(skill, title, assistant, opener) {
    const { name, revision, description, source, enabledFor } = skill;
    const { body, signal } = openPanel('skill-' + name, title, opener);
    body.classList.add('skill-detail');
    const status = element('p', message('capabilities.working'));
    status.setAttribute('role', 'status');
    body.replaceChildren(status);
    const send = (operation, data = {}) => request(endpoint + operation, { data: { name, ...data }, signal });
    try {
      const data = await send('inspect');
      if (signal.aborted || !body.contains(status)) return;
      const enabled = enabledFor.includes(assistant);
      const summary = element('div', undefined, 'workflow-summary');
      const intro = element('p', description, 'capability-description');
      const origin = element('p', skill.bundled ? message('capabilities.skill-bundled', { source }) :
        message('capabilities.source', { source }), 'capability-description');
      intro.dataset.uiContent = origin.dataset.uiContent = '';
      summary.append(capabilityBadge(message('capabilities.workflow-state-approved'), 'active'), identity(name, revision), intro, origin);
      const actions = element('div', undefined, 'plugin-actions');
      if (enabled) {
        const use = action(message('capabilities.skill-use'), () => void openChat(name, assistant));
        use.className = 'button-primary';
        actions.append(use);
      }
      if (data.editable) {
        const revise = action(message('capabilities.revise'), async () => {
          revise.disabled = true;
          try {
            const draft = await send('revise');
            void refreshList();
            void revisionPanel(name, title, draft.revision, revise);
          } catch (error) { if (!signal.aborted) setText(status, errorText(error)); }
          finally { revise.disabled = false; }
        });
        revise.dataset.skillAction = 'revise';
        actions.append(revise);
      }
      const procedure = element('pre', data.instructions, 'skill-procedure');
      procedure.dataset.uiContent = '';
      body.replaceChildren(summary, actions, status, element('h3', message('capabilities.skill-procedure')), procedure);
      status.replaceChildren();
      if (data.resources.length) {
        const list = element('ul');
        for (const name of data.resources) {
          const item = element('li', name);
          item.dataset.uiContent = '';
          list.append(item);
        }
        const resources = element('details');
        resources.append(element('summary', message('capabilities.skill-resources')), list);
        body.append(resources);
      }
      if (data.revisions.some(item => item.state !== 'installed')) {
        const history = element('details');
        const versions = element('ul');
        for (const item of data.revisions) {
          const row = element('li');
          const inspect = action(message('capabilities.skill-revision-number', { revision: item.revision }),
            () => void revisionPanel(name, title, item.revision, inspect));
          row.append(inspect, ' ', capabilityBadge(badgeText[item.state]));
          versions.append(row);
        }
        history.append(element('summary', message('capabilities.revision-history')), versions);
        body.append(history);
      }
    } catch (error) { if (!signal.aborted) setText(status, errorText(error)); }
  }

  async function revisionPanel(name, title, revision, opener) {
    const { body, signal } = openPanel('skill-revision-' + name + '@' + revision,
      message('capabilities.revision-title', { title, revision }), opener);
    if (body.classList.contains('skill-detail')) return;
    body.classList.add('skill-detail');
    const badge = capabilityBadge(message('capabilities.working'));
    const status = element('p');
    status.setAttribute('role', 'status');
    const description = element('textarea');
    description.rows = 2;
    description.maxLength = 2048;
    const procedure = element('textarea');
    procedure.rows = 10;
    procedure.dataset.skillField = 'procedure';
    const editor = element('div', undefined, 'skill-editor');
    const label = (text, control) => {
      const field = element('label');
      field.append(element('span', text), control);
      return field;
    };
    editor.append(label(message('capabilities.skill-description'), description),
      label(message('capabilities.skill-procedure'), procedure));
    const advanced = element('details');
    const source = element('pre', undefined, 'skill-procedure');
    source.dataset.uiContent = '';
    advanced.append(element('summary', message('ui.advanced')),
      element('h3', message('capabilities.skill-source-file')), source);
    let draft;
    let busy = false;
    const send = (operation, data = {}) => request(endpoint + operation, { data: { name, revision, ...data }, signal });
    const isDraft = () => draft && ['draft', 'checked'].includes(draft.state);
    const changed = () => draft && (description.value !== draft.description || procedure.value !== draft.procedure);
    const values = () => ({ description: description.value, procedure: procedure.value });
    const show = data => {
      draft = data;
      description.value = data.description;
      procedure.value = data.procedure;
      source.textContent = data.source;
    };
    const update = () => {
      const checked = draft?.state === 'checked' && !changed();
      if (draft) {
        setText(badge, checked ? badgeText.checked : isDraft() ? badgeText.draft : badgeText[draft.state]);
        badge.dataset.tone = checked ? 'pending' : draft.state === 'installed' ? 'active' : 'neutral';
      }
      editor.hidden = !draft;
      advanced.hidden = !draft;
      description.readOnly = procedure.readOnly = !isDraft() || busy;
      controls.hidden = discard.hidden = !isDraft();
      save.disabled = check.disabled = discard.disabled = busy;
      approve.disabled = busy || !checked;
      check.classList.toggle('button-primary', !checked);
      approve.classList.toggle('button-primary', checked);
    };
    const perform = async operation => {
      if (busy || signal.aborted) return;
      busy = true;
      update();
      status.replaceChildren();
      try {
        if (operation === 'approve' && !window.confirm(t('capabilities.skill-revision-install-confirm'))) return;
        if (operation === 'discard' && !window.confirm(t('capabilities.revision-discard-confirm'))) return;
        if (operation === 'check' && changed()) {
          show(await send('save', { digest: draft.digest, source: values() }));
          void refreshList();
        }
        const result = await send(operation, { digest: draft.digest, ...(operation === 'save' && { source: values() }) });
        if (result) {
          show(result);
          setText(status, message('capabilities.saved'));
        } else document.querySelector('#panel-tabs [aria-selected=true] + .close-tab')?.click();
        void refreshList();
      } catch (error) { if (!signal.aborted) setText(status, errorText(error)); }
      finally { busy = false; update(); }
    };
    const controls = element('div', undefined, 'plugin-actions');
    const save = action(message('capabilities.workflow-save-draft'), () => void perform('save'));
    const check = action(message('capabilities.workflow-check'), () => void perform('check'));
    const approve = action(message('capabilities.workflow-approve'), () => void perform('approve'));
    const discard = action(message('capabilities.revision-discard'), () => void perform('discard'));
    save.dataset.skillAction = 'save';
    check.dataset.skillAction = 'check';
    approve.dataset.skillAction = 'approve';
    discard.dataset.skillAction = 'discard';
    controls.append(save, check, approve);
    editor.addEventListener('input', update);
    body.replaceChildren(badge, identity(name, revision), editor, controls, status, advanced, discard);
    update();
    try {
      const loaded = await send('revision');
      show(loaded);
      // A revision the built-in agent submitted shows its test evidence before approval.
      if (loaded.proof) body.append(proofSection(loaded.proof));
      update();
    } catch (error) { if (!signal.aborted) setText(status, errorText(error)); }
  }

  return { detail, revisionPanel };
}
