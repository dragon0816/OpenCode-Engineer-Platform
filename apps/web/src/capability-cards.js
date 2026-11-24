// Interaction reference: dragon0816/agentic-engineering-platform@861d0c0ca0813073f3944d4aff88818980beff2a, src/host_runtime/web_page.py.
import { message, setText } from './i18n.js';

export function capabilityText(tag, text, className) {
  const node = document.createElement(tag);
  if (text !== undefined) setText(node, text);
  if (className) node.className = className;
  return node;
}

export function capabilityAction(text, run) {
  const button = capabilityText('button', text);
  button.type = 'button';
  button.addEventListener('click', run);
  return button;
}

export function nameFromSlug(name) {
  return name.replace(/[_.-]+/g, ' ').replace(/\b[a-z]/g, letter => letter.toUpperCase());
}

export function capabilityBadge(label, tone = 'neutral') {
  const badge = capabilityText('span', label, 'capability-badge');
  badge.dataset.tone = tone;
  return badge;
}

export function capabilityCard({ title, identity, description, badge, state }) {
  const card = capabilityText('li', undefined, 'capability-card');
  card.dataset.capabilityState = state;
  const header = capabilityText('div', undefined, 'capability-card-header');
  const heading = capabilityText('h3', title);
  heading.dataset.uiContent = '';
  header.append(heading, badge);
  card.append(header);
  if (description) {
    const text = capabilityText('p', description, 'capability-description');
    text.dataset.uiContent = '';
    card.append(text);
  }
  if (identity) {
    const text = capabilityText('small', identity, 'capability-identity');
    text.dataset.uiContent = '';
    card.append(text);
  }
  return card;
}

export function capabilityGroup(title, cards) {
  const group = capabilityText('li', undefined, 'capability-group');
  const list = capabilityText('ul', undefined, 'capability-cards');
  group.append(capabilityText('h2', title), list);
  list.append(...cards);
  return group;
}

export function bindCapabilitySearch(input, list, filter) {
  const empty = capabilityText(list.matches('ul') ? 'li' : 'p', message('capabilities.no-matches'), 'capability-empty');
  empty.setAttribute('role', 'status');
  const apply = () => {
    const query = input.value.trim().toLocaleLowerCase();
    const cards = [...list.querySelectorAll('[data-capability-state]')];
    let visible = 0;
    for (const card of cards) {
      const text = card.dataset.capabilitySearch ?? [...card.querySelectorAll('h3, h4, .capability-description, .capability-identity')]
        .map(node => node.textContent).join(' ');
      const group = card.closest('.capability-group')?.firstElementChild.textContent ?? '';
      card.hidden = (filter?.value && card.dataset.capabilityState !== filter.value) ||
        !(text + ' ' + group).toLocaleLowerCase().includes(query);
      if (!card.hidden) visible++;
    }
    for (const group of list.querySelectorAll('.capability-group')) {
      group.hidden = !group.querySelector('[data-capability-state]:not([hidden])');
    }
    empty.hidden = !cards.length || visible > 0;
    if (!empty.isConnected) list.append(empty);
  };
  input.addEventListener('input', apply);
  filter?.addEventListener('change', apply);
  const language = new MutationObserver(apply);
  language.observe(document.documentElement, { attributes: true, attributeFilter: ['lang'] });
  return apply;
}
