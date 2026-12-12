// OEP's own confirmation for something an Application page asked for (docs/design/APPLICATION_SELF_CONTAINED_UI.md
// §2.5 "host confirm", §6.2 "UI spoofing"): opening a link in the browser, reading a web page, trusting a Knowledge
// Server certificate, removing a stored token. The dialog is workbench DOM outside the page's frame, so the page cannot
// draw it, fill it or click it; it names the Application and shows the exact values OEP will act on, as text only.
import { BridgeError } from './app-bridge-host.js';
import { message, setText } from './i18n.js';

let dialog;
let current;

function build() {
  dialog = document.createElement('dialog');
  dialog.id = 'application-confirm';
  dialog.setAttribute('aria-labelledby', 'application-confirm-title');
  dialog.setAttribute('aria-describedby', 'application-confirm-intro');
  const form = document.createElement('form');
  form.method = 'dialog';
  const title = document.createElement('h2');
  title.id = 'application-confirm-title';
  const intro = document.createElement('p');
  intro.id = 'application-confirm-intro';
  const details = document.createElement('dl');
  details.id = 'application-confirm-details';
  const actions = document.createElement('div');
  actions.className = 'settings-actions';
  const cancel = document.createElement('button');
  cancel.type = 'button';
  cancel.id = 'application-confirm-cancel';
  const accept = document.createElement('button');
  accept.type = 'submit';
  accept.id = 'application-confirm-accept';
  accept.className = 'button-primary';
  actions.append(cancel, accept);
  form.append(title, intro, details, actions);
  dialog.append(form);
  cancel.addEventListener('click', () => dialog.close());
  form.addEventListener('submit', event => {
    event.preventDefault();
    if (current) current.accepted = true;
    dialog.close();
  });
  dialog.addEventListener('close', () => {
    const closing = current;
    current = undefined;
    if (!closing) return;
    closing.stop();
    closing.resolve(closing.accepted === true);
    if (closing.opener?.isConnected) closing.opener.focus();
  });
  document.body.append(dialog);
}

/**
 * Asks the person in OEP's own modal dialog. `rows` are [label, value] pairs shown as text. Resolves true only when the
 * person pressed the confirm button; closing, Cancel, Esc or `signal` aborting resolve false. One dialog at a time: a
 * second request while one is open, or while OEP's secret dialog is open, is refused with bridge-busy.
 */
export function confirmForApplication({ title, intro, rows, confirmLabel, opener, signal }) {
  if (!dialog?.isConnected) build();
  // OEP's masked secret dialog counts too: one host dialog at a time across all frames.
  if (current || document.getElementById('secret-entry')?.open) {
    return Promise.reject(new BridgeError('bridge-busy', 'OEP is already asking about another request.'));
  }
  if (signal?.aborted) return Promise.resolve(false);
  const { promise, resolve } = Promise.withResolvers();
  const abort = () => { if (current?.resolve === resolve) dialog.close(); };
  signal?.addEventListener('abort', abort, { once: true });
  current = { resolve, opener, accepted: false, stop: () => signal?.removeEventListener('abort', abort) };
  setText(dialog.querySelector('#application-confirm-title'), title);
  setText(dialog.querySelector('#application-confirm-intro'), intro);
  dialog.querySelector('#application-confirm-details').replaceChildren(...rows.flatMap(([label, value]) => {
    const term = document.createElement('dt');
    const description = document.createElement('dd');
    description.setAttribute('data-ui-content', '');
    setText(term, label);
    // textContent only: the value is never markup (§6.2).
    description.textContent = String(value);
    return [term, description];
  }));
  setText(dialog.querySelector('#application-confirm-cancel'), message('ui.cancel'));
  setText(dialog.querySelector('#application-confirm-accept'), confirmLabel);
  dialog.showModal();
  // The safe choice has the focus, so a stray Enter does not confirm.
  dialog.querySelector('#application-confirm-cancel').focus();
  return promise;
}
