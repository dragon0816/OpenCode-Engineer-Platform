import { errorText, request } from './api.js';
import { joinText, message, optionText, setAttribute, setText } from './i18n.js';
import { providerLogo } from './provider-logos.js';

const classifications = {
  public: message('externalHelpers.label.public'),
  unclassified: message('externalHelpers.label.unclassified'),
  confidential: message('externalHelpers.label.confidential'),
};
// Why the last isolation check failed, as reported by the adapter without paths or output.
const isolationIssues = {
  busy: message('externalHelpers.issue.busy'),
  setup: message('externalHelpers.issue.setup'),
  mismatch: message('externalHelpers.issue.mismatch'),
  probe: message('externalHelpers.issue.probe'),
  timeout: message('externalHelpers.issue.timeout'),
  failed: message('externalHelpers.issue.failed'),
};
const issueText = (issue) => isolationIssues[issue] ?? '';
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
const checkbox = (text, checked = false) => {
  const input = node('input');
  input.type = 'checkbox';
  input.checked = checked;
  const label = node('label');
  label.append(input, node('span', text));
  return { input, label };
};
const settingsRoute = '/api/settings/external-helpers';
const helperSetupScript = 'scripts/windows/Setup-OEPExternalHelper.ps1';
const loginLabels = {
  signedIn: message('externalHelpers.status.signedIn'), signedOut: message('externalHelpers.status.signedOut'),
  probeFailed: message('externalHelpers.status.probeFailed'), unknown: message('externalHelpers.status.loginUnknown'),
  reauthRequired: message('externalHelpers.status.reauthRequired'),
};
const loginLabel = ({ login, account }) => login === 'signedIn' && account ?
  message('externalHelpers.status.signedInAccount', { account }) : loginLabels[login];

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
  if (setting.status.isolation !== 'verified') return message('externalHelpers.settings.setup');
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

// Helpers whose CLI the owner installs from a package rather than a single executable.
const installGuides = {
  cursor_agent: () => ({ link: message('externalHelpers.settings.cursorInstall'), setup: message('externalHelpers.settings.cursorSetup'),
    href: 'https://cursor.com/docs/cli/installation' }),
  gemini_cli: () => ({ link: message('externalHelpers.settings.geminiInstall'), setup: message('externalHelpers.settings.geminiSetup'),
    href: 'https://github.com/google-gemini/gemini-cli#readme' }),
};

export function openExternalLogin(setting, opener, onChange) {
  const view = modal(message('externalHelpers.login.title', { provider: setting.name }), opener);
  const close = view.actions.querySelector('button');
  setText(close, message('externalHelpers.login.close'));
  const stop = new AbortController();
  const isClaude = setting.provider === 'claude_code';
  const isCursor = setting.provider === 'cursor_agent';
  const isGemini = setting.provider === 'gemini_cli';
  const account = isCursor ? message('externalHelpers.login.cursor') : isGemini ? message('externalHelpers.login.google') :
    isClaude ? message('externalHelpers.login.claudeCli') : message('externalHelpers.login.chatgpt');
  const live = node('p');
  live.setAttribute('role', 'status');
  const setup = node('p');
  const setupScript = content('code', helperSetupScript);
  const signIn = node('button', account);
  signIn.type = 'submit';
  const device = button(message('externalHelpers.login.device'), () => change({ action: 'device' }));
  const signOut = button(message('externalHelpers.login.signOut'), () => change({ action: 'logout' }));
  const cancel = button(message('externalHelpers.login.cancel'), () => promptAction('cancel'));
  cancel.dataset.loginCancel = '';
  const advanced = node('details');
  const keyChoice = isCursor ? message('externalHelpers.login.cursorKey') : isGemini ? message('externalHelpers.login.geminiKey') :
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
  advanced.append(node('summary', message('externalHelpers.login.advanced')),
    node('p', message('externalHelpers.login.apiBilling')), field(key, keyChoice), keyButton);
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
    const installed = status.isolation === 'verified' && status.installation === 'detected';
    const terms = !isClaude || setting.termsConfirmed;
    setText(live, loginLabel(status));
    setText(setup, status.isolation !== 'verified' ? message('externalHelpers.settings.setup') :
      !installed ? message('server.external-cli-unsupported') : !terms ? message('server.external-terms-required') : '');
    setupScript.hidden = status.isolation === 'verified';
    signIn.disabled = device.disabled = key.disabled = keyButton.disabled = busy || !installed || !terms;
    device.hidden = setting.provider !== 'codex_cli';
    cancel.hidden = !exchange;
    signOut.disabled = busy || !installed || !['signedIn', 'reauthRequired', 'probeFailed'].includes(status.login);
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
    setText(view.status, login ? message('externalHelpers.login.waiting') : message('chat.checking'));
    if (exchange) {
      cancel.focus();
      const id = exchange;
      promptTimer = setTimeout(() => void readPrompt(id), 150);
    }
    try {
      status = await request(settingsRoute + '/auth', {
        data: { provider: setting.provider, ...data, ...(exchange && { exchange }) }, signal: stop.signal,
      });
      if (!view.dialog.open) return;
      setText(view.status, '');
      onChange?.(status);
    } catch (error) {
      if (view.dialog.open) {
        setText(view.status, errorText(error));
        if (error.detail?.code === 'external-auth-setup-required') view.status.append(content('code', helperSetupScript));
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
  view.body.append(node('p', message('externalHelpers.login.publicOnly', { provider: setting.name })), live, setup, setupScript, prompt);
  view.actions.prepend(signIn, device, signOut, cancel);
  view.form.append(advanced);
  showPrompt();
  render();
  if (!signIn.disabled) {
    signIn.autofocus = true;
    close.autofocus = false;
  }
  view.open();
  return view.dialog;
}

export function classificationControl(root, label, name, save, onSaved, allowConfidential = false) {
  const badge = node('span', classifications[label ?? 'unclassified']);
  badge.dataset.classification = label ?? 'unclassified';
  root.replaceChildren(badge);
  const mark = (value, action, warning) => button(action, (event) => {
    const view = modal(action, event.currentTarget);
    view.body.append(node('p', warning));
    view.submit(action, async () => {
      await save(value);
      onSaved?.();
    });
    view.open();
  });
  if (save && label !== 'public' && label !== 'confidential') root.append(mark('public',
    message('externalHelpers.gate.markPublic'), message('externalHelpers.classificationWarning', { name })));
  if (save && allowConfidential && label !== 'confidential') root.append(mark('confidential',
    message('externalHelpers.gate.markConfidential'), message('externalHelpers.confidentialWarning', { name })));
}

export function bindExternalSettings({ list, root, policyRoot, status, onRender, onChange }) {
  let read = 0;

  async function load(focusId) {
    const pending = ++read;
    try {
      const [settings, policy] = await Promise.all([request(settingsRoute), request(settingsRoute + '/policy')]);
      if (pending !== read) return;
      const focused = document.activeElement;
      const restore = [list, root, policyRoot].some((container) => container.contains(focused)) ? focused.id : '';
      const rows = [];
      root.replaceChildren(...settings.map((setting) => {
        const { row, group } = renderHelper(setting);
        rows.push(row);
        return group;
      }));
      list.querySelectorAll('[data-helper-row]').forEach((row) => row.remove());
      list.append(...rows);
      policyRoot.replaceChildren(renderPolicy(policy));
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

  function renderHelper(setting) {
    const { provider, status: check } = setting;
    const detected = {
      detected: message('externalHelpers.status.detected'), missing: message('externalHelpers.status.missing'),
      unsupported: message('externalHelpers.status.unsupported'), unknown: message('externalHelpers.status.installationUnknown'),
    };
    const isolated = check.isolation === 'verified';
    const installed = isolated && check.installation === 'detected';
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
    meta.append(node('span', check.installation === 'detected' ? loginLabel(check) : detected[check.installation]));
    if (!isolated || check.installation === 'unsupported' || check.projectAccessReview) {
      const warning = node('span', '⚠');
      warning.className = 'provider-warning';
      const warningText = check.projectAccessReview ? message('server.external-project-access-review') :
        !isolated ? joinText([message('externalHelpers.status.isolationUnavailable'), issueText(check.issue)]) : detected[check.installation];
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
    enabled.disabled = !installed && !setting.enabled || provider === 'claude_code' && !setting.termsConfirmed;
    enabled.setAttribute('role', 'switch');
    setAttribute(enabled, 'aria-label', message('providers.enable-provider', { name: setting.name }));
    const enabledLabel = node('label');
    enabledLabel.append(enabled, node('span', message('ui.enable-choice')));
    row.append(entry, enabledLabel);

    const group = node('fieldset');
    group.id = entry.id + '-detail';
    group.hidden = true;
    group.append(content('legend', setting.name), node('p', message('externalHelpers.settings.signInHelp')));
    const installation = check.installation === 'detected' && check.version ?
      message('externalHelpers.status.version', { version: check.version }) : detected[check.installation];
    group.append(node('p', isolated ? message('externalHelpers.status.isolationVerified') :
      message('externalHelpers.status.isolationUnavailable')));
    if (!isolated && isolationIssues[check.issue]) {
      const issue = node('p', issueText(check.issue));
      issue.dataset.isolationIssue = check.issue;
      group.append(issue);
    }
    group.append(node('p', installation), node('p', loginLabel(check)));
    const guide = Object.hasOwn(installGuides, provider) ? installGuides[provider]() : undefined;
    if (guide) {
      const install = node('a', guide.link);
      install.href = guide.href;
      install.target = '_blank';
      install.rel = 'noopener noreferrer';
      group.append(node('p', guide.setup), install);
    }
    if (check.projectAccessReview) group.append(node('p', message('server.external-project-access-review')));
    else if (!isolated) group.append(node('p', message('externalHelpers.settings.setup')), content('code', helperSetupScript));
    if (check.pinnedVersion) group.append(node('p', message('externalHelpers.status.pinnedVersion', { version: check.pinnedVersion })));
    group.append(node('p', message('providers.cli-model', { name: setting.name })));

    const confirm = checkbox(message('externalHelpers.settings.confirmEachRun'), setting.confirmEachRun);
    const terms = checkbox(message('externalHelpers.settings.termsConfirmed'), setting.termsConfirmed);
    confirm.input.id = entry.id + '-confirm';
    terms.input.id = entry.id + '-terms';
    const refresh = async (values) => {
      const wasDisabled = enabled.disabled;
      enabled.disabled = group.disabled = true;
      try {
        await request(settingsRoute, { data: { provider, enabled: enabled.checked,
          confirmEachRun: confirm.input.checked, termsConfirmed: provider === 'claude_code' && terms.input.checked,
          revision: setting.revision, ...values } });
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
    enabled.addEventListener('change', () => {
      if (!enabled.checked) { void apply(undefined, enabled); return; }
      const view = modal(message('externalHelpers.settings.title'), enabled);
      view.body.append(node('p', message('externalHelpers.warning', { provider: setting.name })));
      view.dialog.addEventListener('close', () => {
        enabled.checked = setting.enabled;
        if (!enabled.isConnected) document.getElementById(enabled.id)?.focus({ preventScroll: true });
      }, { once: true });
      view.submit(message('externalHelpers.settings.enable'), () => refresh({ warningAccepted: true }));
      view.open();
    });
    confirm.input.addEventListener('change', () => void apply(undefined, confirm.input));
    if (provider === 'claude_code') {
      terms.input.addEventListener('change', () => {
        if (!terms.input.checked) enabled.checked = false;
        void apply(undefined, terms.input);
      });
      group.append(terms.label);
    }
    group.append(confirm.label);
    const limits = Object.entries(setting.limitFields).map(([key, { min, max, initial }]) => {
      const input = node('input');
      input.type = 'number';
      input.required = true;
      input.min = min;
      input.max = max;
      input.step = 1;
      input.value = setting[key];
      const bounds = { min, max, initial };
      const title = key === 'maxTurns' ? message('externalHelpers.settings.maxTurns', bounds) :
        message('externalHelpers.settings.timeoutSeconds', bounds);
      group.append(field(input, title));
      return [key, input];
    });
    const save = button(message('externalHelpers.settings.saveLimits'), () => {
      if (limits.every(([, input]) => input.reportValidity())) {
        void apply(Object.fromEntries(limits.map(([key, input]) => [key, input.valueAsNumber])), save);
      }
    });
    save.id = entry.id + '-limits';
    const login = button(message('externalHelpers.login.manage'), () => {
      const dialog = openExternalLogin(setting, login, (next) => {
        setting.status = next;
        onChange();
      });
      dialog.addEventListener('close', () => {
        if (setting.status !== check) void load(login.id);
      }, { once: true });
    });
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
    actions.append(save, login, probe);
    group.append(actions);
    if (setting.enabled) {
      const classification = node('div');
      classification.className = 'external-classification';
      group.append(node('p', message('externalHelpers.settings.targetWorkspace')), classification);
      classificationControl(classification, setting.classification, setting.name, (classification) =>
        request('/api/classification/workspace', { data: { workspaceId: setting.targetId, classification } }),
      () => void load(entry.id), true);
    }
    return { row, group };
  }

  function renderPolicy(policy) {
    const strict = checkbox(message('externalHelpers.settings.strictMode'), policy.strictMode);
    strict.input.id = 'external-helper-strict';
    strict.input.addEventListener('change', async () => {
      strict.input.disabled = true;
      try {
        Object.assign(policy, await request(settingsRoute + '/policy', {
          data: { strictMode: strict.input.checked, revision: policy.revision },
        }));
        setText(status, message('externalHelpers.settings.saved'));
        onChange();
      } catch (error) {
        strict.input.checked = policy.strictMode;
        setText(status, errorText(error));
      } finally { strict.input.disabled = false; }
    });
    return strict.label;
  }

  return { load, recheck };
}

export function confirmExternalTurn(opener) {
  return new Promise((resolve) => {
    const view = modal(message('server.external-confirm-turn'), opener);
    view.dialog.addEventListener('close', () => resolve(false), { once: true });
    view.submit(message('externalHelpers.confirm.sendTurn'), async () => resolve(true));
    view.open();
  });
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
