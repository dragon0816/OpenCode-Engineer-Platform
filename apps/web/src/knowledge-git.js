// Capabilities → Knowledge → 「發布方式」: offline package and Git publishing (LAN pilot), plus Git subscriptions.
import { errorText, request, sampleKnowledgeID, serverText } from './api.js';
import { formatDate, message, optionText, resolveText, setText } from './i18n.js';
import { agentName } from './agents.js';

const endpoint = '/api/capabilities/knowledge/git';
const imported = (id) => /^(?:oepkb|share)\//.test(id);

const editionStates = {
  committed: message('knowledge.git-edition-committed'),
  queued: message('knowledge.git-edition-queued'),
  published: message('knowledge.git-edition-published'),
  conflict: message('knowledge.git-edition-conflict'),
  failed: message('knowledge.git-edition-failed'),
  superseded: message('knowledge.git-edition-superseded'),
};
const subscriptionStates = {
  pending: message('knowledge.git-state-pending'),
  current: message('knowledge.git-state-current'),
  offline: message('knowledge.git-state-offline'),
  blocked: message('knowledge.git-state-blocked'),
  expired: message('knowledge.git-state-expired'),
};
const problems = {
  offline: message('knowledge.git-problem-offline'),
  auth: message('knowledge.git-problem-auth'),
  'not-found': message('knowledge.git-problem-not-found'),
  failed: message('knowledge.git-problem-failed'),
  rejected: message('knowledge.git-problem-rejected'),
  'remote-changed': message('knowledge.git-problem-remote-changed'),
  'git-missing': message('knowledge.git-problem-git-missing'),
  'knowledge-git-signature': message('knowledge.git-problem-signature'),
  'knowledge-git-invalid': message('knowledge.git-problem-invalid'),
  'knowledge-git-rollback': message('knowledge.git-problem-rollback'),
  'knowledge-git-confidential': message('knowledge.git-problem-confidential'),
};
const problem = (code) => problems[code] ?? serverText({ code }, message('knowledge.git-problem-failed'));

function element(tag, text, className) {
  const node = document.createElement(tag);
  if (text !== undefined) setText(node, text);
  if (className) node.className = className;
  return node;
}

function button(text, onClick, primary = false) {
  const node = element('button', text, primary ? 'button-primary' : undefined);
  node.type = 'button';
  node.addEventListener('click', onClick);
  return node;
}

function field(text, control) {
  const wrapper = element('label');
  wrapper.append(element('span', text), control);
  return wrapper;
}

function input(type, value = '', attributes = {}) {
  const node = element('input');
  node.type = type;
  node.value = value;
  Object.assign(node, attributes);
  return node;
}

function details(list, rows) {
  for (const [term, value] of rows) {
    const description = element('dd', value);
    if (typeof value === 'string') description.dataset.uiContent = '';
    list.append(element('dt', term), description);
  }
  return list;
}

const when = (value) => value ? formatDate(value) : message('knowledge.git-never');

export function bindKnowledgeGit(container, refreshVaults) {
  let selected;
  let proposal;
  let generation = 0;

  function select(vault) {
    selected = vault;
    void render();
  }

  async function render(note) {
    const current = ++generation;
    const live = () => current === generation;
    const title = element('h2', message('knowledge.git-title'));
    title.id = 'knowledge-publishing-title';
    const status = element('p');
    status.setAttribute('role', 'status');
    const body = element('div');
    container.hidden = false;
    container.replaceChildren(title, element('p', message('knowledge.git-help'), 'page-help'), body, status);
    setText(status, message('ui.loading-2'));
    try {
      const overview = await request(endpoint);
      if (!live()) return;
      status.replaceChildren();
      const subscription = selected && overview.subscriptions.find(item => item.vault === selected.id);
      if (subscription) renderSubscription(body, subscription, status, live);
      else if (selected && selected.id !== sampleKnowledgeID && !imported(selected.id)) await renderPublisher(body, selected, overview, status, live);
      else if (selected && imported(selected.id)) body.append(element('p', message('knowledge.git-imported')));
      if (!live()) return;
      renderSubscribe(body, overview, status, live);
      if (note) setText(status, note);
    } catch (error) { if (live()) setText(status, errorText(error)); }
  }

  async function renderPublisher(body, vault, overview, status, live) {
    const view = await request(endpoint + '/publisher', { data: { vault: vault.id } });
    if (!live()) return;
    body.append(element('h3', message('knowledge.git-offline-title')), element('p', message('knowledge.git-offline-help')),
      element('h3', message('knowledge.git-section')));
    if (!view.available) { body.append(element('p', message('knowledge.git-missing'))); return; }
    if (view.confidential) { body.append(element('p', message('knowledge.git-confidential'))); return; }
    const settings = view.settings;
    const form = element('form', undefined, 'knowledge-git-settings');
    const remote = input('text', settings?.remoteUrl ?? '', { id: 'knowledge-git-remote', maxLength: 2048, autocomplete: 'off', spellcheck: false });
    const username = input('text', '', { id: 'knowledge-git-username', maxLength: 200, autocomplete: 'off' });
    const token = input('password', '', { id: 'knowledge-git-token', maxLength: 4096, autocomplete: 'new-password' });
    const days = input('number', String(settings?.windowDays ?? 90), { id: 'knowledge-git-window', min: 1, max: 365, step: 1, required: true });
    form.append(field(message('knowledge.git-remote'), remote), field(message('knowledge.git-username'), username),
      field(message('knowledge.git-token'), token));
    if (settings?.hasCredential) form.append(element('p', message('knowledge.git-token-saved'), 'page-help'));
    form.append(field(message('knowledge.git-window'), days), element('p', message('knowledge.git-window-help'), 'page-help'));
    const dateSelects = new Map();
    for (const type of view.cardTypes) {
      const choice = element('select');
      choice.dataset.cardType = type;
      choice.append(optionText(message('knowledge.git-date-none'), ''), ...view.fields[type].map(name => {
        const option = optionText(name, name);
        option.dataset.uiContent = '';
        return option;
      }));
      choice.value = settings?.dateFields?.[type] ?? '';
      dateSelects.set(type, choice);
      const name = element('span', type);
      name.dataset.uiContent = '';
      const label = element('label');
      const text = element('span');
      text.append(name, element('span', ' · '), element('span', message('knowledge.git-date-field')));
      label.append(text, choice);
      form.append(label);
    }
    const save = element('button', message('knowledge.git-save'), 'button-primary');
    save.type = 'submit';
    save.id = 'knowledge-git-save';
    const actions = element('div', undefined, 'knowledge-pager');
    actions.append(save);
    if (settings) {
      actions.append(button(message('knowledge.git-disable'), async () => {
        if (!window.confirm(resolveText(message('knowledge.git-disable-confirm')))) return;
        try {
          await request(endpoint + '/disable', { data: { vault: vault.id } });
          void render();
        } catch (error) { setText(status, errorText(error)); }
      }));
    }
    form.append(actions);
    form.addEventListener('submit', async (event) => {
      event.preventDefault();
      save.disabled = true;
      try {
        const dateFields = Object.fromEntries([...dateSelects].filter(([, choice]) => choice.value).map(([type, choice]) => [type, choice.value]));
        await request(endpoint + '/configure', { data: { vault: vault.id, remoteUrl: remote.value.trim(), windowDays: Number(days.value),
          dateFields, ...(token.value && { username: username.value, token: token.value }) } });
        token.value = '';
        await render(message('knowledge.git-saved'));
      } catch (error) { setText(status, errorText(error)); }
      finally { save.disabled = false; }
    });
    body.append(form);
    if (view.prepareError) body.append(element('p', problem(view.prepareError)));
    if (view.signer) {
      const key = element('textarea');
      key.readOnly = true;
      key.rows = 2;
      key.value = view.signer.publicKey;
      key.id = 'knowledge-git-public-key';
      const advanced = element('details', undefined, 'knowledge-git-key');
      const regenerate = button(message('knowledge.git-regenerate-key'), async () => {
        if (!window.confirm(resolveText(message('knowledge.git-regenerate-confirm')))) return;
        regenerate.disabled = true;
        try {
          const signer = await request(endpoint + '/regenerate-key', { data: { confirm: true } });
          if (live()) await render(message('knowledge.git-regenerated', { fingerprint: signer.fingerprint }));
        } catch (error) { if (live()) setText(status, errorText(error)); }
        finally { regenerate.disabled = false; }
      });
      regenerate.id = 'knowledge-git-regenerate-key';
      advanced.append(element('summary', message('ui.advanced')), element('p', message('knowledge.git-signer-help'), 'page-help'),
        details(element('dl'), [[message('knowledge.git-signer'), view.signer.fingerprint]]), field(message('knowledge.git-public-key'), key),
        regenerate);
      body.append(advanced);
    }
    if (!settings) return;
    const latest = view.editions[0];
    body.append(element('h3', message('knowledge.git-latest')));
    if (!latest) { body.append(element('p', message('knowledge.git-no-edition'))); return; }
    const rows = [[message('knowledge.release'), latest.revision], [message('knowledge.git-state'), editionStates[latest.state]],
      [message('knowledge.git-prepared-at'), formatDate(latest.preparedAt)]];
    if (latest.sequence) rows.push([message('knowledge.git-sequence'), String(latest.sequence)]);
    if (latest.publishedAt && latest.state === 'published') rows.push([message('knowledge.git-published-at'), formatDate(latest.publishedAt)]);
    if (latest.error) rows.push([message('knowledge.git-issue'), problem(latest.error)]);
    body.append(details(element('dl', undefined, 'knowledge-git-edition'), rows));
    if (['committed', 'queued', 'failed'].includes(latest.state) && settings.remoteUrl && latest.revision === view.revision) {
      const publish = button(message('knowledge.git-publish'), async () => {
        if (!window.confirm(resolveText(message('knowledge.git-publish-confirm', { revision: latest.revision, remote: settings.remoteUrl })))) return;
        publish.disabled = true;
        setText(status, message('capabilities.working'));
        try {
          const result = await request(endpoint + '/publish', { data: { vault: vault.id, revision: latest.revision } });
          await render(result.outcome === 'published' ? message('knowledge.git-published-result', { sequence: result.sequence }) :
            result.outcome === 'queued' ? message('knowledge.git-queued-result') :
              result.outcome === 'conflict' ? message('knowledge.git-conflict-result') :
                message('knowledge.git-failed-result', { reason: problem(result.error) }));
        } catch (error) { setText(status, errorText(error)); publish.disabled = false; }
      }, true);
      publish.id = 'knowledge-git-publish';
      body.append(publish);
    }
  }

  function renderSubscription(body, subscription, status, live) {
    body.append(element('h3', message('knowledge.git-subscription')));
    const source = element('dd', subscription.url);
    source.dataset.uiContent = '';
    const list = element('dl', undefined, 'knowledge-git-subscription');
    list.append(element('dt', message('knowledge.git-source')), source);
    const rows = [[message('knowledge.git-signer'), subscription.fingerprint],
      [message('knowledge.git-state'), subscriptionStates[subscription.state]],
      [message('knowledge.git-published-at'), when(subscription.publishedAt)],
      [message('knowledge.git-checked-at'), when(subscription.checkedAt)]];
    if (subscription.sequence) rows.push([message('knowledge.git-sequence'), String(subscription.sequence)]);
    if (subscription.windowDays) rows.push([message('knowledge.git-window'), message('knowledge.git-window-days', { days: subscription.windowDays })]);
    if (subscription.offline && subscription.leaseExpiresAt) rows.push([message('knowledge.git-lease'), formatDate(subscription.leaseExpiresAt)]);
    if (subscription.error) rows.push([message('knowledge.git-issue'), problem(subscription.error)]);
    body.append(details(list, rows));
    const check = button(message('knowledge.git-check'), async () => {
      check.disabled = true;
      setText(status, message('capabilities.working'));
      try {
        const result = await request(endpoint + '/check', { data: { id: subscription.id } });
        if (result.revision !== subscription.revision || result.active !== subscription.active) await refreshVaults(result.vault);
        else await render();
      } catch (error) { if (live()) setText(status, errorText(error)); check.disabled = false; }
    }, true);
    check.id = 'knowledge-git-check';
    const remove = button(message('knowledge.git-unsubscribe'), async () => {
      if (!window.confirm(resolveText(message('knowledge.git-unsubscribe-confirm')))) return;
      try {
        await request(endpoint + '/unsubscribe', { data: { id: subscription.id } });
        await refreshVaults();
      } catch (error) { if (live()) setText(status, errorText(error)); }
    });
    const actions = element('div', undefined, 'knowledge-pager');
    actions.append(check, remove);
    body.append(actions, element('p', message('knowledge.git-consent-help'), 'page-help'));
    void renderAutoFollow(body, subscription, status, live);
  }

  async function renderAutoFollow(body, subscription, status, live) {
    const group = element('fieldset', undefined, 'knowledge-git-follow');
    group.append(element('legend', message('knowledge.git-auto-follow')), element('p', message('knowledge.git-auto-follow-help'), 'page-help'));
    body.append(group);
    try {
      const { agents } = await request('/api/agents');
      if (!live()) return;
      const chosen = new Set(subscription.autoFollow);
      for (const agent of agents.filter(item => item.state === 'active')) {
        const control = input('checkbox');
        control.checked = chosen.has(agent.id);
        const label = agentName(agent);
        const name = element('span', label);
        if (typeof label === 'string') name.dataset.uiContent = '';
        const option = element('label');
        option.append(control, name);
        group.append(option);
        control.addEventListener('change', async () => {
          if (control.checked) chosen.add(agent.id);
          else chosen.delete(agent.id);
          control.disabled = true;
          try {
            await request(endpoint + '/auto-follow', { data: { id: subscription.id, agents: [...chosen] } });
            if (live()) setText(status, message('knowledge.git-saved'));
          } catch (error) {
            control.checked = !control.checked;
            if (live()) setText(status, errorText(error));
          } finally { control.disabled = false; }
        });
      }
    } catch (error) { if (live()) setText(status, errorText(error)); }
  }

  function renderSubscribe(body, overview, status, live) {
    const box = element('details', undefined, 'knowledge-git-subscribe');
    box.append(element('summary', message('knowledge.git-subscribe')), element('p', message('knowledge.git-subscribe-help'), 'page-help'));
    if (!overview.available) {
      box.append(element('p', message('knowledge.git-missing')));
      body.append(box);
      return;
    }
    const form = element('form');
    const offered = proposal;
    const url = input('text', offered?.prefill.url ?? '', { id: 'knowledge-git-subscribe-url', maxLength: 2048, required: true,
      readOnly: Boolean(offered), autocomplete: 'off', spellcheck: false });
    const key = element('textarea');
    Object.assign(key, { id: 'knowledge-git-subscribe-key', rows: 2, required: true, spellcheck: false });
    const fingerprint = input('text', '', { id: 'knowledge-git-subscribe-fingerprint', maxLength: 80, autocomplete: 'off', spellcheck: false });
    const username = input('text', '', { maxLength: 200, autocomplete: 'off' });
    const token = input('password', '', { maxLength: 4096, autocomplete: 'new-password' });
    const submit = element('button', message('knowledge.git-subscribe-submit'), 'button-primary');
    submit.type = 'submit';
    submit.id = 'knowledge-git-subscribe-submit';
    form.append(field(message('knowledge.git-remote'), url), field(message('knowledge.git-subscribe-key'), key),
      field(message('knowledge.git-subscribe-fingerprint'), fingerprint), field(message('knowledge.git-username'), username),
      field(message('knowledge.git-token'), token), submit);
    form.addEventListener('submit', async (event) => {
      event.preventDefault();
      if (offered && (!event.isTrusted || !navigator.userActivation.isActive)) return;
      submit.disabled = true;
      setText(status, message('capabilities.working'));
      try {
        const result = await request(endpoint + '/subscribe', { proposal: offered?.continuation, data: { url: url.value.trim(), publicKey: key.value.trim(),
          ...(fingerprint.value.trim() && { fingerprint: fingerprint.value.trim() }),
          ...(token.value && { username: username.value, token: token.value }) } });
        token.value = '';
        proposal = undefined;
        if (result.vault) await refreshVaults(result.vault);
        else await render(message('knowledge.git-subscribed'));
      } catch (error) { if (live()) setText(status, errorText(error)); }
      finally { submit.disabled = false; }
    });
    box.append(form);
    if (offered) {
      box.open = true;
      box.append(button(message('ui.cancel'), () => { void offered.decline(); proposal = undefined; void render(); }));
      requestAnimationFrame(() => url.focus());
    }
    const others = overview.subscriptions.filter(item => !item.vault || !item.active);
    if (others.length) {
      const list = element('ul', undefined, 'knowledge-git-pending');
      for (const item of others) {
        const row = element('li');
        const name = element('span', item.title || item.url);
        name.dataset.uiContent = '';
        row.append(name, element('span', ' · '), element('span', subscriptionStates[item.state]));
        if (item.error) row.append(element('span', ' · '), element('span', problem(item.error)));
        row.append(button(message('knowledge.git-check'), async () => {
          try {
            const result = await request(endpoint + '/check', { data: { id: item.id } });
            if (result.vault && result.active) await refreshVaults(result.vault);
            else await render();
          } catch (error) { if (live()) setText(status, errorText(error)); }
        }), button(message('knowledge.git-remove'), async () => {
          if (!window.confirm(resolveText(message('knowledge.git-unsubscribe-confirm')))) return;
          try {
            await request(endpoint + '/unsubscribe', { data: { id: item.id } });
            await render();
          } catch (error) { if (live()) setText(status, errorText(error)); }
        }));
        list.append(row);
      }
      box.append(element('h3', message('knowledge.git-pending-list')), list);
    }
    body.append(box);
  }

  return { select, propose: offer => { proposal = offer; selected = undefined; return render(); } };
}
