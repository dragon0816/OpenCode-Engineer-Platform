import { joinText, message, setAttribute, setText, textNode, t } from './i18n.js';
import { errorText, projectLabel, request, serverText } from './api.js';
import { bindCapabilitySearch, capabilityBadge } from './capability-cards.js';
import { credentialPlaceholder, executableFolder, formatMcpConfig, missingCredential, serverSnippet } from './mcp-config.js';
import { reloadAfterRestart } from './gateway-setup.js';
import { bindFileImport, exportCapability } from './capability-files.js';
import { showMcpConsent } from './mcp-consent.js';

const filesEndpoint = '/api/capabilities/files/mcp';

const endpoint = '/api/settings/mcp';
const find = (id) => document.getElementById(id);
const element = (tag, text, className) => {
  const node = document.createElement(tag);
  if (text) setText(node, text);
  if (className) node.className = className;
  return node;
};
const control = (text, action) => {
  const button = element('button', text);
  button.type = 'button';
  button.addEventListener('click', action);
  return button;
};
const labels = { connected: message('chat.connected'), disabled: message('chat.disabled'), pending: message('chat.awaiting-connection'),
  connecting: message('tools.connecting'), tested: message('tools.connection-test-passed'),
  failed: message('tools.connection-failed-run-a-connection-test'), needs_auth: message('chat.credentials-required'),
  unassigned: message('tools.no-projects-allowed') };
const connectionDetails = /\b(?:HTTPS|TLS|stdio|MCP)\b/i;
const oauthLabels = { 'signed-in': message('tools.mcp-oauth-signed-in'), 'signed-out': message('tools.mcp-oauth-signed-out'),
  reauth: message('tools.mcp-oauth-reauth'), pending: message('tools.mcp-oauth-pending') };
const phases = ['startup', 'catalog', 'execution'];
const credentialKey = (name) => name.toUpperCase().replaceAll('-', '_');
const jsonIssues = {
  invalid: message('tools.mcp-json-invalid'), duplicate: message('tools.mcp-json-duplicate'),
  name: message('tools.mcp-json-name'), sse: message('tools.mcp-json-sse'), url: message('tools.mcp-json-url'),
  timeout: message('tools.mcp-json-timeout'), headers: message('tools.mcp-json-headers'), oauth: message('tools.mcp-json-oauth'),
  'oauth-headers': message('tools.mcp-json-oauth-headers'), unknown: message('tools.mcp-json-unknown'),
  credential: message('tools.mcp-json-credential'),
};

export function bindMcpSettings(projects, selectedProject) {
  const editor = find('mcp-editor');
  const form = find('mcp-form');
  const field = (name) => form.elements.namedItem(name);
  const rows = find('mcp-credential-rows');
  const plainRows = find('mcp-plain-rows');
  const formPanel = find('mcp-form-panel');
  const jsonPanel = find('mcp-json-panel');
  const jsonTab = find('mcp-json-tab');
  const formTab = find('mcp-form-tab');
  const advanced = find('mcp-advanced');
  const diagnostics = find('mcp-json-diagnostics');
  const formStatus = find('mcp-form-status');
  const formDiagnostic = find('mcp-form-diagnostic');
  const status = find('mcp-status');
  const restart = find('mcp-restart');
  const list = find('mcp-servers');
  const filterServers = bindCapabilitySearch(find('mcp-search'), list);
  let current;
  let changed;
  let opener;
  let saved;
  let saving = false;
  let importing = false;
  let syncedJson = '';
  let commandArgs = [];
  let proposal;
  let jsonValidation;
  let revision = 0;
  let oauthPoll;
  let statusPoll;
  let changing = 0;
  const oauthCards = new Map();
  const results = new Map();

  function headerFields(entry, secretValue) {
    const row = element('div', '', 'mcp-credential');
    const name = element('input');
    name.maxLength = 64;
    name.value = entry.name ?? '';
    name.required = true;
    name.dataset.mcpName = '';
    const value = element('input');
    value.type = secretValue ? 'password' : 'text';
    value.value = entry.value ?? '';
    value.dataset.mcpValue = '';
    value.maxLength = 4096;
    const nameLabel = element('label', secretValue && field('transport').value === 'stdio' ? message('ui.name') : message('tools.mcp-header-name'));
    nameLabel.append(name);
    return { row, name, value, nameLabel };
  }

  function plainHeader(entry = {}) {
    const { row, name, value, nameLabel } = headerFields(entry, false);
    const valueLabel = element('label', message('tools.mcp-header-value'));
    valueLabel.append(value);
    row.append(nameLabel, valueLabel, control(message('tools.remove-field'), () => {
      row.remove();
      find('mcp-add-plain-header').focus();
    }));
    plainRows.append(row);
    return name;
  }

  function credential(entry = {}) {
    const { row, name, value, nameLabel } = headerFields(entry, true);
    if (entry.configured) row.dataset.configuredName = entry.name;
    value.placeholder = entry.placeholder && ![credentialPlaceholder, missingCredential].includes(entry.placeholder) ? entry.placeholder : '';
    const needed = Boolean(entry.required || value.placeholder);
    value.required = needed && !entry.configured;
    const secret = element('input');
    secret.type = 'checkbox';
    secret.checked = !entry.configured || Boolean(entry.value);
    value.disabled = !secret.checked;
    secret.disabled = needed && !entry.configured;
    secret.addEventListener('change', () => {
      value.disabled = !secret.checked;
      valueLabel.hidden = !secret.checked;
      if (!secret.checked) value.value = '';
    });
    value.autocomplete = 'new-password';
    const valueLabel = element('label', entry.configured ? message('tools.new-credential-configured') : message('tools.credential-unconfigured'));
    valueLabel.append(value);
    valueLabel.hidden = !secret.checked;
    const secretLabel = element('label', '', 'mcp-secret');
    secretLabel.hidden = needed && !entry.configured;
    secretLabel.append(secret, textNode(entry.configured ? message('tools.enter-new-credential-configured') : message('tools.enter-credential')));
    row.append(nameLabel, secretLabel, valueLabel, control(message('tools.remove-field'), () => {
      row.remove();
      find('mcp-add-credential').focus();
    }));
    rows.append(row);
    return name;
  }

  function transport() {
    const remote = field('transport').value === 'remote';
    find('mcp-stdio-fields').hidden = remote;
    find('mcp-remote-fields').hidden = !remote;
    const authentication = field('authentication').value;
    const oauth = remote && authentication === 'oauth';
    const manual = oauth && field('oauthClient').value === 'static';
    find('mcp-plain-headers').hidden = !remote;
    find('mcp-plain-headers').disabled = !remote;
    find('mcp-private-network').hidden = !remote;
    find('mcp-remote-setup-help').hidden = !remote;
    const timeout = find('mcp-execution-timeout');
    const timeoutHome = find(remote ? 'mcp-timeout-home' : 'mcp-local-timeout');
    if (timeout.parentElement !== timeoutHome) timeoutHome.append(timeout);
    field('execution').max = remote ? '600' : '120';
    find('mcp-credentials').hidden = remote && authentication !== 'headers';
    find('mcp-credentials').disabled = find('mcp-credentials').hidden;
    find('mcp-oauth-fields').hidden = !oauth;
    find('mcp-oauth-client-fields').hidden = !manual;
    const stored = current?.oauth?.client === 'static';
    find('mcp-oauth-saved').hidden = !stored;
    field('oauthClientId').required = manual && (!stored || Boolean(field('oauthClientSecret').value));
    field('oauthClientSecret').required = manual && !stored && Boolean(field('oauthClientSecret').placeholder);
    field('url').required = remote;
    field('executable').required = !remote;
    setAttribute(field('cwd'), 'placeholder', remote ? '' : message('tools.mcp-default-working-folder'));
    setText(find('mcp-credential-title'), remote ? message('tools.service-credential-fields') : message('ui.program-credential-fields'));
  }

  function open(server, trigger) {
    proposal = undefined;
    form.reset();
    field('enabled').disabled = false;
    advanced.open = false;
    formStatus.textContent = '';
    formDiagnostic.hidden = true;
    formDiagnostic.textContent = '';
    current = server;
    changed = server?.id;
    opener = trigger;
    saved = false;
    importing = false;
    syncedJson = '';
    showTab('form');
    showDiagnostics();
    setText(find('mcp-editor-title'), server ? message('tools.edit-server') : message('ui.add-server'));
    for (const name of ['name', 'transport', 'cwd', 'url', 'dataScope']) {
      field(name).value = server?.[name] ?? (name === 'transport' ? 'stdio' : '');
    }
    field('enabled').checked = server?.enabled ?? true;
    field('localService').checked = Boolean(server?.localService);
    field('authentication').value = server?.oauth ? 'oauth' : server?.environment?.length ? 'headers' : 'none';
    field('oauthClient').value = server?.oauth?.client ?? 'dynamic';
    field('oauthScopes').value = server?.oauth?.scopes.join('\n') ?? '';
    for (const name of ['oauthClientId', 'oauthClientSecret']) field(name).placeholder = '';
    field('executable').value = server?.command?.[0] ?? '';
    commandArgs = server?.command?.slice(1) ?? [];
    field('args').value = commandArgs.join('\n');
    for (const name of phases) field(name).value = (server?.timeouts[name] ?? 15000) / 1000;
    rows.replaceChildren();
    plainRows.replaceChildren();
    for (const entry of server?.environment ?? []) credential(entry);
    for (const [name, value] of Object.entries(server?.plainHeaders ?? {})) plainHeader({ name, value });
    const available = projects();
    const preferred = selectedProject();
    const defaultProject = available.some(({ id }) => id === preferred) ? preferred : 'default';
    const choices = available.map((project) => {
      const { id } = project;
      const label = element('label');
      const input = element('input');
      input.type = 'checkbox';
      input.name = 'project';
      input.value = id;
      input.checked = server?.appliesToProjects.includes(id) ?? (id === defaultProject);
      label.append(input, element('span', projectLabel(project)));
      return label;
    });
    find('mcp-projects').replaceChildren(...choices);
    transport();
    editor.showModal();
  }

  function renderResult(panel, result, server, apply) {
    panel.replaceChildren();
    if (!result) return;
    if (result.ok) {
      panel.append(element('p', message('tools.mcp-connected-tool-count', { count: result.tools.length })));
      if (result.tools.length) panel.append(element('p', message('tools.connection-test-passed-tool-settings-apply-to')));
    } else panel.append(element('p', serverText(result.reasonDetail, errorText(result.reason))));
    if (!result.ok || !result.tools.length) return;
    const tools = element('ul');
    for (const { name, description } of result.tools) {
      const item = element('li');
      item.append(element('strong', name), ...(description ? [element('p', description)] : []));
      if ((server.oauth ? /^[A-Za-z0-9_][A-Za-z0-9_.-]{0,119}$/ : /^[a-z0-9_]{1,120}$/).test(name)) {
        const enabled = !server.deniedTools.includes(name);
        const label = enabled ? message('tools.disable-tool') : message('tools.enable-tool');
        const toggle = control(label, (event) =>
          apply({ action: 'tool', tool: name, enabled: !enabled }, event.currentTarget));
        setAttribute(toggle, 'aria-label', joinText([label, name], ' '));
        item.append(toggle);
      } else item.append(element('p', message('tools.this-tool-name-is-read-only')));
      tools.append(item);
    }
    panel.append(tools);
  }

  function entries(container) {
    return [...container.children].map((row) => {
      const name = row.querySelector('[data-mcp-name]').value.trim();
      const value = row.querySelector('[data-mcp-value]');
      return { name, value: value.disabled ? '' : value.value, configured: row.dataset.configuredName !== undefined &&
        credentialKey(name) === credentialKey(row.dataset.configuredName), required: value.required };
    });
  }

  function draft() {
    const kind = field('transport').value;
    const args = field('args').value;
    const auth = field('authentication').value;
    const oauth = kind === 'remote' && auth === 'oauth' ? {
      client: field('oauthClient').value, scopes: field('oauthScopes').value,
      id: field('oauthClientId').value, secret: field('oauthClientSecret').value,
      idPlaceholder: field('oauthClientId').placeholder, secretPlaceholder: field('oauthClientSecret').placeholder,
      configured: current?.oauth?.client === 'static',
    } : undefined;
    return {
      transport: kind, name: field('name').value, url: field('url').value,
      cwd: field('cwd').value || executableFolder(field('executable').value), oauth,
      command: [field('executable').value, ...(args === commandArgs.join('\n').replace(/\r\n?/g, '\n')
        ? commandArgs : args ? args.split('\n') : [])],
      enabled: field('enabled').checked,
      dataScope: field('dataScope').value, localService: kind === 'remote' && field('localService').checked,
      appliesToProjects: [...find('mcp-projects').querySelectorAll('input:checked')].map((input) => input.value),
      timeouts: Object.fromEntries(phases.map((name) => [name, Math.round(field(name).valueAsNumber * 1000)])),
      plainHeaders: kind === 'remote' ? entries(plainRows) : [], credentials: find('mcp-credentials').hidden ? [] : entries(rows),
    };
  }

  function showTab(tab) {
    const json = tab === 'json';
    if (!json) clearTimeout(jsonValidation);
    jsonPanel.hidden = !json;
    formPanel.hidden = json;
    formPanel.disabled = json;
    for (const [button, selected] of [[jsonTab, json], [formTab, !json]]) {
      button.setAttribute('aria-selected', String(selected));
      button.tabIndex = selected ? 0 : -1;
    }
  }

  function showDiagnostics(issues = []) {
    const snippet = field('snippet');
    diagnostics.hidden = !issues.length;
    diagnostics.replaceChildren(...issues.map(({ code, line, text }) => {
      const item = element('li');
      item.append(control(message('tools.mcp-json-line', { line, text: text ?? jsonIssues[code] }), () => {
        const positions = snippet.value.split('\n');
        const start = positions.slice(0, line - 1).reduce((offset, row) => offset + row.length + 1, 0);
        snippet.scrollTop = (line - 1) * parseFloat(getComputedStyle(snippet).lineHeight);
        snippet.focus();
        snippet.setSelectionRange(start, start);
      }));
      return item;
    }));
    snippet.setAttribute('aria-invalid', String(issues.some(({ code }) => code !== 'unknown')));
  }

  function parseJson(discardSecrets = importing) {
    const defaults = draft();
    return serverSnippet(field('snippet').value, { defaults, discardSecrets,
      secretNames: defaults.transport === 'remote' ? defaults.credentials.map(({ name }) => name) : [] });
  }

  function writeJson() {
    field('snippet').value = syncedJson = formatMcpConfig(draft());
  }

  function useDraft(next, fromImport) {
    const before = draft();
    for (const key of ['name', 'transport', 'cwd', 'url', 'dataScope']) field(key).value = next[key] ?? '';
    field('enabled').checked = next.enabled;
    field('localService').checked = next.localService;
    field('executable').value = next.command?.[0] ?? '';
    commandArgs = next.command?.slice(1) ?? [];
    field('args').value = commandArgs.join('\n');
    field('authentication').value = next.oauth ? 'oauth' : next.credentials.length ? 'headers' : 'none';
    field('oauthClient').value = next.oauth?.client ?? 'dynamic';
    field('oauthScopes').value = next.oauth?.scopes ?? '';
    for (const [key, value, substitute] of [['oauthClientId', next.oauth?.id, next.oauth?.idPlaceholder],
      ['oauthClientSecret', next.oauth?.secret, next.oauth?.secretPlaceholder]]) {
      const input = field(key);
      const pending = key === 'oauthClientId' ? before.oauth?.id : before.oauth?.secret;
      input.value = value || (!fromImport && substitute && pending) || '';
      input.placeholder = substitute === credentialPlaceholder ? '' : substitute ?? '';
    }
    for (const input of find('mcp-projects').querySelectorAll('input')) input.checked = next.appliesToProjects.includes(input.value);
    for (const phase of phases) field(phase).value = next.timeouts[phase] / 1000;
    rows.replaceChildren();
    plainRows.replaceChildren();
    for (const { name, value, placeholder: hint } of next.credentials) {
      const previous = before.transport === next.transport && before.credentials.find((entry) => credentialKey(entry.name) === credentialKey(name));
      const configured = Boolean(previous?.configured || current?.transport === next.transport &&
        current.environment.some((entry) => entry.configured && credentialKey(entry.name) === credentialKey(name)));
      const pending = value || (!fromImport && hint && previous?.value) || '';
      credential({ name, value: pending, placeholder: hint, configured, required: fromImport || !pending && !configured });
    }
    for (const entry of next.plainHeaders ?? []) plainHeader(entry);
    transport();
  }

  function applyJson() {
    clearTimeout(jsonValidation);
    const parsed = parseJson();
    const issues = [...(parsed.warnings ?? []), ...(parsed.error ? [parsed.error] : [])];
    if (parsed.error) { showDiagnostics(issues); return; }
    if (field('snippet').value !== syncedJson) useDraft(parsed.definition, importing);
    showDiagnostics(issues);
    return parsed;
  }

  function showImportPreview(parsed) {
    importing = false;
    field('snippet').value = syncedJson = '';
    showTab('form');
    const next = draft();
    setText(formStatus, parsed.warnings.length ? message('tools.mcp-import-warnings') : message('tools.mcp-import-ready'));
    if (next.credentials.some((entry) => entry.required && !entry.value) ||
        next.oauth?.client === 'static' && !next.oauth.configured && (!next.oauth.id || field('oauthClientSecret').required)) {
      const needed = next.oauth ? message('tools.mcp-import-oauth-needed') : next.transport === 'remote'
        ? message('tools.mcp-import-token-needed') : message('tools.mcp-import-env-needed');
      formStatus.append(' ', textNode(needed));
    }
    (next.name ? field(next.transport === 'remote' ? 'url' : 'executable') : field('name')).focus();
  }

  function showOAuth(card, value) {
    const previous = card.state;
    if (previous !== value.state) {
      card.state = value.state;
      setText(card.label, oauthLabels[value.state]);
      setText(card.button, value.state === 'pending' ? message('tools.mcp-oauth-cancel') :
        value.state === 'signed-in' ? message('tools.mcp-oauth-logout') : message('tools.mcp-oauth-login'));
    }
    if (!previous || card.errorCode !== value.error) {
      card.errorCode = value.error;
      card.error.hidden = !value.error;
      setText(card.error, value.error ? serverText({ code: value.error }) : '');
    }
    card.restart.hidden = !(card.baseRestart || value.needsRestart);
    if (previous === 'pending' && value.state === 'signed-in') card.panel.replaceChildren();
    return value.needsRestart;
  }

  function pollOAuth(baseRestart, view) {
    clearTimeout(oauthPoll);
    if (!oauthCards.size || !list.checkVisibility()) return;
    oauthPoll = setTimeout(async () => {
      if (view !== revision || !list.checkVisibility()) return;
      try {
        const statuses = await request(endpoint + '/oauth');
        if (view !== revision) return;
        const requested = Object.entries(statuses).map(([id, value]) => {
          const card = oauthCards.get(id);
          return card && showOAuth(card, value);
        });
        find('mcp-restart-bar').hidden = !baseRestart && !requested.some(Boolean);
      } catch { /* Retry the status request while the MCP list is visible. */ }
      if (view === revision) pollOAuth(baseRestart, view);
    }, 1500);
  }

  function render(snapshot) {
    const view = ++revision;
    oauthCards.clear();
    find('mcp-restart-bar').hidden = !snapshot.restartRequired;
    const openGrants = new Set([...list.querySelectorAll('details[data-server][open]')].map((details) => details.dataset.server));
    list.replaceChildren();
    if (!snapshot.servers.length) list.append(element('p', message('tools.no-custom-servers-yet')));
    for (const server of snapshot.servers) {
      const card = element('article', '', 'mcp-card');
      card.dataset.capabilityState = server.status;
      card.dataset.capabilitySearch = [server.name, server.dataScope].filter(Boolean).join(' ');
      const heading = element('h4', server.name);
      heading.dataset.uiContent = '';
      heading.tabIndex = -1;
      heading.id = 'mcp-server-' + server.id;
      const badges = element('div', '', 'mcp-badges');
      for (const text of [server.enabled ? message('jobs.enabled') : message('chat.disabled'),
        server.status === 'paused' ? message('tools.paused-for-assistants') :
          server.enabled && (!server.restartRequired || server.status !== 'pending') && labels[server.status],
        !server.oauthStatus && server.restartRequired && message('tools.restart-pending')]) {
        if (text) badges.append(capabilityBadge(text, ['connected', 'tested'].includes(server.status) ? 'active' : 'neutral'));
      }
      const allowed = projects().filter(({ id }) => server.appliesToProjects.includes(id)).map(projectLabel);
      const panel = element('div', '', 'mcp-result');
      panel.setAttribute('role', 'status');

      const actions = element('div', '', 'settings-actions');
      const apply = async (data, button) => {
        button.disabled = true;
        changing++;
        status.textContent = '';
        try {
          const next = await request(endpoint + '/custom', { data: { id: server.id, ...data } });
          if (['remove', 'oauth-logout', 'oauth-login'].includes(data.action)) results.delete(server.id);
          render(next);
          (button.id && find(button.id) || find(heading.id) || find('mcp-add')).focus();
        } catch (error) { setText(status, errorText(error)); }
        finally { changing--; button.disabled = false; }
      };
      renderResult(panel, results.get(server.id), server, apply);
      const testConnection = control(message('tools.test-connection'), async () => {
        testConnection.disabled = true;
        changing++;
        setText(panel, message('tools.testing-connection'));
        try {
          const result = await request(endpoint + '/test', { data: { id: server.id } });
          if (view !== revision) return;
          results.set(server.id, result);
          renderResult(panel, result, server, apply);
          const next = await request(endpoint + '/custom');
          if (view === revision) render(next);
        } catch (error) { setText(panel, errorText(error)); }
        finally {
          changing--;
          testConnection.disabled = false;
          const currentCard = find(heading.id)?.closest('.mcp-card');
          currentCard?.querySelector('[data-mcp-test]').focus({ preventScroll: true });
          currentCard?.querySelector('.mcp-result').scrollIntoView({ block: 'nearest' });
        }
      });
      testConnection.dataset.mcpTest = '';
      testConnection.classList.add('button-primary');
      // A plugin's server comes and goes with the plugin and its agent checkboxes; credentials, the connection test,
      // trust and tool switches stay here (PROPOSAL_APPLICATIONS_AND_PLUGINS C.3).
      const owner = server.plugin?.name;
      // 匯出成檔案: an oep.mcp/v1 file without secrets or folders. OAuth services and plugin servers cannot travel this way.
      const exportFile = control(message('capabilityFiles.export'), (event) => openExport(server, event.currentTarget));
      exportFile.dataset.mcpExport = server.id;
      // 上傳到市集: the settings alone, or (local programs) the program folder packed as a plugin (owner request 2026-12-11).
      const share = control(message('share.upload-to-marketplace'), (event) => openShare(server, event.currentTarget));
      share.dataset.mcpShare = server.id;
      if (owner) actions.append(testConnection);
      else actions.append(control(message('jobs.edit'), (event) => open(server, event.currentTarget)),
        control(server.enabled ? message('tools.disable') : message('tools.enable'), (event) => apply({ action: 'enable', enabled: !server.enabled }, event.currentTarget)),
        testConnection, ...(server.oauth ? [] : [exportFile, share]),
        control(message('chat.remove'), (event) => {
          if (window.confirm(t('tools.remove-this-server-configuration'))) void apply({ action: 'remove' }, event.currentTarget);
        }));
      card.append(heading, badges, element('p', joinText([server.transport === 'stdio' ? message('ui.local-program') : message('ui.remote-service'),
        allowed.length ? joinText(allowed, ', ') : server.status !== 'unassigned' && message('tools.no-projects-allowed')].filter(Boolean))));
      if (owner) {
        card.dataset.pluginServer = owner;
        card.append(element('p', message('tools.from-plugin', { plugin: owner })));
        // The allowed projects stay the owner's choice, as for any custom server (C.3).
        const scope = element('fieldset', undefined, 'mcp-plugin-projects');
        scope.append(element('legend', message('ui.allowed-projects')));
        for (const project of projects()) {
          const input = element('input');
          input.type = 'checkbox';
          input.value = project.id;
          input.id = `mcp-plugin-project-${server.id}-${project.id}`;
          input.checked = server.appliesToProjects.includes(project.id);
          const label = element('label');
          label.htmlFor = input.id;
          label.append(input, element('span', projectLabel(project)));
          input.addEventListener('change', () => void apply({ action: 'projects',
            appliesToProjects: [...scope.querySelectorAll('input:checked')].map((choice) => choice.value) }, input));
          scope.append(label);
        }
        card.append(scope);
        for (const entry of server.environment) {
          const form = element('form', undefined, 'mcp-plugin-credential');
          const input = element('input');
          input.type = 'password';
          input.autocomplete = 'off';
          input.id = `mcp-plugin-credential-${server.id}-${entry.name}`;
          const label = element('label', entry.configured ?
            message('tools.plugin-credential-saved', { name: entry.name }) : message('tools.plugin-credential', { name: entry.name }));
          label.htmlFor = input.id;
          const save = element('button', message('ui.save'));
          save.type = 'submit';
          form.append(label, input, save);
          form.addEventListener('submit', async (event) => {
            event.preventDefault();
            if (!input.value) return;
            save.disabled = true;
            changing++;
            status.textContent = '';
            try {
              await request(endpoint + '/custom', { data: { action: 'credential', id: server.id, name: entry.name, value: input.value } });
              input.value = '';
              render(await request(endpoint + '/custom'));
              find(heading.id)?.focus();
            } catch (error) { setText(status, errorText(error)); }
            finally { changing--; save.disabled = false; }
          });
          card.append(form);
        }
      }
      if (server.transport === 'stdio') {
        const trust = server.trust;
        const state = element('p', trust?.changed ? message('server.mcp-trust-changed') :
          trust ? message('capabilities.mcp-trusted') : message('capabilities.mcp-untrusted'));
        state.setAttribute('role', 'status');
        card.append(state);
        if (trust) {
          const fingerprint = element('p');
          const signer = element('span', trust.signer || message('capabilities.mcp-unsigned'));
          if (trust.signer) signer.dataset.uiContent = '';
          fingerprint.append(signer, ' · ', element('code', trust.sha256));
          card.append(fingerprint);
        }
        if (!trust || trust.changed) card.append(control(trust?.changed ? message('capabilities.mcp-retrust') : message('capabilities.mcp-trust'), (event) => {
          // The Trust button is the owner's click; no second confirmation (DECISIONS 2026-11-30, 1.0.23 gates).
          void apply({ action: 'trust', confirmed: true }, event.currentTarget);
        }));
      } else if (server.status === 'paused') card.append(element('p', message('tools.paused-isolation-explanation')));
      if (!owner && server.enabled && server.status !== 'paused' && snapshot.workspaces?.length) {
        const grants = element('details');
        grants.dataset.server = server.id;
        grants.open = openGrants.has(server.id);
        grants.append(element('summary', message('capabilities.mcp-grants')));
        for (const workspace of snapshot.workspaces) {
          const project = workspace.layout === 'legacy_secondary' ? 'secondary' : 'default';
          if (!server.appliesToProjects.includes(project)) continue;
          const grant = element('input');
          grant.type = 'checkbox';
          grant.id = `mcp-grant-${server.id}-${workspace.id}`;
          grant.checked = workspace.servers.includes(server.id);
          const label = element('label', undefined, 'capability-consent');
          const name = workspace.name ?? projectLabel(projects().find(({ id }) => id === project) ?? { id: project });
          const assistant = element('span', workspace.assistantName || message('ui.assistant'));
          if (workspace.assistantName) assistant.dataset.uiContent = '';
          const text = element('span');
          text.append(assistant, ' · ', textNode(name));
          label.append(grant, text);
          grants.append(label);
          grant.addEventListener('change', () => {
            grant.checked = !grant.checked;
            void apply({ action: 'grant', workspace: workspace.id, enabled: !grant.checked }, grant);
          });
        }
        if (grants.childElementCount > 1) card.append(grants);
      }
      if (server.dataScope) {
        const scope = element('p', server.dataScope);
        scope.dataset.uiContent = '';
        card.append(scope);
      }
      if (server.oauthStatus) {
        const label = element('p');
        const error = element('p');
        const restart = element('span', message('tools.restart-pending'), 'runtime-badge');
        label.setAttribute('role', 'status');
        error.setAttribute('role', 'status');
        const button = control('', (event) => {
          const state = oauthCards.get(server.id)?.state;
          void apply({ action: ['pending', 'signed-in'].includes(state) ? 'oauth-logout' : 'oauth-login' }, event.currentTarget);
        });
        button.dataset.mcpOauthAction = '';
        const oauth = { label, error, button, restart, panel, baseRestart: server.baseRestartRequired };
        oauthCards.set(server.id, oauth);
        showOAuth(oauth, server.oauthStatus);
        badges.append(restart);
        card.append(label, error);
        actions.prepend(button);
      }
      card.append(actions, panel);
      list.append(card);
    }
    filterServers();
    pollOAuth(snapshot.baseRestartRequired ?? snapshot.restartRequired, view);
    clearTimeout(statusPoll);
    const watched = snapshot.servers.filter(({ trust, status }) => status === 'connecting' || trust && !trust.changed);
    if (watched.length) pollStatus(watched, view);
  }

  function pollStatus(watched, view) {
    statusPoll = setTimeout(async () => {
      if (view !== revision || !list.checkVisibility()) return;
      if (!changing && !saving && !editor.open) {
        try {
          const statuses = await request(endpoint + '/status');
          if (view === revision && !changing && !saving && watched.some(({ id, status }) => statuses[id] !== status)) {
            const next = await request(endpoint + '/custom');
            if (view === revision && !changing && !saving && !editor.open) { render(next); return; }
          }
        } catch { /* The next visible-tab refresh can retry. */ }
      }
      if (view === revision) pollStatus(watched, view);
    }, 2500);
  }

  find('mcp-add').addEventListener('click', (event) => open(undefined, event.currentTarget));
  find('mcp-import').addEventListener('click', (event) => {
    open(undefined, event.currentTarget);
    importing = true;
    showTab('json');
    field('snippet').focus();
  });
  function selectTab(button) {
    if (button.getAttribute('aria-selected') === 'true') return;
    if (button === jsonTab) {
      writeJson();
      showDiagnostics();
      showTab('json');
    } else {
      const parsed = !field('snippet').value && importing ? undefined : applyJson();
      if (parsed) showImportPreview(parsed);
      else if (!field('snippet').value && importing) { importing = false; showTab('form'); }
    }
    if (button.getAttribute('aria-selected') === 'true') button.focus();
  }
  for (const button of [formTab, jsonTab]) {
    button.addEventListener('click', () => selectTab(button));
    button.addEventListener('keydown', (event) => {
      if (!['ArrowLeft', 'ArrowRight', 'Home', 'End'].includes(event.key)) return;
      event.preventDefault();
      selectTab(event.key === 'Home' ? formTab : event.key === 'End' ? jsonTab : button === formTab ? jsonTab : formTab);
    });
  }
  field('snippet').addEventListener('input', () => {
    clearTimeout(jsonValidation);
    jsonValidation = setTimeout(() => {
      const parsed = parseJson(true);
      showDiagnostics([...(parsed.warnings ?? []), ...(parsed.error ? [parsed.error] : [])]);
    }, 250);
  });
  field('snippet').addEventListener('paste', (event) => {
    const input = field('snippet');
    if ((!input.value.trim() || input.selectionEnd - input.selectionStart === input.value.length) &&
        /^\s*\{/.test(event.clipboardData?.getData('text/plain') ?? '')) importing = true;
  });
  find('mcp-import-apply').addEventListener('click', () => {
    const parsed = applyJson();
    if (parsed) showImportPreview(parsed);
  });
  find('mcp-json-format').addEventListener('click', () => {
    const parsed = applyJson();
    if (!parsed) return;
    importing = false;
    writeJson();
    showDiagnostics();
    setText(formStatus, parsed.warnings.length ? message('tools.mcp-import-warnings') : message('tools.mcp-json-formatted'));
  });
  find('mcp-json-copy').addEventListener('click', async () => {
    const parsed = parseJson(true);
    showDiagnostics([...(parsed.warnings ?? []), ...(parsed.error ? [parsed.error] : [])]);
    if (parsed.error) return;
    const definition = parsed.definition;
    const stored = draft();
    for (const entry of definition.credentials) {
      entry.configured = stored.credentials.some(({ name, configured }) => configured && credentialKey(name) === credentialKey(entry.name));
    }
    if (definition.oauth) definition.oauth.configured = stored.oauth?.configured;
    try {
      await navigator.clipboard.writeText(formatMcpConfig(definition));
      setText(formStatus, message('tools.mcp-json-copied'));
    } catch { setText(formStatus, message('tools.mcp-json-copy-failed')); }
  });
  find('mcp-cancel').addEventListener('click', () => editor.close());
  editor.addEventListener('cancel', (event) => { if (saving) event.preventDefault(); });
  editor.addEventListener('close', () => {
    if (proposal && !saved) void proposal.decline();
    if (editor.open) return;
    clearTimeout(jsonValidation);
    rows.replaceChildren();
    plainRows.replaceChildren();
    syncedJson = '';
    for (const name of ['snippet', 'oauthClientId', 'oauthClientSecret']) field(name).value = '';
    if (!saved) (opener?.isConnected ? opener : find('mcp-add')).focus({ preventScroll: true });
    opener = undefined;
  });
  field('transport').addEventListener('change', transport);
  field('authentication').addEventListener('change', transport);
  field('oauthClient').addEventListener('change', transport);
  field('oauthClientSecret').addEventListener('input', transport);
  find('mcp-add-credential').addEventListener('click', () => credential().focus());
  find('mcp-add-plain-header').addEventListener('click', () => plainHeader().focus());
  form.noValidate = true;
  form.addEventListener('invalid', (event) => {
    if (advanced.contains(event.target)) advanced.open = true;
  }, true);
  form.addEventListener('submit', async (event) => {
    event.preventDefault();
    if (proposal && (!event.isTrusted || !navigator.userActivation.isActive)) return;
    if (saving) return;
    const inJson = !jsonPanel.hidden;
    const parsed = inJson ? applyJson() : undefined;
    if (inJson && !parsed) return;
    if (importing) { showImportPreview(parsed); return; }
    if (!inJson && !form.reportValidity()) return;
    const definition = draft();
    const { transport: kind, name, enabled, dataScope, appliesToProjects, timeouts, command, cwd, url, localService,
      plainHeaders, credentials, oauth } = definition;
    if (inJson && credentials.some((entry) => entry.required && !entry.value)) {
      showDiagnostics([...parsed.warnings, { code: 'credential', line: parsed.lineFor(kind === 'remote' ? 'headers' : 'env') }]);
      return;
    }
    saving = true;
    const buttons = [...form.querySelectorAll('button')];
    for (const button of buttons) button.disabled = true;
    setText(formStatus, message('chat.saving'));
    formDiagnostic.hidden = true;
    formDiagnostic.textContent = '';
    try {
      const names = credentials.map(({ name }) => name);
      const plain = new Set();
      for (const { name } of plainHeaders) {
        const key = credentialKey(name);
        if (plain.has(key)) throw new Error(t('server.mcp-header-invalid'));
        plain.add(key);
      }
      const snapshot = await request(endpoint + '/custom', { proposal: proposal?.continuation, data: {
        action: changed ? 'update' : 'create', id: changed, transport: kind, name, enabled, dataScope, appliesToProjects, timeouts,
        ...(kind === 'stdio' ? { command, cwd, environment: names } : {
          url, localService, headers: names, plainHeaders: Object.fromEntries(plainHeaders.map(({ name, value }) => [name, value])),
        }),
        ...(oauth && { oauth: { client: oauth.client, scopes: oauth.scopes.trim().split(/\s+/).filter(Boolean) },
          ...(oauth.client === 'static' && { oauthClientId: oauth.id || undefined, oauthClientSecret: oauth.secret || undefined }) }),
      } });
      changed = snapshot.changedId;
      if (current) results.delete(current.id);
      render(snapshot);
      for (const [index, { name, value }] of credentials.entries()) {
        if (!value) continue;
        await request(endpoint + '/custom', { data: { action: 'credential', id: changed, name, value } });
        rows.children[index].querySelector('[data-mcp-value]').value = '';
        rows.children[index].dataset.configuredName = name;
      }
      render(await request(endpoint + '/custom'));
      if (parsed?.warnings.length) setText(status, message('tools.mcp-json-saved-warnings'));
      saved = true;
      editor.close();
      (find('mcp-server-' + changed) ?? find('mcp-add')).focus();
    } catch (error) {
      if (inJson) {
        const locations = {
          'mcp-invalid-name': ['name'], 'mcp-url-invalid': ['url'], 'mcp-network-address': ['url'],
          'mcp-header-invalid': ['headers'], 'mcp-header-value': ['headers'], 'mcp-header-secret': ['headers'],
          'invalid-header-credential': ['headers'], 'mcp-credential-size': [kind === 'remote' ? 'headers' : 'env'],
          'mcp-invalid-timeouts': ['requestOptions', 'timeout'], 'mcp-oauth-settings': ['oauth'],
          'mcp-executable-path': ['command'], 'mcp-working-folder': ['cwd'], 'mcp-invalid-arguments': ['args'],
        };
        showDiagnostics([...parsed.warnings, { code: 'server', line: parsed.lineFor(...(locations[error.detail?.code] ?? [])), text: errorText(error) }]);
        formStatus.textContent = '';
      } else if (connectionDetails.test(error.message)) {
        setText(formStatus, message('tools.could-not-save-the-server-check-that'));
        setText(formDiagnostic, errorText(error));
        formDiagnostic.hidden = false;
      } else setText(formStatus, errorText(error));
    }
    finally {
      saving = false;
      for (const button of buttons) button.disabled = false;
    }
  });
  restart.addEventListener('click', async () => {
    restart.disabled = true;
    try {
      // The restart keeps this paired tab; it reloads once the new runtime answers.
      const result = await request(endpoint + '/restart', { data: {} });
      setText(status, result.instance ? message('tools.restarting-this-tab-reloads') : message('tools.restarting-continue-in-the-oep-tab-that'));
      void reloadAfterRestart(result);
    } catch (error) { setText(status, errorText(error)); restart.disabled = false; }
  });

  // The export form asks what the publish form asks: the tools, their effect and the side effects, in plain words.
  const exportDialog = find('mcp-export-dialog');
  function openShare(server, origin) {
    const heading = element('h2', message('share.mcp-share-title'));
    heading.id = 'mcp-export-title';
    const form = element('form');
    const choice = (value, text, checked) => {
      const label = element('label');
      const input = element('input');
      input.type = 'radio';
      input.name = 'mode';
      input.value = value;
      input.checked = checked;
      label.append(input, ' ', element('span', text));
      return label;
    };
    const local = server.transport === 'stdio';
    const folder = element('input');
    folder.name = 'folder';
    folder.maxLength = 2048;
    folder.value = server.cwd ?? '';
    folder.disabled = true;
    const folderLabel = element('label');
    folderLabel.append(element('span', message('share.mcp-share-folder')), folder);
    form.append(choice('settings', message('share.mcp-share-settings'), true));
    if (local) form.append(choice('bundle', message('share.mcp-share-bundle'), false), folderLabel,
      element('p', message('share.mcp-share-help')));
    form.addEventListener('change', () => {
      folder.disabled = form.elements.namedItem('mode').value !== 'bundle';
      folder.required = !folder.disabled;
    });
    const cancel = control(message('ui.cancel'), () => exportDialog.close());
    const submit = element('button', message('share.upload-to-marketplace'));
    submit.type = 'submit';
    submit.className = 'button-primary';
    const buttons = element('div', '', 'settings-actions');
    buttons.append(cancel, submit);
    form.append(buttons);
    form.addEventListener('submit', (event) => {
      event.preventDefault();
      if (!form.reportValidity()) return;
      const bundle = form.elements.namedItem('mode').value === 'bundle';
      exportDialog.close();
      document.dispatchEvent(new CustomEvent('oep:marketplace-publish', { detail: bundle ? { bundle: true, id: server.id, folder: folder.value.trim() }
        : { kinds: ['mcp'], id: server.id } }));
    });
    exportDialog.replaceChildren(heading, form);
    exportDialog.addEventListener('close', () => { if (origin?.isConnected) origin.focus(); }, { once: true });
    exportDialog.showModal();
  }

  function openExport(server, origin) {
    const heading = element('h2', message('capabilityFiles.mcp-export-title'));
    heading.id = 'mcp-export-title';
    const exportForm = element('form');
    const labelled = (text, input) => {
      const label = element('label');
      label.append(element('span', text), input);
      return label;
    };
    const tools = element('textarea');
    tools.name = 'tools';
    tools.rows = 3;
    tools.maxLength = 8000;
    tools.required = true;
    tools.value = (results.get(server.id)?.tools ?? []).map(({ name }) => name).join('\n');
    const effect = element('select');
    effect.name = 'effect';
    for (const value of ['read', 'write', 'send']) {
      const option = element('option', message('share.mcp-effect.' + value));
      option.value = value;
      effect.append(option);
    }
    const sideEffects = element('input');
    sideEffects.name = 'sideEffects';
    sideEffects.maxLength = 500;
    sideEffects.required = true;
    const alert = element('p', '', 'share-error');
    alert.setAttribute('role', 'alert');
    const cancel = control(message('ui.cancel'), () => exportDialog.close());
    const submit = element('button', message('capabilityFiles.export'));
    submit.type = 'submit';
    submit.className = 'button-primary';
    submit.id = 'mcp-export-submit';
    const buttons = element('div', '', 'settings-actions');
    buttons.append(cancel, submit);
    exportForm.append(element('p', message('capabilityFiles.mcp-export-help')),
      labelled(message('share.mcp-publish-tools'), tools), labelled(message('share.mcp-publish-effect'), effect),
      labelled(message('share.mcp-publish-side-effects'), sideEffects), alert, buttons);
    exportForm.addEventListener('submit', async (event) => {
      event.preventDefault();
      if (!exportForm.reportValidity()) return;
      submit.disabled = true;
      const name = await exportCapability('mcp', { id: server.id, tools: tools.value, effect: effect.value, sideEffects: sideEffects.value }, alert);
      submit.disabled = false;
      if (!name) return;
      exportDialog.close();
      status.dataset.exported = name;
      setText(status, message('capabilityFiles.exported', { file: name }));
    });
    exportDialog.replaceChildren(heading, exportForm);
    exportDialog.addEventListener('close', () => { if (origin?.isConnected) origin.focus(); }, { once: true });
    exportDialog.showModal();
    tools.focus();
  }

  // 從檔案匯入: the descriptor gets the same install dialog as a Marketplace MCP; the server arrives disabled and untrusted.
  bindFileImport(find('mcp-import-oep-file'), find('mcp-import-file'), async (file) => {
    setText(status, message('capabilityFiles.importing'));
    try {
      const { consent } = await request(filesEndpoint + '/preview', { bytes: file, pluginFile: file.name });
      status.textContent = '';
      showMcpConsent(find('share-mcp-dialog'), { ...consent, fileName: file.name }, {
        install: (data) => request(filesEndpoint + '/install', { data }),
        done: async (result, text) => {
          render(await request(endpoint + '/custom'));
          setText(status, joinText([text, message('capabilityFiles.mcp-imported')], ' '));
          find('mcp-server-' + result.server.id)?.focus();
        },
      });
    } catch (error) { setText(status, errorText(error)); }
  });

  const refresh = async () => {
    status.textContent = '';
    try { render(await request(endpoint + '/custom')); }
    catch { setText(status, message('tools.could-not-load-custom-servers-refresh-the')); }
  };
  refresh.propose = (review, opener) => {
    open(undefined, opener);
    proposal = review;
    if (review.prefill.summary) {
      importing = true;
      field('snippet').value = review.prefill.summary;
      const parsed = applyJson();
      if (parsed) showImportPreview(parsed);
    } else {
      field('transport').value = 'remote';
      field('url').value = review.prefill.url;
      transport();
    }
    field('enabled').checked = false;
    field('enabled').disabled = true;
  };
  return refresh;
}
