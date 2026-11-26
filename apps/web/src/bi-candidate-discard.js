import { message, optionText, setText } from './i18n.js';

export const discardReasons = new Map([
  ['incorrect', message('biBuilder.discardIncorrect')],
  ['duplicate', message('biBuilder.discardDuplicate')],
  ['irrelevant', message('biBuilder.discardIrrelevant')],
  ['other', message('biBuilder.discardOther')],
]);

export const latestDiscard = item => item.decisions?.findLast(({ action }) => action === 'discard');
export const discardReasonLabel = reason => discardReasons.get(reason) ?? message('biBuilder.discardUnspecified');

export function chooseDiscardReason(signal) {
  if (signal.aborted) return;
  const dialog = document.createElement('dialog');
  dialog.className = 'settings-dialog';
  dialog.id = 'bi-candidate-discard-dialog';
  const title = document.createElement('h2');
  title.id = 'bi-candidate-discard-title';
  setText(title, message('biBuilder.discardReason'));
  dialog.setAttribute('aria-labelledby', title.id);
  const form = document.createElement('form');
  form.method = 'dialog';
  const reason = document.createElement('select');
  reason.name = 'reason';
  reason.required = true;
  reason.autofocus = true;
  const placeholder = optionText(message('biBuilder.chooseDiscardReason'), '');
  placeholder.disabled = true;
  reason.append(placeholder, ...Array.from(discardReasons, ([value, label]) => optionText(label, value)));
  reason.value = '';
  const reasonLabel = document.createElement('label');
  setText(reasonLabel, message('biBuilder.discardReason'));
  reasonLabel.append(reason);
  const note = document.createElement('input');
  note.name = 'note';
  note.maxLength = 200;
  const noteLabel = document.createElement('label');
  setText(noteLabel, message('biBuilder.discardNote'));
  noteLabel.append(note);
  noteLabel.hidden = true;
  reason.addEventListener('change', () => { noteLabel.hidden = reason.value !== 'other'; });
  const actions = document.createElement('div');
  actions.className = 'settings-actions';
  const cancel = document.createElement('button');
  cancel.type = 'button';
  setText(cancel, message('ui.cancel'));
  cancel.addEventListener('click', () => dialog.close());
  const discard = document.createElement('button');
  discard.type = 'submit';
  setText(discard, message('biBuilder.discardCandidateAction'));
  discard.value = 'discard';
  actions.append(cancel, discard);
  form.append(reasonLabel, noteLabel, actions);
  dialog.append(title, form);
  document.body.append(dialog);
  return new Promise(resolve => {
    const abort = () => dialog.close();
    signal.addEventListener('abort', abort, { once: true });
    dialog.addEventListener('close', () => {
      signal.removeEventListener('abort', abort);
      dialog.remove();
      resolve(!signal.aborted && dialog.returnValue === 'discard' ?
        { reason: reason.value, ...(reason.value === 'other' && note.value && { note: note.value }) } : undefined);
    }, { once: true });
    dialog.showModal();
  });
}
