import { errorText, request } from './api.js';
import { formatDate, message, optionText, setText, t } from './i18n.js';

const endpoint = '/api/capabilities/share';
const find = (id) => document.getElementById('share-' + id);

function element(tag, content) {
  const node = document.createElement(tag);
  if (content !== undefined) setText(node, content);
  return node;
}

function button(label, action) {
  const control = element('button', message(label));
  control.type = 'button';
  control.addEventListener('click', action);
  return control;
}

function field(list, label, value) {
  const detail = element('dd', value);
  list.append(element('dt', message(label)), detail);
  return detail;
}

const identity = (asset) => asset.namespace + '/' + asset.name;
const exactIdentity = (asset) => identity(asset) + '@' + asset.version;
const kinds = { skill: 'capabilities.skills', workflow: 'capabilities.workflows', knowledge: 'ui.knowledge-base',
  plugin: 'capabilities.plugins' };
const kindLabel = (kind) => Object.hasOwn(kinds, kind) ? message(kinds[kind]) : kind === 'mcp' ? 'MCP' : kind;

export function bindSharePlatform() {
  const workspace = find('workspace');
  const settings = find('settings');
  const detail = find('detail');
  const feedback = find('feedback');
  let certificate;
  let busy = false;
  let pane = 'connection';
  let listing;

  async function run(action = '', data, render = connection) {
    if (busy) return;
    busy = true;
    workspace.setAttribute('aria-busy', 'true');
    feedback.replaceChildren();
    try { render(await request(endpoint + action, { data })); }
    catch (error) {
      setText(feedback, errorText(error));
      if (action !== '' && action !== '/detail') {
        try {
          if (pane === 'catalog') catalog(await request(endpoint + '/catalog'));
          else connection(await request(endpoint));
        }
        catch { /* Preserve the original error. */ }
      }
    } finally {
      busy = false;
      workspace.removeAttribute('aria-busy');
    }
  }

  function connection(state) {
    const status = find('status');
    status.replaceChildren();
    for (const name of ['portal', 'bridge']) {
      const value = state[name];
      settings.elements.namedItem(name).value = value?.origin ?? '';
      const summary = field(status, 'share.' + name, message(value ? 'share.health.' + value.health : 'share.unconfigured'));
      if (!value) continue;
      const tools = element('div');
      tools.className = 'capability-toolbar';
      tools.append(button('share.inspect', () => void run('/certificate', { endpoint: name }, (result) => showCertificate(name, result))));
      if (value.fingerprint) tools.append(button('share.clear-trust', () => {
        if (window.confirm(t('share.clear-confirm'))) void run('/clear-trust', { endpoint: name });
      }));
      summary.append(tools);
    }
    const canSignIn = Boolean(state.portal && (!state.member || state.member.needsSignIn));
    find('password').hidden = find('code-option').hidden = !canSignIn;
    find('sign-out').hidden = !state.member;
    find('enroll').hidden = !state.member || state.member.needsSignIn || !state.bridge ||
      Boolean(state.device && !state.device.needsEnrollment);
    if (state.member) field(status, 'share.account', state.member.needsSignIn ? message('share.expired') : state.member.actor);
    if (state.device) field(status, 'share.device', state.device.needsEnrollment ? message('share.enroll-again') : state.device.id);
    if (state.revocationConfirmed === false) setText(feedback, message('share.revoke-unconfirmed'));
    else if (state.deviceDetached) setText(feedback, message('share.device-detached'));
    if (certificate && state[certificate.name]?.origin !== certificate.origin) hideCertificate();
  }

  function hideCertificate() {
    certificate = undefined;
    detail.hidden = true;
    find('trust').reset();
  }

  function showCertificate(name, value) {
    certificate = { name, ...value };
    const info = find('certificate-info');
    info.replaceChildren();
    field(info, 'share.' + name, value.origin);
    field(info, 'share.presented-fingerprint', value.fingerprint);
    field(info, 'share.certificate-expiry', formatDate(Date.parse(value.expiresAt)));
    find('trust').reset();
    detail.hidden = false;
    find('trust').elements.namedItem('fingerprint').focus();
  }

  function display(next) {
    if (busy) return;
    pane = next;
    for (const choice of ['connection', 'catalog']) {
      find('open-' + choice).setAttribute('aria-pressed', String(next === choice));
      find(choice + '-pane').hidden = next !== choice;
    }
    hideCertificate();
    find('asset-detail').hidden = true;
    return next === 'catalog' ? run('/catalog', undefined, catalog) : run();
  }

  function catalog(view) {
    listing = view;
    find('refresh-catalog').disabled = !view.ready;
    const category = find('category');
    const selected = category.value;
    const categories = [...new Set(view.items.flatMap((item) => item.categories))].sort();
    category.replaceChildren(optionText(message('share.all-categories'), ''), ...categories.map((value) => optionText(value, value)));
    category.value = categories.includes(selected) ? selected : '';
    const summary = !view.ready ? message('server.share-bridge-required') : view.refreshed
      ? message(view.fresh ? 'share.refreshed' : 'share.cached', { time: formatDate(Date.parse(view.refreshed)) })
      : message('share.catalog-unloaded');
    setText(find('catalog-status'), summary);
    find('asset-detail').hidden = true;
    renderItems();
  }

  function renderItems() {
    const list = find('catalog-items');
    list.replaceChildren();
    if (!listing?.refreshed && !listing?.installed?.length) return;
    const query = find('search').value.trim().toLowerCase();
    const kind = find('kind').value;
    const category = find('category').value;
    const state = find('filter-state').value;
    const families = new Map();
    const visible = [...listing.items, ...listing.installed.filter((local) =>
      !listing.items.some((item) => exactIdentity(item.asset) === exactIdentity(local.asset)))
      .map((item) => ({ ...item, installed: true, categories: [], permissions: [], dependencies: [], localOnly: true }))];
    for (const item of visible) {
      const id = identity(item.asset);
      const search = [id, item.description, item.publisher, ...item.categories].join(' ').toLowerCase();
      if ((query && !search.includes(query)) || (kind && item.kind !== kind) || (category && !item.categories.includes(category)) ||
          (state === 'installed' && !item.installed) || (state === 'updates' && !item.update) || (state === 'selected' && !item.selected)) continue;
      const key = item.kind + '/' + id;
      if (!families.has(key)) families.set(key, []);
      families.get(key).push(item);
    }
    for (const items of families.values()) {
      const item = items[0];
      const row = element('li');
      const group = element('details');
      const versions = element('div');
      versions.className = 'capability-toolbar';
      for (const version of items) {
        const select = element('button', version.asset.version);
        select.type = 'button';
        select.addEventListener('click', () => {
          if (busy) return;
          assetDetail(version);
          find('asset-title').focus();
          if (!version.localOnly) void run('/detail', { asset: version.asset }, (item) => assetDetail({ ...version, ...item }));
        });
        versions.append(select);
      }
      group.append(element('summary', identity(item.asset)), element('p', kindLabel(item.kind)), versions);
      row.append(group);
      list.append(row);
    }
    if (!families.size) list.append(element('li', message('share.catalog-empty')));
  }

  function assetDetail(item) {
    setText(find('asset-title'), exactIdentity(item.asset));
    setText(find('asset-description'), item.description);
    const info = find('asset-info');
    info.replaceChildren();
    field(info, 'share.kind', kindLabel(item.kind));
    if (item.publisher) field(info, 'share.publisher', item.publisher);
    if (item.visibility) field(info, 'share.visibility', item.visibility);
    field(info, 'share.permissions', item.permissions.join(', ') || message('share.none'));
    field(info, 'share.dependencies', item.dependencies.map(exactIdentity).join(', ') || message('share.none'));
    if (item.categories.length) field(info, 'share.category', item.categories.join(', '));
    if (item.risk) field(info, 'share.risk', item.risk);
    if (item.sha256) field(info, 'share.artifact-hash', item.sha256);
    if (item.versions?.length) field(info, 'share.versions', item.versions.join(', '));
    if (item.deprecated) field(info, 'share.state', message('share.deprecated'));
    else if (item.installed) field(info, 'share.state', message('share.installed'));
    else if (item.update) field(info, 'share.state', message('share.updates'));
    else if (item.selected) field(info, 'share.state', message('share.selected'));
    const controls = find('asset-actions');
    controls.replaceChildren();
    if (item.installed) controls.append(button('share.uninstall', () => {
      if (window.confirm(t('share.uninstall-confirm', { asset: exactIdentity(item.asset) }))) {
        void run('/remove', { asset: item.asset }, catalog);
      }
    }));
    if (item.installable && !item.installed && !item.deprecated) {
      controls.append(button(item.update ? 'share.update' : 'share.install', () => {
        if (window.confirm(t('share.install-confirm', { asset: exactIdentity(item.asset) }))) {
          void run('/install', { asset: item.asset, sha256: item.sha256, confirmed: true }, catalog);
        }
      }));
    } else if (!item.installed && !item.deprecated) controls.append(element('p', message('share.unsupported')));
    if (item.selected) controls.append(button('share.revoke-selection', () => {
      if (window.confirm(t('share.revoke-selection-confirm', { asset: exactIdentity(item.asset) }))) {
        void run('/revoke', { asset: item.asset }, catalog);
      }
    }));
    if (item.kind === 'workflow' && item.installed) controls.append(element('p', message('capabilities.workflow-coming')));
    if (item.kind === 'skill' && item.installed) controls.append(element('p', message('share.enable-skill')));
    find('asset-detail').hidden = false;
  }

  settings.addEventListener('submit', (event) => {
    event.preventDefault();
    const { portal = '', bridge = '' } = Object.fromEntries(new FormData(settings));
    void run('/configure', { portal: portal.trim(), bridge: bridge.trim() });
  });
  find('check').addEventListener('click', () => void run('/check', {}));
  find('open-connection').addEventListener('click', () => void display('connection'));
  find('open-catalog').addEventListener('click', () => void display('catalog'));
  find('refresh-catalog').addEventListener('click', () => void run('/catalog', {}, catalog));
  find('search').addEventListener('input', renderItems);
  find('kind').addEventListener('change', renderItems);
  find('category').addEventListener('change', renderItems);
  find('filter-state').addEventListener('change', renderItems);
  find('sign-out').addEventListener('click', () => {
    if (window.confirm(t('share.sign-out-confirm'))) void run('/sign-out', {});
  });
  find('enroll').addEventListener('click', () => {
    if (window.confirm(t('share.enroll-confirm'))) void run('/enroll', { confirmed: true });
  });
  for (const mode of ['password', 'code']) {
    const form = find(mode);
    form.addEventListener('submit', (event) => {
      event.preventDefault();
      const data = Object.fromEntries(new FormData(form));
      form.reset();
      void run('/sign-in', { mode, ...data });
    });
  }
  const trust = find('trust');
  trust.addEventListener('submit', (event) => {
    event.preventDefault();
    if (!certificate) return;
    const { name, origin } = certificate;
    const { fingerprint } = Object.fromEntries(new FormData(trust));
    void run('/trust', { endpoint: name, origin, fingerprint }, (state) => {
      hideCertificate();
      connection(state);
    });
  });
  return () => display(pane);
}
