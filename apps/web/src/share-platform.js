import { errorText, request, serverText } from './api.js';
import { formatDate, message, optionText, resolveText, setText, t } from './i18n.js';

const endpoint = '/api/capabilities/share';
const find = (id) => document.getElementById('share-' + id);
// Defaults for the Share Platform test deployment. Advanced URLs can use other ports.
const ports = { portal: 8776, bridge: 8775 };
const endpointNames = Object.keys(ports);

function platformHost(value) {
  if (!value || /[/?#\\@%\s]/.test(value)) return '';
  const address = value.includes(':') && !value.startsWith('[') ? '[' + value + ']' : value;
  try {
    const url = new URL('https://' + address);
    return address.startsWith('[') && !address.endsWith(']') ? '' : url.hostname;
  } catch { return ''; }
}

function element(tag, content) {
  const node = document.createElement(tag);
  if (content !== undefined) setText(node, content);
  return node;
}

function button(label, action) {
  const control = element('button', label);
  control.type = 'button';
  control.addEventListener('click', action);
  return control;
}

function field(list, label, value) {
  const detail = element('dd', value);
  list.append(element('dt', label), detail);
  return detail;
}

const identity = (asset) => asset.namespace + '/' + asset.name;
const exactIdentity = (asset) => identity(asset) + '@' + asset.version;
const kinds = { skill: message('capabilities.skills'), workflow: message('capabilities.workflows'),
  knowledge: message('ui.knowledge-base'), bi_dataset: message('ui.knowledge-base'), plugin: message('capabilities.plugins'), mcp: 'MCP' };
const kindLabel = (kind) => Object.hasOwn(kinds, kind) ? kinds[kind] : kind;
const endpointLabels = { portal: message('share.endpoint.portal'), bridge: message('share.endpoint.bridge') };
const trustLabels = {
  portal: message('share.confirm-trust.portal'),
  bridge: message('share.confirm-trust.bridge'),
  both: message('share.confirm-trust.both'),
};
const healthLabels = {
  unchecked: message('share.health.unchecked'),
  online: message('share.health.online'),
  'share-offline': message('share.health.share-offline'),
  'share-certificate-untrusted': message('share.health.share-certificate-untrusted'),
  'share-certificate-changed': message('share.health.share-certificate-changed'),
  'share-platform-refused': message('share.health.share-platform-refused'),
};
const classificationLabels = {
  public: message('externalHelpers.label.public'),
  unclassified: message('externalHelpers.label.unclassified'),
};
const reviewLabels = {
  pending: message('share.review.pending'), approved: message('share.review.approved'),
  rejected: message('share.review.rejected'), withdrawn: message('share.review.withdrawn'),
};
const signInRejections = new Set([
  'share-sign-in-required', 'share-denied', 'share-sign-in-account-disabled', 'share-sign-in-password-not-set',
  'share-sign-in-code-expired', 'share-sign-in-invitation-expired', 'share-sign-in-invitation-unavailable',
]);

function signInError(error, mode) {
  switch (error.detail?.code) {
    case 'share-sign-in-required':
      return mode === 'code' ? message('share.sign-in-code-rejected') : message('share.sign-in-password-rejected');
    case 'share-offline': return message('share.sign-in-unreachable');
    case 'share-certificate-untrusted': return message('share.sign-in-untrusted');
    case 'share-certificate-changed': return message('share.sign-in-certificate-changed');
    case 'share-platform-refused':
    case 'share-invalid-reply':
    case 'internal-error': return message('share.sign-in-server-error');
    default: return errorText(error);
  }
}

const signedInActor = (state) => state?.member?.needsSignIn ? undefined : state?.member?.actor;

export function bindSharePlatform(canReviewWorkflow) {
  const workspace = find('workspace');
  const settings = find('settings');
  const detail = find('detail');
  const feedback = find('feedback');
  const input = (name) => settings.elements.namedItem(name);
  const signInModes = ['password', 'code'];
  const signInButtons = signInModes.map((mode) => find(mode).querySelector('button[type="submit"]'));
  const signInStatuses = signInModes.map((mode) => find(mode + '-status'));
  let draftDirty = false;
  let draftRevision = 0;
  let connectionState;
  let certificate;
  let busy = false;
  let signingIn;
  let pane = 'connection';
  let listing;
  let publishInput;
  let publishRows = [];
  let unresolvedSubmissions = [];
  let publishRevision = 0;

  function setBusy(value, action) {
    busy = value;
    for (const submit of signInButtons) submit.disabled = value;
    find('trust-submit').disabled = value;
    find('enrollment-retry').disabled = value;
    // The sign-in live regions should announce progress while the request is pending.
    if (value && action !== '/sign-in') workspace.setAttribute('aria-busy', 'true');
    else workspace.removeAttribute('aria-busy');
  }

  async function run(action = '', data, render = connection, onError) {
    if (busy) return;
    setBusy(true, action);
    feedback.replaceChildren();
    try { render(await request(endpoint + action, { data })); }
    catch (error) {
      if (onError) {
        onError(error);
        return;
      }
      setText(feedback, errorText(error));
      if (action !== '' && action !== '/detail') {
        try {
          if (pane === 'catalog') catalog(await request(endpoint + '/catalog'));
          else if (pane === 'publish') publishing(await request(endpoint + '/submissions'));
          else connection(await request(endpoint));
        }
        catch { /* Preserve the original error. */ }
      }
    } finally {
      setBusy(false, action);
    }
  }

  function fillSettings(state) {
    for (const name of endpointNames) input(name).value = state[name]?.origin ?? '';
    const portal = state.portal && new URL(state.portal.origin).hostname;
    const bridge = state.bridge && new URL(state.bridge.origin).hostname;
    input('host').value = portal && portal === bridge ? portal : '';
  }

  function connection(state) {
    const previousActor = signedInActor(connectionState);
    const actor = signedInActor(state);
    connectionState = state;
    if (!draftDirty) fillSettings(state);
    connectionHealth(state);
    const canSignIn = Boolean(!draftDirty && state.portal && (!actor || state.enrollmentError === 'share-enroll-token-expired'));
    find('password').hidden = find('code-option').hidden = !canSignIn;
    find('sign-out').hidden = !state.member;
    if (actor !== previousActor) setText(find('signed-in'), actor ? message('share.signed-in', { account: actor }) : '');
    const linked = Boolean(actor && state.device && !state.device.needsEnrollment);
    const trusted = endpointNames.every((name) => state[name]?.health === 'online' ||
      (state[name]?.health === 'unchecked' && state[name]?.fingerprint));
    const summary = [trusted && 'share.certificate-ok', actor && 'share.sign-in-ok', linked && 'share.device-ok'].filter(Boolean);
    setText(find('connection-summary'), () => summary.map((key) => t(key)).join(' · '));
    const enrollment = find('enrollment');
    const error = state.enrollmentError;
    enrollment.hidden = draftDirty || !state.member || (!error && (!actor || linked));
    find('enrollment-retry').hidden = !actor || (error === 'share-bridge-required' && !state.bridge);
    const enrollmentStatus = find('enrollment-status');
    enrollmentStatus.classList.toggle('share-error', Boolean(error));
    setText(enrollmentStatus, error === 'share-bridge-required' ? message('share.link-configure-bridge')
      : error ? serverText({ code: error }) : message('share.link-notice'));
    if (state.revocationConfirmed === false) setText(feedback, message('share.revoke-unconfirmed'));
    else if (state.deviceDetached) setText(feedback, message('share.device-detached'));
  }

  function afterEnrollment(state) {
    connection(state);
    if (state.catalog) catalog(state.catalog);
    if (state.catalogError) setText(feedback, serverText({ code: state.catalogError }));
  }

  function connectionHealth(state) {
    const status = find('status');
    const options = find('trust-options');
    status.replaceChildren();
    options.replaceChildren();
    find('check-heading').hidden = !state.checked;
    const groups = new Map();
    for (const name of endpointNames) {
      const checked = state.checked?.find((item) => item.name === name);
      const value = state.checked ? checked : state[name];
      const health = value ? healthLabels[value.health] : message('share.unconfigured');
      const row = element('div');
      row.className = 'share-health-row';
      row.append(element('dt', () => t('share.endpoint-prefix', { endpoint: resolveText(endpointLabels[name]) })), element('dd', health));
      status.append(row);
      if (!value) continue;
      const fingerprint = checked?.certificate?.fingerprint ?? value.fingerprint;
      if (checked) row.append(element('dd', checked.origin));
      if (fingerprint) {
        const text = element('dd');
        text.className = 'share-fingerprint';
        text.append('SHA-256 ', element('code', fingerprint));
        row.append(text);
      }
      if (checked?.certificate && fingerprint !== value.fingerprint) {
        if (!groups.has(fingerprint)) groups.set(fingerprint, []);
        groups.get(fingerprint).push({ name, origin: checked.origin, ...checked.certificate });
      }
      if (value.origin !== state[name]?.origin) continue;
      const tools = element('div');
      tools.className = 'capability-toolbar';
      if (!state.checked) {
        const label = value.health === 'share-certificate-changed' || value.health === 'share-certificate-untrusted'
          ? message('share.trust') : message('share.inspect');
        tools.append(button(label, () => {
          const urls = Object.fromEntries(endpointNames.map((name) => [name, state[name]?.origin ?? '']));
          const revision = draftRevision;
          void run('/check', urls, (result) => {
            if (revision !== draftRevision) return;
            const presented = result.checked.find((item) => item.name === name)?.certificate;
            if (!presented) {
              connection(result);
              return;
            }
            const entries = result.checked.filter((item) => item.certificate?.fingerprint === presented.fingerprint)
              .map((item) => ({ name: item.name, origin: item.origin, ...item.certificate }));
            showCertificate(entries, { urls, saves: false });
          });
        }));
      }
      if (value.fingerprint) tools.append(button(message('share.clear-trust'), () => {
        if (window.confirm(t('share.clear-confirm'))) void run('/clear-trust', { endpoint: name });
      }));
      if (tools.childElementCount) {
        const actions = element('dd');
        actions.append(tools);
        row.append(actions);
      }
    }
    const urls = Object.fromEntries(endpointNames.map((name) => [name, state.checked?.find((item) => item.name === name)?.origin ?? '']));
    const saves = endpointNames.some((name) => urls[name] !== (state[name]?.origin ?? ''));
    for (const entries of groups.values()) {
      const target = entries.length === 2 ? 'both' : entries[0].name;
      options.append(button(trustLabels[target], () => showCertificate(entries, { urls, saves })));
    }
  }

  function hideCertificate() {
    certificate = undefined;
    if (detail.open) detail.close();
  }

  function showError(field, text) {
    const error = find(field + '-error');
    setText(error, text ?? '');
    error.hidden = !text;
    const control = input(field);
    if (!control) return;
    if (!text) {
      control.removeAttribute('aria-invalid');
      return;
    }
    control.setAttribute('aria-invalid', 'true');
    if (field === 'portal' || field === 'bridge') find('advanced').open = true;
    control.focus();
  }

  function clearSetupErrors() {
    for (const field of ['host', ...endpointNames, 'setup']) showError(field, undefined);
  }

  function setupError(error, urls) {
    const { code, params } = error.detail ?? {};
    if (code === 'share-invalid-url' && endpointNames.includes(params?.field)) {
      showError(params.field, errorText(error));
    } else if (code === 'share-sign-out-first' || code === 'share-portal-required') {
      const host = platformHost(input('host').value.trim());
      const useHost = (!urls.portal && !urls.bridge) || (host && urls.portal === 'https://' + host + ':' + ports.portal);
      showError(useHost ? 'host' : 'portal', code === 'share-sign-out-first' ? message('share.change-portal-sign-out') : errorText(error));
    } else {
      showError('setup', errorText(error));
    }
  }

  function setup(action) {
    if (busy) return;
    clearSetupErrors();
    hideCertificate();
    const host = input('host').value.trim();
    if (host && !platformHost(host)) {
      showError('host', message('share.invalid-host'));
      return;
    }
    const urls = Object.fromEntries(endpointNames.map((name) => [name, input(name).value.trim()]));
    const revision = draftRevision;
    void run(action, urls, (state) => {
      const currentDraft = revision === draftRevision;
      if (currentDraft && action === '/configure') {
        draftDirty = false;
        setText(find('saved'), message('share.saved'));
      }
      connection(currentDraft ? state : { ...state, checked: undefined });
    }, (error) => {
      if (revision === draftRevision) setupError(error, urls);
    });
  }

  function showCertificate(entries, setup) {
    certificate = { entries, setup, revision: draftRevision };
    const info = find('certificate-info');
    info.replaceChildren();
    for (const { name, origin } of entries) field(info, endpointLabels[name], origin);
    const fingerprint = field(info, message('share.presented-fingerprint'));
    fingerprint.className = 'share-fingerprint';
    const groups = entries[0].fingerprint.toUpperCase().match(/.{4}/g);
    const code = element('code');
    code.append(element('strong', groups[0]), ':' + groups.slice(1, -1).join(':') + ':', element('strong', groups.at(-1)));
    fingerprint.append(code);
    field(info, message('share.certificate-expiry'), formatDate(Date.parse(entries[0].expiresAt)));
    showError('trust', undefined);
    setText(find('trust-submit'), setup.saves ? message('share.save-and-trust') : message('share.trust'));
    detail.showModal();
  }

  function display(next) {
    if (busy) return;
    pane = next;
    for (const choice of ['connection', 'catalog', 'publish']) {
      find('open-' + choice).setAttribute('aria-pressed', String(next === choice));
      find(choice + '-pane').hidden = next !== choice;
    }
    hideCertificate();
    find('asset-detail').hidden = true;
    hidePreview();
    if (next === 'catalog') return run('/catalog', undefined, catalog);
    if (next === 'publish') {
      publishRows = [];
      return run('/submissions', undefined, publishing);
    }
    return run();
  }

  function catalog(view) {
    listing = view;
    find('refresh-catalog').disabled = !view.ready;
    const category = find('category');
    const selected = category.value;
    const categories = [...new Set(view.items.flatMap((item) => item.categories))].sort();
    category.replaceChildren(optionText(message('share.all-categories'), ''), ...categories.map((value) => optionText(value, value)));
    category.value = categories.includes(selected) ? selected : '';
    const time = formatDate(Date.parse(view.refreshed));
    const summary = !view.ready ? message('server.share-bridge-required') : !view.refreshed ? message('share.catalog-unloaded')
      : view.fresh ? message('share.refreshed', { time }) : message('share.cached', { time });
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
      if ((query && !search.includes(query)) || (kind && item.kind !== kind && !(kind === 'knowledge' && item.kind === 'bi_dataset')) || (category && !item.categories.includes(category)) ||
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
    field(info, message('share.kind'), kindLabel(item.kind));
    if (item.publisher) field(info, message('share.publisher'), item.publisher);
    if (item.visibility) field(info, message('share.visibility'), item.visibility);
    field(info, message('share.permissions'), item.permissions.join(', ') || message('share.none'));
    field(info, message('share.dependencies'), item.dependencies.map(exactIdentity).join(', ') || message('share.none'));
    if (item.categories.length) field(info, message('share.category'), item.categories.join(', '));
    if (item.risk) field(info, message('share.risk'), item.risk);
    if (item.sha256) field(info, message('share.artifact-hash'), item.sha256);
    if (item.versions?.length) field(info, message('share.versions'), item.versions.join(', '));
    if (item.deprecated) field(info, message('share.state'), message('share.deprecated'));
    else if (item.installed) field(info, message('share.state'), message('share.installed'));
    else if (item.update) field(info, message('share.state'), message('share.updates'));
    else if (item.selected) field(info, message('share.state'), message('share.selected'));
    const controls = find('asset-actions');
    controls.replaceChildren();
    if (item.hashConflict) controls.append(element('p', message('server.share-hash-mismatch')));
    if (item.installed) controls.append(button(message('share.uninstall'), () => {
      if (window.confirm(t('share.uninstall-confirm', { asset: exactIdentity(item.asset) }))) {
        void run('/remove', { asset: item.asset }, catalog);
      }
    }));
    if (item.installable && !item.installed && !item.deprecated) {
      let consent;
      if (item.kind === 'knowledge') {
        const label = element('label');
        consent = element('input');
        consent.type = 'checkbox';
        label.append(consent, element('span', message('capabilities.knowledge-consent')));
        controls.append(label);
      }
      controls.append(button(item.update ? message('share.update') : message('share.install'), () => {
        if (window.confirm(t('share.install-confirm', { asset: exactIdentity(item.asset) }))) {
          void run('/install', { asset: item.asset, sha256: item.sha256, confirmed: true, allowModel: Boolean(consent?.checked) }, catalog);
        }
      }));
    } else if (!item.installed && !item.deprecated) controls.append(element('p', message('share.unsupported')));
    if (item.selected) controls.append(button(message('share.revoke-selection'), () => {
      if (window.confirm(t('share.revoke-selection-confirm', { asset: exactIdentity(item.asset) }))) {
        void run('/revoke', { asset: item.asset }, catalog);
      }
    }));
    if (item.kind === 'workflow' && item.installed) controls.append(element('p', canReviewWorkflow()
      ? message('share.review-workflow') : message('share.enable-workflows')));
    if (item.kind === 'skill' && item.installed) controls.append(element('p', message('share.enable-skill')));
    if (item.kind === 'bi_dataset' && item.installed) controls.append(element('p', message('share.knowledge-manage-local')));
    if (item.kind === 'knowledge' && item.installed) {
      if (item.modelEnabled) controls.append(element('p', message('capabilities.knowledge-bind')));
      else if (!item.localOnly && !item.hashConflict && !item.deprecated) controls.append(button(message('share.allow-model'), () => {
        if (window.confirm(t('capabilities.knowledge-consent'))) {
          void run('/install', { asset: item.asset, sha256: item.sha256, confirmed: true, allowModel: true }, catalog);
        }
      }));
    }
    find('asset-detail').hidden = false;
  }

  const publishForm = find('publish-form');
  const publishSource = find('publish-source');
  const authorization = find('publish-authorization');
  const classification = find('classification-confirm');
  const submit = find('submit');

  function publishing(view) {
    const selected = publishSource.value;
    const counts = new Map();
    for (const { title } of view.sources) if (title) counts.set(title, (counts.get(title) ?? 0) + 1);
    const sources = view.sources.map(({ kind, id, title, revision }) => {
      const label = title ? [title, revision, ...(counts.get(title) > 1 ? [id] : [])].join(' · ') : id;
      return optionText(() => resolveText(kindLabel(kind)) + ' · ' + label, JSON.stringify({ kind, id, revision }));
    });
    publishSource.replaceChildren(optionText(message('share.choose-source'), ''), ...sources);
    if (sources.some(({ value }) => value === selected)) publishSource.value = selected;
    publishForm.hidden = !view.ready || !sources.length;
    find('refresh-submissions').disabled = !view.ready;
    if (!view.ready) setText(find('publish-status'), message('server.share-sign-in-required'));
    else if (view.unresolved.length) setText(find('publish-status'), message('share.unresolved', { assets: view.unresolved.join(', ') }));
    else if (!sources.length) setText(find('publish-status'), message('share.no-sources'));
    else find('publish-status').replaceChildren();
    if (!view.ready) publishRows = [];
    else if (view.submissions) publishRows = view.submissions;
    unresolvedSubmissions = view.unresolved;
    renderSubmissions();
    updateNamespace();
  }

  function renderSubmissions() {
    const list = find('submission-list');
    list.replaceChildren();
    for (const row of publishRows) {
      const node = element('li', undefined);
      const tools = element('div');
      tools.className = 'capability-toolbar';
      tools.append(element('strong', exactIdentity(row.asset)), element('span', reviewLabels[row.status]),
        element('span', formatDate(Date.parse(row.submittedAt))));
      if (unresolvedSubmissions.includes(identity(row.asset))) {
        tools.append(element('span', row.id), button(message('share.match-submission'), () => {
          if (window.confirm(t('share.match-confirm', { id: row.id }))) {
            void run('/reconcile-submission', { family: identity(row.asset), id: row.id, confirmed: true }, publishing);
          }
        }));
      }
      if (row.status === 'pending') tools.append(button(message('share.withdraw'), () => {
        if (window.confirm(t('share.withdraw-confirm', { asset: exactIdentity(row.asset) }))) {
          void run('/withdraw', { id: row.id }, showReceipt);
        }
      }));
      node.append(tools);
      list.append(node);
    }
    const recovery = find('submission-recovery');
    recovery.replaceChildren();
    for (const family of unresolvedSubmissions) {
      const reset = element('button', message('share.submission-absent', { family }));
      reset.type = 'button';
      reset.addEventListener('click', () => {
        if (window.confirm(t('share.absent-confirm', { family }))) {
          void run('/reconcile-submission', { family, id: '', confirmed: true }, publishing);
        }
      });
      recovery.append(reset);
    }
  }

  function showReceipt(receipt) {
    publishRows = [receipt, ...publishRows.filter(({ id }) => id !== receipt.id)];
    hidePreview();
    renderSubmissions();
  }

  function hidePreview() {
    publishRevision++;
    publishInput = undefined;
    find('publish-detail').hidden = true;
    find('publish-payload').replaceChildren();
    authorization.checked = false;
    classification.checked = false;
    submit.disabled = true;
  }

  function updateNamespace() {
    const kind = publishSource.value && JSON.parse(publishSource.value).kind;
    const knowledge = kind === 'bi_dataset';
    const namespace = publishForm.elements.namedItem('namespace');
    find('namespace-field').hidden = !knowledge && kind !== 'skill';
    namespace.required = !find('namespace-field').hidden;
    find('knowledge-submission').hidden = !knowledge;
    find('change-field').hidden = knowledge;
    publishForm.elements.namedItem('change').disabled = knowledge;
    const visibility = publishForm.elements.namedItem('visibility');
    const team = publishForm.elements.namedItem('team');
    visibility.disabled = team.disabled = !knowledge;
    const note = publishForm.elements.namedItem('note');
    note.maxLength = knowledge ? 500 : 1024;
  }

  publishForm.addEventListener('input', hidePreview);
  publishSource.addEventListener('change', () => {
    publishForm.elements.namedItem('visibility').value = 'private';
    publishForm.elements.namedItem('team').value = '';
    updateNamespace();
  });
  publishForm.addEventListener('submit', (event) => {
    event.preventDefault();
    if (!publishSource.value) return;
    const revision = publishRevision;
    const data = { ...Object.fromEntries(new FormData(publishForm)), ...JSON.parse(publishSource.value) };
    void run('/publish-preview', data, ({ origin, asset, payload, digest, nextVersion, exportedAt, visibility }) => {
      if (revision !== publishRevision) return;
      publishInput = { ...data, digest, exportedAt };
      const knowledge = data.kind === 'bi_dataset';
      find('classification-field').hidden = !knowledge;
      setText(find('authorization-label'), knowledge ? message('share.knowledge-rights-confirm') : message('share.authorize-submission'));
      const info = find('publish-info');
      info.replaceChildren();
      field(info, message('share.portal'), origin);
      field(info, message('share.next-version'), identity(asset) + '@' + nextVersion);
      field(info, message('share.visibility'), visibility === 'team' ? message('share.team') : message('share.private'));
      const preview = find('publish-payload');
      preview.hidden = knowledge;
      if (knowledge) {
        field(info, message('ui.knowledge-base'), payload.title);
        field(info, message('knowledge.release'), payload.revision);
        field(info, message('references.classification'), classificationLabels[payload.classification]);
        field(info, message('share.knowledge-review-content'), message('share.knowledge-review-counts', payload));
      } else setText(preview, JSON.stringify(payload, null, 2));
      find('publish-detail').hidden = false;
      find('publish-preview-heading').focus();
    });
  });
  const readyToSubmit = () => Boolean(publishInput && authorization.checked &&
    (publishInput.kind !== 'bi_dataset' || classification.checked));
  for (const control of [authorization, classification]) control.addEventListener('change', () => { submit.disabled = !readyToSubmit(); });
  submit.addEventListener('click', () => {
    if (readyToSubmit() && window.confirm(t('share.submit-confirm'))) {
      void run('/submit', { ...publishInput, confirmed: true, authorized: true,
        ...(publishInput.kind === 'bi_dataset' && { classificationConfirmed: true }) }, showReceipt);
    }
  });

  settings.addEventListener('input', (event) => {
    const wasDirty = draftDirty;
    draftDirty = true;
    draftRevision++;
    clearSetupErrors();
    setText(find('saved'), '');
    hideCertificate();
    if (connectionState && (!wasDirty || connectionState.checked)) connection({ ...connectionState, checked: undefined });
    if (event.target !== input('host')) return;
    const value = input('host').value.trim();
    const host = platformHost(value);
    if (value && !host) return;
    for (const name of endpointNames) input(name).value = host ? 'https://' + host + ':' + ports[name] : '';
  });
  settings.addEventListener('submit', (event) => {
    event.preventDefault();
    setup('/configure');
  });
  find('check').addEventListener('click', () => setup('/check'));
  find('open-connection').addEventListener('click', () => void display('connection'));
  find('open-catalog').addEventListener('click', () => void display('catalog'));
  find('open-publish').addEventListener('click', () => void display('publish'));
  find('refresh-submissions').addEventListener('click', () => void run('/submissions', {}, publishing));
  find('refresh-catalog').addEventListener('click', () => void run('/catalog', {}, catalog));
  find('search').addEventListener('input', renderItems);
  find('kind').addEventListener('change', renderItems);
  find('category').addEventListener('change', renderItems);
  find('filter-state').addEventListener('change', renderItems);
  find('sign-out').addEventListener('click', () => {
    if (window.confirm(t('share.sign-out-confirm'))) void run('/sign-out', {});
  });
  find('enrollment-retry').addEventListener('click', () => void run('/retry-enrollment', {}, afterEnrollment));
  function showSignInStatus(status, text, error = false) {
    status.classList.toggle('share-error', error);
    setText(status, text);
  }

  for (const mode of signInModes) {
    const form = find(mode);
    const credential = form.elements.namedItem(mode);
    const fields = [...form.querySelectorAll('input')];
    const status = find(mode + '-status');
    form.addEventListener('input', () => {
      if (!signingIn) showSignInStatus(status, '');
    });
    form.addEventListener('submit', async (event) => {
      event.preventDefault();
      if (busy) {
        if (signingIn !== mode) showSignInStatus(status, message('server.share-busy'), true);
        return;
      }
      const data = Object.fromEntries(new FormData(form));
      signingIn = mode;
      for (const field of fields) field.readOnly = true;
      for (const region of signInStatuses) showSignInStatus(region, region === status ? message('share.signing-in') : '');
      try {
        await run('/sign-in', { mode, ...data }, (state) => {
          credential.value = '';
          showSignInStatus(status, '');
          afterEnrollment(state);
        }, (error) => {
          if (signInRejections.has(error.detail?.code)) credential.value = '';
          showSignInStatus(status, signInError(error, mode), true);
        });
      } finally {
        signingIn = undefined;
        for (const field of fields) field.readOnly = false;
      }
    });
  }
  const trust = find('trust');
  find('trust-cancel').addEventListener('click', hideCertificate);
  detail.addEventListener('cancel', () => { certificate = undefined; });
  trust.addEventListener('submit', (event) => {
    event.preventDefault();
    if (busy || !certificate || !detail.open) return;
    const { entries, setup, revision } = certificate;
    showError('trust', undefined);
    const data = { ...setup.urls, names: entries.map(({ name }) => name), fingerprint: entries[0].fingerprint };
    void run('/trust-setup', data, (state) => {
      hideCertificate();
      const currentDraft = revision === draftRevision;
      if (currentDraft && setup.saves) {
        draftDirty = false;
        setText(find('saved'), message('share.saved'));
      }
      connection(currentDraft ? state : { ...state, checked: undefined });
    }, (error) => {
      if (revision === draftRevision) showError('trust', errorText(error));
    });
  });
  return () => display(pane);
}
