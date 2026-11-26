import { message, setAttribute, setText, t } from './i18n.js';
import { errorText, request } from './api.js';

function button(label, action) {
  const element = document.createElement('button');
  element.type = 'button';
  setText(element, label);
  element.addEventListener('click', action);
  return element;
}

const annotationWrites = new WeakMap();

export function saveAnnotation(context, messageID, field, value) {
  // Each response contains all annotations in the session, so apply writes in order.
  const write = (annotationWrites.get(context) ?? Promise.resolve()).catch(() => {}).then(async () => {
    const current = context.state.annotations?.find((entry) => entry.messageID === messageID);
    const next = typeof value === 'function' ? value(current) : value;
    const { annotations } = await request(context.path + '/annotation', { data: { messageID, field, value: next } });
    context.annotationVersion = (context.annotationVersion ?? 0) + 1;
    context.state.annotations = annotations;
    return next;
  });
  annotationWrites.set(context, write);
  return write;
}

const thumbPath = 'M8 10v10H4V10zm0 0 4-7a3 3 0 0 1 2 3l-1 4h5a2 2 0 0 1 2 2.4l-1.4 6A2 2 0 0 1 16.7 20H8';
const actionPaths = {
  up: thumbPath,
  down: thumbPath,
  note: 'M6 4h12v16l-6-4-6 4z',
  reply: 'm9 6-5 5 5 5m-5-5h10a6 6 0 0 1 6 6v1',
};

export function syncMessageActions(actions, annotation) {
  for (const toggle of actions.querySelectorAll('[aria-pressed]')) {
    const name = toggle.dataset.messageAction;
    const pressed = name === 'note' ? Boolean(annotation?.note) : annotation?.rating === name;
    toggle.setAttribute('aria-pressed', String(pressed));
  }
}

export function messageActions(context, item, reply, report, notify, updated) {
  const actions = document.createElement('div');
  actions.className = 'message-actions';
  actions.setAttribute('role', 'group');
  setAttribute(actions, 'aria-label', message('messages.message-actions'));

  function add(name, label, action, toggle = false) {
    const control = button('', action);
    control.dataset.messageAction = name;
    setAttribute(control, 'title', label);
    setAttribute(control, 'aria-label', label);
    if (toggle) control.setAttribute('aria-pressed', 'false');
    const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
    svg.setAttribute('viewBox', '0 0 24 24');
    svg.setAttribute('aria-hidden', 'true');
    const path = document.createElementNS(svg.namespaceURI, 'path');
    path.setAttribute('d', actionPaths[name]);
    if (name === 'down') path.setAttribute('transform', 'translate(0 24) scale(1 -1)');
    svg.append(path);
    control.append(svg);
    actions.append(control);
  }

  async function toggle(field, value) {
    try {
      const next = await saveAnnotation(context, item.id, field, value);
      updated(item.id);
      if (field === 'note' && next === null) notify(message('messages.note-deleted'));
    } catch (error) {
      report(error);
    }
  }

  for (const [rating, label] of [['up', 'messages.thumbs-up'], ['down', 'messages.thumbs-down']]) {
    add(rating, message(label), () => toggle('rating', (entry) => entry?.rating === rating ? null : rating), true);
  }
  add('note', message('messages.save-to-session-notes'), () => toggle('note', (entry) => {
    if (entry?.note) return null;
    const excerpt = item.text.trim().slice(0, 500).replace(/[\uD800-\uDBFF]$/, '');
    return excerpt || t('messages.saved-message');
  }), true);
  add('reply', message('messages.reply-to-this-message'), () => reply(item));
  syncMessageActions(actions, context.state.annotations?.find((entry) => entry.messageID === item.id));
  return actions;
}

export function bindNotes(filter, list, download, jump, remove, status) {
  let active;
  let selection = new Set();
  const pending = new WeakSet();
  let fingerprint;
  let activeReadOnly = false;
  function render(context, readOnly = false) {
    if (context !== active) {
      selection = new Set();
      fingerprint = undefined;
      setText(status, '');
    }
    active = context;
    activeReadOnly = readOnly;
    const annotations = active?.state?.annotations ?? [];
    const key = JSON.stringify([annotations, filter.value, readOnly]);
    if (fingerprint === key) return;
    fingerprint = key;
    list.replaceChildren();
    for (const entry of annotations) {
      if (filter.value === 'rated' && !entry.rating || filter.value === 'noted' && !entry.note) continue;
      const row = document.createElement('li');
      if (entry.note) {
        const label = document.createElement('label');
        const check = document.createElement('input');
        check.type = 'checkbox';
        check.checked = selection.has(entry.messageID);
        check.addEventListener('change', () => {
          if (check.checked) selection.add(entry.messageID);
          else selection.delete(entry.messageID);
          download.disabled = !selection.size;
        });
        label.append(check, entry.note);
        row.append(label);
      }
      if (entry.rating) {
        const rating = document.createElement('p');
        setText(rating, entry.rating === 'up' ? message('messages.thumbs-up') : message('messages.thumbs-down'));
        if (entry.reason) {
          const reason = document.createElement('span');
          reason.dataset.uiContent = '';
          reason.textContent = entry.reason;
          rating.append(' · ', reason);
        }
        row.append(rating);
      }
      const actions = document.createElement('div');
      actions.className = 'file-actions';
      actions.append(button(message('messages.go-to-message'), () => jump(entry.messageID)));
      if (entry.note && !readOnly) {
        const erase = button(message('messages.delete-note'), async () => {
          if (pending.has(context)) return;
          pending.add(context);
          erase.disabled = true;
          setText(status, '');
          try {
            await remove(context, entry.messageID);
            if (active !== context) return;
            if (!erase.isConnected && document.activeElement === document.body) filter.focus();
            setText(status, message('messages.note-deleted'));
          } catch (error) {
            if (active === context) setText(status, errorText(error));
          } finally {
            pending.delete(context);
            erase.disabled = false;
          }
        });
        erase.dataset.deleteNote = '';
        actions.append(erase);
      }
      row.append(actions);
      list.append(row);
    }
    if (!list.children.length) {
      const empty = document.createElement('li');
      empty.className = 'empty';
      setText(empty, message('messages.no-matching-notes-or-ratings'));
      list.append(empty);
    }
    selection = new Set([...selection].filter((id) => annotations.some((entry) => entry.messageID === id && entry.note)));
    download.disabled = !selection.size;
  }
  filter.addEventListener('change', () => render(active, activeReadOnly));
  download.addEventListener('click', () => {
    const entries = active.state.annotations.filter((entry) => entry.note && selection.has(entry.messageID));
    const data = [t('messages.session-notes'), ...entries.map((entry) => entry.note.split('\n').map((line) => '> ' + line).join('\n'))].join('\n\n');
    const link = document.createElement('a');
    link.href = URL.createObjectURL(new Blob([data + '\n'], { type: 'text/markdown;charset=utf-8' }));
    link.download = 'notes.md';
    link.click();
    setTimeout(() => URL.revokeObjectURL(link.href), 1000);
  });
  return render;
}
