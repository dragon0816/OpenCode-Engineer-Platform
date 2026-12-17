import { errorText, request } from './api.js';
import { formatDate, getLocale, joinText, LocalizedError, message, optionText, resolveText, setAttribute, setText } from './i18n.js';

const endpoint = '/api/knowledge/sources';
// An Application page with its own code (docs/design/APPLICATION_SELF_CONTAINED_UI.md §6.2) never sees a Git token: it
// sets this hook, and the token field becomes a button that opens OEP's own secret entry. The workbench builder keeps
// the field. `request` and `status` get {kind, remote, username} and resolve {set}: whether a token is stored now.
let hostSecrets;
export function useHostSecrets(entry) { hostSecrets = entry; }
const kinds = {
  local: message('kbSources.kind-local'),
  sharepoint: message('kbSources.sharepoint'),
  git: message('kbSources.git'),
  service: message('kbSources.service'),
};
const issues = {
  'invalid-input': message('kbSources.invalid-input'),
  'invalid-folder': message('kbSources.invalid-folder'),
  'placeholder': message('kbSources.placeholder'),
  'incomplete': message('kbSources.incomplete'),
  'changed': message('kbSources.changed'),
  'identity-changed': message('kbSources.identity-changed'),
  'busy': message('kbSources.busy'),
  'edition-required': message('kbSources.edition-required'),
  'git-remote': message('kbSources.git-remote'),
  'git-credentials': message('kbSources.git-credentials'),
  'git-branch': message('kbSources.git-branch'),
  'git-message': message('kbSources.git-message'),
  'git-remote-not-empty': message('kbSources.git-remote-not-empty'),
  'git-dirty': message('kbSources.git-dirty'),
  'git-detached': message('kbSources.git-detached'),
  'git-diverged': message('kbSources.git-diverged'),
  'git-attachments-changed': message('kbSources.git-attachments-changed'),
  'git-merge-conflict': message('kbSources.git-merge-conflict'),
  'git-no-merge': message('kbSources.git-no-merge'),
  'git-no-commit': message('kbSources.git-no-commit'),
  'git-no-changes': message('kbSources.git-no-changes'),
  'git-invalid-tree': message('kbSources.git-invalid-tree'),
  'git-push-unknown': message('kbSources.git-push-unknown'),
  'git-missing': message('kbSources.git-missing'),
  'git-busy': message('kbSources.git-busy'),
  'git-offline': message('kbSources.git-offline'),
  'git-certificate': message('kbSources.git-certificate'),
  'git-auth': message('kbSources.git-auth'),
  'git-rejected': message('kbSources.git-rejected'),
  'git-not-found': message('kbSources.git-not-found'),
  'git-cancelled': message('kbSources.git-cancelled'),
  'git-timeout': message('kbSources.git-timeout'),
  'git-too-large': message('kbSources.git-too-large'),
  'git-failed': message('kbSources.git-failed'),
  'knowledge-package-sensitive': message('kbSources.knowledge-package-sensitive'),
  'knowledge-package-invalid': message('kbSources.knowledge-package-invalid'),
  'knowledge-import-changed': message('kbSources.knowledge-import-changed'),
  'service-url': message('kbSources.service-url'),
  'service-pin-changed': message('kbSources.service-pin-changed'),
  'service-connect': message('kbSources.service-connect'),
  'service-state': message('kbSources.service-state'),
  'service-credentials': message('kbSources.service-credentials'),
  'service-certificate': message('kbSources.service-certificate'),
  'service-offline': message('kbSources.service-offline'),
  'service-refused': message('kbSources.service-refused'),
  'service-timeout': message('kbSources.service-timeout'),
  'service-dns': message('kbSources.service-dns'),
  'service-failed': message('kbSources.service-failed'),
  'service-auth': message('kbSources.service-auth'),
  'service-too-large': message('kbSources.service-too-large'),
  'service-conflict': message('kbSources.service-conflict'),
  'service-busy': message('kbSources.service-busy'),
  'service-protocol': message('kbSources.service-protocol'),
  'service-repository': message('kbSources.service-repository'),
  'service-bi-only': message('kbSources.service-bi-only'),
  'service-marketplace-sign-in': message('kbSources.service-marketplace-sign-in'),
  'service-marketplace-session': message('kbSources.service-marketplace-session'),
  'service-marketplace-account': message('kbSources.service-marketplace-account'),
  'service-marketplace-offline': message('kbSources.service-marketplace-offline'),
  'service-marketplace-unconfigured': message('kbSources.service-marketplace-unconfigured'),
  'service-marketplace-address': message('kbSources.service-marketplace-address'),
  'service-marketplace-unsupported': message('kbSources.service-marketplace-unsupported'),
  'service-marketplace-refused': message('kbSources.service-marketplace-refused'),
  'live-unavailable': message('kbSources.live-unavailable'),
  'live-branch-missing': message('kbSources.live-branch-missing'),
  'live-diverged': message('kbSources.live-diverged'),
  'live-fetch-timeout': message('kbSources.live-fetch-timeout'),
  'live-unpublished': message('kbSources.live-unpublished'),
  'live-attachments-invalid': message('kbSources.live-attachments-invalid'),
  'live-attachments-unavailable': message('kbSources.live-attachments-unavailable'),
};

export function sourceResult(result) {
  const file = result?.file ?? '';
  if (result?.issue === 'conflict-copy') throw new LocalizedError(message('kbSources.conflict-copy', { file }));
  if (result?.issue === 'git-secret') throw new LocalizedError(message('kbSources.git-secret', { file }));
  if (result?.issue === 'attachment-secret' && result.attachment) {
    const { name, line, column, excerpt } = result.attachment;
    throw new LocalizedError(line ? message('kbSources.attachment-secret', { name, line, column, excerpt }) :
      message('kbSources.attachment-secret-name', { name, excerpt }));
  }
  if (result?.issue) {
    throw new LocalizedError(failureText(result));
  }
  return result;
}

function issueMessage(issue) {
  return Object.hasOwn(issues, issue) ? issues[issue] : message('kbSources.operation-failed');
}

// Issues whose message names the address itself; the others get a separate line with the address and step.
// The keys are written out (not built from the code) so the catalogue check sees every one of them.
const addressed = {
  'service-refused': where => message('kbSources.service-refused-at', where),
  'service-timeout': where => message('kbSources.service-timeout-at', where),
  'service-dns': where => message('kbSources.service-dns-at', where),
  'service-certificate': where => message('kbSources.service-certificate-at', where),
  'service-auth': where => message('kbSources.service-auth-at', where),
  'service-offline': where => message('kbSources.service-offline-at', where),
  'service-failed': where => message('kbSources.service-failed-at', where),
};
const steps = {
  connect: () => message('kbSources.step-connect'),
  info: () => message('kbSources.step-info'),
  'marketplace-ticket': () => message('kbSources.step-marketplace-ticket'),
  'marketplace-exchange': () => message('kbSources.step-marketplace-exchange'),
  member: () => message('kbSources.step-member'),
  request: () => message('kbSources.step-request'),
};

/**
 * The message for a failed source result. A Knowledge Server failure names the address and port OEP tried, the step
 * that failed (certificate check, /v1/info, Marketplace ticket, token exchange, /v1/me) and the server's own reply.
 */
export function failureText(result) {
  const { issue, address, port, step, detail } = result ?? {};
  if (typeof address !== 'string' || !Number.isInteger(port) || !Object.hasOwn(issues, issue)) return issueMessage(issue);
  const where = { address, port };
  const stepName = Object.hasOwn(steps, step) ? steps[step]() : undefined;
  // The step name is resolved when the text is drawn, so a language switch translates it too.
  const withStep = (text) => () => resolveText(text(resolveText(stepName)));
  const stepLine = withStep(name => message('kbSources.service-step', { step: name }));
  if (issue === 'service-failed') {
    return joinText([addressed[issue]({ ...where, detail: detail ?? '-' }), stepName && stepLine].filter(Boolean), '\n');
  }
  const isAddressed = Object.hasOwn(addressed, issue);
  const lines = [isAddressed ? addressed[issue](where) : issues[issue]];
  if (step === 'marketplace-ticket') lines.push(message('kbSources.service-tried-marketplace', where));
  else if (isAddressed) { if (stepName) lines.push(stepLine); }
  else lines.push(stepName ? withStep(name => message('kbSources.service-tried', { ...where, step: name }))
    : message('kbSources.service-tried-address', where));
  if (typeof detail === 'string' && detail) lines.push(message('kbSources.service-detail', { detail }));
  return joinText(lines, '\n');
}

/** The new certificate's fingerprint and, when OEP knew one, the fingerprint it trusted until now, one line each. */
function fingerprintLines({ fingerprint, previous }) {
  return [message('kbSources.fingerprint', { fingerprint }),
    ...(typeof previous === 'string' && previous ? [message('kbSources.previous-fingerprint', { fingerprint: previous })] : [])];
}

/** The address of a saved connection as people typed it: the host, with the port only when it is not 3180. */
export function serviceAddress(origin) {
  try {
    const url = new URL(origin);
    return url.port && url.port !== '3180' ? url.host : url.hostname;
  } catch { return String(origin ?? ''); }
}

const serviceRequest = (action, data = {}, signal) => request(endpoint, { data: { ...data, kind: 'service', action }, signal });

function node(tag, value) {
  const el = document.createElement(tag);
  if (value !== undefined) setText(el, value);
  return el;
}

function button(caption, handler) {
  const el = node('button', caption);
  el.type = 'button';
  el.addEventListener('click', handler);
  return el;
}

function label(caption, control) {
  const wrapper = node('label');
  wrapper.append(node('span', caption), control);
  return wrapper;
}

/**
 * A show/hide section opened by a real button with aria-expanded, so pointers, keyboards and UI automation all reach it
 * (field report on 1.0.62: the <summary> of 「在服務上建立分支」 was not reachable by pointer automation).
 */
function disclosure(id, caption, onOpen) {
  const container = node('div');
  container.className = 'kb-disclosure';
  const toggle = button(caption, () => setOpen(toggle.getAttribute('aria-expanded') !== 'true'));
  toggle.id = id + '-toggle';
  const region = node('div');
  region.id = id + '-region';
  region.setAttribute('role', 'group');
  region.setAttribute('aria-labelledby', toggle.id);
  toggle.setAttribute('aria-controls', region.id);
  function setOpen(open) {
    toggle.setAttribute('aria-expanded', String(open));
    region.hidden = !open;
    if (open) onOpen?.();
  }
  setOpen(false);
  container.append(toggle, region);
  return { container, region, toggle, setOpen };
}

/**
 * 「使用伺服器上已有的知識庫」 or 「在伺服器上建立新的知識庫」 as two radio buttons (owner feedback 2026-12-16: the select
 * defaulted to 初始化儲存庫 and its Git words hid the way to an existing repository). Values stay 'clone' and 'init';
 * `value`, `disabled` and the change listener work like the select they replace. `touched` is set by the person's own
 * choice, so a default chosen later (from the repository list) does not override it.
 */
function modeChoice(name) {
  const group = node('fieldset');
  group.className = 'kb-mode-choice';
  group.dataset.mode = name;
  group.append(node('legend', message('kbSources.mode-legend')));
  const radios = [['clone', message('kbSources.mode-existing')], ['init', message('kbSources.mode-new')]].map(([value, caption]) => {
    const radio = Object.assign(node('input'), { type: 'radio', name, value });
    const wrapper = node('label');
    wrapper.append(radio, node('span', caption));
    group.append(wrapper);
    return radio;
  });
  radios[0].checked = true;
  const choice = {
    group, touched: false,
    get value() { return radios.find(radio => radio.checked)?.value ?? 'clone'; },
    set value(value) { for (const radio of radios) radio.checked = radio.value === value; },
    set disabled(value) { for (const radio of radios) radio.disabled = value; },
    addEventListener(type, handler) { for (const radio of radios) radio.addEventListener(type, handler); },
  };
  choice.addEventListener('change', () => { choice.touched = true; });
  return choice;
}

function input(name, maxLength = 2048) {
  return Object.assign(node('input'), { name, maxLength, autocomplete: 'off', spellcheck: false });
}

function status() {
  const el = node('p');
  el.setAttribute('role', 'status');
  return el;
}

export function sourceStop(id) {
  let operation;
  const stop = button(message('kbSources.stop'), () => {
    stop.disabled = true;
    operation?.abort();
  });
  stop.id = id;
  stop.hidden = true;
  return { button: stop, async run(action) {
    operation = new AbortController();
    stop.hidden = stop.disabled = false;
    try { return await action(operation.signal); }
    catch (error) {
      if (operation.signal.aborted) throw new LocalizedError(issues['git-cancelled']);
      throw error;
    } finally {
      operation = undefined;
      stop.hidden = true;
    }
  } };
}

/** Opens OEP's existing Marketplace sign-in. The form resumes the connection after a successful sign-in. */
// A connection waiting for the Marketplace sign-in. When the sign-in rebuilds the page it came from, the service
// picker with the same id continues it, so the person does not choose the source type or press Connect again.
let marketplaceResume;
const resumeWindowMs = 30_000;
globalThis.document?.addEventListener('oep:marketplace-signed-in', () => {
  if (marketplaceResume) marketplaceResume.signedIn = Date.now();
});
function resumeFor(id) {
  const resume = marketplaceResume;
  if (!resume || resume.id !== id || !resume.signedIn || Date.now() - resume.signedIn > resumeWindowMs) return undefined;
  return resume;
}

export function openMarketplaceSignIn(resume) {
  marketplaceResume = resume && { ...resume, signedIn: 0 };
  document.dispatchEvent(new CustomEvent('oep:open-marketplace', { detail: { returnTo: 'knowledge' } }));
}

/**
 * The Knowledge Server fields. With `openSettings` (the builder), the connection itself (address, hint, connect,
 * status and identity) is a separate `settings` section that the page shows behind its ⚙ button, and the fieldset
 * keeps only the repository choice plus a line that points to ⚙ while not connected. `stateChanged` hears every
 * change of the connection state, for the indicator next to ⚙.
 */
function servicePicker(id, importing, changed, { openSettings, stateChanged, findOpened, openExisting } = {}) {
  const separate = typeof openSettings === 'function';
  const panel = node('div');
  panel.hidden = true;
  // People sign in with their Marketplace account; the form asks only for the server address.
  const url = input('service-url');
  url.inputMode = 'url';
  url.placeholder = '192.0.2.10';
  const identity = status();
  const feedback = status();
  // Repository and branch messages stay next to those lists when the connection lives behind ⚙.
  const stageFeedback = separate ? status() : feedback;
  const trustConfirmation = node('p', message('kbSources.confirm-system-trust'));
  const mode = modeChoice('service-mode');
  const repository = node('select');
  repository.name = 'repository';
  const branch = node('select');
  branch.name = 'service-branch';
  const branchName = input('service-new-branch', 240);
  const branchActions = disclosure(id + '-service-branch', message('kbSources.create-remote-branch'));
  const picker = node('div');
  const catalog = node('div');
  // The chosen repository is already a knowledge base on this computer: offer to switch to it instead of a second copy.
  const opened = node('div');
  opened.className = 'kb-service-opened';
  opened.hidden = true;
  const openedText = status();
  // More than one local copy of the repository (made before 1.2.10): the person chooses which one to switch to.
  const openedCopies = node('select');
  openedCopies.name = 'opened-copy';
  const openedCopiesField = label(message('kbSources.opened-copy'), openedCopies);
  openedCopiesField.hidden = true;
  let openedChoices = [];
  const openedTarget = () => openedChoices.find(item => item.id === openedCopies.value) ?? openedChoices[0];
  const switchOpened = button(message('kbSources.opened-switch'), () => { if (openedTarget()) openExisting?.(openedTarget().id); });
  switchOpened.dataset.serviceAction = 'switch-opened';
  opened.append(openedText, openedCopiesField, switchOpened);
  const operation = sourceStop(id + '-service-stop');
  let connection, offer, systemTrust, busy, loaded, initialization, awaitingMarketplace, checked = false, branchesStale = false;
  // The repository of the knowledge base selected on the page (see `prefer`), and whether the person chose another one.
  // `preferPending`: the page selected a knowledge base while the lists were being read; applied once they are.
  let preferred, preferPending = false, picked = false, listed = [], defaulted = false;
  const connect = button(message('kbSources.connect'), () => void run(signal => signIn(signal)));
  connect.dataset.serviceAction = 'connect';
  const trust = button(message('kbSources.trust'), () => void run(signal => signIn(signal, offer)));
  trust.dataset.serviceAction = 'trust';
  const unpin = button(message('kbSources.unpin'), () => void run(signal => signIn(signal, systemTrust, true)));
  unpin.dataset.serviceAction = 'unpin';
  const marketplace = button(message('kbSources.marketplace-sign-in'), () => {
    awaitingMarketplace = true;
    openMarketplaceSignIn({ id, url: url.value.trim() });
  });
  marketplace.dataset.serviceAction = 'marketplace-sign-in';
  const list = button(message('kbSources.refresh-repositories'), () => void run(signal => loadRepositories(signal, stageFeedback), stageFeedback));
  const create = button(message('kbSources.create-remote-branch-submit'), () => void run(async signal => {
    const { branch: created } = sourceResult(await serviceRequest('create-branch', { serviceId: connection.serviceId,
      repositoryId: repository.value, branch: branchName.value.trim(), from: branch.value }, signal));
    branchName.value = '';
    await loadBranches(signal, created.name);
    setText(stageFeedback, message('kbSources.remote-branch-created', { branch: created.name }));
  }, stageFeedback));
  create.dataset.serviceAction = 'create-branch';
  branchActions.region.append(label(message('kbSources.new-branch'), branchName), create);
  catalog.append(label(message('kbSources.repositories'), repository), label(message('kbSources.remote-branches'), branch), list);
  // In the builder a service branch is created from 建置來源's Git panel, for the knowledge base it belongs to (1.0.63);
  // the stage-1 form opening an existing knowledge base does not offer a second control of the same name.
  if (!importing) catalog.append(opened, ...(separate ? [] : [branchActions.container]));
  picker.append(...(importing ? [] : [mode.group]), catalog);
  const connectFields = node('div');
  connectFields.className = 'kb-service-connect';
  connectFields.append(label(message('kbSources.service-url-label'), url), node('p', message('kbSources.service-hint')),
    connect, trust, unpin, marketplace, trustConfirmation);
  const settings = separate ? node('section') : undefined;
  // Shown in the fieldset while there is no connection: the connection is set up behind ⚙.
  const notConnected = separate ? node('div') : undefined;
  if (separate) {
    settings.className = 'kb-server-settings';
    settings.id = id + '-server';
    const heading = node('h3', message('kbSources.server-section'));
    heading.id = id + '-server-heading';
    settings.setAttribute('aria-labelledby', heading.id);
    identity.dataset.serviceIdentity = '';
    settings.append(heading, connectFields, operation.button, feedback, identity);
    notConnected.className = 'kb-server-missing';
    notConnected.dataset.serverMissing = '';
    const openButton = button(message('kbSources.server-open-settings'), event => openSettings(event.currentTarget));
    openButton.dataset.serviceAction = 'open-settings';
    notConnected.append(node('p', message('kbSources.server-not-connected')), openButton);
    panel.append(notConnected, stageFeedback, picker);
  } else panel.append(connectFields, operation.button, feedback, identity, picker);

  // The builder (behind ⚙) remembers per viewer the address used last, so the field is not empty when the page opens
  // again after a connection attempt that saved nothing.
  const addressStorage = 'oep.kb-sources.serverAddress.' + id;
  function rememberAddress(value) {
    if (!separate || !value) return;
    try { localStorage.setItem(addressStorage, value); } catch { /* Storage can be unavailable; the field then starts empty. */ }
  }
  function rememberedAddress() {
    if (!separate) return '';
    try { return localStorage.getItem(addressStorage) ?? ''; } catch { return ''; }
  }

  const needsRepository = () => importing || mode.value === 'clone';
  function draw() {
    picker.hidden = !connection;
    catalog.hidden = !needsRepository();
    branchActions.container.hidden = !branch.value;
    trust.hidden = !offer;
    unpin.hidden = !systemTrust;
    trustConfirmation.hidden = !systemTrust;
    marketplace.hidden = !awaitingMarketplace;
    connect.disabled = busy || !url.value.trim();
    trust.disabled = unpin.disabled = marketplace.disabled = connect.disabled;
    create.disabled = busy || !branchName.value.trim() || !branch.value;
    for (const field of [url, mode, repository, branch, list, branchName, branchActions.toggle, switchOpened, openedCopies]) field.disabled = Boolean(busy);
    if (notConnected) notConnected.hidden = Boolean(connection) || !checked;
    stateChanged?.({ connected: Boolean(connection), checking: !checked, address: connection ? serviceAddress(connection.origin) : undefined });
    changed();
  }

  function show(value, trustedNow) {
    connection = value;
    if (!connection) return;
    url.value = connection.origin;
    rememberAddress(connection.origin);
    setText(identity, joinText([message('kbSources.service-identity', { ...connection, account: connection.actor ?? connection.username,
      fingerprint: connection.fingerprint ?? 'HTTPS' }), trustedNow && connection.fingerprint &&
      message('kbSources.trusted-now', { fingerprint: connection.fingerprint })].filter(Boolean)));
  }

  async function signIn(signal, fingerprint, useSystemTrust) {
    rememberAddress(url.value.trim());
    const result = await serviceRequest('connect', { url: url.value.trim(), fingerprint, useSystemTrust }, signal);
    systemTrust = result.issue === 'service-use-system-trust' ? result.fingerprint : undefined;
    offer = undefined;
    awaitingMarketplace = result.issue === 'service-marketplace-sign-in';
    if (systemTrust) {
      setText(feedback, message('kbSources.service-use-system-trust', result));
      return;
    }
    if (result.issue === 'service-pin-changed' && result.fingerprint) {
      offer = result.fingerprint;
      setText(feedback, joinText([failureText(result), ...fingerprintLines(result)], '\n'));
      return;
    }
    sourceResult(result);
    show(result.connection, result.connection?.trustedNow);
    if (!importing || needsRepository()) await loadRepositories(signal);
  }

  // Which local knowledge base, if any, is already bound to the chosen repository (see `findOpened` in the builder).
  let openedCheck = 0;
  async function checkOpened() {
    const check = ++openedCheck;
    const found = !importing && mode.value === 'clone' && connection && repository.value
      ? await findOpened?.(connection.serviceId, repository.value).catch(() => []) : [];
    if (check !== openedCheck) return;
    showOpened(found ?? []);
  }
  // Each match is { id, label }: the plain name for one copy, the name with its short code when there are several.
  function showOpened(found) {
    const kept = openedCopies.value;
    openedChoices = found;
    opened.hidden = !found.length;
    openedCopiesField.hidden = found.length < 2;
    openedCopies.replaceChildren(...found.map(item => optionText(item.label, item.id)));
    if (found.some(item => item.id === kept)) openedCopies.value = kept;
    setText(openedText, !found.length ? '' : found.length === 1 ? message('kbSources.opened-already', { title: found[0].label }) :
      message('kbSources.opened-already-many', { count: found.length }));
  }

  async function loadBranches(signal, preferred) {
    branch.replaceChildren();
    if (!repository.value) return;
    const { branches } = sourceResult(await serviceRequest('branches', { serviceId: connection.serviceId, repositoryId: repository.value }, signal));
    branch.append(...branches.map(item => optionText(item.name, item.name)));
    // The person's or the page's choice, else the repository's default branch on the server, else `main`; the first
    // branch listed only without either (1.2.10 field report: a `…-svc` branch came first and was preselected).
    const defaultBranch = listed.find(item => item.id === repository.value)?.defaultBranch;
    const names = branches.map(item => item.name);
    branch.value = [preferred, defaultBranch, 'main'].find(name => name && names.includes(name)) ?? names[0] ?? '';
    void checkOpened();
  }

  // `out` is where an empty list is reported: stage 1 when it asked, the ⚙ panel after a sign-in.
  async function loadRepositories(signal, out = feedback) {
    const selected = repository.value;
    const selectedBranch = branch.value;
    repository.replaceChildren();
    branch.replaceChildren();
    const { repositories } = sourceResult(await serviceRequest('repositories', { serviceId: connection.serviceId }, signal));
    const choices = listed = importing ? repositories : repositories.filter(item => item.kind === 'bi');
    repository.append(...choices.map(item => optionText(item.name, item.id)));
    // Existing knowledge bases first (owner feedback 2026-12-16): the default is to use one when the server lists any.
    // Only the first list sets it; a later reload (after creating one, say) never changes the mode on screen.
    if (!importing && !mode.touched && !defaulted) mode.value = choices.length ? 'clone' : 'init';
    defaulted = true;
    // The person's own choice stays; otherwise the selected knowledge base's repository, never just the first one
    // listed (field report on 1.0.62: 服務上的知識庫 showed another knowledge base than the one just created).
    const has = value => Boolean(value) && choices.some(item => item.id === value);
    const target = picked && has(selected) ? selected : has(preferred) ? preferred : has(selected) ? selected : repository.value;
    repository.value = target;
    await loadBranches(signal, selected === repository.value && selectedBranch || choices.find(item => item.id === repository.value)?.defaultBranch);
    if (!choices.length) setText(out, message('kbSources.no-repositories'));
  }

  async function run(action, out = feedback) {
    if (busy) return;
    busy = true;
    setText(out, message('kbSources.working'));
    draw();
    try {
      await operation.run(async signal => { setText(out, ''); await action(signal); });
    } catch (error) { setText(out, errorText(error)); }
    finally {
      busy = false;
      draw();
      if (!(preferPending && selectPreferred()) && branchesStale) refreshBranches();
    }
  }
  // A branch was created or switched elsewhere on the page (the Git panel): the list is read again, keeping the choice
  // (1.2.12 field test: after 在服務上建立分支, 服務上的分支 still listed only main). While busy, once it is done; while
  // another source type is shown, when this one is shown again (code review 2026-12-16).
  // Selects the preferred repository and reads its branches; while busy (the branches of the previous one being read
  // again, say), once that is done (code review of KB 1.2.15). True when it started reading.
  function selectPreferred() {
    preferPending = busy;
    const repositoryId = preferred;
    if (busy || !repositoryId || repository.value === repositoryId || !listed.some(item => item.id === repositoryId)) {
      void checkOpened();
      return false;
    }
    repository.value = repositoryId;
    dropOpened();
    branchesStale = false;
    void run(signal => loadBranches(signal, listed.find(item => item.id === repositoryId)?.defaultBranch), stageFeedback);
    return true;
  }
  function refreshBranches() {
    branchesStale = busy || panel.hidden;
    if (branchesStale || !connection || !repository.value || importing) return;
    const keep = branch.value;
    void run(signal => loadBranches(signal, keep), stageFeedback);
  }

  // Reads the saved connection once, or continues a connection that waited for the Marketplace sign-in.
  function load() {
    if (loaded) return;
    loaded = true;
    const resume = resumeFor(id);
    if (resume) {
      marketplaceResume = undefined;
      url.value = resume.url;
      checked = true;
      openSettings?.();
      void run(signal => signIn(signal));
      return;
    }
    void run(async signal => {
      try { show(sourceResult(await serviceRequest('connection', {}, signal)).connection); }
      finally {
        checked = true;
        // Without a saved connection (a sign-in that did not finish, say), the field shows the address used last.
        if (!connection && !url.value) url.value = rememberedAddress();
      }
      if (connection && (!importing || needsRepository())) await loadRepositories(signal);
    });
  }

  // After the Marketplace sign-in succeeds, continue connecting without another click.
  document.addEventListener('oep:marketplace-signed-in', () => {
    if (!awaitingMarketplace || !panel.isConnected) return;
    awaitingMarketplace = false;
    marketplaceResume = undefined;
    // The person sees the connection finish where they started it.
    openSettings?.();
    void run(signal => signIn(signal));
  });
  url.addEventListener('input', () => {
    if (offer || systemTrust || awaitingMarketplace) setText(feedback, '');
    offer = systemTrust = awaitingMarketplace = undefined;
    if (connection && url.value.trim() !== connection.origin) {
      connection = undefined;
      setText(identity, '');
    }
    draw();
  });
  branchName.addEventListener('input', draw);
  branch.addEventListener('change', draw);
  // The notice is about the repository chosen before: it goes before the lists are read, so it never shows disabled
  // for a frame while they load (1.2.11 field report, about 9 ms).
  const dropOpened = () => { openedCheck++; showOpened([]); };
  repository.addEventListener('change', () => {
    picked = true;
    preferPending = false;
    dropOpened();
    void run(loadBranches, stageFeedback);
  });
  mode.addEventListener('change', () => {
    dropOpened();
    draw();
    // The lists are read again when the person turns to an existing knowledge base (a branch created meanwhile shows).
    if (needsRepository() && connection) void run(signal => loadRepositories(signal, stageFeedback), stageFeedback);
    else void checkOpened();
  });
  return { panel, settings, load, show(visible) {
    panel.hidden = !visible;
    if (!visible) return;
    load();
    if (branchesStale && !busy) refreshBranches();
  }, prefer(repositoryId) {
    // Called when the page selects another knowledge base: its repository becomes the default again.
    preferred = repositoryId;
    picked = false;
    selectPreferred();
  }, usable: () => Boolean(connection && !busy && (needsRepository() ? repository.value && branch.value : true)),
  needsTitle: () => Boolean(connection) && !needsRepository(),
  opening: () => Boolean(connection) && !importing && mode.value === 'clone',
  suggestedTitle: () => repository.selectedOptions[0]?.textContent.trim() ?? '',
  recheckOpened: () => void checkOpened(),
  refreshBranches,
  // Another knowledge base was selected: the notice about the previous one goes at once, then is checked again.
  clearOpened() { openedCheck++; showOpened([]); },
  openedTarget, created: () => { initialization = undefined; }, clearSecret: () => { offer = undefined; }, read(title) {
    if (!importing && mode.value === 'init' && (!initialization || initialization.title !== title || initialization.serviceId !== connection?.serviceId)) {
      initialization = { title, serviceId: connection?.serviceId, id: crypto.randomUUID() };
    }
    return { kind: 'service', action: importing ? 'subscribe' : undefined, serviceId: connection?.serviceId,
      repositoryId: repository.value, branch: branch.value, mode: mode.value, requestId: initialization?.id };
  } };
}

/** The 來源類型 select. The builder places it in its top row; the import form keeps it inside its fieldset. */
export function sourceKindSelect() {
  const kind = node('select');
  kind.name = 'kind';
  kind.append(...Object.entries(kinds).map(([value, caption]) => optionText(caption, value)));
  return kind;
}

/**
 * `kind` is an external 來源類型 select shown elsewhere on the page; the fieldset then has no type select of its own and
 * its fields follow that select. `kindChanged` runs after the fields were redrawn for a new type. With `openSettings`,
 * the Knowledge Server connection is returned as `serverSettings` for the page's ⚙ panel (see `servicePicker`).
 */
export function sourcePicker(id, choose, { importing = false, changed = () => {}, kind: external, kindChanged = () => {},
  openSettings, stateChanged, findOpened, openExisting } = {}) {
  const container = node('fieldset');
  container.id = id;
  container.className = 'kb-source-fields';
  const kind = external ?? sourceKindSelect();
  const path = input('path');
  const library = input('library', 200);
  const remote = input('remote');
  const branch = input('branch', 240);
  const user = input('username', 200);
  const secret = input('token', 2560);
  secret.type = 'password';
  secret.autocomplete = 'new-password';
  const mode = modeChoice('mode');
  mode.addEventListener('change', () => changed());
  const pathFields = node('div');
  const libraryField = label(message('kbSources.library'), library);
  const actions = node('div');
  actions.className = 'knowledge-pager';
  const feedback = status();
  // In an Application frame the picker returns a handle and the folder's name, never its path (design §2.5): the field
  // shows the name and the handle is sent while the name is unchanged.
  let picked;
  async function pick(value) {
    setText(feedback, message('kbSources.working'));
    try {
      const result = await choose(value, getLocale());
      if (result.path) {
        picked = result.handle ? { handle: result.handle, name: result.name } : undefined;
        path.value = picked ? picked.name : result.path;
        changed();
      }
      setText(feedback, '');
    } catch (error) { setText(feedback, errorText(error)); }
  }
  const pickFile = button(message('kbSources.pick-file'), () => void pick('file'));
  actions.append(button(message('kbSources.pick-folder'), () => void pick('folder')), pickFile);
  // A new knowledge base in a local folder needs an empty folder; a folder holding other files is refused (TP401555
  // field test of KB 1.2.17: 「請選擇有效的知識庫資料夾…」 with no word on what to choose).
  const localHint = node('p', message('kbSources.local-hint'));
  localHint.className = 'kb-source-hint';
  pathFields.append(label(message('kbSources.path'), path), libraryField, actions, localHint);
  const git = node('div');
  const credentials = node('details');
  credentials.append(node('summary', message('kbSources.credentials')), label(message('kbSources.username'), user));
  if (hostSecrets) credentials.append(hostTokenControl(remote, user));
  else credentials.append(label(message('kbSources.token'), secret));
  const sshHelp = node('details');
  sshHelp.append(node('summary', message('kbSources.ssh-help-title')), node('p', message('kbSources.ssh-help')));
  if (!importing) git.append(mode.group);
  git.append(label(message('kbSources.remote'), remote), label(message('kbSources.branch'), branch), credentials, sshHelp);
  const service = servicePicker(id, importing, changed, { openSettings, stateChanged, findOpened, openExisting });
  container.append(node('legend', message('kbSources.source')), ...(external ? [] : [label(message('kbSources.source-type'), kind)]),
    pathFields, git, service.panel, feedback);
  function draw() {
    pathFields.hidden = !['local', 'sharepoint'].includes(kind.value);
    libraryField.hidden = kind.value !== 'sharepoint';
    localHint.hidden = importing || kind.value !== 'local';
    pickFile.hidden = !importing && kind.value !== 'sharepoint';
    git.hidden = kind.value !== 'git';
    service.show(kind.value === 'service');
    changed();
    kindChanged(kind.value);
  }
  kind.addEventListener('change', draw);
  container.addEventListener('input', changed);
  const usable = () => kind.value === 'service' ? service.usable() : kind.value === 'git' ? (importing || mode.value === 'clone' ? Boolean(remote.value.trim()) : true) :
    kind.value === 'local' ? Boolean(path.value.trim()) : kind.value === 'sharepoint' && Boolean(path.value.trim() && library.value.trim());
  const read = title => kind.value === 'service' ? service.read(title) : kind.value === 'git' ? { kind: kind.value, mode: mode.value, remote: remote.value.trim(), branch: branch.value.trim(),
    username: user.value.trim(), ...(!hostSecrets && { token: secret.value }) } : { kind: kind.value,
    path: picked && path.value === picked.name ? picked.handle : path.value.trim(),
    ...(kind.value === 'sharepoint' && { library: library.value.trim() }) };
  pathFields.hidden = false;
  libraryField.hidden = true;
  localHint.hidden = importing;
  pickFile.hidden = !importing;
  git.hidden = true;
  // Back from the Marketplace sign-in on a rebuilt page: choose the service again so its connection continues.
  if (resumeFor(id)) {
    kind.value = 'service';
    setTimeout(draw);
  }
  return { container, usable, read, created: service.created, kind: () => kind.value, serverSettings: service.settings, loadServer: service.load,
    preferRepository: service.prefer,
    setKind(value) { if (kind.value !== value) { kind.value = value; draw(); } }, clearSecret: () => { secret.value = ''; service.clearSecret(); },
    needsTitle: () => kind.value === 'local' || kind.value === 'git' && mode.value === 'init' || kind.value === 'service' && service.needsTitle(),
    // Using an existing repository: the name is optional and starts as the repository's name (owner feedback 2026-12-16).
    opening: () => !importing && (kind.value === 'git' && mode.value === 'clone' || kind.value === 'service' && service.opening()),
    suggestedTitle: () => kind.value === 'service' ? service.suggestedTitle() : kind.value === 'git' ? repositoryName(remote.value) : '',
    recheckOpened: service.recheckOpened, clearOpened: service.clearOpened, openedTarget: service.openedTarget,
    refreshBranches: () => service.refreshBranches() };
}

/** 「https://host/team/sales-kb.git」 → 「sales-kb」: the default name of a knowledge base cloned from a Git address. */
function repositoryName(address) {
  const last = address.trim().replace(/[\\/]+$/u, '').split(/[\\/:]/u).at(-1) ?? '';
  return last.replace(/\.git$/iu, '').slice(0, 100);
}

/** The 「設定權杖」 button of an Application page: OEP asks for the token in its own dialog and stores it. */
function hostTokenControl(remote, user) {
  const field = node('div');
  field.className = 'kb-source-token';
  const state = status();
  const target = () => ({ kind: 'git', remote: remote.value.trim(), username: user.value.trim() });
  const ready = () => Boolean(target().remote && target().username);
  const set = button(message('kbSources.token-set'), async () => {
    if (!ready()) { setText(state, message('kbSources.token-needs-remote')); return; }
    try {
      const result = await hostSecrets.request(target());
      setText(state, result?.set ? message('kbSources.token-stored') : '');
    } catch (error) { setText(state, errorText(error)); }
  });
  set.id = 'kb-source-token';
  const refresh = async () => {
    if (!ready()) { setText(state, ''); return; }
    try { setText(state, (await hostSecrets.status(target()))?.set ? message('kbSources.token-stored') : ''); }
    catch { setText(state, ''); }
  };
  remote.addEventListener('change', refresh);
  user.addEventListener('change', refresh);
  field.append(node('span', message('kbSources.token')), set, state);
  return field;
}

/**
 * The 建置來源 panel of the selected knowledge base. `bound` hears its source binding (or undefined) whenever the
 * selected knowledge base's status is read, so the page can default other source fields to it.
 */
// Issues that need the owner's decision in 建置來源; 「重試推送」 would stop at the same place.
const publishStops = new Set(['git-dirty', 'git-merging', 'git-detached', 'git-merge-conflict', 'git-diverged', 'changed', 'identity-changed',
  'git-secret', 'attachment-secret']);

function publicationFailure(result, version, fallbackBranch) {
  const fields = { version, branch: result.branch ?? fallbackBranch ?? '' };
  if (result.issue === 'git-diverged' || result.issue === 'changed') return message('kbSources.publish-behind', fields);
  if (result.issue === 'git-dirty') return message('kbSources.publish-dirty', fields);
  if (result.issue === 'git-merging' || result.issue === 'git-merge-conflict') return message('kbSources.publish-merging', fields);
  if (result.issue === 'git-detached') return message('kbSources.publish-detached', fields);
  if (result.issue === 'git-attachments-changed') return message('kbSources.publish-attachments-changed', fields);
  let reason;
  try { sourceResult(result); } catch (error) { reason = errorText(error); }
  const lines = [result.publishStep === 'push' ? message('kbSources.publish-push-failed', { ...fields, reason }) :
    message('kbSources.publish-stopped', { ...fields, reason })];
  if (result.committed) lines.push(message('kbSources.publish-committed', { commit: result.committed.slice(0, 7) }));
  return joinText(lines, '\n');
}

/**
 * What the 發布 line says before pushing (owner decision 2026-12-14): `push` for a knowledge base kept on an OEP knowledge
 * service, the not-yet-pushed hint for a plain Git source, nothing for folders. `binding` is `status`'s binding.
 */
function publicationStart(binding, version) {
  if (binding?.kind === 'service') return { push: true, text: message('kbSources.publish-pushing', { version }) };
  if (binding?.kind === 'git') return { push: false, text: message('kbSources.publish-git-hint', { version }) };
  return { push: false };
}

/**
 * The automatic push after 發布, shared by the builder's 發布 stage and the workbench 審核 page (1.0.64), so both save,
 * commit and push through the same `push-edition` source action and say the same thing. `call(params, stop)` reaches
 * `KnowledgeSources.author`: `bi.source` from an Application page, `/api/knowledge/sources` from the workbench. Never
 * rejects: resolves the line's text, whether 「重試推送」 applies, and the new source status when it worked.
 */
async function pushPublishedEdition(call, job, stop, fallbackBranch) {
  try {
    const result = await call({ vault: job.target, action: 'push-edition', revision: job.edition,
      ...(Number.isSafeInteger(job.version) && { version: job.version }) }, stop);
    if (result?.issue) return { failed: result, retry: !publishStops.has(result.issue), text: publicationFailure(result, job.version, fallbackBranch) };
    const { branch, commit } = result.published;
    return { result, retry: false, text: message('kbSources.publish-pushed', { version: job.version, branch, commit: commit.slice(0, 7) }) };
  } catch (error) {
    return { failed: { issue: 'operation-failed' }, retry: true,
      text: message('kbSources.publish-push-failed', { version: job.version,
        reason: errorText(stop?.aborted ? new LocalizedError(issues['git-cancelled']) : error) }) };
  }
}

/**
 * 發布 on the workbench 審核 page (left menu 審核) pushes like the builder's 發布 stage (1.0.63 field check: it only
 * said 「已發布 v1」). Each review keeps one line; `view(id)` makes an element showing it, so the line survives the
 * review being redrawn, and `published` starts the push after the review was published there.
 */
export function reviewPublicationPush() {
  const call = (data, signal) => request(endpoint, { data, signal });
  const lines = new Map();
  const line = id => {
    if (!lines.has(id)) lines.set(id, { text: '', retry: false, busy: false, views: [] });
    return lines.get(id);
  };
  function render(state) {
    state.views = state.views.filter(view => !view.started || view.element.isConnected);
    for (const view of state.views) view.draw();
  }
  async function push(id) {
    const state = line(id);
    if (!state.job || state.busy) return;
    state.busy = true;
    state.retry = false;
    try {
      const status = await call({ action: 'status', vault: state.job.target });
      // The builder may be running a Git operation on this knowledge base: say so and offer the retry, never skip silently.
      if (status?.issue === 'busy') {
        state.text = publicationFailure(status, state.job.version, undefined);
        state.retry = true;
        return;
      }
      const start = publicationStart(status?.binding, state.job.version);
      state.text = start.text ?? '';
      render(state);
      if (!start.push) return;
      const done = await pushPublishedEdition(call, state.job, undefined, status?.git?.branch);
      state.text = done.text;
      state.retry = done.retry;
    } catch (error) {
      state.text = message('kbSources.publish-push-failed', { version: state.job.version, reason: errorText(error) });
      state.retry = true;
    } finally {
      state.busy = false;
      render(state);
    }
  }
  return {
    view(id) {
      const state = line(id);
      const element = node('div');
      element.className = 'kb-source-publication';
      element.dataset.reviewPublication = '';
      const text = status();
      const retry = button(message('kbSources.publish-retry'), () => void push(id));
      retry.dataset.reviewPublishRetry = '';
      element.append(text, retry);
      const view = { element, draw() {
        view.started = true;
        setText(text, state.text);
        element.hidden = !state.text;
        retry.hidden = !state.retry;
        retry.disabled = state.busy;
      } };
      view.draw();
      view.started = false;
      state.views.push(view);
      return element;
    },
    published(id, target, edition, version) {
      if (!target || !edition) return Promise.resolve();
      const state = line(id);
      if (state.busy) return Promise.resolve();
      state.job = { target, edition, version };
      return push(id);
    },
  };
}

/**
 * 建置來源 of the selected knowledge base. With `openGit`, the 「Git 儲存庫」 fieldset (`gitScope`) is shown by the caller
 * in a side panel (owner request 2026-12-15): 建置來源 keeps one compact line with the status and 「Git 儲存庫…」
 * (`gitOpen`), and the caller reports the panel's state through `gitPanel(open)`. With `readStatus(vault)`, the panel
 * reads a knowledge base's status through the caller, which shares one read per knowledge base with its own checks.
 * `branchesChanged()` is called after a branch is created, switched or pushed.
 */
export function bindSourceAuthor(api, signal, { bound, openGit, readStatus, branchesChanged } = {}) {
  const panel = node('section');
  panel.id = 'kb-source-author';
  panel.className = 'kb-source-fields';
  panel.hidden = true;
  const heading = node('h3', message('kbSources.bound-source'));
  const where = node('p');
  const feedback = status();
  const gitScope = node('fieldset');
  gitScope.id = 'kb-source-git';
  gitScope.hidden = true;
  const details = node('p');
  const checkout = node('p');
  checkout.dataset.uiContent = '';
  const changedFiles = node('pre');
  const comparison = node('details');
  comparison.hidden = true;
  const branches = node('select');
  const newBranch = input('new-branch', 240);
  const commitMessage = input('commit-message', 2000);
  // Git actions report inside the fieldset, so their result shows where they were started; 將已審核版本儲存至來源 keeps
  // the panel's own status line.
  const gitFeedback = status();
  gitFeedback.id = 'kb-source-git-status';
  // The compact line in 建置來源: status, a short marker after a failed Git action while the panel is closed, and the
  // button that opens the panel.
  const gitLine = node('div');
  gitLine.id = 'kb-source-git-line';
  gitLine.className = 'kb-source-git-line';
  gitLine.hidden = true;
  const gitSummary = node('span');
  gitSummary.id = 'kb-source-git-summary';
  // Its text is set only while it shows: a hidden marker with its words still inside made 「Git 操作失敗」 appear in the
  // text of a hidden stage (1.2.10 field report on 發布), although nothing had failed.
  const gitAlert = node('span');
  gitAlert.id = 'kb-source-git-alert';
  gitAlert.className = 'kb-source-git-alert';
  gitAlert.hidden = true;
  const gitOpen = button(message('kbSources.git-open'), event => openGit?.(event.currentTarget));
  gitOpen.id = 'kb-source-git-open';
  gitOpen.setAttribute('aria-expanded', 'false');
  gitOpen.setAttribute('aria-controls', gitScope.id);
  gitLine.append(gitSummary, gitAlert, gitOpen);
  let gitFailed = false, gitPanelOpen = false, loading = false, creating = false;
  // A status read refused because another read of the same knowledge base was running is tried again (1.2.11 tests:
  // the panel otherwise stayed empty until the page was opened again).
  let statusRetries = 0, statusTimer, statusError = '';
  // Shown while the status of a newly selected knowledge base loads, instead of the previous one's (1.2.8 field report).
  const loadingLine = node('p', message('kbSources.git-loading'));
  loadingLine.id = 'kb-source-loading';
  loadingLine.hidden = true;
  // Set when the checked-out branch changed: 本機分支 then shows the new branch instead of keeping the earlier choice.
  let branchFollows = false;
  const controls = node('div');
  controls.className = 'knowledge-pager';
  let vault, revision, current, busy, running;
  const save = button(message('kbSources.save-edition'), () => void run('save', { revision: revision ?? current?.revision }));
  save.id = 'kb-source-save';
  const commit = button(message('kbSources.commit'), () => void run('commit', { message: commitMessage.value }));
  const pull = button(message('kbSources.pull'), () => void run('pull'));
  const push = button(message('kbSources.push'), () => void run('push'));
  const merge = button(message('kbSources.merge'), () => void run('merge'));
  const abort = button(message('kbSources.abort-merge'), () => void run('abort'));
  const create = button(message('kbSources.create-branch'), () => void run('branch', { branch: newBranch.value.trim(), create: true }));
  const swap = button(message('kbSources.switch-branch'), () => void run('branch', { branch: branches.value }));
  const refresh = button(message('kbSources.refresh'), () => void run('status'));
  const operation = sourceStop('kb-git-stop');
  for (const [key, el] of Object.entries({ commit, pull, push, merge, abort, create, swap, refresh })) el.id = 'kb-git-' + key;
  controls.append(commit, pull, push, merge, abort, refresh, operation.button);
  // 「在服務上建立分支」 for a knowledge base kept on an OEP knowledge service, next to the local 「建立並切換」. Before
  // 1.0.63 it was only in the 建立新知識庫 form with 「複製儲存庫」, where the list defaulted to another knowledge base.
  const serviceFrom = node('select');
  serviceFrom.name = 'service-branch-from';
  const serviceName = input('service-branch-name', 240);
  const serviceFeedback = status();
  // The branch checked out here is not on the service (a local-only branch): the start is the service's default branch.
  const serviceNote = node('p');
  serviceNote.id = 'kb-source-service-branch-note';
  serviceNote.hidden = true;
  let serviceBusy = false, serviceDefault;
  const serviceBranch = disclosure('kb-source-service-branch', message('kbSources.create-remote-branch'), () => void loadServiceBranches());
  serviceBranch.container.hidden = true;
  const serviceCreate = button(message('kbSources.create-remote-branch-submit'), () => void serviceRun(async () => {
    const { binding } = current;
    const name = serviceName.value.trim();
    const { branch: created } = sourceResult(await serviceRequest('create-branch', { serviceId: binding.serviceId,
      repositoryId: binding.repositoryId, branch: name, from: serviceFrom.value }, signal));
    serviceName.value = '';
    await loadServiceBranches(true);
    setText(serviceFeedback, message('kbSources.remote-branch-created', { branch: created.name }));
    branchesChanged?.();
  }));
  serviceCreate.id = 'kb-source-service-branch-create';
  serviceBranch.region.append(node('p', message('kbSources.remote-branch-hint')), label(message('kbSources.remote-branch-from'), serviceFrom),
    serviceNote, label(message('kbSources.new-branch'), serviceName), serviceCreate, serviceFeedback);
  // Company test PC, 1.2.8: on a local-only branch the start showed the first branch listed, unrelated to this knowledge
  // base. Now: the checked-out branch when the service has it, else the service's default branch, with a note.
  function startServiceBranch() {
    const names = [...serviceFrom.options].map(option => option.value);
    const branch = current?.git?.branch;
    serviceFrom.value = [branch, serviceDefault, 'main', names[0]].find(name => name && names.includes(name)) ?? '';
    serviceNote.hidden = !branch || !names.length || names.includes(branch);
    setText(serviceNote, serviceNote.hidden ? '' : message('kbSources.remote-branch-local-only', { branch, start: serviceFrom.value }));
  }
  async function loadServiceBranches(created = false) {
    const binding = current?.binding;
    if (binding?.kind !== 'service') return;
    const load = async () => {
      const { branches: listed } = sourceResult(await serviceRequest('branches', { serviceId: binding.serviceId,
        repositoryId: binding.repositoryId }, signal));
      if (current?.binding !== binding) return;
      const names = listed.map(item => item.name);
      if (current.git?.branch && !names.includes(current.git.branch) && serviceDefault === undefined) {
        try {
          const { repositories } = sourceResult(await serviceRequest('repositories', { serviceId: binding.serviceId }, signal));
          serviceDefault = repositories.find(item => item.id === binding.repositoryId)?.defaultBranch ?? '';
        } catch { serviceDefault = ''; /* 'main', else the first one listed. */ }
        if (current?.binding !== binding) return;
      }
      serviceFrom.replaceChildren(...listed.map(item => optionText(item.name, item.name)));
      // The branch this knowledge base is on stays the starting point, also right after a branch was created: the new
      // branch is listed but not chosen (1.0.63 field check), so the next branch again starts from the knowledge base's.
      startServiceBranch();
    };
    if (!created) await serviceRun(load, false);
    else await load();
  }
  function followBranch() {
    branchFollows = true;
    if (serviceFrom.options.length) startServiceBranch();
  }
  async function serviceRun(action, announce = true) {
    if (serviceBusy) return;
    serviceBusy = true;
    if (announce) setText(serviceFeedback, message('kbSources.working'));
    draw();
    const binding = current?.binding;
    try {
      await action();
      if (!announce) setText(serviceFeedback, '');
    } catch (error) { if (!signal.aborted && current?.binding === binding) setText(serviceFeedback, errorText(error)); }
    finally { serviceBusy = false; draw(); }
  }
  serviceName.addEventListener('input', () => draw());
  // In the side panel the tab names the group (round 4): no legend there, the name stays for screen readers.
  if (openGit) setAttribute(gitScope, 'aria-label', message('kbSources.git'));
  gitScope.append(...(openGit ? [] : [node('legend', message('kbSources.git'))]), details, checkout, changedFiles, label(message('kbSources.commit-message'), commitMessage), controls,
    gitFeedback, label(message('kbSources.branches'), branches), swap, label(message('kbSources.new-branch'), newBranch), create, serviceBranch.container,
    comparison);
  panel.append(heading, where, loadingLine, save, openGit ? gitLine : gitScope, feedback);

  // The 發布 stage's line about the source (owner decision 2026-12-14): after 發布 of a knowledge base kept on an OEP
  // knowledge service OEP saves, commits and pushes the edition itself; a plain Git source gets a one-line hint.
  const publication = node('div');
  publication.id = 'kb-source-publication';
  publication.hidden = true;
  const publicationStatus = status();
  const retryPush = button(message('kbSources.publish-retry'), () => void pushPublished(pending));
  retryPush.id = 'kb-source-publish-retry';
  retryPush.hidden = true;
  publication.append(publicationStatus, retryPush);
  // pending: the publish still to push (or retry); shown: the edition the 發布 line is about.
  let pending, shown;
  async function pushPublished(job) {
    if (!job || job !== pending || signal.aborted) return;
    while (busy && running) await running;
    if (job !== pending || job.target !== vault || busy) return;
    shown = job.edition;
    retryPush.hidden = true;
    publication.hidden = false;
    if (!current) await run('status');
    if (job !== pending || job.target !== vault) return;
    const start = publicationStart(current?.binding, job.version);
    publication.hidden = !start.text;
    if (start.text) setText(publicationStatus, start.text);
    if (!start.push) return;
    busy = true;
    draw();
    let failed, stale;
    // Another knowledge base (or another build) was selected while the push ran, or 發布 ran again: the result is not
    // about what the page shows now, so it is not written to the 發布 line.
    const outdated = () => job !== pending || job.target !== vault || signal.aborted;
    const done = (async () => {
      try {
        const outcome = await operation.run(stop => pushPublishedEdition((params, abort) => api.call('bi.source', params, abort), job, stop,
          current?.git?.branch));
        if (outdated()) { stale = true; return; }
        setText(publicationStatus, outcome.text);
        retryPush.hidden = !outcome.retry;
        failed = outcome.failed;
        if (failed) return;
        current = outcome.result;
        if (job === pending) pending = undefined;
      } finally {
        busy = false;
        draw();
        // update() could not load the newly selected knowledge base's status while the push held the panel busy.
        if ((stale || !current) && vault && !signal.aborted) void run('status');
      }
    })();
    running = done;
    await done;
    // The manual buttons show the state the automatic steps left behind.
    if (failed && job === pending && job.target === vault && !signal.aborted) await run('status');
  }

  function draw() {
    const git = current?.git;
    // While 建立此知識庫 runs, the section shows that instead of the knowledge base that was selected before (1.2.10).
    // A status that could not be read even after the retries stays on screen as the reason, not an empty section.
    panel.hidden = !current && !loading && !creating && !statusError;
    loadingLine.hidden = !creating && !statusError && (Boolean(current) || !loading);
    // Hidden, the line keeps no text (1.2.12 field test: a local-folder knowledge base kept 「正在讀取知識庫來源…」).
    setText(loadingLine, loadingLine.hidden ? '' : creating ? message('biBuilder.creatingWorkspace') : statusError ||
      message('kbSources.git-loading'));
    where.hidden = save.hidden = !current || creating;
    gitScope.hidden = !git || creating;
    gitLine.hidden = !openGit || !git || creating;
    const alerting = gitFailed && !gitPanelOpen;
    if (alerting === gitAlert.hidden) setText(gitAlert, alerting ? message('kbSources.git-failed-marker') : '');
    gitAlert.hidden = !alerting;
    save.disabled = busy || !(revision ?? current?.revision) || Boolean(git?.merging) || Boolean(git && !git.branch);
    retryPush.disabled = busy;
    // A hidden section keeps no text of the knowledge base selected before (1.2.11 field report: a local folder showed
    // none of it, but the page still held the previous one's location and Git state).
    if (!git) {
      for (const field of [details, gitSummary, checkout]) setText(field, '');
      changedFiles.textContent = '';
      changedFiles.hidden = true;
      branches.replaceChildren();
    }
    if (!current) {
      setText(where, '');
      return;
    }
    const { binding } = current;
    setText(where, binding.path ?? binding.remote ?? (binding.kind === 'service' ? joinText([binding.name, git.remote]) : message('kbSources.local-repository')));
    if (!git) return;
    const fields = { branch: git.branch ?? message('kbSources.detached-head'), commit: git.commit?.slice(0, 12) ?? '' };
    // Literal keys, so the catalog check (tests/contract/web-i18n.test.ts) sees them used.
    const state = values => git.merging ? message('kbSources.merging', values) : git.dirty ? message('kbSources.dirty', values) :
      message('kbSources.clean', values);
    setText(details, state(fields));
    // A new repository has no commit yet: no double space where the commit would be.
    const summary = state({ ...fields, commit: git.commit?.slice(0, 7) ?? '' });
    setText(gitSummary, () => resolveText(summary).replace(/\s+/g, ' '));
    setText(checkout, git.worktree);
    changedFiles.textContent = git.files.map(line => line.replace(/[\x00-\x1f\x7f]/g, ' ')).join('\n');
    changedFiles.hidden = !git.files.length;
    const selected = branches.value;
    branches.replaceChildren(...git.branches.map(name => optionText(name, name)));
    branches.value = !branchFollows && git.branches.includes(selected) ? selected : git.branch ?? git.branches[0] ?? '';
    branchFollows = false;
    commit.disabled = busy || !git.branch || (!git.dirty && !git.merging) || !commitMessage.value.trim();
    pull.disabled = push.disabled = merge.disabled = busy || git.dirty || git.merging || !git.remote || !git.branch;
    push.disabled ||= !git.commit;
    create.disabled = busy || git.dirty || git.merging || !git.commit || !newBranch.value.trim();
    swap.disabled = busy || git.dirty || git.merging || !branches.value || branches.value === git.branch;
    abort.disabled = busy || !git.merging;
    refresh.disabled = busy;
    serviceBranch.container.hidden = binding.kind !== 'service';
    serviceBranch.toggle.disabled = serviceFrom.disabled = serviceName.disabled = serviceBusy;
    serviceCreate.disabled = serviceBusy || !serviceName.value.trim() || !serviceFrom.value;
  }
  for (const [el, event] of [[commitMessage, 'input'], [newBranch, 'input'], [branches, 'change']]) el.addEventListener(event, draw);

  function run(action, params) {
    const target = vault;
    if (!target || busy) return Promise.resolve();
    running = perform(target, action, params);
    return running;
  }
  async function perform(target, action, params) {
    busy = true;
    draw();
    // 儲存 reports on the panel's line; every Git action in the Git fieldset.
    const report = action === 'save' ? feedback : gitFeedback;
    if (action !== 'status') setText(report, message('kbSources.working'));
    try {
      // A status read is shared with the caller's own reads of the same knowledge base (`readStatus`), never run twice.
      const call = stop => action === 'status' && readStatus ? readStatus(target)
        : api.call('bi.source', { vault: target, action, ...params }, stop);
      const result = ['commit', 'pull', 'push', 'merge'].includes(action) ? await operation.run(call) : await call();
      if (target !== vault || signal.aborted) return;
      comparison.hidden = !result?.comparison;
      if (result?.comparison) {
        const changes = result.comparison;
        comparison.replaceChildren(node('summary', message('kbSources.branch-comparison', changes)),
          node('p', message('kbSources.local-changes')), node('pre', changes.local.join('\n')),
          node('p', message('kbSources.remote-changes')), node('pre', changes.remote.join('\n')));
        comparison.open = true;
      }
      sourceResult(result);
      const before = current?.binding;
      const previousBranch = current?.git?.branch;
      current = result;
      // 建立並切換 or 切換分支 (or a switch made outside OEP and seen by a refresh): 本機分支 and the start branch of
      // 在服務上建立分支 follow the branch now checked out (company test PC, 1.0.64: both kept the old branch until reload).
      if (before && previousBranch !== result?.git?.branch) followBranch();
      if (!before || before.sourceId !== result?.binding?.sourceId) {
        bound?.(result?.binding);
        serviceBranch.setOpen(false);
        serviceFrom.replaceChildren();
        setText(serviceFeedback, '');
      }
      if (action === 'commit') commitMessage.value = '';
      // A branch made, switched or pushed here can be new on the service: the caller's branch lists follow.
      if (action === 'branch' || action === 'push') branchesChanged?.();
      // 建立並切換 done: the name is not offered again (company test PC, 1.2.8).
      if (action === 'branch' && params?.create) newBranch.value = '';
      setText(report, action === 'status' ? '' : action === 'save' ? message('kbSources.saved') : message('kbSources.done'));
      if (action !== 'save') gitFailed = false;
      if (action === 'status') { loading = false; statusRetries = 0; statusError = ''; }
      // A refreshed status clears both lines, as the single line did before the Git fieldset moved.
      if (action === 'status') setText(feedback, '');
    } catch (error) {
      if (target === vault && !signal.aborted) {
        setText(report, errorText(error));
        // The marker on the line is for a Git action the person started; reading the status is not one (1.2.8: a status
        // read right after 建立此知識庫 flagged a failure that corrected itself).
        if (action !== 'save' && action !== 'status') gitFailed = true;
        if (action === 'status' && !current && statusRetries < 3) {
          statusRetries++;
          // One chain per selection: switching cancels it (code review 2026-12-16: two chains for the same knowledge base).
          clearTimeout(statusTimer);
          statusTimer = setTimeout(async () => {
            while (busy && running) await running;
            if (vault === target && !current && !signal.aborted) void run('status');
          }, 1000);
        } else if (action === 'status') {
          loading = false;
          if (!current) statusError = errorText(error);
        }
      }
    }
    finally {
      busy = false;
      draw();
      if (vault !== target && !signal.aborted) void run('status');
    }
  }
  return { panel, publication, gitScope, gitOpen,
    /** Resolves once no status read or Git action of the panel is running. */
    async idle() { while (busy && running) await running; },
    /** The caller's side panel with the Git fieldset opened or closed: the failure marker shows only while it is closed. */
    gitPanel(open) {
      gitPanelOpen = open;
      draw();
    },
    /** 建立此知識庫 started (true) or ended without selecting a new knowledge base (false). */
    creating(value) {
      creating = value;
      draw();
    },
    /**
     * Called after 發布 succeeded: pushes `edition` (number `version`) to the knowledge base's OEP knowledge service, or
     * shows the not-yet-pushed hint for a plain Git source. Other sources keep their behavior. Resolves when done.
     */
    published(target, edition, version) {
      if (!target || !edition) return Promise.resolve();
      pending = { target, edition, version };
      // Set now, not after waiting for a running Git call: choosing another build meanwhile must cancel this push.
      if (target === vault) shown = edition;
      return pushPublished(pending);
    },
    update(target, edition) {
    revision = edition;
    // Another build of the same knowledge base selected in 建置紀錄: the 發布 line was about the previous one's edition.
    if (target !== vault || shown !== undefined && edition !== shown) {
      pending = shown = undefined;
      publication.hidden = true;
      retryPush.hidden = true;
      setText(publicationStatus, '');
    }
    if (target !== vault) {
      vault = target;
      // A template has no source to report, so the previous knowledge base's binding is dropped here.
      if (!target && current?.binding) {
        bound?.(undefined);
        serviceBranch.setOpen(false);
      }
      current = undefined;
      loading = Boolean(target);
      statusRetries = 0;
      clearTimeout(statusTimer);
      statusError = '';
      creating = false;
      comparison.hidden = true;
      gitFailed = false;
      setText(gitFeedback, '');
      setText(feedback, '');
      setText(serviceFeedback, '');
      // Typed for the previous knowledge base: not carried over (company test PC, 1.2.8).
      newBranch.value = serviceName.value = '';
      serviceDefault = undefined;
      serviceNote.hidden = true;
      void run('status');
    }
    draw();
  } };
}

export function bindSourceImport(refreshVaults, visible, refreshLive) {
  const form = node('form');
  form.id = 'kb-source-import';
  const picker = sourcePicker('kb-import-source', (kind, locale) => request(endpoint, { data: { action: 'pick', kind, locale } }),
    { importing: true, changed: () => {
      submit.disabled = busy || !picker.usable();
      setText(submit, picker.kind() === 'service' ? message('kbSources.subscribe') : message('kbSources.import'));
    } });
  const submit = node('button', message('kbSources.import'));
  submit.type = 'submit';
  submit.disabled = true;
  const feedback = status();
  const separate = button(message('kbSources.import-separate'), () => void install(true));
  separate.hidden = true;
  const operation = sourceStop('kb-import-stop');
  const live = liveSubscriptions(refreshVaults, visible, refreshLive);
  let busy = false;
  form.append(picker.container, submit, separate, operation.button, feedback);
  async function install(asSeparate = false) {
    if (submit.disabled || busy) return;
    busy = picker.container.disabled = submit.disabled = true;
    setText(feedback, message('kbSources.working'));
    separate.hidden = true;
    try {
      const data = { ...picker.read(), separate: asSeparate };
      const call = signal => request(endpoint, { data, signal });
      const result = data.kind === 'git' || data.kind === 'service' ? await operation.run(call) : await call();
      separate.hidden = !['identity-changed', 'knowledge-import-changed'].includes(result.issue);
      sourceResult(result);
      if (result.subscription) {
        live.follow(result.subscription);
        setText(feedback, message('kbSources.subscribed'));
        return;
      }
      await refreshVaults(result.id);
      setText(feedback, message('kbSources.imported'));
    } catch (error) { setText(feedback, errorText(error)); }
    finally {
      picker.clearSecret();
      busy = picker.container.disabled = false;
      submit.disabled = !picker.usable();
      submit.focus();
    }
  }
  form.addEventListener('submit', event => {
    event.preventDefault();
    void install();
  });
  const disclosure = node('details');
  disclosure.append(node('summary', message('kbSources.import-or-subscribe')), form);
  // Opening the disclosure puts the person on the source type, the first thing they choose.
  disclosure.addEventListener('toggle', () => {
    if (disclosure.open) picker.container.querySelector('[name=kind]').focus();
  });
  return [disclosure, live.panel];
}

function liveSubscriptions(open, visible, refresh) {
  const panel = node('section');
  panel.id = 'kb-live-sources';
  panel.hidden = true;
  const list = node('ul');
  panel.append(node('h3', message('kbSources.live-subscriptions')), list);
  const rows = new Map();
  const commits = new Map();
  const states = { live: message('kbSources.state-live'), offline: message('kbSources.state-offline'),
    updating: message('kbSources.state-updating'), busy: message('kbSources.state-busy'), error: message('kbSources.state-error') };
  let watching, selected, loaded;

  function render(item) {
    let row = rows.get(item.id);
    if (!row) {
      const element = node('li');
      const heading = node('p');
      const line = status();
      const detail = node('p');
      const failure = status();
      const actions = node('div');
      actions.className = 'knowledge-pager';
      const openVault = button(message('kbSources.open-live'), () => void open(row.item.vault));
      const stop = button(message('kbSources.stop-live'), async () => {
        stop.disabled = true;
        try { sourceResult(await serviceRequest('live-stop', { subscription: item.id })); await poll(); }
        catch (error) { setText(failure, errorText(error)); }
        finally { stop.disabled = false; }
      });
      const resume = button(message('kbSources.resubscribe'), async () => {
        resume.disabled = true;
        try {
          const { serviceId, repositoryId, branch } = row.item;
          sourceResult(await serviceRequest('subscribe', { serviceId, repositoryId, branch }));
          await poll();
        } catch (error) { setText(failure, errorText(error)); }
        finally { resume.disabled = false; }
      });
      // One step back in after a sign-in ends or the certificate changes: OEP signs in again with the Marketplace
      // account. A changed certificate shows its new fingerprint and the trust action right here.
      let offered;
      async function signInAgain(trust) {
        reconnect.disabled = trustCertificate.disabled = true;
        try {
          const result = await serviceRequest('reconnect', { serviceId: row.item.serviceId,
            ...(trust && { fingerprint: trust.fingerprint, useSystemTrust: trust.useSystemTrust }) });
          offered = undefined;
          if (result.issue === 'service-marketplace-sign-in') {
            setText(failure, issueMessage(result.issue));
            openMarketplaceSignIn();
            return;
          }
          if ((result.issue === 'service-pin-changed' || result.issue === 'service-use-system-trust') && result.fingerprint) {
            offered = { fingerprint: result.fingerprint, useSystemTrust: result.issue === 'service-use-system-trust' };
            setText(failure, offered.useSystemTrust ? message('kbSources.service-use-system-trust', result) :
              joinText([issueMessage(result.issue), ...fingerprintLines(result)], '\n'));
            return;
          }
          sourceResult(result);
          setText(failure, '');
          await poll();
        } catch (error) { setText(failure, errorText(error)); }
        finally {
          reconnect.disabled = trustCertificate.disabled = false;
          trustCertificate.hidden = !offered;
        }
      }
      const reconnect = button(message('kbSources.reconnect'), () => void signInAgain());
      reconnect.dataset.serviceAction = 'reconnect';
      const trustCertificate = button(message('kbSources.trust'), () => void signInAgain(offered));
      trustCertificate.dataset.serviceAction = 'trust';
      trustCertificate.hidden = true;
      actions.append(openVault, stop, resume, reconnect, trustCertificate);
      element.append(heading, line, detail, actions, failure);
      list.append(element);
      row = { element, heading, line, detail, openVault, stop, resume, reconnect };
      rows.set(item.id, row);
    }
    const changed = JSON.stringify(item) !== JSON.stringify(row.item);
    row.item = item;
    if (!changed) return;
    setText(row.heading, item.name + ' · ' + item.branch);
    const state = states[item.state];
    setText(row.line, item.issue ? joinText([state, issueMessage(item.issue)]) : state);
    setText(row.detail, joinText([item.importedAt && message('kbSources.last-update', { time: formatDate(item.importedAt), commit: item.commit }),
      item.reset && message('kbSources.live-reset')].filter(Boolean)));
    row.openVault.hidden = !item.vault;
    row.stop.hidden = item.stopped;
    row.resume.hidden = item.issue !== 'live-diverged' || item.stopped;
    row.reconnect.hidden = item.stopped || !['service-auth', 'git-auth', 'service-marketplace-sign-in', 'service-marketplace-account',
      'service-marketplace-session', 'service-pin-changed', 'git-certificate'].includes(item.issue);
  }

  async function poll() {
    if (watching || !visible()) return;
    watching = true;
    try {
      const { subscriptions } = await request(endpoint + '/live');
      panel.hidden = !subscriptions.length;
      subscriptions.forEach(render);
      const updated = subscriptions.some(item => (loaded || selected === item.id) && commits.get(item.id) !== item.commit);
      const target = subscriptions.find(item => item.id === selected && item.vault);
      if (!updated || await refresh(target?.vault)) {
        subscriptions.forEach(item => commits.set(item.id, item.commit));
        if (target) selected = undefined;
      }
      loaded = true;
    } catch { /* Keep the most recent state until the local adapter reconnects. */ }
    finally { watching = false; }
  }
  setInterval(() => void poll(), 1500);
  return { panel, follow(id) { selected = id; void poll(); } };
}

export function importProvenance(vault, refreshVaults) {
  const receipt = vault.sourceProvenance;
  const panel = node('section');
  panel.id = 'kb-source-provenance';
  const details = node('dl');
  const locator = receipt.library ? receipt.library + ' · ' + receipt.path : receipt.path ?? receipt.remote;
  for (const [term, value] of [[message('kbSources.imported-from'), locator], [message('kbSources.imported-at'), formatDate(receipt.importedAt)],
    [message('kbSources.imported-revision'), [receipt.branch, receipt.commit?.slice(0, 12) ?? receipt.digest.slice(0, 12)].filter(Boolean).join(' · ')]]) {
    details.append(node('dt', term), node('dd', value));
  }
  const feedback = status();
  const operation = sourceStop('kb-reimport-stop');
  const retry = button(message('kbSources.reimport'), () => void reimport());
  const relocate = button(message('kbSources.relocate'), async () => {
    const kind = /\.oepkb$/i.test(receipt.path) ? 'file' : 'folder';
    try {
      const { path } = await request(endpoint, { data: { action: 'pick', kind, locale: getLocale() } });
      if (path) await reimport(path);
    } catch (error) { setText(feedback, errorText(error)); }
  });
  async function reimport(path) {
    retry.disabled = true;
    relocate.disabled = true;
    setText(feedback, message('kbSources.working'));
    try {
      const call = signal => request(endpoint, { data: { vault: vault.id, path }, signal });
      const result = sourceResult(receipt.kind === 'git' ? await operation.run(call) : await call());
      await refreshVaults(result.id);
      document.querySelector('#kb-source-provenance button')?.focus();
      setText(document.querySelector('#kb-source-provenance [role=status]') ?? feedback, message('kbSources.imported'));
    } catch (error) { setText(feedback, errorText(error)); }
    finally { retry.disabled = relocate.disabled = false; }
  }
  const actions = node('div');
  actions.className = 'knowledge-pager';
  actions.append(retry);
  if (receipt.path) actions.append(relocate);
  actions.append(operation.button);
  panel.append(details, actions, feedback);
  return panel;
}
