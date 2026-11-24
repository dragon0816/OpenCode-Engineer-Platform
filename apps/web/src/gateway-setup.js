import { errorText, request, RequestError } from './api.js';
import { getLocale, message, optionText, setLocale, setText, textNode } from './i18n.js';

export function bindGatewaySetup(state) {
  const find = (id) => document.getElementById(id);
  const dialog = find('gateway-setup');
  const address = find('gateway-url');
  const key = find('gateway-key');
  const models = find('gateway-models');
  const options = find('gateway-model-options');
  const defaultModel = find('gateway-default');
  const status = find('gateway-status');
  const setup = find('open-gateway-setup');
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
    address.value = key.value = '';
    language.value = getLocale();
    setText(status, saved ? message('gateway.saved') : '');
    dialog.showModal();
  }

  async function perform(action, progress) {
    if (busy || restarting) return;
    busy = true;
    controls();
    setText(status, progress);
    try { await action(); }
    catch (error) { setText(status, errorText(error)); }
    finally { busy = restarting; controls(); }
  }

  async function restartOep() {
    await request('/api/settings/model/restart', { data: {} });
    restarting = true;
    setText(status, message('gateway.restarting'));
  }

  const connection = () => ({ url: address.value.trim(), key: key.value });
  dialog.addEventListener('cancel', (event) => event.preventDefault());
  setup.addEventListener('click', open);
  language.addEventListener('change', () => {
    setLocale(language.value);
    find('menu-locale').value = getLocale();
  });
  for (const field of [address, key]) field.addEventListener('input', () => { resetModels(); setText(status, ''); });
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
  setup.hidden = !state;
  if (state === 'required' || saved) open();
}

const gatewaySettingsPath = '/api/settings/model/gateway';
const gatewayApplyCookie = 'oep-gateway-applied';
const overridable = new Set(['denied', 'unreachable', 'tls', 'redirect', 'models', 'completion'].map((code) => 'gateway-setup-' + code));

function gatewayApplyMarker() {
  return document.cookie.split('; ').find((item) => item.startsWith(gatewayApplyCookie + '='))?.slice(gatewayApplyCookie.length + 1);
}

function writeGatewayApplyMarker(marker, age) {
  document.cookie = gatewayApplyCookie + '=' + marker + '; Path=/; Max-Age=' + age + '; SameSite=Strict';
}

export function confirmGatewayApply() {
  const [port, locale] = gatewayApplyMarker()?.split('.') ?? [];
  if (!/^\d+$/.test(port ?? '') || port === location.port || !['zh-TW', 'en'].includes(locale)) return false;
  writeGatewayApplyMarker('', 0);
  setLocale(locale);
  return true;
}

export function bindGatewaySettings(openPanel, closePanel) {
  const find = (id) => document.getElementById(id);
  const opener = find('open-gateway-settings');
  const editor = find('gateway-editor');
  opener.addEventListener('click', async () => {
    const { body, signal } = openPanel('gateway-settings', message('gateway.settings-title'), opener);
    if (body.contains(editor)) return;
    const address = find('gateway-editor-url');
    const key = find('gateway-editor-key');
    const replacement = find('gateway-editor-replacement');
    const replaceKey = find('gateway-editor-replace');
    const chooseDefault = find('gateway-editor-default-choice');
    const alias = find('gateway-editor-default');
    const status = find('gateway-editor-status');
    const warning = find('gateway-editor-warning');
    const test = find('gateway-editor-test');
    const save = find('gateway-editor-save');
    const force = find('gateway-editor-force');
    const cancel = find('gateway-editor-cancel');
    let initial;
    let busy = 'load';
    let tested;
    let failed = false;

    function draft() {
      const url = address.value.trim();
      return { ...(url !== (initial?.url ?? '') && { url }), ...(key.value && { key: key.value }) };
    }
    function controls() {
      for (const field of [address, key, replaceKey, alias, test]) field.disabled = Boolean(busy) || !initial;
      save.disabled = Boolean(busy) || !tested || !Object.keys(draft()).length || (tested.needsDefault && !alias.value);
      force.hidden = !failed || !Object.keys(draft()).length;
      force.disabled = Boolean(busy);
      warning.hidden = force.hidden;
      cancel.disabled = busy === 'save';
    }
    function resetTest() {
      tested = undefined;
      failed = false;
      chooseDefault.hidden = true;
      alias.replaceChildren();
    }

    address.value = key.value = '';
    setText(find('gateway-editor-key-status'), '');
    replacement.hidden = true;
    replaceKey.setAttribute('aria-expanded', 'false');
    resetTest();
    controls();
    setText(status, '');
    body.append(editor);
    signal.addEventListener('abort', () => {
      address.value = key.value = '';
      find('gateway-editor-home').append(editor);
    }, { once: true });
    cancel.addEventListener('click', () => closePanel('gateway-settings'), { signal });
    replaceKey.addEventListener('click', () => {
      replacement.hidden = false;
      replaceKey.setAttribute('aria-expanded', 'true');
      key.focus();
    }, { signal });
    for (const input of [address, key]) input.addEventListener('input', () => {
      resetTest();
      setText(status, '');
      controls();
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
        tested = result;
        if (result.needsDefault) {
          alias.replaceChildren(optionText(message('gateway.pick-model'), ''), ...result.models.map((id) => optionText(id, id)));
          chooseDefault.hidden = false;
        }
        setText(status, message('gateway.test-passed'));
      } catch (error) {
        if (signal.aborted) return;
        failed = overridable.has(error.detail?.code);
        setText(status, errorText(error));
      } finally {
        if (!signal.aborted) { busy = undefined; controls(); }
      }
    }, { signal });

    async function apply(override) {
      busy = 'save';
      controls();
      setText(status, message('chat.saving'));
      const marker = location.port + '.' + getLocale();
      writeGatewayApplyMarker(marker, 120);
      try {
        await request(gatewaySettingsPath + '/save', { data: { ...draft(), ...(override && { force: true }),
          ...(alias.value && { alias: alias.value }) } });
        if (signal.aborted) return;
        key.value = '';
        setText(status, message('tools.restarting-continue-in-the-oep-tab-that'));
      } catch (error) {
        if (error instanceof RequestError && gatewayApplyMarker() === marker) writeGatewayApplyMarker('', 0);
        if (signal.aborted) return;
        busy = undefined;
        if (error.detail?.code === 'gateway-setup-retest') resetTest();
        controls();
        setText(status, errorText(error));
      }
    }
    save.addEventListener('click', () => { if (!save.disabled) void apply(false); }, { signal });
    force.addEventListener('click', () => { if (!force.disabled && !force.hidden) void apply(true); }, { signal });

    try {
      initial = await request(gatewaySettingsPath, { signal });
      if (signal.aborted) return;
      address.value = initial.url ?? '';
      setText(find('gateway-editor-key-status'), initial.keyConfigured ? message('gateway.masked-key') : message('gateway.missing-key'));
    } catch (error) {
      if (!signal.aborted) setText(status, errorText(error));
    } finally {
      if (!signal.aborted) { busy = undefined; controls(); }
    }
  });
}
