// Dialogs and the small shared pieces of both screens: choosing a Skill and the knowledge-service sign-in line.
import { fill, h } from './dom.js';
import { describe, rejection } from './errors.js';
import { t } from './i18n.js';
import { app } from './state.js';

/**
 * A modal dialog with a form. Buttons with value="cancel" close it. Returns { element, form, open(focus?), close() }.
 * Escape closes it (the dialog keeps Escape from the workbench, app-bridge.js forwardKeyboard).
 */
export function dialog(id, title, body, buttons) {
  const heading = h('h2', { id: id + '-title' }, title);
  const form = h('form', { method: 'dialog' }, heading, ...body, h('div', { class: 'actions dialog-actions' }, ...buttons));
  const element = h('dialog', { id, 'aria-labelledby': id + '-title' }, form);
  for (const button of buttons) if (button.value === 'cancel') button.addEventListener('click', () => element.close());
  element.addEventListener('close', () => element.remove());
  return {
    element,
    form,
    open(focus) {
      document.body.append(element);
      element.showModal();
      (focus ?? element.querySelector('input, select, button'))?.focus();
    },
    close() { if (element.open) element.close(); },
  };
}

/** Asks before something that cannot be taken back. Resolves true when the person confirms. */
export function confirm({ id, title, text, confirmLabel, danger = false, extra = [] }) {
  const { promise, resolve } = Promise.withResolvers();
  const yes = h('button', { type: 'button', id: id + '-yes', class: danger ? 'button-danger' : 'button-primary' }, confirmLabel);
  const box = dialog(id, title, [h('p', {}, text), ...extra], [h('button', { type: 'button', value: 'cancel', id: id + '-no' }, t('action.cancel')), yes]);
  let answer = false;
  yes.addEventListener('click', () => { answer = true; box.close(); });
  box.element.addEventListener('close', () => resolve(answer));
  box.open(box.element.querySelector(`#${id}-no`));
  return promise;
}

/** A pick result from files.pick (design §6.2.1): { handle, names, count }, or null when the person cancelled. */
export async function pick(kind) {
  const picked = await app.core.call('files.pick', { kind });
  if (!picked || picked.cancelled || !picked.handle) return null;
  // Links skipped while staging a folder are listed by the worker from input/staging.json (run summary `skipped`).
  return { handle: picked.handle, names: Array.isArray(picked.names) ? picked.names.map(String) : [], count: Number(picked.count ?? 0) };
}

/**
 * Lets the person choose a SKILL.md and checks it (design §2.3: 「✓ 2 種標籤、2 個段落」 or the reason it cannot be
 * used). Writes the outcome into `stateElement`. Resolves { ok: true, handle, name, tags, sections } or null.
 */
export async function pickSkill(stateElement) {
  let picked;
  try { picked = await pick('file'); }
  catch (error) { show(stateElement, 'error', describe(error).text); return null; }
  if (!picked) return null;
  if (picked.count !== 1 || !/\.md$/i.test(picked.names[0] ?? '')) {
    show(stateElement, 'error', t('skill.oneFile'));
    return null;
  }
  show(stateElement, 'muted', t('skill.checking'));
  try {
    const { result } = await app.core.job({ input: { op: 'skill-check' }, picks: [picked.handle] });
    if (!result?.ok) {
      show(stateElement, 'error', t('skill.bad', { reason: rejection(result) }));
      return null;
    }
    const tags = Number(result.tags ?? 0);
    const sections = Number(result.sections ?? 0);
    show(stateElement, 'ok', t('skill.ok', { tags, sections }));
    return { ok: true, handle: picked.handle, name: String(result.name ?? picked.names[0]), tags, sections };
  } catch (error) {
    show(stateElement, 'error', describe(error).text);
    return null;
  }
}

function show(element, kind, text) {
  element.className = kind === 'ok' ? 'ok' : kind === 'error' ? 'error-text' : 'muted';
  element.textContent = text;
}

/**
 * Whether the knowledge service is connected. `repo.service { action: 'status' }` answers `{ connection: null | {
 * serviceId, origin, username, … } }` (design §6.2, core B); a connection means OEP holds a sign-in for it.
 */
export async function serviceConnected() {
  const status = await app.core.call('repo.service', { action: 'status' });
  return Boolean(status?.connection);
}

/**
 * The knowledge-service line (design §3.5): nothing to do when connected, else 「尚未連上知識服務」 with the service
 * address and 連線. Core signs in with OEP's Marketplace account; the host shows its own certificate-trust dialog
 * (`repo.service` in app-frame.js). The page never sees a token or certificate key. Calls `after()` once connected.
 * Resolves true when connected.
 */
export async function serviceBox(container, after) {
  fill(container, h('p', { class: 'muted', role: 'status' }, t('service.checking')));
  try {
    if (await serviceConnected()) {
      fill(container, h('p', { class: 'ok', id: 'service-connected' }, t('service.connected')));
      return true;
    }
  } catch (error) { fill(container, h('p', { class: 'error', role: 'alert' }, describe(error).text)); return false; }
  const address = h('input', { type: 'url', id: 'service-url', required: true, autocomplete: 'url', 'aria-describedby': 'service-url-hint' });
  const connect = h('button', { type: 'button', id: 'service-connect' }, t('service.connect'));
  const message = h('p', { class: 'muted', id: 'service-state', role: 'status' }, t('service.notConnected'));
  connect.addEventListener('click', async () => {
    const url = address.value.trim();
    if (!url) { address.focus(); return; }
    connect.disabled = true;
    try {
      const done = await app.core.call('repo.service', { action: 'connect', url });
      if (done?.connection) {
        if (after) await after();
        else fill(container, h('p', { class: 'ok', id: 'service-connected' }, t('service.connected')));
        return;
      }
      // { connection: null, issue }: the sign-in did not finish (the person closed the trust dialog, or a refusal).
      message.textContent = done?.issue ? t('error.service.unavailable', { issue: String(done.issue) }) : t('service.notConnected');
    } catch (error) {
      message.textContent = describe(error).text;
    }
    connect.disabled = false;
  });
  fill(container, message, h('label', {}, t('service.address'), address,
    h('small', { id: 'service-url-hint' }, t('service.addressHint'))), connect);
  return false;
}
