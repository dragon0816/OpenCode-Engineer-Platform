import { errorText, request, serverText } from './api.js';
import { formatDate, joinText, message, optionText, resolveText, setAttribute, setText, t } from './i18n.js';
import { bindTabs } from './tabs.js';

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
const displayName = (item) => item.displayName || item.asset.name.replace(/(^|-)([a-z])/g, (_, join, letter) =>
  (join ? ' ' : '') + letter.toUpperCase()).replaceAll('-', ' ');
const kinds = { skill: message('share.kind.skill'), workflow: message('share.kind.workflow'), agent: message('share.kind.agent'),
  knowledge: message('ui.knowledge-base'), bi_dataset: message('ui.knowledge-base'), plugin: message('capabilities.plugins'), mcp: 'MCP' };
const kindLabel = (kind) => Object.hasOwn(kinds, kind) ? kinds[kind] : kind;
const catalogStatuses = { available: 'share.not-installed', installed: 'share.installed', updates: 'share.updates',
  incompatible: 'share.incompatible' };
const installLabel = (item) => item.update ? message('share.update') : message('share.install');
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
// Plugin and MCP items appear only when the marketplace advertises them.
const itemKinds = ['plugin', 'mcp'];
const isItem = (kind) => itemKinds.includes(kind);
const noFeatures = { plugin: { install: false, submit: false }, mcp: { install: false, submit: false } };
const effectLabels = { read: message('share.mcp-effect.read'), write: message('share.mcp-effect.write'), send: message('share.mcp-effect.send') };
const stripQuotes = (value) => value.trim().replace(/^"(.*)"$/, '$1');
const manageLabels = { plugin: message('share.manage-plugin'), mcp: message('share.manage-mcp') };
const transportLabels = { stdio: message('share.mcp-transport.stdio'), remote: message('share.mcp-transport.remote') };
const mcpConsentLabels = { stdio: message('share.mcp-consent.stdio'), remote: message('share.mcp-consent.remote') };

export function bindSharePlatform(openPanel, canReviewWorkflow, reviewPlugin) {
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
  let assetPanel;
  let publishInput;
  let publishRows = [];
  let unresolvedSubmissions = [];
  let publishRevision = 0;
  let features = noFeatures;

  function setBusy(value, action) {
    busy = value;
    for (const submit of signInButtons) submit.disabled = value;
    find('trust-submit').disabled = value;
    find('enrollment-retry').disabled = value;
    // The sign-in live regions should announce progress while the request is pending.
    if (value && action !== '/sign-in') workspace.setAttribute('aria-busy', 'true');
    else workspace.removeAttribute('aria-busy');
  }

  async function run(action = '', data, render = connection, onError, proposal) {
    if (busy) return;
    setBusy(true, action);
    feedback.replaceChildren();
    try { render(await request(endpoint + action, { data, proposal })); }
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
    const summary = [trusted && message('share.certificate-ok'), actor && message('share.sign-in-ok'),
      linked && message('share.device-ok')].filter(Boolean);
    setText(find('connection-summary'), joinText(summary));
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
    hideCertificate();
    assetPanel?.close();
    hidePreview();
    if (next === 'catalog') return run('/catalog', undefined, catalog);
    if (next === 'publish') {
      publishRows = [];
      return run('/submissions', undefined, publishing);
    }
    return run();
  }

  function showAvailability() {
    const none = itemKinds.every((kind) => !features[kind].install);
    find('availability').hidden = !none;
    for (const kind of itemKinds) {
      find('availability-' + kind).hidden = none || features[kind].install;
      find('kind').querySelector(`option[value="${kind}"]`).disabled = !features[kind].install;
    }
  }

  function catalog(view) {
    listing = view;
    features = view.features ?? noFeatures;
    showAvailability();
    find('refresh-catalog').disabled = !view.ready;
    const category = find('category');
    const selected = category.value;
    const categories = [...new Set(view.items.flatMap((item) => item.categories))].sort();
    category.replaceChildren(optionText(message('share.all-categories'), ''), ...categories.map((value) => optionText(value, value)));
    category.value = categories.includes(selected) ? selected : '';
    const time = formatDate(Date.parse(view.refreshed));
    const summary = !view.ready || !view.refreshed ? ''
      : view.fresh ? message('share.refreshed', { time }) : message('share.cached', { time });
    setText(find('catalog-status'), summary);
    renderItems();
    assetPanel?.close();
  }

  function renderItems() {
    const list = find('catalog-items');
    list.replaceChildren();
    const empty = find('catalog-empty');
    setText(empty, '');
    if (!listing?.ready || !listing.refreshed && !listing.installed.length) {
      setText(empty, listing?.ready ? message('share.catalog-unloaded') : message('share.catalog-disconnected'));
      return;
    }
    const query = find('search').value.trim().toLowerCase();
    const kind = find('kind').value;
    const category = find('category').value;
    const filter = find('filter-state').value;
    const families = new Map();
    const listed = new Set(listing.items.map((item) => exactIdentity(item.asset)));
    const visible = [...listing.items, ...listing.installed.filter((local) => !listed.has(exactIdentity(local.asset)))
      .map((item) => ({ ...item, installed: true, categories: [], permissions: [], dependencies: [], localOnly: true }))];
    for (const item of visible) {
      const key = item.kind + '/' + identity(item.asset);
      if (!families.has(key)) families.set(key, []);
      families.get(key).push(item);
    }
    let matchesType = false;
    for (const [key, items] of families) {
      const item = items[0];
      if (kind && item.kind !== kind && !(kind === 'knowledge' && item.kind === 'bi_dataset')) continue;
      matchesType = true;
      const installed = items.find((version) => version.installed);
      const update = items.find((version) => version.update);
      const target = update ?? installed ?? item;
      const status = update ? 'updates' : installed ? 'installed' : item.installable ? 'available' : 'incompatible';
      if (filter === 'selected' ? !items.some((version) => version.selected) : filter && status !== filter &&
          !(filter === 'installed' && installed)) continue;
      const categories = [...new Set(items.flatMap((version) => version.categories))];
      if (category && !categories.includes(category)) continue;
      const search = [identity(item.asset), ...items.flatMap((version) => [displayName(version), version.description, version.publisher]),
        ...categories].join(' ').toLowerCase();
      if (query && !search.includes(query)) continue;
      list.append(catalogCard(key, item, items, categories, status, target));
    }
    if (!list.childElementCount) setText(empty, kind && !matchesType ? message('share.catalog-type-empty', { type: kindLabel(kind) })
      : families.size ? message('share.catalog-empty') : message('share.catalog-no-items'));
  }

  function catalogCard(key, item, items, categories, status, target) {
    const card = element('li');
    card.className = 'share-catalog-card';
    const name = displayName(item);
    const heading = element('h3', name);
    heading.setAttribute('data-ui-content', '');
    const tags = element('div');
    tags.className = 'share-card-tags';
    const badge = (text) => {
      const chip = element('span', text);
      chip.className = 'share-card-badge';
      return chip;
    };
    const statusBadge = badge(message(catalogStatuses[status]));
    statusBadge.dataset.status = status;
    tags.append(badge(kindLabel(item.kind)), statusBadge);
    card.append(heading, tags);
    if (item.description) {
      const description = element('p', item.description);
      description.className = 'share-card-description';
      card.append(description);
    }
    if (categories.length) {
      const chips = element('div');
      chips.className = 'share-card-tags';
      chips.append(...categories.map(badge));
      card.append(chips);
    }
    const info = element('p', message('share.card-version', { version: item.asset.version, publisher: item.publisher ?? item.asset.namespace }));
    info.className = 'share-muted';
    card.append(info);
    const actions = element('div');
    actions.className = 'share-card-actions';
    const open = button(message('share.details'), () => openAsset(item, items, open));
    open.className = 'share-card-detail';
    open.dataset.featureFocus = 'share-detail-' + key;
    setAttribute(open, 'aria-label', message('share.card-details', { name }));
    actions.append(open);
    if (status !== 'incompatible') {
      const action = button(status === 'installed' ? message('share.installed-ok') : installLabel(target), () => {
        if (target.kind === 'knowledge') openAsset(target, items, open);
        else installItem(target);
      });
      action.className = 'button-primary share-card-action';
      action.disabled = status === 'installed';
      action.dataset.featureFocus = 'share-action-' + key;
      actions.prepend(action);
    }
    card.append(actions);
    return card;
  }

  function openAsset(item, versions, opener) {
    if (busy) return;
    const panel = openPanel('marketplace-asset', displayName(item), opener, () => { assetPanel = undefined; });
    assetPanel = panel;
    showAssetVersion(panel, item, versions);
  }

  function showAssetVersion(panel, item, versions) {
    if (busy) return;
    assetDetail(panel, item, versions);
    if (!item.localOnly) void run('/detail', { asset: item.asset }, (result) => {
      if (!panel.signal.aborted) assetDetail(panel, { ...item, ...result }, versions);
    });
  }

  function installed(view, text) {
    catalog(view);
    setText(feedback, text);
  }

  // Plugins and MCP descriptors are confirmed in their own local consent dialogs after download.
  function consentStep(result, proposal, decline) {
    if (result.consent?.kind === 'plugin') reviewPlugin(result.consent,
      (view) => installed(view, message('share.plugin-installed')), proposal, decline);
    else if (result.consent?.kind === 'mcp') mcpConsent(result.consent, proposal, decline);
    else catalog(result);
  }

  function installItem(item, allowModel = false, proposal, decline) {
    if (busy) return;
    if (isItem(item.kind)) {
      if (proposal && !window.confirm(t('chatProposal.marketFetch'))) return;
      void run('/install', { asset: item.asset, sha256: item.sha256, confirmed: true },
        result => consentStep(result, result.proposalContinuation ?? proposal, decline),
        undefined, proposal);
      return;
    }
    const consent = t('share.install-confirm', { asset: exactIdentity(item.asset) });
    const permissions = item.permissions.join(', ') || t('share.none');
    const dependencies = item.dependencies.map(exactIdentity).join(', ') || t('share.none');
    const review = [`${t('share.permissions')}: ${permissions}`, `${t('share.dependencies')}: ${dependencies}`];
    if (item.risk) review.push(`${t('share.risk')}: ${item.risk}`);
    if (window.confirm(consent + '\n\n' + review.join('\n'))) {
      void run('/install', { asset: item.asset, sha256: item.sha256, confirmed: true, allowModel }, catalog, undefined, proposal);
    }
  }

  function assetDetail(panel, item, versions, proposal, decline) {
    panel.setTitle(displayName(item));
    const description = element('p', item.description);
    const id = element('p', exactIdentity(item.asset));
    id.className = 'share-muted';
    const controls = element('div');
    controls.className = 'capability-toolbar';
    const info = element('dl');
    info.className = 'share-asset-info';
    info.id = 'share-asset-info';
    const versionsLabel = element('h3', message('share.versions'));
    const versionControls = element('div');
    versionControls.className = 'capability-toolbar share-asset-versions';
    for (const version of versions) {
      const select = button(version.asset.version, () => showAssetVersion(panel, version, versions));
      select.setAttribute('aria-pressed', String(exactIdentity(version.asset) === exactIdentity(item.asset)));
      versionControls.append(select);
    }
    field(info, message('share.kind'), kindLabel(item.kind));
    if (item.publisher) field(info, message('share.publisher'), item.publisher);
    if (item.visibility) field(info, message('share.visibility'), item.visibility);
    field(info, message('share.permissions'), item.permissions.join(', ') || message('share.none'));
    field(info, message('share.dependencies'), item.dependencies.map(exactIdentity).join(', ') || message('share.none'));
    if (item.categories.length) field(info, message('share.category'), item.categories.join(', '));
    if (item.risk) field(info, message('share.risk'), item.risk);
    if (item.sha256) field(info, message('share.artifact-hash'), item.sha256);
    if (item.reviewedAt) field(info, message('share.review-status'),
      message('share.review-approved-date', { date: formatDate(Date.parse(item.reviewedAt)) }));
    if (item.versions?.length) field(info, message('share.versions'), item.versions.join(', '));
    if (item.deprecated) field(info, message('share.state'), message('share.deprecated'));
    else if (item.installed) field(info, message('share.state'), message('share.installed'));
    else if (item.update) field(info, message('share.state'), message('share.updates'));
    else if (item.selected) field(info, message('share.state'), message('share.selected'));
    controls.id = 'share-asset-actions';
    if (item.hashConflict) controls.append(element('p', message('server.share-hash-mismatch')));
    if (item.installed && isItem(item.kind)) controls.append(element('p', manageLabels[item.kind]));
    if (item.installed && !isItem(item.kind)) controls.append(button(message('share.uninstall'), () => {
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
      const action = button(installLabel(item), (event) => {
        if (proposal && !event.isTrusted) return;
        installItem(item, Boolean(consent?.checked), proposal, decline);
      });
      action.className = 'button-primary';
      controls.append(action);
    } else if (!item.installed && !item.deprecated) {
      controls.append(element('p', isItem(item.kind) ? message('share.item-unsupported-detail') : message('share.unsupported')));
    }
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
    const changelog = element('p', item.changelog || message('share.none'));
    changelog.className = 'share-asset-changelog';
    const focusedVersion = panel.body.querySelector('.share-asset-versions')?.contains(document.activeElement);
    panel.body.id = 'share-asset-detail';
    panel.body.replaceChildren(id, description, versionsLabel, versionControls, info,
      element('h3', message('share.changelog')), changelog, controls);
    if (focusedVersion) versionControls.querySelector('[aria-pressed="true"]').focus();
  }

  const mcpDialog = find('mcp-dialog');

  function mcpConsent({ token, descriptor, marketplace }, proposal, decline) {
    const opener = document.activeElement;
    const local = descriptor.transport === 'stdio';
    const heading = element('h2', message('share.mcp-dialog-title'));
    heading.id = 'share-mcp-title';
    const info = element('dl');
    info.className = 'share-asset-info';
    field(info, message('share.kind'), 'MCP');
    field(info, message('share.publisher'), marketplace.publisher);
    field(info, message('share.review-status'), marketplace.reviewedAt
      ? message('share.review-approved-date', { date: formatDate(Date.parse(marketplace.reviewedAt)) }) : message('share.review.approved'));
    field(info, message('share.mcp-transport'), transportLabels[descriptor.transport]);
    if (local) {
      field(info, message('share.mcp-program'), descriptor.command.program);
      field(info, message('share.mcp-arguments'), descriptor.command.args.join(' ') || message('share.none'));
    } else field(info, message('share.mcp-url'), descriptor.url);
    const tools = element('ul');
    tools.append(...descriptor.tools.map((tool) => {
      const row = element('li');
      row.append(element('strong', tool.name), ' · ', element('span', effectLabels[tool.effect]));
      if (tool.description) row.append(' — ', element('span', tool.description));
      return row;
    }));
    field(info, message('share.mcp-tools')).append(tools);
    field(info, message('share.mcp-side-effects'), descriptor.side_effects);
    field(info, message('share.mcp-data-scope'), descriptor.data_scope);
    field(info, message('share.mcp-secrets'), descriptor.env.map(({ name }) => name).join(', ') || message('share.none'));
    const labelled = (text, control) => {
      const label = element('label');
      label.append(element('span', text), control);
      return label;
    };
    const textInput = (id) => {
      const control = element('input');
      control.id = id;
      control.autocomplete = 'off';
      control.spellcheck = false;
      return control;
    };
    const program = textInput('share-mcp-program');
    const folder = textInput('share-mcp-cwd');
    const fields = local ? [labelled(message('share.mcp-program-path', { program: descriptor.command.program }), program),
      element('p', message('share.mcp-program-help')), labelled(message('share.mcp-working-folder'), folder)] : [];
    const secrets = descriptor.env.map(({ name, description }, index) => {
      const control = element('input');
      control.type = 'password';
      control.autocomplete = 'new-password';
      control.id = 'share-mcp-secret-' + index;
      const label = labelled(message('share.mcp-secret-label', { name }), control);
      if (description) label.append(element('small', description));
      return { name, control, label };
    });
    if (secrets.length) fields.push(element('p', message('share.mcp-secret-help')), ...secrets.map(({ label }) => label));
    const consent = element('input');
    consent.type = 'checkbox';
    consent.id = 'share-mcp-consent';
    const consentLabel = element('label');
    consentLabel.className = 'capability-consent';
    consentLabel.append(consent, element('span', mcpConsentLabels[descriptor.transport]));
    const alert = element('p');
    alert.className = 'share-error';
    alert.setAttribute('role', 'alert');
    const cancel = button(message('ui.cancel'), () => mcpDialog.close());
    let completed = false;
    const confirm = button(message('share.mcp-install'), async event => {
      if (proposal && !event.isTrusted) return;
      confirm.disabled = cancel.disabled = true;
      alert.replaceChildren();
      try {
        const result = await request(endpoint + '/install-mcp', { proposal, data: { token, consent: true,
          ...(local && { executable: stripQuotes(program.value), cwd: stripQuotes(folder.value) }) } });
        // Secrets go straight to the existing MCP credential storage, never through the marketplace.
        let failure;
        for (const { name, control } of secrets) {
          const value = control.value;
          control.value = '';
          if (!value || failure) continue;
          try { await request('/api/settings/mcp/custom', { data: { action: 'credential', id: result.server.id, name, value } }); }
          catch (error) { failure = message('share.mcp-secret-failed', { name, error: errorText(error) }); }
        }
        completed = true;
        mcpDialog.close();
        installed(result, failure ?? message('share.mcp-installed'));
      } catch (error) {
        setText(alert, errorText(error));
        cancel.disabled = false;
        update();
      }
    });
    confirm.className = 'button-primary';
    confirm.id = 'share-mcp-install';
    const update = () => {
      confirm.disabled = !consent.checked || local && (!program.value.trim() || !folder.value.trim());
    };
    for (const control of [consent, program, folder]) control.addEventListener('input', update);
    consent.addEventListener('change', update);
    update();
    const actions = element('div');
    actions.className = 'settings-actions';
    actions.append(cancel, confirm);
    mcpDialog.replaceChildren(heading, element('p', message('share.mcp-intro')), info, ...fields, consentLabel, alert, actions);
    mcpDialog.addEventListener('close', () => {
      if (!completed) void decline?.(proposal);
      for (const { control } of secrets) control.value = '';
      if (opener?.isConnected) opener.focus();
    }, { once: true });
    mcpDialog.showModal();
    cancel.focus();
  }

  const publishForm = find('publish-form');
  const publishSource = find('publish-source');
  const authorization = find('publish-authorization');
  const classification = find('classification-confirm');
  const submit = find('submit');

  function publishing(view) {
    const selected = publishSource.value;
    const submittable = view.features ?? noFeatures;
    find('publish-availability').hidden = !view.ready || itemKinds.some((kind) => submittable[kind].submit);
    find('choose-plugin').hidden = !view.ready || !submittable.plugin.submit;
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
    const item = isItem(kind);
    const namespace = publishForm.elements.namedItem('namespace');
    find('namespace-field').hidden = !knowledge && kind !== 'skill' && !item;
    namespace.required = !find('namespace-field').hidden;
    find('knowledge-submission').hidden = !knowledge && !item;
    find('knowledge-visibility-help').hidden = !knowledge;
    find('item-visibility-help').hidden = !item;
    // A plugin's version comes from its package, so there is no change level to choose.
    find('change-field').hidden = knowledge || kind === 'plugin';
    publishForm.elements.namedItem('change').disabled = knowledge || kind === 'plugin';
    find('mcp-submission').hidden = kind !== 'mcp';
    for (const name of ['tools', 'effect', 'sideEffects']) {
      const control = publishForm.elements.namedItem(name);
      control.disabled = kind !== 'mcp';
      control.required = kind === 'mcp' && name !== 'effect';
    }
    const visibility = publishForm.elements.namedItem('visibility');
    const team = publishForm.elements.namedItem('team');
    visibility.disabled = team.disabled = !knowledge && !item;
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
      const plugin = data.kind === 'plugin';
      find('classification-field').hidden = !knowledge;
      setText(find('authorization-label'), knowledge ? message('share.knowledge-rights-confirm')
        : isItem(data.kind) ? message('share.item-rights-confirm') : message('share.authorize-submission'));
      const info = find('publish-info');
      info.replaceChildren();
      field(info, message('share.portal'), origin);
      field(info, message('share.next-version'), identity(asset) + '@' + nextVersion);
      field(info, message('share.visibility'), visibility === 'team' ? message('share.team') : message('share.private'));
      const preview = find('publish-payload');
      preview.hidden = knowledge || plugin;
      if (plugin) {
        field(info, message('share.plugin-id'), payload.pluginId);
        field(info, message('share.package-publisher'), payload.publisher);
        field(info, message('share.permissions'), payload.permissions.operations.join(', ') || message('share.none'));
        field(info, message('share.package-files'), String(payload.files));
        field(info, message('share.package-size'), message('share.package-size-value', { size: Math.ceil(payload.size / 1024) }));
        field(info, message('share.artifact-hash'), payload.sha256);
      } else if (knowledge) {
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
  bindTabs(find('navigation'), {
    horizontalAt: '(max-width: 850px)',
    canSelect: () => !busy,
    onSelect: (tab) => {
      const focused = document.activeElement === tab;
      void display(tab.id.slice('share-open-'.length));
      // Closing the asset panel can restore focus to its opener.
      if (focused && document.activeElement !== tab) tab.focus({ preventScroll: true });
    },
  });
  find('refresh-submissions').addEventListener('click', () => void run('/submissions', {}, publishing));
  const pluginFile = find('plugin-file');
  find('choose-plugin').addEventListener('click', () => {
    if (busy) return;
    pluginFile.value = '';
    pluginFile.click();
  });
  pluginFile.addEventListener('change', async () => {
    const file = pluginFile.files[0];
    if (!file || busy) return;
    setBusy(true);
    feedback.replaceChildren();
    try {
      const view = await request(endpoint + '/plugin-package', { bytes: file });
      publishing(view);
      const option = [...publishSource.options].find(({ value }) => value && JSON.parse(value).id === view.staged.id);
      if (option) {
        publishSource.value = option.value;
        publishSource.dispatchEvent(new Event('change', { bubbles: true }));
        const { revision } = JSON.parse(option.value);
        const source = view.sources.find(({ id }) => id === view.staged.id);
        setText(find('publish-status'), message('share.plugin-file-loaded', { id: source?.title ?? '', version: revision ?? '' }));
      }
    } catch (error) { setText(feedback, errorText(error)); }
    finally { setBusy(false); }
  });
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
  const open = () => display(pane);
  open.propose = (item, continuation, opener, decline) => {
    const panel = openPanel('marketplace-asset', displayName(item), opener, () => { assetPanel = undefined; });
    assetPanel = panel;
    assetDetail(panel, item, [], continuation, decline);
  };
  return open;
}
