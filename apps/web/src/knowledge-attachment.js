import { errorText } from './api.js';
import { renderHTML } from './document-preview.js';
import { message, optionText, setText } from './i18n.js';

// HTML attachments on cards and the Dashboard (DECISIONS 2026-12-08, owner Q7–Q10). They are for reading only:
// Q&A never cites them, the stored copy already holds its images, and the viewer is the sandboxed HTML preview.
const issues = {
  'attachment-invalid': message('attachments.invalid'),
  'attachment-too-large': message('attachments.too-large'),
  'attachment-edition-limit': message('attachments.edition-limit'),
};
export const attachmentIssue = (issue) => issues[issue] ?? message('attachments.invalid');

/** The refusal of a page whose text looks like a password or credential: its name, where to edit, and a masked excerpt. */
export const attachmentSecretText = ({ name, line, column, excerpt }) => line ?
  message('attachments.secret', { name, line, column, excerpt }) : message('attachments.secret-name', { name, excerpt });

function element(tag, content, className) {
  const node = document.createElement(tag);
  if (content !== undefined) setText(node, content);
  if (className) node.className = className;
  return node;
}

function button(label, click) {
  const node = element('button', label);
  node.type = 'button';
  node.addEventListener('click', click);
  return node;
}

/** Renders a stored attachment ({ name, base64 }) in the sandboxed preview. In-page links stay usable; nothing loads from outside. */
export function showAttachment(body, { name, base64 }, signal) {
  const bytes = Uint8Array.from(atob(base64), (character) => character.charCodeAt(0));
  return renderHTML(body, new Response(new TextDecoder().decode(bytes)), name, signal, { inPageLinks: true });
}

export function attachmentSummary(info) {
  const failed = info.images?.failed ?? 0;
  return failed ? message('attachments.images-failed', { count: failed }) : undefined;
}

/**
 * The attachment of one card or Dashboard in the Knowledge-Base Application builder. `load` reads the stored copy;
 * on the working edition `api` also offers attach, replace and remove. `changed` redraws the owner after a change.
 */
export function attachmentSection({ api, signal, schema, target, info, canEdit, load, changed, kind, removedAll = false }) {
  const section = element('section', undefined, 'knowledge-attachment');
  section.dataset.attachmentTarget = target;
  section.append(element('h5', kind === 'dashboard' ? message('attachments.dashboardTitle') : message('attachments.cardTitle')));
  const status = element('p');
  status.setAttribute('role', 'status');
  const view = element('div', undefined, 'knowledge-attachment-view');
  if (info) {
    section.append(element('p', info.name, 'knowledge-attachment-name'));
    const summary = attachmentSummary(info);
    if (summary) section.append(element('p', summary));
  } else section.append(element('p', message('attachments.none')));

  if (canEdit) {
    const actions = element('div', undefined, 'bi-actions');
    const file = element('input');
    file.type = 'file';
    file.accept = '.html,.htm,text/html';
    file.hidden = true;
    const busy = (value) => { for (const control of actions.querySelectorAll('button,select')) control.disabled = value; };
    const attach = async (params) => {
      busy(true);
      setText(status, message('attachments.working'));
      try {
        const result = await api.call('bi.attach', { schema, target, ...params }, signal);
        if (signal.aborted) return;
        if (result.issue) {
          setText(status, result.issue === 'attachment-secret' && result.attachment ? attachmentSecretText(result.attachment) :
            attachmentIssue(result.issue));
          return;
        }
        setText(status, '');
        await changed();
      } catch (error) {
        if (!signal.aborted) setText(status, errorText(error));
      } finally { busy(false); }
    };
    file.addEventListener('change', async () => {
      const picked = file.files?.[0];
      file.value = '';
      if (!picked) return;
      if (!/\.html?$/i.test(picked.name)) {
        setText(status, message('attachments.invalid'));
        return;
      }
      try {
        busy(true);
        const { id } = await api.source(picked);
        await attach({ source: id });
      } catch (error) {
        busy(false);
        if (!signal.aborted) setText(status, errorText(error));
      }
    });
    const upload = button(info ? message('attachments.replaceFile') : message('attachments.attachFile'), () => file.click());
    upload.dataset.attachmentAction = 'upload';
    const fromSource = button(message('attachments.fromSource'), async () => {
      busy(true);
      try {
        const { sources, issue } = await api.call('bi.attachsources', { schema }, signal);
        if (signal.aborted) return;
        if (issue || !sources?.length) {
          setText(status, issue ? attachmentIssue(issue) : message('attachments.noSources'));
          return;
        }
        const picker = element('select');
        picker.replaceChildren(...sources.map(({ id, name }) => {
          const option = optionText(name, id);
          option.dataset.uiContent = '';
          return option;
        }));
        const label = element('label', message('attachments.sourceChoice'));
        label.append(picker);
        const confirm = button(message('attachments.attachSource'), () => attach({ run: picker.value }));
        confirm.dataset.attachmentAction = 'source';
        fromSource.replaceWith(label, confirm);
      } catch (error) {
        if (!signal.aborted) setText(status, errorText(error));
      } finally { busy(false); }
    });
    fromSource.dataset.attachmentAction = 'sources';
    actions.append(file, upload, fromSource);
    if (info) {
      const remove = button(message('attachments.remove'), async () => {
        busy(true);
        try {
          const result = await api.call('bi.detach', { schema, target }, signal);
          if (signal.aborted) return;
          if (result.issue) setText(status, attachmentIssue(result.issue));
          else await changed();
        } catch (error) {
          if (!signal.aborted) setText(status, errorText(error));
        } finally { busy(false); }
      });
      remove.dataset.attachmentAction = 'remove';
      actions.append(remove);
    }
    // Publishing keeps the attached pages the Knowledge Service already has unless they are removed on purpose, so removing
    // all of them is a separate, explicit action on the Dashboard.
    if (kind === 'dashboard') {
      const clear = button(message('attachments.removeAll'), async () => {
        if (!window.confirm(message('attachments.removeAllConfirm'))) return;
        busy(true);
        try {
          const result = await api.call('bi.detachall', { schema }, signal);
          if (signal.aborted) return;
          if (result.issue) setText(status, attachmentIssue(result.issue));
          else await changed();
        } catch (error) {
          if (!signal.aborted) setText(status, errorText(error));
        } finally { busy(false); }
      });
      clear.dataset.attachmentAction = 'remove-all';
      actions.append(clear);
      if (removedAll) section.append(element('p', message('attachments.removedAll'), 'knowledge-attachment-note'));
    }
    section.append(actions);
  }
  section.append(status, view);
  if (info) void (async () => {
    try {
      const stored = await load();
      if (signal.aborted) return;
      if (stored.issue) {
        setText(status, attachmentIssue(stored.issue));
        return;
      }
      await showAttachment(view, stored, signal);
    } catch (error) {
      if (!signal.aborted) setText(status, errorText(error));
    }
  })();
  return section;
}
