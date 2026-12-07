import { errorText, request } from './api.js';
import { formatNumber, message, resolveText, setAttribute, setText } from './i18n.js';
import { providerLogo } from './provider-logos.js';

const effortLabels = {
  none: message('modelPicker.effort.none'), minimal: message('modelPicker.effort.minimal'),
  low: message('modelPicker.effort.low'), medium: message('modelPicker.effort.medium'),
  high: message('modelPicker.effort.high'), xhigh: message('modelPicker.effort.xhigh'), max: message('modelPicker.effort.max'),
};
export const effortLabel = level => effortLabels[level];
const defaultLabel = message('modelPicker.automatic');
const unavailableLabel = provider => provider.id === 'gateway' ? message('modelPicker.gatewayOffline') :
  message('modelPicker.signIn', { provider: provider.name });

function button(label) {
  const item = document.createElement('button');
  item.type = 'button';
  setText(item, label);
  return item;
}

export function bindModelPicker(trigger, choose) {
  const find = id => document.getElementById('model-picker-' + id);
  const panel = document.getElementById('model-picker');
  const rail = find('providers');
  const search = find('search');
  const list = find('list');
  const hint = find('hint');
  const efforts = find('efforts');
  const effortList = find('effort-list');
  let providers = [];
  let selected;
  let tab;
  let favorites = [];
  let visible = [];
  let choosing = false;
  let favoriteBusy = false;
  let favoriteGeneration = 0;
  let problem;

  const shown = () => panel.matches(':popover-open');
  const isFavorite = ({ provider, id }) => favorites.some(item => item.provider === provider && item.model === id);
  const modelRows = provider => (provider.models ?? []).map(entry => ({ ...entry, provider: provider.id,
    providerName: provider.name, disabled: !provider.available, label: entry.label ?? entry.name ?? entry.id ?? defaultLabel }));
  function position() {
    const gap = 8;
    const rect = trigger.getBoundingClientRect();
    const above = rect.top - 2 * gap;
    const below = innerHeight - rect.bottom - 2 * gap;
    const top = below > above;
    panel.style.setProperty('--picker-height', `${Math.max(100, Math.floor(top ? below : above))}px`);
    panel.style.left = `${Math.max(gap, Math.min(rect.left, innerWidth - panel.offsetWidth - gap))}px`;
    panel.style.top = top ? `${rect.bottom + gap}px` : 'auto';
    panel.style.bottom = top ? 'auto' : `${innerHeight - rect.top + gap}px`;
  }

  function renderRail() {
    const entries = [{ id: 'favorites', name: message('modelPicker.favorites'), available: true }, ...providers];
    rail.replaceChildren(...entries.map(provider => {
      const name = provider.available && !provider.offline ? provider.name : unavailableLabel(provider);
      const mark = provider.id === 'favorites' ? '★' : provider.id === 'gateway' ? '◇' : resolveText(provider.name).slice(0, 1);
      const item = button(mark);
      const logo = providerLogo(provider.id);
      if (logo) item.replaceChildren(logo);
      setAttribute(item, 'aria-label', name);
      setAttribute(item, 'title', name);
      item.dataset.modelProvider = provider.id;
      item.toggleAttribute('data-offline', Boolean(provider.offline));
      item.setAttribute('aria-pressed', String(tab === provider.id));
      if (!provider.available) item.setAttribute('aria-disabled', 'true');
      item.addEventListener('click', () => {
        if (!provider.available) {
          problem = name;
          renderHint();
          return;
        }
        problem = undefined;
        tab = provider.id;
        search.value = '';
        render();
        search.focus();
      });
      return item;
    }));
  }

  async function select(row, effort) {
    if (choosing || row.disabled) return;
    choosing = true;
    try {
      const selection = { provider: row.provider, model: row.id, ...(effort && { effort }) };
      if (await choose(selection)) {
        selected = selection;
        if (!row.efforts?.length) close(true);
      }
    } finally { choosing = false; }
  }

  function selectModel(row) {
    return select(row, selected?.provider === row.provider && selected.model === row.id ? selected.effort : undefined);
  }

  async function star(row, control) {
    if (favoriteBusy) return;
    favoriteBusy = true;
    favoriteGeneration++;
    const favorite = !isFavorite(row);
    try {
      favorites = await request('/api/model-favorites', { data: { provider: row.provider, model: row.id, favorite } });
      if (tab === 'favorites') { renderList(); search.focus(); }
      else renderStar(row, control);
    } catch (error) { problem = errorText(error); renderHint(); }
    finally { favoriteBusy = false; }
  }

  function renderStar(row, control) {
    const favorite = isFavorite(row);
    const text = favorite ? message('modelPicker.removeFavorite', { model: row.label }) :
      message('modelPicker.addFavorite', { model: row.label });
    setText(control, favorite ? '★' : '☆');
    setAttribute(control, 'aria-label', text);
    setAttribute(control, 'title', text);
    control.setAttribute('aria-pressed', String(favorite));
  }

  function renderHint() {
    const provider = providers.find(item => item.id === tab);
    const text = problem ?? (provider?.offline ? unavailableLabel(provider) : !visible.length ? provider && !provider.available ? unavailableLabel(provider) :
      message('modelPicker.noModels') : undefined);
    hint.hidden = !text;
    setText(hint, text ?? '');
  }

  function renderList() {
    const query = search.value.trim().toLocaleLowerCase();
    const candidates = tab === 'favorites' ? providers.flatMap(modelRows).filter(isFavorite) :
      providers.filter(provider => provider.id === tab).flatMap(modelRows);
    visible = candidates.filter(row => [row.id, resolveText(row.label), resolveText(row.providerName)]
      .some(value => value?.toLocaleLowerCase().includes(query)));
    list.replaceChildren(...visible.map((row, index) => {
      const item = document.createElement('li');
      const choice = button(row.label);
      choice.dataset.modelChoice = row.id ?? '';
      choice.dataset.modelSource = row.provider;
      choice.setAttribute('data-ui-content', '');
      choice.disabled = row.disabled;
      choice.setAttribute('aria-pressed', String(selected?.provider === row.provider && selected?.model === row.id));
      if (tab === 'favorites') {
        const provider = document.createElement('small');
        setText(provider, row.providerName);
        choice.append(provider);
      }
      if (row.note) {
        const annotation = document.createElement('small');
        annotation.className = 'model-annotation';
        setText(annotation, row.note);
        choice.append(annotation);
      }
      if (index < 9 && !row.disabled) {
        const shortcut = document.createElement('kbd');
        setText(shortcut, formatNumber(index + 1));
        shortcut.setAttribute('aria-hidden', 'true');
        choice.setAttribute('aria-keyshortcuts', `Control+${index + 1}`);
        choice.append(shortcut);
      }
      choice.addEventListener('click', () => void selectModel(row));
      item.append(choice);
      if (row.id) {
        const favorite = button('');
        favorite.dataset.modelFavorite = row.id;
        renderStar(row, favorite);
        favorite.disabled = row.disabled;
        favorite.addEventListener('click', () => void star(row, favorite));
        item.append(favorite);
      }
      return item;
    }));
    renderHint();
  }

  function renderEfforts(row, chosen) {
    efforts.hidden = !row?.efforts?.length || row.disabled;
    effortList.replaceChildren(...(!row?.efforts?.length ? [] : [undefined, ...row.efforts]).map(level => {
      const item = button(level ? effortLabel(level) : defaultLabel);
      item.dataset.effort = level ?? 'default';
      item.setAttribute('aria-pressed', String(level === chosen));
      item.addEventListener('click', () => void select(row, level));
      return item;
    }));
  }

  function render() {
    const focused = panel.contains(document.activeElement) ? document.activeElement.dataset : {};
    renderRail();
    renderList();
    const provider = providers.find(item => item.id === selected?.provider);
    renderEfforts(provider && modelRows(provider).find(item => item.id === selected?.model), selected?.effort);
    for (const [key, value] of [['effort', focused.effort], ['model-choice', focused.modelChoice],
      ['model-favorite', focused.modelFavorite], ['model-provider', focused.modelProvider]]) {
      if (value !== undefined) panel.querySelector(`[data-${key}="${CSS.escape(value)}"]`)?.focus();
    }
    if (shown()) position();
  }

  function close(focus = false) {
    if (shown()) panel.hidePopover();
    if (focus && !trigger.disabled) trigger.focus();
  }

  trigger.addEventListener('click', () => {
    if (shown()) { close(true); return; }
    tab = providers.find(provider => provider.id === selected?.provider && provider.available)?.id ??
      providers.find(provider => provider.available)?.id ?? 'favorites';
    search.value = '';
    problem = undefined;
    panel.showPopover();
    render();
    search.focus();
    const requestGeneration = favoriteGeneration;
    void request('/api/model-favorites').then(saved => {
      if (favoriteBusy || requestGeneration !== favoriteGeneration) return;
      favorites = saved;
      if (shown() && document.activeElement === search) renderList();
    }).catch(() => {});
  });
  panel.addEventListener('toggle', () => trigger.setAttribute('aria-expanded', String(shown())));
  search.addEventListener('input', renderList);
  panel.addEventListener('keydown', event => {
    if (event.key === 'Escape') { event.preventDefault(); close(true); return; }
    if (event.isComposing || event.altKey || event.metaKey || event.shiftKey) return;
    if (event.ctrlKey && /^[1-9]$/.test(event.key)) {
      const row = visible[Number(event.key) - 1];
      if (row && !row.disabled) { event.preventDefault(); event.stopPropagation(); void selectModel(row); }
    } else if (!event.ctrlKey && (event.key === 'ArrowDown' || event.key === 'ArrowUp') &&
        (event.target === search || list.contains(event.target))) {
      const choices = Array.from(list.querySelectorAll('[data-model-choice]:enabled'));
      if (!choices.length) return;
      event.preventDefault();
      const forward = event.key === 'ArrowDown';
      const index = choices.indexOf(event.target.closest('li')?.querySelector('[data-model-choice]'));
      if (index === -1) choices[forward ? 0 : choices.length - 1].focus();
      else if (!forward && index === 0) search.focus();
      else choices[Math.min(choices.length - 1, index + (forward ? 1 : -1))].focus();
    }
  });
  window.addEventListener('resize', () => { if (shown()) position(); });

  return {
    close,
    update(nextProviders, selection) {
      providers = nextProviders;
      selected = selection;
      if (shown()) render();
    },
  };
}
