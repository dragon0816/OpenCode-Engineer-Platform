import { errorText, request } from './api.js';
import { joinText, message, optionText, setAttribute, setText, t } from './i18n.js';
import { providerLogo } from './provider-logos.js';

const classifications = {
  public: message('externalHelpers.label.public'),
  unclassified: message('externalHelpers.label.unclassified'),
  confidential: message('externalHelpers.label.confidential'),
};
// Why the last check could not finish, as reported by the adapter without paths or output.
const checkIssues = {
  timeout: message('externalHelpers.issue.timeout'),
  failed: message('externalHelpers.issue.failed'),
  'options-probe-failed': message('externalHelpers.issue.options-probe-failed'),
  'options-probe-timeout': message('externalHelpers.issue.options-probe-timeout'),
  'antigravity-settings-rejected': message('externalHelpers.issue.antigravity-settings-rejected'),
  'antigravity-preparing': message('externalHelpers.issue.antigravity-preparing'),
  'antigravity-cleanup-pending': message('externalHelpers.issue.antigravity-cleanup-pending'),
};
const node = (tag, text) => {
  const element = document.createElement(tag);
  if (text !== undefined) setText(element, text);
  return element;
};
const button = (text, handler) => {
  const element = node('button', text);
  element.type = 'button';
  element.addEventListener('click', handler);
  return element;
};
const field = (input, text) => {
  const label = node('label');
  label.append(node('span', text), input);
  return label;
};
const settingsRoute = '/api/settings/external-helpers';
// Every helper CLI can be installed for the current user when the owner turns it on (DECISIONS 2026-12-01).
export const canInstallExternalHelper = (provider) => ['codex_cli', 'claude_code', 'cursor_agent', 'gemini_cli', 'copilot_cli'].includes(provider);
const loginLabels = {
  signedIn: message('externalHelpers.status.signedIn'), signedOut: message('externalHelpers.status.signedOut'),
  probeFailed: message('externalHelpers.status.probeFailed'), unknown: message('externalHelpers.status.loginUnknown'),
  reauthRequired: message('externalHelpers.status.reauthRequired'),
};
const geminiKeyLabels = {
  stored: message('externalHelpers.status.geminiKey'),
  environment: message('externalHelpers.status.geminiEnvironmentKey'),
  'google-environment': message('externalHelpers.status.geminiGoogleEnvironmentKey'),
};
const geminiKeyWarning = message('externalHelpers.issue.geminiKeyReadFailed');
const loginLabel = ({ login, account, geminiKeySource, geminiGoogleSignInDiscontinued }) => geminiKeySource ?
  geminiKeyLabels[geminiKeySource] :
  geminiGoogleSignInDiscontinued ? message('externalHelpers.status.geminiGoogleDiscontinued') :
    login === 'signedIn' && account ? message('externalHelpers.status.signedInAccount', { account }) : loginLabels[login];

function externalLink(label, href) {
  const link = node('a', label);
  link.href = href;
  link.target = '_blank';
  link.rel = 'noopener noreferrer';
  return link;
}

const geminiAiStudio = () => externalLink(message('externalHelpers.login.aiStudio'), 'https://aistudio.google.com/apikey');

export const modelChoice = (source, alias) => source === 'gateway' ? alias ?? '' : `external:${source}`;

export function gatewayModelOption(alias, notes, label = alias) {
  const option = optionText(label, alias);
  const { note, mappedModel } = notes?.[alias] ?? {};
  const annotation = note ?? mappedModel;
  if (annotation && annotation !== alias) {
    const hint = node('span', note == null ? message('model.mapped-to', { model: mappedModel }) : ' · ' + note);
    hint.className = 'model-annotation';
    hint.dataset.uiContent = '';
    option.append(hint);
  }
  return option;
}

export function groupModelOptions(select, gatewayOptions, externalModels, selected) {
  const gateway = node('optgroup');
  setAttribute(gateway, 'label', message('externalHelpers.models.gateway'));
  gateway.append(...gatewayOptions);
  const external = node('optgroup');
  setAttribute(external, 'label', message('externalHelpers.models.external'));
  for (const { provider, name, enabled } of externalModels) {
    const option = optionText(enabled ? name : message('externalHelpers.models.disabled', { provider: name }), modelChoice(provider));
    const logo = providerLogo(provider);
    if (logo) option.prepend(logo);
    option.disabled = !enabled;
    external.append(option);
  }
  select.replaceChildren(gateway, external);
  select.value = selected;
}

export function externalModelBlock(setting) {
  if (!setting.enabled) return message('externalHelpers.models.enableHelp');
  if (setting.status.installation !== 'detected') return message('server.external-cli-unsupported');
  if (setting.status.login !== 'signedIn') return message('externalHelpers.models.signInHelp');
  return '';
}
const content = (tag, value) => {
  const element = node(tag, value);
  element.setAttribute('data-ui-content', '');
  return element;
};

function modal(title, opener) {
  const dialog = node('dialog');
  dialog.className = 'external-dialog';
  const heading = node('h2', title);
  heading.id = 'external-dialog-' + crypto.randomUUID();
  dialog.setAttribute('aria-labelledby', heading.id);
  const form = node('form');
  const body = node('div');
  const status = node('p');
  status.setAttribute('role', 'status');
  const actions = node('div');
  actions.className = 'settings-actions';
  form.append(body, status, actions);
  dialog.append(heading, form);
  dialog.addEventListener('close', () => {
    dialog.remove();
    if (opener?.isConnected) opener.focus({ preventScroll: true });
  }, { once: true });
  const cancel = button(message('externalHelpers.confirm.cancel'), () => dialog.close());
  cancel.autofocus = true;
  actions.append(cancel);
  return { dialog, body, status, actions, form, open() {
    document.body.append(dialog);
    dialog.showModal();
  }, submit(label, handler) {
    const action = node('button', label);
    action.type = 'submit';
    actions.append(action);
    form.addEventListener('submit', async (event) => {
      event.preventDefault();
      action.disabled = cancel.disabled = true;
      const preventClose = (event) => event.preventDefault();
      dialog.addEventListener('cancel', preventClose);
      try {
        await handler();
        dialog.close();
      } catch (error) {
        setText(status, errorText(error));
      } finally {
        dialog.removeEventListener('cancel', preventClose);
        action.disabled = cancel.disabled = false;
      }
    });
  } };
}

// The providers' own installation guides. OEP finds the installed CLI by itself; there is no setup step.
const installGuides = {
  claude_code: () => ({ link: message('externalHelpers.settings.claudeInstall'), href: 'https://docs.anthropic.com/en/docs/claude-code/setup' }),
  codex_cli: () => ({ link: message('externalHelpers.settings.codexInstall'), href: 'https://github.com/openai/codex#readme' }),
  cursor_agent: () => ({ link: message('externalHelpers.settings.cursorInstall'), href: 'https://cursor.com/docs/cli/installation' }),
  gemini_cli: () => ({ link: message('externalHelpers.settings.geminiInstall'), href: 'https://github.com/google-gemini/gemini-cli#readme' }),
  antigravity_cli: () => ({ link: message('externalHelpers.settings.antigravityInstall'), href: 'https://antigravity.google/docs/getting-started/?tab=cli' }),
  copilot_cli: () => ({ link: message('externalHelpers.settings.copilotInstall'),
    href: 'https://docs.github.com/en/copilot/how-tos/copilot-cli/set-up-copilot-cli/install-copilot-cli' }),
};
const keyVariables = { claude_code: 'ANTHROPIC_API_KEY', cursor_agent: 'CURSOR_API_KEY' };

async function installUpdates(provider, signal, showStage) {
  const response = await request(settingsRoute + '/install', { data: { provider }, signal, raw: true });
  let pending = '';
  let result;
  for await (const chunk of response.body.pipeThrough(new TextDecoderStream())) {
    const lines = (pending + chunk).split('\n');
    pending = lines.pop();
    for (const line of lines) {
      const update = JSON.parse(line);
      if (update.stage) showStage(update.stage);
      else result = update;
    }
  }
  if (!result) throw new Error('Incomplete helper installation response');
  return result;
}

function openExternalInstall(setting, opener, onInstalled, onAuthChange, { signInAfter = false } = {}) {
  const { name, provider } = setting;
  const view = modal(message('externalHelpers.install.prompt', { name }), opener);
  view.dialog.dataset.externalInstaller = provider;
  const close = view.actions.querySelector('button');
  const details = content('pre', '');
  details.className = 'external-install-output';
  const nodeDownload = node('a', message('externalHelpers.install.node-download'));
  nodeDownload.href = 'https://nodejs.org/en/download';
  nodeDownload.target = '_blank';
  nodeDownload.rel = 'noopener noreferrer';
  const guide = installGuides[provider]();
  const manual = node('a', guide.link);
  manual.href = guide.href;
  manual.target = '_blank';
  manual.rel = 'noopener noreferrer';
  manual.dataset.installGuide = '';
  const version = node('p');
  version.setAttribute('aria-live', 'polite');
  const stop = new AbortController();
  let installed;
  let busy = false;
  const signIn = button(message('externalHelpers.login.manage'), () => {
    view.dialog.close();
    const returnTo = opener.isConnected ? opener : document.getElementById('provider-' + provider + '-login');
    openExternalLogin({ ...setting, status: installed }, returnTo, onAuthChange);
  });
  const install = button(message('externalHelpers.install.action'), () => void start());
  const updates = {
    checking: message('externalHelpers.install.checking', { name }),
    installing: message('externalHelpers.install.installing', { name }),
    working: message('externalHelpers.install.working', { name }),
    'node-missing': message('externalHelpers.install.node-missing', { name }),
    'npm-missing': message('externalHelpers.install.npm-missing', { name }),
    network: message('externalHelpers.install.network', { name }),
    blocked: message('externalHelpers.install.blocked', { name }),
    permission: message('externalHelpers.install.permission', { name }),
    failed: message('externalHelpers.install.failed', { name }),
    timeout: message('externalHelpers.install.timeout', { name }),
    'not-found': message('externalHelpers.install.not-found', { name }),
    busy: message('externalHelpers.install.busy'),
    unavailable: message('externalHelpers.install.unavailable'),
  };
  const showStage = (stage) => setText(view.status, updates[stage] ?? updates.failed);
  async function start() {
    if (busy || installed) return;
    busy = install.disabled = true;
    details.hidden = nodeDownload.hidden = manual.hidden = true;
    details.textContent = '';
    showStage('checking');
    try {
      const result = await installUpdates(provider, stop.signal, showStage);
      if (result.issue) {
        showStage(result.issue);
        nodeDownload.hidden = !['node-missing', 'npm-missing'].includes(result.issue);
        // Every failure links to the provider's own installation guide, so the owner can install it by hand.
        manual.hidden = result.issue === 'busy';
        details.hidden = !result.output;
        details.textContent = result.output ?? '';
        setText(install, message('externalHelpers.install.retry'));
        return;
      }
      installed = result.status;
      setText(version, message('externalHelpers.status.version', { version: installed.version }));
      setText(view.status, '');
      install.hidden = true;
      signIn.hidden = false;
      signIn.disabled = true;
      await onInstalled(installed);
      // Turning the helper on continues straight to sign-in when the new CLI is not signed in yet.
      if (signInAfter && installed.login !== 'signedIn' && view.dialog.open) {
        busy = false;
        signIn.disabled = false;
        signIn.click();
        return;
      }
    } catch (error) {
      if (!stop.signal.aborted) {
        setText(view.status, errorText(error));
        manual.hidden = false;
      }
    } finally {
      busy = install.disabled = signIn.disabled = false;
      if (view.dialog.open) {
        setText(close, message('externalHelpers.login.close'));
        (installed ? signIn : close).focus();
      }
    }
  }
  details.hidden = nodeDownload.hidden = manual.hidden = signIn.hidden = true;
  view.body.append(version, nodeDownload, manual, details);
  view.actions.prepend(install, signIn);
  view.dialog.addEventListener('close', () => stop.abort(), { once: true });
  view.open();
  // Choosing to install (the switch, the row's or Doctor's install button) starts the installation; the dialog shows
  // its progress. The install button stays for another try after a failure.
  void start();
  return view.dialog;
}

export function openExternalLogin(setting, opener, onChange) {
  const view = modal(message('externalHelpers.login.title', { provider: setting.name }), opener);
  const close = view.actions.querySelector('button');
  setText(close, message('externalHelpers.login.close'));
  const stop = new AbortController();
  const isClaude = setting.provider === 'claude_code';
  const isCursor = setting.provider === 'cursor_agent';
  const isGemini = setting.provider === 'gemini_cli';
  const isAntigravity = setting.provider === 'antigravity_cli';
  const isCopilot = setting.provider === 'copilot_cli';
  const account = isCopilot ? message('externalHelpers.login.github') : isCursor ? message('externalHelpers.login.cursor') : isAntigravity ? message('externalHelpers.login.antigravityTerminal') :
    isGemini ? message('externalHelpers.login.google') :
    isClaude ? message('externalHelpers.login.claudeCli') : message('externalHelpers.login.chatgpt');
  const live = node('p');
  live.setAttribute('role', 'status');
  const keyWarning = node('p', geminiKeyWarning);
  keyWarning.setAttribute('role', 'status');
  const setup = node('p');
  const signIn = node('button', account);
  signIn.type = 'submit';
  const device = button(isCopilot ? message('externalHelpers.login.githubDevice') : message('externalHelpers.login.device'), () => change({ action: 'device' }));
  const signOut = button(isAntigravity ? message('externalHelpers.login.antigravityReset') : message('externalHelpers.login.signOut'), () => {
    if (!isAntigravity || window.confirm(t('externalHelpers.login.antigravityConfirmReset'))) void change({ action: 'logout' });
  });
  const cancel = button(message('externalHelpers.login.cancel'), () => promptAction('cancel'));
  cancel.dataset.loginCancel = '';
  const advanced = node('details');
  const keyChoice = isCopilot ? message('externalHelpers.login.copilotToken') : isCursor ? message('externalHelpers.login.cursorKey') : isGemini ? message('externalHelpers.login.geminiKey') :
    isClaude ? message('externalHelpers.login.consoleKey') : message('externalHelpers.login.apiKey');
  const password = (length) => {
    const input = node('input');
    input.type = 'password';
    input.autocomplete = 'off';
    input.maxLength = length;
    return input;
  };
  const key = password(1024);
  const code = password(512);
  const keyButton = button(message('externalHelpers.login.keySignIn'), () => {
    if (key.value) void change({ action: 'key', key: key.value });
    else key.focus();
  });
  const removeKey = button(message('externalHelpers.login.removeKey'), () => {
    if (window.confirm(t('externalHelpers.login.confirmRemoveKey'))) void change({ action: 'remove-key' });
  });
  const geminiKeyControls = node('div');
  advanced.append(node('summary', message('externalHelpers.login.advanced')),
    node('p', isCopilot ? message('externalHelpers.login.copilotTokenHelp') : message('externalHelpers.login.apiBilling')));
  if (isGemini) {
    key.dataset.geminiKey = '';
    keyButton.dataset.geminiKeySave = '';
    removeKey.dataset.geminiKeyRemove = '';
    geminiKeyControls.append(field(key, keyChoice), keyButton, removeKey, node('p', message('externalHelpers.login.apiBilling')), geminiAiStudio());
  } else if (Object.hasOwn(keyVariables, setting.provider)) {
    advanced.append(node('p', message('externalHelpers.login.environmentKey', { key: keyChoice })), content('code', keyVariables[setting.provider]));
  } else advanced.append(field(key, keyChoice), keyButton);
  const prompt = node('div');
  prompt.className = 'external-login-prompt';
  const link = node('a', message('externalHelpers.login.openPage'));
  link.className = 'external-login-link';
  link.target = '_blank';
  link.rel = 'noopener noreferrer';
  const codeDisplay = node('code');
  const copy = (label, value) => button(label, async () => {
    try {
      await navigator.clipboard.writeText(value());
      setText(view.status, message('externalHelpers.login.copied'));
    } catch { setText(view.status, message('externalHelpers.login.copyFailed')); }
  });
  const urlRow = node('div');
  urlRow.className = 'settings-actions';
  urlRow.append(link, copy(message('externalHelpers.login.copyUrl'), () => link.href));
  const browserHelp = node('p', message('externalHelpers.login.sameComputer'));
  const codeRow = node('div');
  codeRow.className = 'settings-actions';
  codeRow.append(node('span', isCursor ? message('externalHelpers.login.matchingCode') : message('externalHelpers.login.deviceCode')), codeDisplay,
    copy(message('externalHelpers.login.copyCode'), () => codeDisplay.textContent));
  const codeEntry = node('div');
  const submitCode = button(message('externalHelpers.login.submitCode'), () => {
    const value = code.value.trim();
    if (value) void promptAction('code', value);
    else code.focus();
  });
  codeEntry.append(field(code, message('externalHelpers.login.pasteCode')), submitCode);
  prompt.append(browserHelp, urlRow, codeRow, codeEntry);
  let status = setting.status;
  let checkingCli = false;
  let busy = false;
  let exchange;
  let promptTimer;

  function showPrompt(next = {}) {
    prompt.hidden = !next.url && !next.deviceCode && !next.matchingCode && !next.pasteCode;
    browserHelp.hidden = urlRow.hidden = !next.url;
    if (next.url) link.href = next.url;
    else link.removeAttribute('href');
    codeRow.hidden = !next.deviceCode && !next.matchingCode;
    codeDisplay.textContent = next.matchingCode ?? next.deviceCode ?? '';
    codeEntry.hidden = !next.pasteCode;
  }
  function render() {
    // Sign-in works as soon as OEP finds the CLI. It uses the CLI's own sign-in, as in a terminal.
    const installed = status.installation === 'detected';
    setText(live, loginLabel(status));
    setText(setup, installed ? '' : status.installation === 'unknown' ? message(checkingCli ? 'externalHelpers.status.checking' :
      'externalHelpers.status.installationUnknown') : status.installation === 'missing' ?
      (canInstallExternalHelper(setting.provider) ? message('externalHelpers.login.installFirst', { name: setting.name }) :
        message('externalHelpers.login.installManually', { name: setting.name })) : message('server.external-cli-unsupported'));
    signIn.disabled = device.disabled = key.disabled = keyButton.disabled = busy || !installed;
    if (isGemini) {
      geminiKeyControls.hidden = !status.geminiKeyStorage;
      keyWarning.hidden = !status.geminiKeyReadFailed;
      setText(keyButton, status.geminiKeySource === 'stored' ? message('externalHelpers.login.replaceKey') : message('externalHelpers.login.saveKey'));
      removeKey.hidden = status.geminiKeySource !== 'stored';
      removeKey.disabled = busy || !installed;
      signOut.hidden = status.geminiKeySource === 'stored' || status.geminiKeySource === 'environment';
    }
    device.hidden = setting.provider !== 'codex_cli' && !isCopilot;
    cancel.hidden = !exchange;
    signOut.disabled = busy || !installed || !isAntigravity && (status.geminiKeySource === 'google-environment' ||
      !['signedIn', 'reauthRequired', 'probeFailed'].includes(status.login));
  }
  async function readPrompt(id) {
    if (exchange !== id || stop.signal.aborted) return;
    try {
      const next = await request(settingsRoute + '/auth/prompt', { data: { action: 'poll', exchange: id }, signal: stop.signal });
      if (exchange !== id || stop.signal.aborted) return;
      showPrompt(next);
    } catch {
      if (exchange !== id || stop.signal.aborted) return;
    }
    promptTimer = setTimeout(() => void readPrompt(id), 350);
  }
  async function promptAction(action, value) {
    code.value = '';
    if (!exchange) return;
    const id = exchange;
    const actionButton = action === 'cancel' ? cancel : submitCode;
    actionButton.disabled = true;
    try {
      await request(settingsRoute + '/auth/prompt', {
        data: { action, exchange: id, ...(value && { code: value }) }, signal: stop.signal,
      });
      if (exchange === id && action === 'code') {
        codeEntry.hidden = true;
        if (!cancel.hidden) cancel.focus();
      }
    } catch (error) {
      if (exchange === id && view.dialog.open) setText(view.status, errorText(error));
    } finally { actionButton.disabled = false; }
  }
  async function change(data) {
    if (busy) return;
    busy = true;
    key.value = '';
    const login = data.action === 'cli' || data.action === 'device';
    if (login) exchange = crypto.randomUUID();
    render();
    const waiting = isAntigravity ? message('externalHelpers.login.antigravityWaiting') : message('externalHelpers.login.waiting');
    setText(view.status, login ? waiting : isAntigravity && data.action === 'logout'
      ? message('externalHelpers.login.antigravityResetWaiting') : message('chat.checking'));
    if (exchange) {
      cancel.focus();
      if (!isAntigravity) {
        const id = exchange;
        promptTimer = setTimeout(() => void readPrompt(id), 150);
      }
    }
    try {
      status = await request(settingsRoute + '/auth', {
        data: { provider: setting.provider, ...data, ...(exchange && { exchange }) }, signal: stop.signal,
      });
      if (!view.dialog.open) return;
      setText(view.status, isAntigravity && data.action === 'logout' && status.issue === 'antigravity-cleanup-pending'
        ? checkIssues[status.issue] : '');
      onChange?.(status);
    } catch (error) {
      if (view.dialog.open) {
        setText(view.status, errorText(error));
        try {
          status = await request(settingsRoute + '/recheck', { data: { provider: setting.provider }, signal: stop.signal });
          if (view.dialog.open) onChange?.(status);
        } catch { /* Retain the authentication outcome in the dialog. */ }
      }
    } finally {
      clearTimeout(promptTimer);
      const returnFocus = view.dialog.open && (prompt.contains(document.activeElement) ||
        document.activeElement === cancel || document.activeElement === document.body);
      exchange = undefined;
      busy = false;
      code.value = '';
      showPrompt();
      render();
      if (returnFocus) (signIn.disabled ? close : signIn).focus();
    }
  }
  view.dialog.addEventListener('close', () => {
    key.value = code.value = '';
    clearTimeout(promptTimer);
    stop.abort();
  });
  for (const [input, action] of [[key, keyButton], [code, submitCode]]) {
    input.addEventListener('keydown', (event) => {
      if (event.key === 'Enter') {
        event.preventDefault();
        action.click();
      }
    });
  }
  view.form.addEventListener('submit', (event) => {
    event.preventDefault();
    if (!signIn.disabled) void change({ action: 'cli' });
  });
  view.body.append(node('p', isAntigravity ? message('externalHelpers.login.antigravityHelp') :
    message('externalHelpers.login.sentTo', { provider: setting.name })), live, setup, prompt);
  if (isCopilot) view.body.append(node('p', message('externalHelpers.login.copilotHelp')));
  if (isGemini) view.body.append(keyWarning, geminiKeyControls);
  view.actions.prepend(signIn, device, signOut, cancel);
  if (!isGemini && !isAntigravity) view.form.append(advanced);
  showPrompt();
  render();
  if (!signIn.disabled) {
    signIn.autofocus = true;
    close.autofocus = false;
  }
  view.open();
  // OEP checks for the CLI by itself; the owner never has to select 「重新檢查」 first.
  if (status.installation !== 'detected') {
    checkingCli = true;
    render();
    void request(settingsRoute + '/recheck', { data: { provider: setting.provider }, signal: stop.signal }).then((next) => {
      if (busy || !view.dialog.open) return;
      status = next;
      onChange?.(status);
    }).catch(() => {}).finally(() => {
      checkingCli = false;
      if (!view.dialog.open) return;
      render();
      if (!signIn.disabled && document.activeElement === close) signIn.focus();
    });
  }
  return view.dialog;
}

export function classificationControl(root, label, save, onSaved, ownLabel = label) {
  const badge = node('span', classifications[label ?? 'unclassified']);
  badge.dataset.classification = label ?? 'unclassified';
  root.replaceChildren(badge);
  if (!save) return;
  const select = node('select');
  setAttribute(select, 'aria-label', message('references.classification'));
  select.append(...Object.entries(classifications).map(([value, text]) => optionText(text, value)));
  select.value = ownLabel ?? 'unclassified';
  const status = node('span');
  status.setAttribute('role', 'status');
  select.addEventListener('change', async () => {
    select.disabled = true;
    try {
      await save(select.value);
      await onSaved?.();
    } catch (error) {
      select.value = ownLabel ?? 'unclassified';
      setText(status, errorText(error));
    } finally { select.disabled = false; }
  });
  root.append(select, status);
}

export function bindExternalSettings({ list, root, status, onRender, onChange }) {
  let read = 0;
  let current = new Map();
  let poll;

  async function load(focusId) {
    const pending = ++read;
    clearTimeout(poll);
    try {
      const settings = await request(settingsRoute);
      if (pending !== read) return;
      current = new Map(settings.map((setting) => [setting.provider, setting]));
      // While OEP is still checking a helper, read the list again shortly so its row shows the result by itself.
      if (settings.some((setting) => setting.checking)) poll = setTimeout(() => { if (list.isConnected) void load(); }, 1000);
      const focused = document.activeElement;
      const restore = [list, root].some((container) => container.contains(focused)) ? focused.id : '';
      const rows = [];
      root.replaceChildren(...settings.map((setting) => {
        const { row, group } = renderHelper(setting);
        rows.push(row);
        return group;
      }));
      list.querySelectorAll('[data-helper-row]').forEach((row) => row.remove());
      list.append(...rows);
      onRender();
      if (!focused.isConnected || focused === document.body) {
        document.getElementById(restore || focusId)?.focus({ preventScroll: true });
      }
      return true;
    } catch (error) {
      if (pending === read) setText(status, errorText(error));
      return false;
    }
  }

  async function recheck(providers, focusId) {
    const results = await Promise.allSettled(providers.map((provider) =>
      request(settingsRoute + '/recheck', { data: { provider } })));
    const loaded = await load(focusId);
    onChange();
    const failure = results.find((result) => result.status === 'rejected');
    if (failure) setText(status, errorText(failure.reason));
    return loaded && !failure;
  }

  // Opening the provider list checks every helper CLI again, so a CLI installed in a terminal meanwhile shows up and no
  // row stays unchecked. The adapter runs the checks one at a time.
  async function open() {
    const loaded = await load();
    if (!loaded) return false;
    const checks = [...current.keys()].map((provider) => request(settingsRoute + '/recheck', { data: { provider } })
      .then(() => load()).catch(() => {}));
    await Promise.all(checks);
    onChange();
    return true;
  }

  async function installHelper(provider, opener, enable = false) {
    if (!canInstallExternalHelper(provider)) return;
    if (!current.has(provider)) await load();
    const setting = current.get(provider);
    if (!setting) return;
    const changed = async () => {
      await load('provider-' + provider);
      onChange();
    };
    const dialog = openExternalInstall(setting, opener, async () => {
      try {
        if (enable) await request(settingsRoute, { data: { provider, enabled: true, revision: setting.revision } });
      } finally { await changed(); }
    }, () => void changed(), { signInAfter: enable });
    dialog.addEventListener('close', () => {
      const focus = document.getElementById(opener.id) ?? document.getElementById('provider-' + provider);
      void load(focus?.id);
    }, { once: true });
  }

  function renderHelper(setting) {
    const { provider, status: check } = setting;
    const detected = {
      detected: message('externalHelpers.status.detected'), missing: message('externalHelpers.status.missing'),
      unsupported: message('externalHelpers.status.unsupported'), unknown: message('externalHelpers.status.installationUnknown'),
    };
    const installed = check.installation === 'detected';
    const canInstall = canInstallExternalHelper(provider);
    const row = node('div');
    row.className = 'provider-row';
    row.dataset.helperRow = '';
    const entry = node('button');
    entry.type = 'button';
    entry.id = 'provider-' + provider;
    entry.dataset.provider = provider;
    entry.setAttribute('aria-controls', entry.id + '-detail');
    const icon = node('span');
    const logo = providerLogo(provider);
    if (logo) icon.append(logo);
    icon.className = 'provider-icon';
    icon.setAttribute('aria-hidden', 'true');
    const copy = node('span');
    copy.className = 'provider-copy';
    const meta = node('small');
    if (check.installation === 'unknown' && setting.checking) detected.unknown = message('externalHelpers.status.checking');
    meta.append(node('span', check.installation === 'detected' ? loginLabel(check) : detected[check.installation]));
    if (check.issue || check.installation === 'unsupported' || check.arguments) {
      const warning = node('span', '⚠');
      warning.className = 'provider-warning';
      const warningText = check.issue ? joinText([detected[check.installation], checkIssues[check.issue]]) :
        check.installation === 'unsupported' ? detected[check.installation] : message('externalHelpers.issue.arguments', { detail: check.arguments });
      setAttribute(warning, 'title', warningText);
      setAttribute(warning, 'aria-label', warningText);
      warning.setAttribute('role', 'img');
      meta.prepend(warning);
    } else {
      const dot = node('span', '●');
      dot.setAttribute('aria-hidden', 'true');
      dot.className = check.login === 'signedIn' ? 'provider-ready' : 'provider-dot';
      meta.prepend(dot);
    }
    copy.append(content('strong', setting.name));
    if (check.version) copy.append(content('small', check.version));
    copy.append(meta);
    entry.append(icon, copy);

    const enabled = node('input');
    enabled.type = 'checkbox';
    enabled.id = entry.id + '-enabled';
    enabled.className = 'provider-toggle';
    enabled.checked = setting.enabled;
    // The switch can always be turned on: a missing CLI is installed first, a signed-out one opens sign-in.
    enabled.setAttribute('role', 'switch');
    setAttribute(enabled, 'aria-label', message('providers.enable-provider', { name: setting.name }));
    const enabledLabel = node('label');
    enabledLabel.append(enabled, node('span', message('ui.enable-choice')));
    const rowActions = node('div');
    rowActions.className = 'provider-row-actions';
    rowActions.append(enabledLabel);
    if (canInstall && check.installation === 'missing') {
      const action = button(message('externalHelpers.install.action'), () => void installHelper(provider, action));
      action.id = entry.id + '-install';
      setAttribute(action, 'aria-label', message('externalHelpers.install.named-action', { name: setting.name }));
      rowActions.append(action);
    }
    row.append(entry, rowActions);

    const group = node('fieldset');
    group.id = entry.id + '-detail';
    group.hidden = true;
    group.append(content('legend', setting.name), node('p', message('externalHelpers.settings.signInHelp', { name: setting.name })));
    const installation = check.installation === 'detected' && check.version ?
      message('externalHelpers.status.version', { version: check.version }) : detected[check.installation];
    group.append(node('p', installation), node('p', loginLabel(check)));
    if (check.geminiKeyReadFailed) group.append(node('p', geminiKeyWarning));
    if (provider === 'gemini_cli') group.append(node('p', message('externalHelpers.settings.geminiAuthOrder')));
    if (checkIssues[check.issue]) {
      const issue = node('p', checkIssues[check.issue]);
      issue.dataset.checkIssue = check.issue;
      group.append(issue);
    }
    // The CLI does not accept what OEP passes on a run: said here before the first turn fails for that reason.
    if (typeof check.arguments === 'string' && check.arguments) {
      const rejected = node('p', message('externalHelpers.issue.arguments', { detail: check.arguments }));
      rejected.dataset.checkIssue = 'arguments';
      group.append(rejected);
    }
    if (!installed) {
      group.append(node('p', canInstall ? message('externalHelpers.settings.installHelp', { name: setting.name }) :
        message('externalHelpers.settings.installManually', { name: setting.name })));
    }
    const guide = installGuides[provider]();
    const install = externalLink(guide.link, guide.href);
    if (check.geminiGoogleSignInDiscontinued && !check.geminiKeySource) {
      const migrationLinks = node('div');
      migrationLinks.className = 'settings-actions';
      migrationLinks.append(install, geminiAiStudio(), externalLink(message('externalHelpers.settings.antigravityMigration'),
        'https://antigravity.google/docs/cli/gcli-migration/'));
      group.append(migrationLinks);
    } else group.append(install);
    group.append(node('p', message('providers.cli-model', { name: setting.name })));

    // Enabling is one click: no warning dialog, terms checkbox or per-run confirmation (DECISIONS 2026-11-30, 1.0.23 gates).
    const refresh = async (values) => {
      const wasDisabled = enabled.disabled;
      enabled.disabled = group.disabled = true;
      try {
        await request(settingsRoute, { data: { provider, enabled: enabled.checked, revision: setting.revision, ...values } });
        setText(status, message('externalHelpers.settings.saved'));
        await load();
        onChange();
      } finally {
        enabled.disabled = wasDisabled;
        group.disabled = false;
      }
    };
    const apply = async (values, control) => {
      try { await refresh(values); }
      catch (error) { setText(status, errorText(error)); await load(control.id); }
      if (document.activeElement === document.body) document.getElementById(control.id)?.focus({ preventScroll: true });
    };
    const openLogin = (opener, next = setting.status) => {
      const dialog = openExternalLogin({ ...setting, status: next }, opener, (changed) => {
        setting.status = changed;
        onChange();
      });
      dialog.addEventListener('close', () => {
        if (setting.status !== check) void load(opener.id);
      }, { once: true });
      return dialog;
    };
    const turnOn = async (next) => {
      await refresh();
      if (next.login === 'signedIn') return;
      // Enabled but not signed in yet: continue with the existing sign-in dialog.
      openLogin(document.getElementById(enabled.id) ?? enabled, next);
    };
    enabled.addEventListener('change', async () => {
      if (!enabled.checked) {
        void apply(undefined, enabled);
        return;
      }
      enabled.checked = setting.enabled;
      enabled.disabled = true;
      try {
        // A CLI that is not known to be installed is checked again first: it may have been installed since the list was read.
        const next = installed ? check : await request(settingsRoute + '/recheck', { data: { provider } });
        enabled.disabled = false;
        if (next.installation === 'detected') {
          enabled.checked = true;
          await turnOn(next);
        } else if (canInstall && next.installation === 'missing') void installHelper(provider, enabled, true);
        else {
          await load(enabled.id);
          // OEP cannot install this helper (Antigravity uses Google's own installer): point to the guide instead.
          setText(status, next.installation === 'unsupported' ? message('server.external-cli-unsupported') :
            next.installation === 'missing' ? message('externalHelpers.settings.installManually', { name: setting.name }) : joinText([message('externalHelpers.status.installationUnknown'), checkIssues[next.issue] ?? '']));
        }
      } catch (error) {
        setText(status, errorText(error));
        enabled.disabled = false;
        enabled.checked = setting.enabled;
      }
    });
    // OEP sets no run deadline or turn count for a helper; the helper decides when to give up (owner decision 2026-12-01).
    const login = button(message('externalHelpers.login.manage'), () => void openLogin(login));
    login.id = entry.id + '-login';
    login.dataset.externalLogin = provider;
    const probe = button(message('externalHelpers.settings.recheck'), async () => {
      probe.disabled = true;
      try { await recheck([provider], probe.id); }
      finally { probe.disabled = false; }
    });
    probe.id = entry.id + '-recheck';
    probe.dataset.externalRecheck = provider;
    const actions = node('div');
    actions.className = 'settings-actions';
    actions.append(login, probe);
    group.append(actions);
    return { row, group };
  }

  return { load, open, recheck, install: installHelper };
}

export async function confirmExternal(id, name, opener, signal, onConfirmed) {
  const route = '/api/delegations/' + id;
  const { externalApproval } = await request(route, { signal });
  if (!externalApproval || externalApproval.decision || signal.aborted) return;
  const { provider, parentRunId, digest, settingsRevision, challenge, task, inputs, bytes } = externalApproval;
  const view = modal(message('externalHelpers.confirm.title'), opener);
  view.body.append(node('p', message('externalHelpers.warning', { provider: name })), node('h3', message('externalHelpers.confirm.task')), content('pre', task));
  if (inputs.length) {
    const list = node('ul');
    for (const file of inputs) {
      const row = node('li');
      row.append(content('span', file.name), node('small', message('externalHelpers.confirm.fileSize', { bytes: file.bytes })));
      if (file.excerpt) row.append(content('pre', file.excerpt));
      list.append(row);
    }
    view.body.append(node('h3', message('externalHelpers.confirm.inputs')), list);
  }
  view.body.append(node('p', message('externalHelpers.confirm.totals', { count: inputs.length, bytes })));
  view.submit(message('externalHelpers.confirm.send'), async () => {
    await request(route + '/confirm', { data: { provider, parentRunId, digest, settingsRevision, challenge }, signal });
    onConfirmed();
  });
  view.open();
}
