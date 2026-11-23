import { errorText, request } from './api.js';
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
