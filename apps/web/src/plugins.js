import { errorText, request } from './api.js';
import { mountApplicationPage } from './app-frame.js';
// The frozen legacy builder for Knowledge-Base ≤ 1.1.x and BI Knowledge ≤ 1.8.x packages without page code. It stays in
// 1.0.60 and 1.0.61 and is removed in 1.0.62 (owner answer 2, docs/design/APPLICATION_SELF_CONTAINED_UI.md §8.1).
import { openBiBuilder } from './bi-builder.js';
import { bindCapabilityTabs } from './capabilities.js';
import { formatDate, getLocale, message, setAttribute, setText } from './i18n.js';
import { effectLabel } from './scheduled-tasks.js';
import { bindCapabilitySearch, capabilityBadge, capabilityCard } from './capability-cards.js';
import { exportCapability } from './capability-files.js';

const find = (id) => document.getElementById(id);
// Applications kept for existing installs but no longer offered to new ones: BI Knowledge 1.9.8 (DECISIONS 2026-12-16)
// and Knowledge-Base 1.2.x, both replaced by the Knowledge app (oep.knowledge, DECISIONS 2026-12-17).
const legacyApplications = new Set(['oep.bi-knowledge', 'oep.kb-sources']);
const localized = (text) => () => text[getLocale()];
const actionLabels = {
  install: message('applications.install'),
  'update-file': message('applications.update-file'),
  'reinstall-file': message('applications.reinstall-file'),
  'trust-current': message('applications.trust-current'),
  enable: message('applications.enable'),
  disable: message('applications.disable'),
  rollback: message('applications.rollback'),
  uninstall: message('applications.uninstall'),
};
const statusLabels = {
  enabled: message('applications.status.enabled'),
  disabled: message('applications.status.disabled'),
  'integrity-failed': message('applications.status.integrity-failed'),
};
const operations = {
  'data.read': message('applications.permission.data.read'),
  'data.write': message('applications.permission.data.write'),
  'worker.run': message('applications.permission.worker.run'),
  'review.submit': message('applications.permission.review.submit'),
  'publish.request': message('applications.permission.publish.request'),
  'progress.emit': message('applications.permission.progress.emit'),
  'knowledge.read': message('applications.permission.knowledge.read'),
  'credentials.use': message('applications.permission.credentials.use'),
};
const categories = new Map([
  ['knowledge-building', message('applications.category.knowledge-building')],
  ['workflow-automation', message('applications.category.workflow-automation')],
  ['channels', message('applications.category.channels')],
  ['dashboard', message('applications.category.dashboard')],
  ['tools', message('applications.category.tools')],
  ['other', message('applications.category.other')],
]);
const scopes = { none: message('applications.scope.none'), 'plugin-workspace': message('applications.scope.plugin-workspace') };
const models = { none: message('applications.model.none'), 'approved-gateway': message('applications.model.approved-gateway') };
const sources = { none: message('applications.source.none'), 'approved-sources': message('applications.source.approved-sources') };
const intakeSources = { telegram: message('applications.intake-telegram'), web: message('applications.intake-web'),
  schedule: message('applications.intake-schedule'), delegation: message('applications.intake-delegation') };
const intakeKinds = { url: message('applications.intake-url'), file: message('applications.intake-file'), text: message('applications.intake-text') };
const intakeStatus = {
  choice: message('applications.intake-choice'), settings: message('applications.intake-settings'), parked: message('applications.intake-parked'),
  running: message('applications.job-running'), succeeded: message('applications.job-succeeded'), failed: message('applications.job-failed'),
  interrupted: message('applications.intake-interrupted'),
};
const mailboxStates = {
  pending: message('applications.mailbox-pending'), running: message('applications.job-running'), handled: message('applications.mailbox-handled'),
  failed: message('applications.job-failed'), dismissed: message('applications.mailbox-dismissed'),
};
const mailboxActions = {
  run: message('applications.mailbox-run'), retry: message('applications.mailbox-retry'),
  acknowledge: message('applications.mailbox-acknowledge'), dismiss: message('applications.mailbox-dismiss'),
};
const eventImportance = { normal: message('applications.event-normal'), important: message('applications.event-important') };
const mailboxFailures = {
  'dispatch-failed': message('applications.mailbox-dispatch-failed'), 'declaration-changed': message('applications.mailbox-declaration-changed'),
  'outcome-unknown': message('applications.mailbox-outcome-unknown'), 'handler-unavailable': message('applications.mailbox-handler-unavailable'),
};
const hasMailbox = plugin => Boolean(plugin.events?.length || plugin.mailbox);

function eventHandler({ kind, assistantId, skill, workflow, worker }) {
  const params = { assistant: assistantId, name: skill ?? workflow };
  const labels = {
    owner: message('applications.event-owner'), assistant: message('applications.event-assistant', params),
    skill: message('applications.event-skill', params), workflow: message('applications.event-workflow', params),
    worker: message('applications.worker', { id: worker }),
  };
  return labels[kind];
}

function element(tag, text, className) {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text !== undefined) setText(node, text);
  return node;
}

function button(text, action) {
  const node = element('button', text);
  node.type = 'button';
  node.addEventListener('click', action);
  return node;
}

function checkbox(text) {
  const box = element('input');
  box.type = 'checkbox';
  const label = element('label');
  label.append(box, element('span', text));
  return { box, label };
}

function permissionRows(permissions) {
  return [
    ...permissions.operations.map(operation => {
      const patterns = permissions.knowledgeBases;
      if (operation === 'knowledge.read' && patterns) return ['operation:knowledge.read:' + [...patterns].sort().join(','),
        message('applications.permission.knowledge.scope', { ids: patterns.join(', ') })];
      return ['operation:' + operation, operations[operation]];
    }),
    ['scope:' + permissions.dataScope, scopes[permissions.dataScope]],
    ['model:' + permissions.modelBroker, models[permissions.modelBroker]],
    ['source:' + permissions.sourceBroker, sources[permissions.sourceBroker]],
    ...permissions.workers.map((id) => ['worker:' + id, message('applications.worker', { id })]),
    ...(permissions.intakeSources ?? []).map((source) => ['intake:' + source, intakeSources[source]]),
    ...(permissions.credentialNames ?? []).map(name => ['credential:' + name, message('applications.permission.credential-name', { name })]),
    ...(permissions.outboundHosts ?? []).map(host => ['network:' + host, message('applications.permission.network-host', { host })]),
  ];
}

// A page grant lasts 30 minutes from its last use. While the page is on screen the host renews it every 10 minutes; a
// call refused because the grant has lapsed anyway (the computer slept, say) gets a new grant for the same page and is
// sent once more (1.2.11 field report: the builder answered every call with 「沒有這項操作的權限」 until it was reopened).
const grantRenewalMs = 10 * 60_000;
function pageAPI(plugin, token, signal, reopen) {
  const path = `/api/applications/${plugin.id}/runtime`;
  let current = token;
  let replacing;
  const alive = () => request(path + '/renew', { data: {}, pluginToken: current, signal }).then(() => true,
    error => error?.detail?.code === 'plugin-runtime-forbidden' ? false : true);
  async function replace(stale) {
    if (current !== stale) return;
    replacing ??= (async () => {
      try { if (!await alive()) current = (await reopen()).token; }
      finally { replacing = undefined; }
    })();
    await replacing;
  }
  async function send(call) {
    const used = current;
    try { return await call(used); }
    catch (error) {
      if (!reopen || signal.aborted || error?.detail?.code !== 'plugin-runtime-forbidden') throw error;
      await replace(used);
      if (current === used) throw error;
      return call(current);
    }
  }
  if (reopen) {
    const timer = setInterval(() => { if (!replacing) void replace(current).catch(() => {}); }, grantRenewalMs);
    signal.addEventListener('abort', () => clearInterval(timer), { once: true });
  }
  return {
    token: () => current,
    call: (method, params, stop) => send(token => request(path, { data: { method, params }, pluginToken: token,
      signal: stop ? AbortSignal.any([signal, stop]) : signal })),
    source: (file, withMime = false) => send(token => request(path + '/sources', { bytes: file, pluginToken: token,
      pluginFile: file.name, pluginMime: withMime ? file.type : undefined, signal })),
    panel: (id) => send(token => request(path + '/panels/' + id, { pluginToken: token })),
    pdf: (id, stop) => send(token => request(path + '/pdf/' + id, { pluginToken: token, raw: true, signal: AbortSignal.any([signal, stop]) })),
    async stream(id, signal, update) {
      const response = await fetch(path + '/events/' + id, { headers: { 'X-OEP-Plugin': current }, signal });
      if (!response.ok || !response.body) throw new Error('Application stream unavailable');
      let pending = '';
      for await (const chunk of response.body.pipeThrough(new TextDecoderStream())) {
        pending += chunk;
        let end;
        while ((end = pending.indexOf('\n\n')) !== -1) {
          const frame = pending.slice(0, end);
          pending = pending.slice(end + 2);
          if (frame.startsWith('data: ')) update(JSON.parse(frame.slice(6)));
        }
      }
    },
  };
}

const jobLabels = {
  starting: message('applications.job-starting'), running: message('applications.job-running'),
  succeeded: message('applications.job-succeeded'), failed: message('applications.job-failed'),
  cancelled: message('applications.job-cancelled'), 'timed-out': message('applications.job-timed-out'),
};

export function bindPlugins(showView, openPanel, openBiReview, loadMcp, openKnowledge, openSkillChat, activateKnowledge, openProject,
  openSecretEntry) {
  const rail = find('open-capabilities');
  const capabilityView = find('capabilities-view');
  const pageView = find('plugin-page-view');
  const pageTitle = find('plugin-page-title');
  const pageContent = find('plugin-page-content');
  const pageActions = find('plugin-page-actions');
  const file = find('plugin-file');
  const installFile = find('install-plugin');
  const list = find('plugins-list');
  const status = find('plugins-status');
  const dialog = find('plugin-dialog');
  let installed = [];
  let activePage;
  let fileTarget;
  let busy = false;
  let mailboxTimer;
  const mailboxBadge = element('small');
  mailboxBadge.setAttribute('aria-live', 'polite');
  mailboxBadge.hidden = true;
  rail.append(mailboxBadge);
  const biDraft = {};
  const sourceDraft = {};
  // session.* of pages with their own code (§2.5): kept for the workbench window, like the drafts above.
  const pageSessions = new Map();
  // Marketplace plugin installs use this same consent dialog, with the marketplace details added.
  const tabs = bindCapabilityTabs(capabilityView, loadMcp, openPanel, openKnowledge, openSkillChat, activateKnowledge,
    (consent, installed, proposal, decline) => review(consent.preview, undefined,
      { ...consent.marketplace, token: consent.token, installed }, proposal, decline));
  const filterPlugins = bindCapabilitySearch(find('plugin-search'), list);

  function chooseFile(id) {
    if (busy) return;
    fileTarget = id;
    file.value = '';
    file.click();
  }

  function hide() {
    activePage?.stop.abort();
    activePage = undefined;
    delete capabilityView.dataset.pluginDrop;
    capabilityView.hidden = true;
    pageView.hidden = true;
    rail.removeAttribute('aria-current');
    for (const entry of document.querySelectorAll('[data-plugin-page]')) entry.removeAttribute('aria-current');
  }

  async function openPage(plugin, page, opener) {
    if (!showView(pageView, pageTitle, opener)) return;
    // Opening any page of a plugin, or its mailbox, counts as seeing its new events.
    document.dispatchEvent(new CustomEvent('oep:plugin-opened', { detail: plugin.id }));
    const selection = activePage = { id: page?.id, digest: plugin.digest, stop: new AbortController() };
    setText(pageTitle, localized(page?.title ?? plugin.name));
    // A page with its own code hides this text once it is ready; every page starts with it shown again.
    pageContent.hidden = false;
    setText(pageContent, message('applications.loading'));
    pageActions.replaceChildren();
    if (!page) {
      pageContent.replaceChildren();
      pageActions.append(mailboxPanel(plugin, selection.stop.signal).panel);
      return;
    }
    try {
      const view = await request(`/api/applications/${plugin.id}/pages/${page.id}/${plugin.digest}`);
      if (activePage !== selection) return;
      pageContent.replaceChildren(...view.paragraphs.map((text) => element('p', localized(text))));
      const api = pageAPI(plugin, view.token, selection.stop.signal,
        () => request(`/api/applications/${plugin.id}/pages/${page.id}/${plugin.digest}`, { signal: selection.stop.signal }));
      const mailbox = hasMailbox(plugin) ? mailboxPanel(plugin, selection.stop.signal) : undefined;
      // With the page's text, which the legacy builder leaves alone (it redraws the actions area).
      if (view.updateNotice) pageContent.append(updateNotice());
      if (view.ui) {
        const key = plugin.id + '/' + view.id;
        if (!pageSessions.has(key)) pageSessions.set(key, new Map());
        mountApplicationPage(pageActions, { plugin, view, api, signal: selection.stop.signal, fallback: pageContent,
          title: localized(view.title), session: pageSessions.get(key), services: {
            openPanel, openKnowledge, openProject, openSecretEntry,
            openReview: openBiReview,
            focusTitle: () => pageTitle.focus(),
            setTitle: text => setText(pageTitle, text),
          } });
      } else if (view.biBuilder) {
        await openBiBuilder(pageActions, api, selection.stop.signal, openBiReview, view.knowledgeSources ? sourceDraft : biDraft,
          openPanel, openKnowledge, openProject, view.knowledgeSources);
      } else {
        if (view.intake) pageActions.append(intakePanel(api, view.intakeKinds, selection.stop.signal));
        if (view.settings) pageActions.append(settingsPanel(api));
        pageActions.append(...(view.actions ?? []).map((action) => jobAction(api, action, view.approvedSources, selection.stop.signal, mailbox?.refresh)));
      }
      if (mailbox && activePage === selection) pageActions.append(mailbox.panel);
    } catch (error) {
      if (activePage !== selection) return;
      setText(pageContent, errorText(error));
      void refresh().catch(() => {});
    }
  }

  function updateNotice() {
    const notice = element('p', message('applications.update-notice'), 'application-update-notice');
    notice.setAttribute('role', 'note');
    return notice;
  }

  function mailboxPanel(plugin, signal) {
    const path = `/api/applications/${plugin.id}/mailbox`;
    const panel = element('section', undefined, 'plugin-actions');
    panel.dataset.pluginMailbox = plugin.id;
    const progress = element('p');
    progress.setAttribute('role', 'status');
    const totals = element('p');
    const alert = element('p');
    alert.setAttribute('role', 'alert');
    const accounting = element('p');
    const review = element('section');
    const rows = element('ul');
    const fields = new Map();
    const form = element('form');
    const settings = element('details');
    const save = element('button', message('ui.save'));
    save.type = 'submit';
    settings.append(element('summary', message('applications.mailbox-settings')), form);
    for (const [key, label, min, max] of [
      ['capacity', message('applications.mailbox-capacity'), 1, 100],
      ['eventsPerMinute', message('applications.mailbox-minute'), 1, 60],
      ['dispatchesPerDay', message('applications.mailbox-day'), 0, 100],
    ]) {
      const input = element('input');
      input.type = 'number';
      input.required = true;
      input.min = min;
      input.max = max;
      fields.set(key, input);
      const field = element('label', label);
      field.append(input);
      form.append(field);
    }
    form.append(save);
    let busy = false;
    let next;
    const more = button(message('applications.mailbox-older'), () => void load(next));
    more.hidden = true;
    const refresh = () => load();
    const controls = button(message('applications.intake-refresh'), refresh);
    form.addEventListener('submit', event => {
      event.preventDefault();
      const values = Object.fromEntries([...fields].map(([key, input]) => [key, input.valueAsNumber]));
      void load(undefined, { action: 'configure', ...values });
    });
    async function load(before, data) {
      if (busy || signal.aborted) return;
      busy = true;
      panel.setAttribute('aria-busy', 'true');
      try {
        const view = await request(before ? path + '/' + before : path, { signal, data });
        if (signal.aborted) return;
        if (!before) {
          for (const [key, input] of fields) input.value = view.settings[key];
          setText(totals, message('applications.mailbox-skipped', { count: view.summary.skipped }));
          setText(alert, view.summary.overCapacity ? message('applications.mailbox-overflow', { count: view.summary.important }) : '');
          setText(accounting, message('applications.mailbox-usage', { count: view.dispatchCount, max: view.settings.dispatchesPerDay }));
          review.replaceChildren();
          if (view.review) {
            const { id, description, effect } = view.review;
            review.append(element('strong', message('applications.mailbox-effect-review')),
              element('p', localized(description)), element('p', effectLabel(effect)));
            if (effect.detail) review.append(element('p', effect.detail));
            review.append(
              button(message('applications.mailbox-approve-once'), () => void load(undefined, { action: 'review', id, decision: true })),
              button(message('jobs.reject'), () => void load(undefined, { action: 'review', id, decision: false })),
            );
          }
          rows.replaceChildren();
        }
        rows.append(...view.events.map(row => {
          const item = element('li');
          const event = row.event;
          item.append(element('strong', localized(event.description)), element('p', mailboxStates[row.state]));
          if (event.importance === 'important') item.append(element('span', message('applications.event-important')));
          item.append(element('p', eventHandler(event.handler)));
          item.append(element('small', () => new Intl.DateTimeFormat(getLocale(), { dateStyle: 'short', timeStyle: 'short' }).format(row.createdAt)));
          if (row.reason) item.append(element('p', mailboxFailures[row.reason]));
          if (row.state !== 'dismissed') {
            const details = element('details');
            const dataText = element('pre', JSON.stringify(row.payload, null, 2));
            dataText.style.whiteSpace = 'pre-wrap';
            dataText.style.overflowWrap = 'anywhere';
            details.append(element('summary', message('applications.mailbox-data')), dataText);
            item.append(details);
          }
          const act = action => button(mailboxActions[action], () => {
            if (action === 'retry' && row.reason === 'outcome-unknown' &&
              !window.confirm(message('applications.mailbox-confirm-retry')())) return;
            void load(undefined, { action, id: row.id });
          });
          if (row.state === 'pending' && !row.ready) item.append(act(event.handler.kind === 'owner' ? 'acknowledge' : 'run'));
          if (row.state === 'failed' && row.reason !== 'declaration-changed') item.append(act('retry'));
          if (['pending', 'failed'].includes(row.state)) item.append(act('dismiss'));
          return item;
        }));
        next = view.next;
        more.hidden = !next;
        setText(progress, rows.childElementCount ? '' : message('applications.mailbox-empty'));
        if (data) void refreshMailboxAlerts();
      } catch (error) {
        if (!signal.aborted) setText(progress, errorText(error));
      } finally {
        busy = false;
        panel.removeAttribute('aria-busy');
      }
    }
    panel.append(element('h3', message('applications.mailbox')), totals, alert, accounting, controls, settings, progress, review, rows, more);
    void refresh();
    return { panel, refresh };
  }

  function intakePanel(api, kinds, signal) {
    const panel = element('section', undefined, 'plugin-actions');
    const status = element('p');
    status.setAttribute('role', 'status');
    const receipts = element('ul');
    let pending = false;
    const refresh = async () => {
      const rows = await api.call('intake.list', {});
      if (signal.aborted) return;
      receipts.replaceChildren(...rows.map(receipt => {
        const row = element('li');
        row.append(element('p', receipt.reason === 'rule-changed' ? message('applications.intake-rule-changed') : intakeStatus[receipt.state]));
        row.append(element('small', () => [receipt.name ?? intakeSources[receipt.origin](),
          new Intl.DateTimeFormat(getLocale(), { dateStyle: 'short', timeStyle: 'short' }).format(receipt.createdAt)].join(' · ')));
        if (receipt.state === 'running') {
          const progress = element('progress');
          progress.max = 100;
          progress.value = receipt.progress;
          setAttribute(progress, 'aria-label', message('applications.intake-progress'));
          row.append(progress);
        }
        if (receipt.state === 'choice') {
          for (const { description, rule, index } of receipt.candidates) {
            row.append(button(description ? localized(description) : rule, () =>
              perform(() => api.call('intake.resume', { id: receipt.id, choice: index }))));
          }
        }
        if (receipt.state === 'settings' || receipt.state === 'parked') {
          const settings = new Map();
          for (const { key, label } of receipt.settings) {
            const field = element('input');
            field.maxLength = 240;
            field.required = true;
            const control = element('label', localized(label));
            control.append(field);
            settings.set(key, field);
            row.append(control);
          }
          row.append(button(message('applications.intake-resume'), () => {
            if ([...settings.values()].every(field => field.reportValidity())) {
              return perform(() => api.call('intake.resume', { id: receipt.id,
                settings: Object.fromEntries([...settings].map(([key, field]) => [key, field.value])) }));
            }
          }));
        }
        return row;
      }));
    };
    function report(error) { if (!signal.aborted) setText(status, errorText(error)); }
    async function perform(action) {
      if (pending) return;
      pending = true;
      setText(status, jobLabels.running);
      const timer = setInterval(() => void refresh().catch(() => {}), 1000);
      try {
        await action();
        setText(status, '');
        await refresh();
      } catch (error) { report(error); }
      finally { clearInterval(timer); pending = false; }
    }
    panel.append(element('h3', message('applications.intake')));
    if (kinds.includes('file')) {
      const file = element('input');
      file.type = 'file';
      const label = element('label', intakeKinds.file);
      label.append(file);
      panel.append(label, button(message('applications.intake-submit'), () => {
        const selected = file.files[0];
        if (selected) return perform(async () => {
          const source = await api.source(selected, true);
          await api.call('intake.submit', { id: crypto.randomUUID(), source: source.id });
          file.value = '';
        });
      }));
    }
    if (kinds.includes('url') || kinds.includes('text')) {
      const label = element('label', kinds.includes('text') ? intakeKinds.text : intakeKinds.url);
      const field = element('input');
      field.type = kinds.includes('text') ? 'text' : 'url';
      field.maxLength = 8192;
      field.required = true;
      label.append(field);
      panel.append(label, button(message('applications.intake-submit'), () => {
        if (field.reportValidity()) return perform(async () => {
          await api.call('intake.submit', { id: crypto.randomUUID(), text: field.value });
          field.value = '';
        });
      }));
    }
    panel.append(button(message('applications.intake-refresh'), () => refresh().catch(report)), status, receipts);
    void refresh().catch(report);
    return panel;
  }

  function settingsPanel(api) {
    const panel = element('details');
    const title = message('applications.settings');
    const field = element('textarea');
    field.rows = 10;
    field.cols = 48;
    field.maxLength = 128 * 1024;
    field.spellcheck = false;
    const label = element('label');
    label.append(element('span', message('applications.settings-json')), field);
    const state = element('p');
    state.setAttribute('role', 'status');
    const save = button(message('applications.settings-save'), async () => {
      save.disabled = true;
      try {
        let settings;
        try { settings = JSON.parse(field.value); }
        catch { setText(state, message('applications.settings-invalid')); return; }
        const result = await api.call('settings.write', { settings });
        field.value = JSON.stringify(result.settings, null, 2);
        setText(state, message('applications.settings-saved'));
      } catch (error) { setText(state, errorText(error)); }
      finally { save.disabled = false; }
    });
    field.disabled = save.disabled = true;
    panel.append(element('summary', title), label, save, state);
    api.call('settings.read', {}).then(({ settings }) => {
      field.value = JSON.stringify(settings, null, 2);
    }).catch(error => {
      setText(state, errorText(error));
    }).finally(() => {
      field.disabled = save.disabled = false;
    });
    return panel;
  }

  function jobAction(api, action, approvedSources, signal, refreshMailbox) {
    const form = element('div', undefined, 'plugin-actions');
    const source = element('input');
    source.type = 'file';
    const label = element('label');
    label.append(element('span', message('applications.job-source')), source);
    const title = element('input');
    title.maxLength = 100;
    const titleLabel = element('label');
    titleLabel.append(element('span', message('applications.draft-title')), title);
    const progress = element('progress');
    progress.max = 100;
    progress.value = 0;
    progress.hidden = true;
    const state = element('p');
    state.setAttribute('role', 'status');
    const openReview = button(message('applications.open-review'), () => find('open-review').click());
    openReview.hidden = true;
    let job;
    const cancel = button(message('ui.cancel'), async () => {
      cancel.disabled = true;
      try { await api.call('jobs.cancel', { id: job }); }
      catch (error) { setText(state, errorText(error)); }
    });
    cancel.hidden = true;
    const start = button(localized(action.label), async () => {
      start.disabled = true;
      openReview.hidden = true;
      try {
        const files = [];
        if (source.files[0]) files.push((await api.source(source.files[0])).id);
        const input = {};
        if (action.reviewType) {
          input.draft = (await api.call('drafts.create', { reviewType: action.reviewType, title: title.value.trim() })).id;
        }
        signal.throwIfAborted();
        const created = await api.call('jobs.start', { worker: action.worker, sources: files, input });
        job = created.id;
        cancel.disabled = false;
        cancel.hidden = progress.hidden = false;
        await api.stream(job, signal, (update) => {
          progress.value = update.percent;
          setText(state, update.error === 'isolation-unavailable' ? message('applications.isolation-unavailable') : jobLabels[update.state]);
          openReview.hidden = !update.review || find('open-review').hidden;
        });
      } catch (error) {
        if (!signal.aborted) setText(state, errorText(error));
      } finally { start.disabled = false; cancel.hidden = true; void refreshMailbox?.(); }
    });
    if (approvedSources) form.append(label);
    if (action.reviewType) form.append(titleLabel);
    form.append(start, cancel);
    if (action.panel) form.append(button(message('applications.open-panel'), async (event) => {
      const opener = event.currentTarget;
      try {
        const view = await api.panel(action.panel);
        if (signal.aborted) return;
        const panel = openPanel(action.panel, localized(view.title), opener);
        panel.body.replaceChildren(...view.paragraphs.map((text) => element('p', localized(text))));
      } catch (error) { setText(state, errorText(error)); }
    }));
    form.append(progress, state, openReview);
    return form;
  }

  function render() {
    const fallback = find('bi-document-panel');
    fallback.hidden = installed.some(({ id }) => id === 'oep.bi-knowledge');
    const navigation = find('plugin-navigation');
    navigation.replaceChildren();
    for (const [category, label] of categories) {
      const group = installed.filter(plugin => plugin.pages.length &&
        (plugin.category ?? (plugin.id === 'oep.bi-knowledge' ? 'knowledge-building' : 'other')) === category);
      if (!group.length) continue;
      const section = element('div', undefined, 'plugin-nav-category');
      section.dataset.pluginCategory = category;
      section.append(element('div', label, 'plugin-nav-label'));
      for (const plugin of group) for (const page of plugin.pages) {
        const entry = button(localized(page.title), () => void openPage(plugin, page, entry));
        entry.dataset.pluginPage = page.id;
        entry.dataset.pluginId = plugin.id;
        if (plugin.status !== 'enabled') {
          entry.disabled = true;
          const label = element('span', localized(page.title));
          label.dataset.uiContent = '';
          entry.replaceChildren(label, element('small', statusLabels[plugin.status]));
        }
        if (legacyApplications.has(plugin.id)) {
          const legacy = element('small', message('applications.legacy'));
          legacy.dataset.legacyApplication = plugin.id;
          entry.append(' ', legacy);
        }
        if (activePage?.id === page.id && activePage.digest === plugin.digest) entry.setAttribute('aria-current', 'page');
        section.append(entry);
      }
      navigation.append(section);
    }
    if (!navigation.childElementCount) navigation.append(element('p', message('applications.no-pages'), 'plugin-nav-label'));
    list.replaceChildren(...installed.map((plugin) => {
      const tone = plugin.status === 'enabled' ? 'active' : plugin.status === 'integrity-failed' ? 'error' : 'neutral';
      const row = capabilityCard({ title: localized(plugin.name), identity: plugin.id, state: plugin.status,
        badge: capabilityBadge(statusLabels[plugin.status], tone),
        description: message('applications.list-info', { version: plugin.version, publisher: plugin.publisher }) });
      if (!plugin.compatible) row.append(element('p', message('applications.compatibility', { range: plugin.oepCompatibility, version: plugin.oepVersion })));
      if (legacyApplications.has(plugin.id)) {
        // Frozen and no longer offered to new installs; existing knowledge bases keep working.
        const badge = capabilityBadge(message('applications.legacy'), 'neutral');
        badge.dataset.legacyApplication = plugin.id;
        row.querySelector('.capability-card-header')?.append(badge);
        row.append(element('p', message('applications.legacy-note')));
      }
      const changeState = plugin.status === 'enabled' ? 'disable' : 'enable';
      const primary = plugin.status === 'integrity-failed'
        ? button(actionLabels['trust-current'], () => void change(plugin, 'trust-current'))
        : button(actionLabels['update-file'], () => chooseFile(plugin.id));
      primary.className = 'button-primary';
      const actions = element('div', undefined, 'plugin-actions');
      if (plugin.status === 'integrity-failed') actions.append(button(actionLabels['reinstall-file'], () => chooseFile(plugin.id)));
      else actions.append(button(actionLabels[changeState], () => confirmChange(plugin, changeState)));
      if (plugin.previousVersion) actions.append(button(actionLabels.rollback, () => confirmChange(plugin, 'rollback')));
      // 匯出成檔案: the exact package it was installed from, re-verified; settings and data stay on this computer.
      if (plugin.status !== 'integrity-failed') {
        const exportFile = button(message('capabilityFiles.export'), () => void exportCapability('application', { id: plugin.id }, status));
        exportFile.dataset.exportApplication = plugin.id;
        const share = button(message('share.upload-to-marketplace'), () =>
          document.dispatchEvent(new CustomEvent('oep:marketplace-publish', { detail: { kinds: ['plugin'], id: 'installed:' + plugin.id } })));
        share.dataset.shareApplication = plugin.id;
        actions.append(exportFile, share);
      }
      actions.append(button(actionLabels.uninstall, () => confirmChange(plugin, 'uninstall')));
      const options = element('details', undefined, 'capability-item-details');
      options.append(element('summary', message('capabilities.manage')), actions);
      const permissions = element('details', undefined, 'capability-item-details');
      const granted = element('ul');
      granted.append(...permissionRows(plugin.permissions).map(([, label]) => element('li', label)));
      permissions.append(element('summary', message('capabilities.application-permissions')), granted);
      row.append(primary, options, permissions);
      if (hasMailbox(plugin)) {
        const mailbox = button(message('applications.mailbox'), () => void openPage(plugin, null, mailbox));
        mailbox.dataset.pluginId = plugin.id;
        const notice = element('p');
        notice.dataset.mailboxNotice = plugin.id;
        row.append(mailbox, notice);
      }
      return row;
    }));
    if (!installed.length) list.append(element('li', message('applications.empty')));
    filterPlugins();
    updateMailboxAlerts(installed);
  }

  function updateMailboxAlerts(plugins) {
    const summaries = new Map(plugins.map(plugin => [plugin.id, plugin.mailbox]));
    for (const notice of list.querySelectorAll('[data-mailbox-notice]')) {
      const mailbox = summaries.get(notice.dataset.mailboxNotice);
      const count = mailbox?.overCapacity ? mailbox.important : mailbox?.toReview;
      const text = !count ? '' : mailbox.overCapacity ? message('applications.mailbox-overflow', { count }) :
        message('applications.mailbox-attention', { count });
      if (notice.textContent !== (typeof text === 'function' ? text() : text)) setText(notice, text);
    }
    const attention = plugins.filter(({ mailbox }) => mailbox?.toReview).length;
    mailboxBadge.hidden = !attention;
    const label = attention ? message('applications.mailbox-badge', { count: attention }) : '';
    if (mailboxBadge.textContent !== (typeof label === 'function' ? label() : label)) setText(mailboxBadge, label);
  }

  async function refreshMailboxAlerts() {
    if (document.hidden || !installed.some(hasMailbox)) return;
    try { updateMailboxAlerts(await request('/api/applications')); }
    catch { /* The next refresh can reconnect. */ }
  }

  async function refresh() {
    installed = await request('/api/applications');
    render();
  }

  // Opens a plugin's mailbox from the 新訊息 list or a desktop notification.
  async function openPlugin(id) {
    if (!installed.some(plugin => plugin.id === id)) await refresh();
    const plugin = installed.find(item => item.id === id);
    if (!plugin) return open();
    const entry = document.querySelector(`#plugin-navigation [data-plugin-id="${CSS.escape(id)}"]`);
    await openPage(plugin, null, entry && !entry.disabled ? entry : rail);
  }

  function openDialog(title, content, actionText, required, complete, selectAgain, proposal, decline) {
    const opener = document.activeElement;
    const heading = element('h2', title);
    heading.id = 'plugin-dialog-title';
    const alert = element('p', undefined, 'plugin-dialog-error');
    alert.setAttribute('role', 'alert');
    const controls = element('div', undefined, 'settings-actions');
    const cancel = button(message('ui.cancel'), () => dialog.close());
    cancel.autofocus = true;
    const retry = button(message('applications.choose-again'), () => {
      dialog.close();
      selectAgain();
    });
    retry.hidden = true;
    let expired = false;
    let completed = false;
    const confirm = button(actionText, async event => {
      if (proposal && !event.isTrusted) return;
      confirm.disabled = cancel.disabled = true;
      for (const input of required) input.disabled = true;
      alert.replaceChildren();
      busy = true;
      try {
        await complete();
        completed = true;
        dialog.close();
      } catch (error) {
        setText(alert, errorText(error));
        if (selectAgain && error.detail?.code === 'plugin-preview-expired') {
          expired = true;
          retry.hidden = false;
          retry.focus();
        }
      } finally {
        busy = false;
        for (const input of required) input.disabled = expired;
        cancel.disabled = false;
        update();
      }
    });
    const update = () => { confirm.disabled = expired || required.some((box) => !box.checked); };
    for (const input of required) input.addEventListener('change', update);
    update();
    controls.append(cancel, retry, confirm);
    dialog.replaceChildren(heading, ...content, alert, controls);
    dialog.addEventListener('close', () => {
      if (!completed) void decline?.(proposal);
      (opener?.isConnected && opener.checkVisibility() ? opener : installFile).focus();
    }, { once: true });
    dialog.showModal();
  }

  function apply(result) {
    installed = result.plugins;
    render();
    setText(status, result.cleanupPending ? message('applications.cleanup-pending') : message('applications.saved'));
  }

  function marketplaceDetails(source) {
    return [element('h3', message('applications.marketplace-heading')), element('p', message('applications.marketplace-consent-note')),
      element('p', message('applications.marketplace-publisher', { publisher: source.publisher })),
      element('p', source.reviewedAt ? message('applications.marketplace-review', { date: formatDate(Date.parse(source.reviewedAt)) })
        : message('applications.marketplace-review-undated')),
      element('p', message('applications.marketplace-hash', { sha256: source.sha256 }))];
  }

  function review(preview, target, marketplace, proposal, decline) {
    const sections = [element('p', localized(preview.name)), element('p', message('applications.package-info', {
      publisher: preview.publisher, version: preview.version, current: preview.currentVersion ?? '—',
    })), element('p', message('applications.local-trust')), element('p', message('applications.preview-validity'))];
    // The help page and the SDK tell the owner to compare this with the hash `oep-plugin pack` printed. A Marketplace
    // install shows the hash with its source details.
    if (marketplace) sections.push(...marketplaceDetails(marketplace));
    else if (preview.digest) sections.push(element('p', message('applications.package-hash', { sha256: preview.digest })));
    const declared = element('ul');
    const previous = new Set(preview.previousPermissions ? permissionRows(preview.previousPermissions).map(([key]) => key) : []);
    for (const [key, label] of permissionRows(preview.permissions)) {
      declared.append(element('li', preview.previousPermissions && !previous.has(key) ? message('applications.new-permission', { label }) : label));
    }
    sections.push(element('h3', message('applications.permissions')), declared);
    // §6.3: the owner sees that the package brings code of its own, which runs in an isolated frame.
    if (preview.ui) sections.push(element('p', message('applications.page-code', { files: preview.ui.files, size: Math.ceil(preview.ui.bytes / 1024) })));
    if (preview.intake?.length) {
      const rules = element('ul');
      rules.append(...preview.intake.map(rule => {
        const item = element('li', localized(rule.description));
        const conditions = element('ul');
        conditions.append(...rule.sources.map(source => {
          const detail = source.assistant ?? source.page ?? '';
          return element('li', message('applications.intake-binding', {
            source: intakeSources[source.type], detail: [detail, source.account].filter(Boolean).join(' · '),
          }));
        }));
        conditions.append(element('li', () => rule.match.kinds.map(kind => intakeKinds[kind]()).join(' · ')));
        const restrictions = ['schemes', 'hosts', 'extensions', 'mimeTypes'].flatMap(field => rule.match[field] ?? []);
        if (restrictions.length) conditions.append(element('li', restrictions.join(' · ')));
        if (rule.match.maxBytes) conditions.append(element('li', message('applications.intake-limit', { size: rule.match.maxBytes })));
        for (const setting of rule.settings.filter(({ required, default: value }) => required && value === undefined)) {
          conditions.append(element('li', message('applications.intake-required-setting', { name: localized(setting.label) })));
        }
        conditions.append(element('li', message('applications.worker', { id: rule.handler.worker })));
        item.append(conditions);
        return item;
      }));
      sections.push(element('h3', message('applications.intake')), rules);
    }
    if (preview.events?.length) {
      const events = element('ul');
      for (const event of preview.events) {
        const item = element('li');
        item.append(element('strong', localized(event.description)), element('p', event.type),
          element('p', eventImportance[event.importance]), element('p', eventHandler(event.handler)));
        if (event.effects?.length) {
          const effects = element('ul');
          for (const id of event.effects) effects.append(element('li',
            id === 'files' || id === 'workbook' ? effectLabel({ kind: id }) : id));
          item.append(element('p', message('applications.event-install-effects')), effects);
        }
        events.append(item);
      }
      sections.push(element('h3', message('applications.events-declared')), events);
    }
    // Install grants what the plugin declares in one click; there is no consent checkbox (DECISIONS 2026-11-30, 1.0.23 gates).
    const override = checkbox(message('applications.override'));
    if (!preview.compatible) sections.push(element('p', message('applications.compatibility', {
      range: preview.oepCompatibility, version: preview.oepVersion,
    })), override.label);
    const action = preview.trustCurrent ? 'trust-current' : preview.currentVersion === preview.version ? 'reinstall-file' :
      preview.currentVersion ? 'update-file' : 'install';
    openDialog(message('applications.review-install'), sections, actionLabels[action],
      preview.compatible ? [] : [override.box], async () => {
        const data = { token: marketplace?.token ?? preview.token, allowIncompatible: override.box.checked };
        if (!marketplace) {
          apply(await request('/api/applications/install', { data, proposal }));
          return;
        }
        marketplace.installed(await request('/api/capabilities/share/install-plugin', { data, proposal }));
        void refresh().catch(() => {});
      }, marketplace || proposal ? undefined : () => chooseFile(target), proposal, decline);
  }

  async function change(plugin, action, allowIncompatible = false) {
    const opener = document.activeElement;
    try {
      const result = await request(`/api/applications/${plugin.id}/${action}`, { data: { allowIncompatible } });
      apply(result);
      if (result.preview) review(result.preview, plugin.id);
      else if (!dialog.open && !opener?.isConnected) installFile.focus();
    } catch (error) {
      if (dialog.open) throw error;
      setText(status, errorText(error));
      if (error.detail?.code === 'plugin-integrity-failed') void refresh().catch(() => {});
    }
  }

  function confirmChange(plugin, action) {
    const incompatible = action === 'enable' && !plugin.compatible || action === 'rollback' && !plugin.previousCompatible;
    if (action !== 'uninstall' && action !== 'rollback' && !incompatible) {
      void change(plugin, action);
      return;
    }
    const copy = [];
    const required = [];
    if (action === 'uninstall') {
      copy.push(element('p', message('applications.uninstall-help')));
      if (hasMailbox(plugin)) copy.push(element('p', message('applications.mailbox-uninstall')));
    }
    if (action === 'rollback') copy.push(element('p', message('applications.rollback-help', { version: plugin.previousVersion })));
    if (incompatible) {
      const override = checkbox(message('applications.override'));
      copy.push(element('p', message('applications.selection-incompatible')), override.label);
      required.push(override.box);
    }
    openDialog(actionLabels[action], copy, actionLabels[action], required, () => change(plugin, action, incompatible));
  }

  function open(tab) {
    if (showView(capabilityView, find('capabilities-title'), rail)) {
      tabs.open(tab);
      void refresh().catch((error) => setText(status, errorText(error)));
    }
  }
  rail.addEventListener('click', () => open());
  installFile.addEventListener('click', () => chooseFile());
  async function previewFile(input, target) {
    if (!input || busy || dialog.open) return;
    busy = true;
    try {
      setText(status, message('applications.loading'));
      const preview = await request('/api/applications/preview', { bytes: input });
      status.replaceChildren();
      if (target && target !== preview.id) setText(status, message('applications.wrong-file'));
      else if (!capabilityView.hidden) { tabs.plugins(); review(preview, target); }
    } catch (error) { setText(status, errorText(error)); }
    finally { busy = false; }
  }
  file.addEventListener('change', () => void previewFile(file.files[0], fileTarget));
  capabilityView.addEventListener('dragover', (event) => {
    if (!event.dataTransfer.types.includes('Files')) return;
    event.preventDefault();
    event.dataTransfer.dropEffect = 'copy';
    capabilityView.dataset.pluginDrop = '';
  });
  capabilityView.addEventListener('dragleave', (event) => {
    if (!capabilityView.contains(event.relatedTarget)) delete capabilityView.dataset.pluginDrop;
  });
  capabilityView.addEventListener('drop', (event) => {
    const files = event.dataTransfer.files;
    if (!files.length) return;
    event.preventDefault();
    delete capabilityView.dataset.pluginDrop;
    tabs.plugins();
    if (files.length === 1 && /\.oep(?:app|plugin)$/i.test(files[0].name)) void previewFile(files[0]);
    else setText(status, message('capabilities.application-file-required'));
  });
  dialog.addEventListener('cancel', (event) => { if (busy) event.preventDefault(); });

  return { hide, open, openPlugin, showPreviews: tabs.showPreviews, openWorkflow: tabs.openWorkflow, openSkillRevision: tabs.openSkillRevision,
    reviewProposal: (preview, continuation, decline) => review(preview, undefined, undefined, continuation, decline),
    openMarketProposal: tabs.openMarketProposal, connect: () => {
    tabs.connect();
    void refresh().catch((error) => { if (!capabilityView.hidden) setText(status, errorText(error)); });
    clearInterval(mailboxTimer);
    mailboxTimer = setInterval(() => void refreshMailboxAlerts(), 15_000);
  } };
}
