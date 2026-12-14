import { message, resolveText, setText, t } from './i18n.js';
import { errorText, request, serverText } from './api.js';
import { capabilityAction, capabilityBadge, capabilityText } from './capability-cards.js';
import { mcpGrantList } from './mcp-grants.js';

// 能力 → 連接器 (DECISIONS 2026-12-13 "Connectors"): one card per service. A connector is a remote MCP server made from a
// preset, so its tool switches and its place in other lists stay in 能力 → MCP; this page signs in and out and chooses
// which assistants may use it, with the same grant checkboxes as 能力 → MCP.

const endpoint = '/api/connectors';
const states = {
  'not-configured': [message('connectors.state-not-configured'), 'neutral'],
  'not-connected': [message('connectors.state-not-connected'), 'neutral'],
  pending: [message('connectors.state-pending'), 'pending'],
  connected: [message('connectors.state-connected'), 'active'],
  expired: [message('connectors.state-expired'), 'error'],
};
const descriptions = {
  gmail: message('connectors.gmail-description'),
  'google-calendar': message('connectors.calendar-description'),
  github: message('connectors.github-description'),
  atlassian: message('connectors.atlassian-description'),
  notion: message('connectors.notion-description'),
};
// Card titles in the page's language (1.0.63 field check: 「Google Calendar」 beside 「Google 日曆」 in the description).
// The MCP server keeps the preset's name.
const names = {
  gmail: message('connectors.name-gmail'),
  'google-calendar': message('connectors.name-calendar'),
  github: message('connectors.name-github'),
  atlassian: message('connectors.name-atlassian'),
  notion: message('connectors.name-notion'),
};
const notConfigured = {
  google: message('connectors.not-configured-google'),
  'github-device': message('connectors.not-configured-github'),
};

export function bindConnectors(view, projects) {
  const panel = document.getElementById('capability-connectors-panel');
  const list = document.getElementById('connectors-list');
  const status = document.getElementById('connectors-status');
  let poll;
  let revision = 0;
  let busy = 0;

  async function load() {
    clearTimeout(poll);
    try { render(await request(endpoint)); }
    catch (error) { setText(status, errorText(error)); }
  }

  async function act(data, button) {
    button.disabled = true;
    busy++;
    status.replaceChildren();
    try {
      render(await request(endpoint, { data }));
      // Keep the keyboard where it was: the same card's first action after the card is rebuilt.
      list.querySelector(`[data-connector="${data.id}"] .settings-actions button`)?.focus();
    } catch (error) {
      setText(status, errorText(error));
      button.disabled = false;
    } finally { busy--; }
  }

  async function grant(serverId, workspace, enabled, checkbox) {
    checkbox.disabled = true;
    busy++;
    status.replaceChildren();
    try {
      await request('/api/settings/mcp/custom', { data: { action: 'grant', id: serverId, workspace, enabled } });
      render(await request(endpoint));
      list.querySelector('#' + CSS.escape(checkbox.id))?.focus();
    } catch (error) {
      setText(status, errorText(error));
      checkbox.disabled = false;
    } finally { busy--; }
  }

  function card(connector, workspaces, helpUrl, openGrants) {
    const name = names[connector.id] ?? connector.name;
    // Only a signed-in connector (or one whose sign-in expired) has anything to disconnect or grant. A sign-in that was
    // cancelled, or whose provider page was closed, leaves the server entry behind; the card then says 未連線 and offers
    // only 連線 (1.0.63 field check: it still showed 中斷連線 and the agent switches).
    const linked = connector.state === 'connected' || connector.state === 'expired';
    const item = capabilityText('li', undefined, 'capability-card connector-card');
    item.dataset.connector = connector.id;
    item.dataset.connectorState = connector.state;
    const header = capabilityText('div', undefined, 'capability-card-header');
    const heading = capabilityText('h3', name);
    heading.id = 'connector-' + connector.id;
    heading.tabIndex = -1;
    const [label, tone] = states[connector.state];
    const badge = capabilityBadge(connector.state === 'connected' && connector.account
      ? message('connectors.state-connected-as', { account: connector.account }) : label, tone);
    badge.dataset.connectorBadge = '';
    header.append(heading, badge);
    item.setAttribute('aria-labelledby', heading.id);
    item.append(header, capabilityText('p', descriptions[connector.id], 'capability-description'));

    if (connector.state === 'not-configured') {
      const note = capabilityText('p', notConfigured[connector.client]);
      note.dataset.connectorNotConfigured = '';
      const help = capabilityText('a', message('connectors.admin-help'));
      help.href = helpUrl;
      help.target = '_blank';
      help.rel = 'noopener noreferrer';
      note.append(' ', help);
      item.append(note);
    }
    if (connector.state === 'pending') {
      if (connector.userCode) {
        const device = capabilityText('p', message('connectors.device-code'), 'connector-device');
        const code = capabilityText('code', connector.userCode);
        code.dataset.connectorCode = '';
        const open = capabilityText('a', message('connectors.device-open'));
        open.href = connector.verificationUri;
        open.target = '_blank';
        open.rel = 'noopener noreferrer';
        device.append(' ', code, ' ', open);
        item.append(device);
      } else item.append(capabilityText('p', message('connectors.browser-hint')));
    }
    if (connector.error) {
      const error = capabilityText('p', serverText({ code: connector.error }), 'connector-error');
      error.setAttribute('role', 'status');
      item.append(error);
    }
    if (connector.needsRestart) item.append(capabilityBadge(message('tools.restart-pending'), 'pending'));

    const scopes = capabilityText('details', undefined, 'capability-item-details');
    scopes.append(capabilityText('summary', message('connectors.scopes')));
    if (connector.scopes.length) {
      const names = capabilityText('ul', undefined, 'connector-scopes');
      for (const scope of connector.scopes) {
        const entry = capabilityText('li');
        entry.append(capabilityText('code', scope));
        names.append(entry);
      }
      scopes.append(names);
    } else scopes.append(capabilityText('p', message('connectors.scopes-service')));
    item.append(scopes);

    if (linked && connector.serverId && connector.enabled && workspaces.length) {
      const grants = mcpGrantList({ server: { id: connector.serverId, appliesToProjects: connector.appliesToProjects }, workspaces,
        projects: projects(), open: openGrants.has(connector.serverId), summary: message('connectors.grants'), idPrefix: 'connector-grant',
        onChange: (workspace, enabled, checkbox) => void grant(connector.serverId, workspace, enabled, checkbox) });
      if (grants) item.append(grants);
    }

    const actions = capabilityText('div', undefined, 'settings-actions');
    const button = (text, action, primary = false) => {
      const control = capabilityAction(text, (event) => {
        if (action === 'disconnect' && !window.confirm(t('connectors.disconnect-confirm', { name: resolveText(name) }))) return;
        void act({ action, id: connector.id }, event.currentTarget);
      });
      control.dataset.connectorAction = action;
      if (primary) control.classList.add('button-primary');
      return control;
    };
    if (connector.state === 'not-connected') actions.append(button(message('connectors.connect'), 'connect', true));
    if (connector.state === 'expired') actions.append(button(message('connectors.reconnect'), 'reconnect', true));
    if (connector.state === 'connected') actions.append(button(message('connectors.reconnect'), 'reconnect'));
    if (connector.state === 'pending') actions.append(button(message('connectors.cancel'), 'cancel'));
    if (linked && connector.serverId) actions.append(button(message('connectors.disconnect'), 'disconnect'));
    if (actions.childElementCount) item.append(actions);
    return item;
  }

  function render(snapshot) {
    const view = ++revision;
    const openGrants = new Set([...list.querySelectorAll('details[data-server][open]')].map((details) => details.dataset.server));
    const focused = document.activeElement?.closest?.('[data-connector]')?.dataset.connector;
    const focusAction = document.activeElement?.dataset?.connectorAction;
    // A refresh while another card signs in must not drop the focus of a checkbox or a <summary> either.
    const focusId = list.contains(document.activeElement) ? document.activeElement.id : '';
    const focusSummary = document.activeElement?.matches?.('details[data-server] > summary') ?
      document.activeElement.parentElement.dataset.server : undefined;
    const focusPermissions = document.activeElement?.matches?.('details:not([data-server]) > summary');
    list.replaceChildren(...snapshot.connectors.map((connector) => card(connector, snapshot.workspaces, snapshot.helpUrl, openGrants)));
    if (focused && focusAction) {
      const target = list.querySelector(`[data-connector="${CSS.escape(focused)}"] [data-connector-action="${focusAction}"]`) ??
        list.querySelector(`[data-connector="${CSS.escape(focused)}"] .settings-actions button`) ?? document.getElementById('connector-' + focused);
      target?.focus();
    } else if (focused && focusId) list.querySelector('#' + CSS.escape(focusId))?.focus();
    else if (focused && focusSummary) list.querySelector(`details[data-server="${CSS.escape(focusSummary)}"] > summary`)?.focus();
    else if (focused && focusPermissions) list.querySelector(`[data-connector="${CSS.escape(focused)}"] details:not([data-server]) > summary`)?.focus();
    // A sign-in finishes in the browser; the page follows it, and a finished sign-in starts the tools without a restart.
    clearTimeout(poll);
    if (snapshot.connectors.some(({ state, needsRestart }) => state === 'pending' || needsRestart)) follow(view);
  }

  function follow(view) {
    poll = setTimeout(async () => {
      if (view !== revision || !panel.checkVisibility()) return;
      if (busy) { follow(view); return; }
      try {
        const next = await request(endpoint);
        if (view === revision && !busy) { render(next); return; }
      } catch { /* Tried again at the next interval while the page is open. */ }
      if (view === revision) follow(view);
    }, 1500);
  }

  view.addEventListener('capability-tab', (event) => { if (event.detail === 'connectors') void load(); });
  return { load };
}
