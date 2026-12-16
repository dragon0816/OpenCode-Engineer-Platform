// New items that need the owner: numeric badges in the left navigation, the 「新訊息」 button in
// the top bar and its list. Everything reads GET /api/attention, polled every 20 seconds.
import { formatDate, getLocale, message, setAttribute, setText } from './i18n.js';
import { request } from './api.js';

const pollInterval = 20_000;
const hashKey = 'attention';

function element(tag, className, text) {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text !== undefined) setText(node, text);
  return node;
}

function localized(value) {
  if (typeof value === 'string') return value;
  if (!value || typeof value !== 'object') return '';
  return value[getLocale()] ?? value.en ?? Object.values(value)[0] ?? '';
}

const pluginPattern = /^[a-z][a-z\d-]{0,29}(?:\.[a-z][a-z\d-]{0,29}){1,3}$/;
const uuidPattern = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/;
const namePattern = /^[a-z\d_-]{1,80}$/;

// The desktop shell opens an item with #attention=<target as JSON>. Only known shapes are accepted.
export function attentionTarget(hash) {
  const raw = new URLSearchParams(String(hash).replace(/^#/, '')).get(hashKey);
  if (!raw) return;
  let target;
  try { target = JSON.parse(raw); }
  catch { return; }
  if (!target || typeof target !== 'object' || Array.isArray(target)) return;
  const keys = Object.keys(target).sort().join();
  if (target.view === 'review' && keys === 'view') return { view: 'review' };
  if (target.view === 'plugin' && keys === 'plugin,view' && pluginPattern.test(target.plugin)) {
    return { view: 'plugin', plugin: target.plugin };
  }
  // The Applications rename: the same page under its new name, accepted for one release.
  if (target.view === 'application' && keys === 'application,view' && pluginPattern.test(target.application)) {
    return { view: 'plugin', plugin: target.application };
  }
  if (target.view === 'capabilities' && target.tab === 'workflows' && (keys === 'tab,view' ||
      keys === 'tab,view,workflow' && typeof target.workflow === 'string' && target.workflow.length <= 200)) {
    return { view: 'capabilities', tab: 'workflows', ...(target.workflow && { workflow: target.workflow }) };
  }
  if (target.view === 'session' && keys === 'assistant,session,view,workspace' && uuidPattern.test(target.session) &&
      namePattern.test(target.assistant) && namePattern.test(target.workspace)) {
    return { view: 'session', session: target.session, assistant: target.assistant, workspace: target.workspace };
  }
}

// Settings → 外觀 → 通知: badge and desktop notification switches, saved as soon as they change.
function settingsForm() {
  const form = element('form', 'settings-group');
  form.id = 'attention-settings';
  form.setAttribute('aria-labelledby', 'attention-settings-title');
  const title = element('h3', undefined, message('attention.settings-title'));
  title.id = 'attention-settings-title';
  const checkbox = (name, text) => {
    const label = element('label');
    const input = element('input');
    input.type = 'checkbox';
    input.name = name;
    input.checked = true;
    input.disabled = true;
    label.append(input, ' ', element('span', undefined, text));
    return { label, input };
  };
  const badges = checkbox('badges', message('attention.badges-toggle'));
  const desktop = checkbox('desktop', message('attention.desktop-toggle'));
  const help = element('p', 'settings-help', message('attention.desktop-help'));
  help.id = 'attention-desktop-help';
  desktop.input.setAttribute('aria-describedby', help.id);
  const status = element('p');
  status.setAttribute('role', 'status');
  form.append(title, element('p', 'settings-help', message('attention.settings-help')), badges.label, desktop.label, help, status);
  form.addEventListener('submit', (event) => event.preventDefault());
  document.getElementById('settings-appearance')?.append(form);
  return { form, badges: badges.input, desktop: desktop.input, status };
}

const kindText = {
  'knowledge-review': (values) => message('attention.kind.knowledge-review', values),
  'business-card': (values) => message('attention.kind.business-card', values),
  'capability-draft': (values) => message('attention.kind.capability-draft', values),
  'scheduled-approval': (values) => message('attention.kind.scheduled-approval', values),
  'workflow-checkpoint': (values) => message('attention.kind.workflow-checkpoint', values),
  'chat-proposal': () => message('chatProposal.review_required'),
  'helper-path-request': () => message('attention.kind.helper-path-request'),
  'agent-path-request': () => message('attention.kind.agent-path-request'),
  'agent-command-request': () => message('attention.kind.agent-command-request'),
  'plugin-event': (values) => message('attention.kind.plugin-event', values),
  'plugin-important': (values) => message('attention.kind.plugin-important', values),
  'plugin-failed': (values) => message('attention.kind.plugin-failed', values),
};

// Names follow the language picker, like every other bound text.
function itemText(item, plugins) {
  const subject = () => localized(item.subject);
  const plugin = () => item.plugin ? localized(plugins[item.plugin]?.name) || item.plugin : '';
  return (kindText[item.kind] ?? kindText['plugin-event'])({ subject, plugin });
}

export function bindAttention({ open }) {
  const identity = document.querySelector('.top-identity');
  const container = element('div', 'attention');
  container.id = 'attention';
  const toggle = element('button', 'attention-toggle');
  toggle.id = 'attention-toggle';
  toggle.type = 'button';
  toggle.setAttribute('aria-expanded', 'false');
  toggle.setAttribute('aria-controls', 'attention-panel');
  toggle.innerHTML = '<svg aria-hidden="true" viewBox="0 0 24 24"><path d="M6 17V11a6 6 0 0 1 12 0v6l2 2H4zm4 3h4"/></svg>';
  const label = element('span', 'attention-label', message('attention.title'));
  const count = element('span', 'attention-count');
  count.setAttribute('aria-hidden', 'true');
  count.hidden = true;
  toggle.append(label, count);
  const panel = element('section', 'attention-panel');
  panel.id = 'attention-panel';
  panel.hidden = true;
  panel.setAttribute('aria-labelledby', 'attention-panel-title');
  const heading = element('h2', undefined, message('attention.title'));
  heading.id = 'attention-panel-title';
  heading.tabIndex = -1;
  const list = element('ul', 'attention-list');
  const empty = element('p', 'attention-empty', message('attention.empty'));
  panel.append(heading, list, empty);
  container.append(toggle, panel);
  identity.append(container);
  const live = element('p', 'attention-live');
  live.id = 'attention-live';
  live.setAttribute('aria-live', 'polite');
  live.setAttribute('role', 'status');
  document.body.append(live);
  setAttribute(toggle, 'aria-label', message('attention.toggle-none'));
  const settings = settingsForm();

  let summary;
  let timer;
  let announced;
  let inflight;

  function badge(host, counts, key) {
    if (!host) return;
    let node = host.querySelector(':scope > .attention-badge');
    const unseen = counts?.unseen ?? 0;
    if (!unseen || summary?.settings.badges === false) {
      node?.remove();
      return;
    }
    if (!node) {
      node = element('span', 'attention-badge');
      node.dataset.attentionBadge = key;
      const number = element('span');
      number.setAttribute('aria-hidden', 'true');
      node.append(number, element('span', 'attention-hidden'));
      host.append(node);
    }
    const important = counts.important > 0;
    node.toggleAttribute('data-important', important);
    setText(node.firstChild, unseen > 99 ? '99+' : String(unseen));
    setText(node.lastChild, important ? message('attention.badge-important', { count: unseen }) : message('attention.badge', { count: unseen }));
  }

  function applyBadges() {
    if (!summary) return;
    const scopes = summary.scopes ?? {};
    badge(document.getElementById('open-review'), scopes.review, 'review');
    badge(document.getElementById('open-capabilities'), scopes.capabilities, 'capabilities');
    badge(document.querySelector('#rail-plugins > summary'), summary.groups.plugins, 'plugins');
    for (const entry of document.querySelectorAll('[data-plugin-id]')) {
      badge(entry, summary.plugins[entry.dataset.pluginId], 'plugin');
    }
    for (const heading of document.querySelectorAll('[data-plugin-mailbox] > h3')) {
      badge(heading, summary.plugins[heading.parentElement.dataset.pluginMailbox], 'mailbox');
    }
  }

  function renderList() {
    list.replaceChildren(...summary.items.map((item) => {
      const row = element('li');
      row.toggleAttribute('data-unseen', item.unseen);
      row.toggleAttribute('data-important', item.important);
      const entry = element('button');
      entry.type = 'button';
      entry.dataset.attentionItem = item.id;
      const flags = element('span', 'attention-flags');
      if (item.unseen) flags.append(element('span', 'attention-flag', message('attention.new')));
      if (item.important) flags.append(element('span', 'attention-flag', message('attention.important')));
      entry.append(element('span', 'attention-text', itemText(item, summary.plugins)), flags,
        element('small', undefined, formatDate(item.at, { dateStyle: 'short', timeStyle: 'short' })));
      entry.addEventListener('click', () => {
        close(false);
        void visit(item.scope, true);
        open(item.target, toggle);
      });
      row.append(entry);
      return row;
    }));
    empty.hidden = summary.items.length > 0;
  }

  function apply(next) {
    const previous = summary;
    summary = next;
    if (!settings.form.contains(document.activeElement) || settings.badges.disabled) {
      settings.badges.checked = next.settings.badges !== false;
      settings.desktop.checked = next.settings.desktop !== false;
    }
    settings.badges.disabled = settings.desktop.disabled = false;
    const unseen = next.total;
    const showCount = unseen > 0 && next.settings.badges !== false;
    count.hidden = !showCount;
    count.textContent = unseen > 99 ? '99+' : String(unseen);
    toggle.toggleAttribute('data-important', next.important > 0);
    toggle.toggleAttribute('data-unseen', unseen > 0);
    setAttribute(toggle, 'aria-label', unseen ? message('attention.toggle', { count: unseen }) : message('attention.toggle-none'));
    applyBadges();
    renderList();
    // Announce only when the number of new items grows, not on every refresh.
    if (previous && unseen > (announced ?? previous.total)) {
      setText(live, next.important ? message('attention.announce-important', { count: unseen, important: next.important }) :
        message('attention.announce', { count: unseen }));
    }
    announced = unseen;
    document.dispatchEvent(new CustomEvent('oep:attention', { detail: next }));
  }

  async function refresh() {
    if (inflight) return inflight;
    inflight = request('/api/attention').then(apply, () => {}).finally(() => { inflight = undefined; });
    return inflight;
  }

  // Opening a page clears its badge. Requests are sent only when the page has new items.
  async function visit(scope, force = false) {
    if (!force && !summary?.scopes?.[scope]?.unseen) return;
    try { apply(await request('/api/attention/seen', { data: { scope } })); }
    catch { /* The next refresh shows the current state. */ }
  }

  function close(focus = true) {
    if (panel.hidden) return;
    panel.hidden = true;
    toggle.setAttribute('aria-expanded', 'false');
    if (focus) toggle.focus();
  }

  settings.form.addEventListener('change', async () => {
    const data = { badges: settings.badges.checked, desktop: settings.desktop.checked };
    settings.status.textContent = '';
    try {
      apply(await request('/api/attention/settings', { data }));
      setText(settings.status, message('attention.saved'));
    } catch {
      setText(settings.status, message('attention.save-failed'));
      await refresh();
      settings.badges.checked = summary?.settings.badges !== false;
      settings.desktop.checked = summary?.settings.desktop !== false;
    }
  });

  toggle.addEventListener('click', () => {
    if (!panel.hidden) return close();
    // On a phone the list spans the screen just below the button.
    panel.style.setProperty('--attention-top', Math.round(toggle.getBoundingClientRect().bottom + 8) + 'px');
    panel.hidden = false;
    toggle.setAttribute('aria-expanded', 'true');
    void refresh();
    heading.focus();
  });
  container.addEventListener('keydown', (event) => {
    if (event.key !== 'Escape' || panel.hidden) return;
    event.preventDefault();
    event.stopPropagation();
    close();
  });
  document.addEventListener('pointerdown', (event) => {
    if (!panel.hidden && !container.contains(event.target)) close(false);
  });
  container.addEventListener('focusout', (event) => {
    if (!panel.hidden && event.relatedTarget && !container.contains(event.relatedTarget)) close(false);
  });
  // Plugin navigation and cards are rebuilt on refresh; put their badges back.
  const observer = new MutationObserver(() => applyBadges());
  for (const id of ['plugin-navigation', 'plugins-list', 'plugin-page-actions']) {
    const node = document.getElementById(id);
    if (node) observer.observe(node, { childList: true });
  }
  document.addEventListener('oep:plugin-opened', (event) => void visit('plugin:' + event.detail));
  document.getElementById('open-review')?.addEventListener('click', () => void visit('review'));
  document.getElementById('open-capabilities')?.addEventListener('click', () => void visit('capabilities'));
  document.addEventListener('visibilitychange', () => { if (!document.hidden) void refresh(); });
  window.addEventListener('hashchange', () => {
    const target = attentionTarget(location.hash);
    if (!target) return;
    history.replaceState(null, '', '/');
    open(target, toggle);
  });

  return {
    connect() {
      void refresh();
      clearInterval(timer);
      timer = setInterval(() => { if (!document.hidden) void refresh(); }, pollInterval);
    },
    stop() { clearInterval(timer); },
    refresh,
    visit,
    show: (target) => open(target, toggle),
  };
}
