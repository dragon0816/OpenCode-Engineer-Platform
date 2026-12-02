import { errorText, request } from './api.js';
import { formatDate, getLocale, joinText, message, optionText, setLocale, setText, textNode } from './i18n.js';

const handoffMessages = new Map([
  ['pack-absent', message('gateway.handoff-pack-absent')],
  ['handoff-missing', message('gateway.handoff-missing')],
  ['handoff-invalid', message('gateway.handoff-invalid')],
  ['pack-invalid', message('gateway.handoff-pack-invalid')],
  ['pack-hash-mismatch', message('gateway.handoff-pack-hash-mismatch')],
  ['pack-extract-failed', message('gateway.handoff-pack-extract-failed')],
  ['installer-missing', message('gateway.handoff-installer-missing')],
  ['installer-other', message('gateway.handoff-installer-other')],
  ['installer-timeout', message('gateway.handoff-installer-timeout')],
  ['sign-in-pending', message('gateway.handoff-sign-in-pending')],
  ['health-failed', message('gateway.handoff-health-failed')],
  ['copy-failed', message('gateway.handoff-copy-failed')],
  ['port-busy', message('gateway.handoff-port-busy')],
  ['key-unavailable', message('gateway.handoff-key-unavailable')],
  ['settings-failed', message('gateway.handoff-settings-failed')],
  ['select-model', message('gateway.handoff-select-model')],
  ['models-failed', message('gateway.handoff-models-failed')],
  ['not-running', message('gateway.detect-not-running')],
  ['local-gateway-restarting', message('server.local-gateway-restarting')],
]);

export function bindGatewaySetup(state, handoffStage, storedAddress, remoteSetup, builtinSetup) {
  const find = (id) => document.getElementById(id);
  const dialog = find('gateway-setup');
  const address = find('gateway-url');
  const key = find('gateway-key');
  const models = find('gateway-models');
  const options = find('gateway-model-options');
  const defaultModel = find('gateway-default');
  const status = find('gateway-status');
  const skip = find('gateway-skip');
  const save = find('gateway-save');
  const test = find('gateway-test');
  const restart = find('gateway-restart');
  const language = find('gateway-language');
  let selected = [];
  let maxSelected = 0;
  let busy = false;
  let saved = state === 'saved';
  let restarting = false;
  let keyEdited = false;
  if (remoteSetup) {
    setText(find('gateway-setup-title'), message('gateway.remote-title'));
    setText(find('gateway-setup-intro'), message('gateway.remote-intro'));
    find('gateway-detect').hidden = true;
  }

  function controls() {
    for (const control of [address, key, test, skip, defaultModel, restart, ...options.querySelectorAll('input')]) control.disabled = busy;
    save.disabled = busy || !selected.length || selected.length > maxSelected;
    save.hidden = models.hidden || saved;
    find('gateway-connection').hidden = saved;
    restart.hidden = !saved;
    skip.hidden = saved;
  }

  function resetModels() {
    models.hidden = true;
    selected = [];
    options.replaceChildren();
    defaultModel.replaceChildren();
    controls();
  }

  function chooseModels(ids, limit) {
    maxSelected = limit;
    const checkboxes = ids.map((id, index) => {
      const label = document.createElement('label');
      const input = document.createElement('input');
      input.type = 'checkbox';
      input.value = id;
      input.checked = index === 0;
      input.addEventListener('change', updateSelection);
      label.append(input, textNode(id));
      options.append(label);
      return input;
    });
    function updateSelection() {
      const previous = defaultModel.value;
      selected = checkboxes.filter(({ checked }) => checked).map(({ value }) => value);
      defaultModel.replaceChildren(...selected.map((id) => optionText(id, id)));
      if (selected.includes(previous)) defaultModel.value = previous;
      controls();
    }
    setText(find('gateway-model-limit'), message('model.selection-limit', { max: limit }));
    models.hidden = false;
    updateSelection();
  }

  function open() {
    resetModels();
    address.value = saved ? '' : storedAddress ?? '';
    key.value = '';
    keyEdited = false;
    language.value = getLocale();
    setText(status, saved ? message('gateway.saved') : handoffMessages.get(handoffStage));
    dialog.showModal();
  }

  async function perform(action, progress) {
    if (busy || restarting) return;
    busy = true;
    controls();
    setText(status, progress);
    try { await action(); }
    catch (error) {
      setText(status, errorText(error));
      if (error?.detail?.code === 'gateway-setup-key-needed') {
        busy = false;
        controls();
        key.focus();
      }
    }
    finally { busy = restarting; controls(); }
  }

  async function restartOep() {
    const result = await request('/api/settings/model/restart', { data: {} });
    restarting = true;
    setText(status, message('gateway.restarting'));
    void reloadAfterRestart(result);
  }

  const connection = () => ({ url: address.value.trim(), ...(keyEdited && { key: key.value }) });
  dialog.addEventListener('cancel', (event) => event.preventDefault());
  language.addEventListener('change', () => {
    setLocale(language.value);
    find('menu-locale').value = getLocale();
  });
  for (const field of [address, key]) field.addEventListener('input', () => {
    if (field === key) keyEdited = true;
    resetModels();
    setText(status, '');
  });
  find('gateway-setup-form').addEventListener('submit', (event) => {
    event.preventDefault();
    if (saved) return;
    void perform(async () => {
      resetModels();
      const result = await request('/api/settings/gateway/test', { data: connection() });
      chooseModels(result.models, result.maxSelected);
      setText(status, message('gateway.connected'));
    }, message('gateway.testing'));
  });
  save.addEventListener('click', () => void perform(async () => {
    await request('/api/settings/gateway/save', { data: { ...connection(), selected, alias: defaultModel.value, locale: getLocale() } });
    saved = true;
    address.value = key.value = '';
    resetModels();
    await restartOep();
  }, message('chat.saving')));
  restart.addEventListener('click', () => void perform(restartOep, message('gateway.saved')));
  skip.addEventListener('click', () => void perform(async () => {
    await request('/api/settings/gateway/skip', { data: {} });
    address.value = key.value = '';
    dialog.close();
  }, message('chat.saving')));
  if (!builtinSetup && (state === 'required' || saved)) open();
}

const gatewaySettingsPath = '/api/settings/model/gateway';
const gatewayApplyKey = 'oep.gateway-applied';

export function confirmGatewayApply(instance) {
  const previous = sessionStorage.getItem(gatewayApplyKey);
  if (!previous) return;
  const [savedInstance, action] = previous.split(':');
  if (savedInstance === instance) return;
  sessionStorage.removeItem(gatewayApplyKey);
  return action;
}

export async function reloadAfterRestart({ instance }, action) {
  if (!instance) return;
  if (action) sessionStorage.setItem(gatewayApplyKey, `${instance}:${action}`);
  const deadline = Date.now() + 120_000;
  while (Date.now() < deadline) {
    await new Promise(resolve => setTimeout(resolve, 500));
    try {
      const current = await request('/api/bootstrap');
      if (current.instance !== instance) {
        location.reload();
        return;
      }
    } catch { /* The listener returns 503 while OpenCode starts. */ }
  }
}

export async function checkSavedGateway(status) {
  status.hidden = false;
  setText(status, message('gateway.saved-testing'));
  try {
    await request(gatewaySettingsPath + '/test', { data: {} });
    setText(status, message('gateway.saved-passed'));
  } catch (error) {
    setText(status, joinText([message('gateway.saved-failed'), errorText(error)], ' '));
  }
}

export function bindGatewaySettings(openPanel, closePanel, explainBuiltinIssue, recheckBuiltin) {
  const find = (id) => document.getElementById(id);
  const opener = find('open-gateway-settings');
  const editor = find('gateway-editor');
  let pendingDraft;
  let detecting;
  opener.addEventListener('click', async () => {
    const { body, signal } = openPanel('gateway-settings', message('gateway.settings-title'), opener);
    if (body.contains(editor)) return;
    const address = find('gateway-editor-url');
    const key = find('gateway-editor-key');
    const credentials = find('gateway-editor-credentials');
    const keyStatus = find('gateway-editor-key-status');
    const replacement = find('gateway-editor-replacement');
    const replaceKey = find('gateway-editor-replace');
    const useRemote = find('gateway-editor-saved-remote');
    const chooseDefault = find('gateway-editor-default-choice');
    const alias = find('gateway-editor-default');
    const status = find('gateway-editor-status');
    const test = find('gateway-editor-test');
    const save = find('gateway-editor-save');
    const cancel = find('gateway-editor-cancel');
    let initial;
    let busy = 'load';
    let usingRemote = false;
    let editingKey = false;
    const activeBuiltin = () => initial?.builtin && address.value.trim() === initial.url;

    function draft() {
      if (usingRemote) return { savedRemote: true };
      const url = address.value.trim();
      return { ...(url !== (initial?.url ?? '') && { url }), ...(!activeBuiltin() && editingKey && { key: key.value }) };
    }
    function controls() {
      for (const field of [address, key, replaceKey, alias, test]) field.disabled = Boolean(busy) || !initial;
      credentials.hidden = !initial || activeBuiltin();
      const keyConfigured = initial?.keyConfigured && !usingRemote;
      keyStatus.hidden = replaceKey.hidden = !keyConfigured;
      replacement.hidden = credentials.hidden || Boolean(keyConfigured && !editingKey);
      replaceKey.setAttribute('aria-expanded', String(!replacement.hidden));
      useRemote.hidden = !initial?.savedRemoteUrl || usingRemote;
      useRemote.disabled = Boolean(busy);
      save.disabled = Boolean(busy) || !initial || !Object.keys(draft()).length;
      cancel.disabled = busy === 'save';
    }
    function resetTest() {
      chooseDefault.hidden = true;
      alias.replaceChildren();
    }

    address.value = key.value = '';
    setText(keyStatus, message('gateway.masked-key'));
    resetTest();
    controls();
    setText(status, '');
    body.append(editor);
    signal.addEventListener('abort', () => {
      if (initial && Object.keys(draft()).length) {
        pendingDraft = draft();
      } else if (initial) pendingDraft = undefined;
      address.value = key.value = '';
      find('gateway-editor-home').append(editor);
    }, { once: true });
    cancel.addEventListener('click', () => closePanel('gateway-settings'), { signal });
    replaceKey.addEventListener('click', () => {
      if (usingRemote) {
        usingRemote = false;
        resetTest();
        controls();
      }
      editingKey = true;
      controls();
      key.focus();
    }, { signal });
    for (const input of [address, key]) input.addEventListener('input', () => {
      usingRemote = false;
      if (input === key) editingKey = true;
      resetTest();
      setText(status, '');
      controls();
    }, { signal });
    useRemote.addEventListener('click', () => {
      usingRemote = true;
      address.value = initial.savedRemoteUrl;
      key.value = '';
      editingKey = false;
      resetTest();
      setText(status, '');
      controls();
      test.focus();
    }, { signal });
    alias.addEventListener('change', controls, { signal });
    editor.addEventListener('submit', async (event) => {
      event.preventDefault();
      if (test.disabled) return;
      busy = 'test';
      resetTest();
      controls();
      setText(status, message('gateway.testing'));
      try {
        const result = await request(gatewaySettingsPath + '/test', { data: draft(), signal });
        if (signal.aborted) return;
        if (activeBuiltin() || result.gatewayStatus) void recheckBuiltin();
        if (result.gatewayStatus) {
          setText(status, explainBuiltinIssue(result.gatewayStatus));
          return;
        }
        if (result.needsDefault) {
          alias.replaceChildren(optionText(message('gateway.pick-model'), ''), ...result.models.map((id) => optionText(id, id)));
          chooseDefault.hidden = false;
        }
        setText(status, message('gateway.test-passed'));
      } catch (error) {
        if (signal.aborted) return;
        setText(status, errorText(error));
        if (error?.detail?.code === 'gateway-setup-key-needed' && !activeBuiltin()) {
          usingRemote = false;
          editingKey = true;
          busy = undefined;
          controls();
          key.focus();
        }
      } finally {
        if (!signal.aborted) { busy = undefined; controls(); }
      }
    }, { signal });

    async function apply() {
      busy = 'save';
      controls();
      setText(status, message('chat.saving'));
      try {
        const result = await request(gatewaySettingsPath + '/save', { data: { ...draft(), ...(alias.value && { alias: alias.value }) } });
        pendingDraft = undefined;
        initial = undefined;
        void reloadAfterRestart(result, 'check');
        if (signal.aborted) return;
        key.value = '';
        setText(status, message('gateway.restarting'));
      } catch (error) {
        if (signal.aborted) return;
        busy = undefined;
        controls();
        setText(status, errorText(error));
      }
    }
    save.addEventListener('click', () => { if (!save.disabled) void apply(); }, { signal });

    try {
      const state = await request(gatewaySettingsPath, { signal });
      if (signal.aborted) return;
      if (!state.url && !pendingDraft) {
        setText(status, message('gateway.detecting'));
        detecting ??= request(gatewaySettingsPath + '/detect', { data: { automatic: true } }).then((result) => {
          if (result.state === 'restarting') void reloadAfterRestart(result, 'applied');
          return result.state === 'restarting';
        }).catch(() => false).finally(() => { detecting = undefined; });
        if (await detecting || signal.aborted) return;
        setText(status, '');
      }
      initial = state;
      usingRemote = Boolean(pendingDraft?.savedRemote && initial.savedRemoteUrl);
      address.value = usingRemote ? initial.savedRemoteUrl : pendingDraft?.url ?? initial.url ?? '';
      key.value = pendingDraft?.key ?? '';
      editingKey = pendingDraft?.key !== undefined;
    } catch (error) {
      if (!signal.aborted) setText(status, errorText(error));
    } finally {
      if (!signal.aborted) { busy = undefined; controls(); }
    }
  });
}

/**
 * "Detect local gateway": finds an installed gateway on this computer (handoff file, gateway homes, a LiteLLM process
 * or scheduled task), stores its address and key without showing the key, and restarts OEP.
 */
export function bindGatewayDetect(buttonId, statusId, data = {}) {
  const button = document.getElementById(buttonId);
  const status = document.getElementById(statusId);
  if (!button || !status) return;
  button.addEventListener('click', async () => {
    if (button.disabled) return;
    button.disabled = true;
    setText(status, message('gateway.detecting'));
    try {
      const result = await request(gatewaySettingsPath + '/detect', { data });
      if (result.state === 'restarting') {
        setText(status, message('gateway.detect-found'));
        void reloadAfterRestart(result, 'applied');
        return;
      }
      setText(status, result.result === 'existing-kept' ? message('gateway.detect-existing-kept') :
        handoffMessages.get(result.result) ?? message('gateway.detect-not-found'));
      button.disabled = false;
    } catch (error) {
      setText(status, errorText(error));
      button.disabled = false;
    }
  });
}

export function bindGatewaySearch(refreshPath) {
  const find = id => document.getElementById(id);
  const select = find('gateway-search-default');
  const save = find('gateway-search-save');
  const refresh = find('gateway-search-refresh');
  const status = find('gateway-search-status');
  let saved = null;
  let busy = false;

  function controls() {
    refresh.disabled = busy;
    select.disabled = busy || select.options.length < 2;
    save.disabled = busy || (select.value || null) === saved;
  }
  async function load(data, refreshActive = false) {
    if (busy) return;
    busy = true;
    controls();
    setText(status, message('web.loading-tools'));
    try {
      const { tools, selected, available } = await request(gatewaySettingsPath + '/search', { data });
      saved = tools.includes(selected) ? selected : null;
      select.replaceChildren(optionText(message('web.pick-tool'), ''), ...tools.map(tool => optionText(tool, tool)));
      select.value = saved ?? '';
      setText(status, !available ? message('web.discovery-unavailable') : !tools.length ? message('web.no-tools') :
        data ? message('web.default-saved') : !saved ? message('web.select-default') : '');
    } catch (error) { setText(status, errorText(error)); }
    finally {
      busy = false;
      controls();
      if (refreshActive) refreshPath();
    }
  }
  find('gateway-search-settings').addEventListener('submit', event => {
    event.preventDefault();
    if (!save.disabled) void load({ tool: select.value || null }, true);
  });
  select.addEventListener('change', controls);
  refresh.addEventListener('click', () => void load(undefined, true));
  return () => void load();
}

export function searchIssueText(issue) {
  switch (issue) {
    case 'edge-missing': return message('web.browser-unavailable');
    case 'engine-blocked': return message('web.engine-blocked');
    case 'consent': return message('web.search-consent');
    case 'challenge': return message('web.search-challenge');
    case 'redirect-blocked': return message('web.search-redirect');
    case 'layout': return message('web.search-layout');
    case 'timeout': return message('web.search-timeout');
    case 'network': return message('web.search-network');
    case 'engine-http': return message('web.search-engine-http');
    case 'proxy-unreachable': return message('web.network-proxy-unreachable');
    case 'proxy-auth': return message('web.network-proxy-auth');
    case 'proxy-blocked': return message('web.network-proxy-blocked');
    case 'proxy-upstream': return message('web.network-proxy-upstream');
    case 'dns': return message('web.network-dns');
    case 'rate-limit': return message('web.rate-limit');
    case 'gateway-unavailable': return message('web.gateway-unavailable');
    case 'no-results': return message('web.no-results');
    case 'searxng-unavailable': return message('web.searxng-unavailable');
    default: return message('web.browser-unreachable');
  }
}

const searchEngines = { bing: 'Bing', duckduckgo: 'DuckDuckGo', google: 'Google', searxng: 'SearXNG', gateway: 'Gateway' };

export function searchFallbackText({ from, to, reason }, succeeded) {
  const params = { from: searchEngines[from], to: searchEngines[to], reason };
  return succeeded ? message('web.fallback-success', params) : message('web.fallback-failed', params);
}

function searxngStateText({ state, error = '' }) {
  switch (state) {
    case 'running': return message('web.searxng-state-running');
    case 'starting': return message('web.searxng-state-starting');
    case 'failed': return message('web.searxng-state-failed', { error });
    default: return message('web.searxng-state-stopped');
  }
}

export function bindBrowserSearch() {
  const find = id => document.getElementById(id);
  const select = find('browser-search-engine');
  const order = find('browser-search-fallback');
  const save = find('browser-search-save');
  const status = find('browser-search-status');
  const privacy = find('browser-search-privacy');
  const path = find('active-search-path');
  const test = find('test-search');
  const testStatus = find('test-search-status');
  const searxng = find('searxng-fallback');
  const searxngTest = find('searxng-test');
  const searxngStatus = find('searxng-status');
  const api = '/api/settings/model/search';
  let saved;
  let local;
  let checking = false;
  let busy = false;
  let testing = false;
  let refreshPending = false;

  function controls() {
    order.disabled = select.disabled = busy || saved === undefined;
    searxng.disabled = select.disabled || !local?.available;
    searxngTest.disabled = busy || checking || !local?.available || !searxng.checked;
    save.disabled = select.disabled || select.value === saved.engine && order.value === saved.fallbackOrder &&
      (searxng.disabled || searxng.checked === saved.searxng);
    test.disabled = busy || testing || saved === undefined;
    if (saved) {
      const { engine, fallbackOrder } = saved;
      const fallback = engine !== fallbackOrder ? fallbackOrder : engine === 'bing' ? 'duckduckgo' : 'bing';
      setText(privacy, joinText([
        message('web.browser-privacy', { engine: searchEngines[engine], fallback: searchEngines[fallback] }),
        select.value === 'google' ? message('web.google-warning') : '',
      ], ' '));
    }
  }
  async function load(data) {
    if (busy) {
      if (!data) refreshPending = true;
      return;
    }
    busy = true;
    controls();
    try {
      const { engine, fallbackOrder, available, provider, searxng: searxngState } = await request(api, { data });
      saved = { engine, fallbackOrder, searxng: Boolean(searxngState?.enabled) };
      select.value = engine;
      order.value = fallbackOrder;
      showSearxng(searxngState);
      const label = searchEngines[engine];
      setText(status, !available ? message('web.browser-unavailable') : data ? message('web.browser-saved') : '');
      setText(path, !provider ? message('web.active-unavailable') : provider.kind === 'gateway'
        ? message('web.active-gateway', { tool: provider.selected }) : message('web.active-browser', { engine: label }));
      if (data && !testing) setText(testStatus, '');
    } catch (error) { setText(status, errorText(error)); }
    finally {
      busy = false;
      controls();
      if (refreshPending) {
        refreshPending = false;
        void load();
      }
    }
  }
  function showSearxng(status, extra) {
    local = status;
    searxng.checked = Boolean(status?.enabled);
    const state = !status?.available ? message('web.searxng-state-unavailable') : !status.enabled ? message('web.searxng-off') :
      searxngStateText(status);
    setText(searxngStatus, joinText([state, status?.unresponsive?.length ?
      message('web.searxng-unresponsive', { engines: status.unresponsive.join(', ') }) : '', extra ?? ''], ' '));
  }
  select.addEventListener('change', controls);
  order.addEventListener('change', controls);
  searxng.addEventListener('change', controls);
  find('browser-search-settings').addEventListener('submit', event => {
    event.preventDefault();
    if (!save.disabled) void load({ engine: select.value, fallbackOrder: order.value, ...(!searxng.disabled && { searxng: searxng.checked }) });
  });
  searxngTest.addEventListener('click', async () => {
    if (searxngTest.disabled) return;
    checking = true;
    controls();
    setText(searxngStatus, message('web.searxng-state-starting'));
    try {
      const { count, issue, searxng: status } = await request(api + '/searxng-test', { data: {} });
      showSearxng(status, issue ? () => `${searchIssueText(issue)()} (${issue})` : message('web.test-count', { count }));
    } catch (error) { setText(searxngStatus, errorText(error)); }
    finally { checking = false; controls(); }
  });
  test.addEventListener('click', async () => {
    if (test.disabled) return;
    testing = true;
    controls();
    setText(testStatus, message('web.testing-search'));
    try {
      const { count, issue, searchFallback } = await request(api + '/test', { data: {} });
      const outcome = issue ? () => `${searchIssueText(issue)()} (${issue})` : message('web.test-count', { count });
      setText(testStatus, joinText([outcome, searchFallback && searchFallbackText(searchFallback, !issue)], ' '));
    } catch (error) { setText(testStatus, errorText(error)); }
    finally { testing = false; controls(); }
  });
  return () => void load();
}

export function bindWebLookupAudit() {
  const find = id => document.getElementById(id);
  const view = find('web-lookup-audit');
  const refresh = find('web-audit-refresh');
  const more = find('web-audit-more');
  const status = find('web-audit-status');
  const list = find('web-audit-entries');
  let next = null;
  let busy = false;
  async function load(before = null) {
    if (busy) return;
    busy = refresh.disabled = more.disabled = true;
    setText(status, message('web.loading-audit'));
    try {
      const { entries, next: cursor } = await request('/api/settings/web-audit', { data: { before } });
      const rows = entries.map(({ name, assistant, kind, target, time }) => {
        const row = document.createElement('tr');
        for (const value of [() => formatDate(time, { dateStyle: 'medium', timeStyle: 'medium' }),
          name || (assistant === 'settings:search-test' ? message('web.test-search') :
            assistant === 'main' ? message('agents.main') : assistant === 'bi' ? message('agents.bi') : assistant),
          message(kind === 'read' ? 'web.read' : 'web.search'), target]) {
          setText(row.insertCell(), value);
        }
        return row;
      });
      if (before === null) list.replaceChildren();
      list.append(...rows);
      next = cursor;
      more.hidden = next === null;
      find('web-audit-table').hidden = !list.children.length;
      setText(status, list.children.length ? '' : message('web.no-audit'));
    } catch (error) { setText(status, errorText(error)); }
    finally { busy = refresh.disabled = more.disabled = false; }
  }
  view.addEventListener('toggle', () => { if (view.open) void load(); });
  refresh.addEventListener('click', () => void load());
  more.addEventListener('click', () => { if (next !== null) void load(next); });
}
