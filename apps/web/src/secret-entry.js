import { errorText } from './api.js';
import { message, setText } from './i18n.js';

/**
 * The masked dialog for secure secret entry. The value goes from the field straight to `save`, which posts it to the
 * adapter. It is never kept in page state, and the field is cleared whenever the dialog closes.
 */
export function bindSecretEntry() {
  const find = id => document.getElementById(id);
  const dialog = find('secret-entry');
  const form = find('secret-entry-form');
  const field = find('secret-entry-value');
  const toggle = find('secret-entry-toggle');
  const save = find('secret-entry-save');
  const cancel = find('secret-entry-cancel');
  const status = find('secret-entry-status');
  const details = find('secret-entry-details');
  let current;

  const reveal = shown => {
    field.type = shown ? 'text' : 'password';
    toggle.setAttribute('aria-pressed', String(shown));
    setText(toggle, shown ? message('secretEntry.hide') : message('secretEntry.show'));
  };
  const clear = () => {
    field.value = '';
    reveal(false);
  };

  toggle.addEventListener('click', () => reveal(field.type === 'password'));
  cancel.addEventListener('click', () => dialog.close());
  dialog.addEventListener('cancel', event => { if (save.disabled) event.preventDefault(); });
  dialog.addEventListener('close', () => {
    const closing = current;
    current = undefined;
    clear();
    setText(status, '');
    if (closing && !closing.saved) closing.cancel?.();
    if (closing?.opener?.isConnected) closing.opener.focus();
  });
  form.addEventListener('submit', async event => {
    event.preventDefault();
    if (!current || save.disabled) return;
    if (!field.value.trim()) {
      setText(status, message('secretEntry.empty'));
      field.focus();
      return;
    }
    const active = current;
    save.disabled = cancel.disabled = toggle.disabled = true;
    setText(status, message('ui.loading'));
    try {
      const result = await active.save(field.value);
      // The value leaves the page with the request; nothing holds it after this point.
      clear();
      active.saved = true;
      if (current === active) dialog.close();
      active.done?.(result);
    } catch (error) {
      setText(status, errorText(error));
    } finally {
      save.disabled = cancel.disabled = toggle.disabled = false;
    }
  });

  /** rows: [label, value] pairs shown above the field. save(value) posts it; cancel() runs when the owner closes the dialog. */
  return function open({ title, rows, save: submit, cancel: dismiss, done, opener }) {
    if (current) dialog.close();
    current = { save: submit, cancel: dismiss, done, opener, saved: false };
    setText(find('secret-entry-title'), title ?? message('secretEntry.title'));
    details.replaceChildren(...rows.flatMap(([label, value]) => {
      const term = document.createElement('dt');
      const description = document.createElement('dd');
      description.setAttribute('data-ui-content', '');
      setText(term, label);
      setText(description, value);
      return [term, description];
    }));
    clear();
    setText(status, '');
    if (!dialog.open) dialog.showModal();
    field.focus();
  };
}
