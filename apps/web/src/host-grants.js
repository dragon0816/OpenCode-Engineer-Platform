import { errorText, request } from './api.js';
import { message, setText } from './i18n.js';

const modes = { read: () => message('hostGrants.read'), 'read-write': () => message('hostGrants.read-write'),
  'drafts-only': () => message('hostGrants.drafts-only') };

export function hostGrantMode(mode) {
  return (modes[mode] ?? modes.read)();
}

export function bindHostGrants() {
  const find = id => document.getElementById(id);
  const status = find('host-grant-status');
  const list = find('host-grant-list');
  const path = '/api/settings/host-grants';
  let grants = [];
  let busy = false;
  const expired = grant => grant.expiresAt !== null && grant.expiresAt <= Date.now();

  function render() {
    list.replaceChildren(...grants.map(grant => {
      const row = document.createElement('li');
      row.dataset.hostGrant = grant.id;
      const name = document.createElement('strong');
      name.textContent = grant.resource;
      name.dataset.uiContent = '';
      const mode = document.createElement('p');
      setText(mode, expired(grant) ? message('hostGrants.expired') : hostGrantMode(grant.mode));
      const id = document.createElement('code');
      id.textContent = grant.id;
      const operations = document.createElement('div');
      operations.className = 'plugin-actions';
      const revoke = document.createElement('button');
      revoke.type = 'button';
      setText(revoke, message('hostGrants.revoke'));
      revoke.addEventListener('click', event => {
        if (event.isTrusted) void change({ action: 'revoke', id: grant.id });
      });
      operations.append(id, revoke);
      row.append(name, mode, operations);
      return row;
    }));
  }

  // Outlook modes (owner decision 2026-12-10): switches saved at once, all on unless the owner turns one off.
  const outlookStatus = find('outlook-status');
  const outlookSwitches = [...document.querySelectorAll('[data-outlook-mode]')];
  const showOutlook = modes => {
    for (const input of outlookSwitches) input.checked = modes?.[input.dataset.outlookMode] !== false;
  };
  for (const input of outlookSwitches) {
    input.addEventListener('change', async event => {
      if (!event.isTrusted) return;
      for (const item of outlookSwitches) item.disabled = true;
      try {
        const { outlook } = await request('/api/settings/outlook', { data: { mode: input.dataset.outlookMode, enabled: input.checked } });
        showOutlook(outlook);
        setText(outlookStatus, message('outlook.saved'));
      } catch (error) {
        input.checked = !input.checked;
        setText(outlookStatus, errorText(error));
      } finally {
        for (const item of outlookSwitches) item.disabled = false;
      }
    });
  }

  async function load() {
    try {
      const [{ grants: current }, { outlook }] = await Promise.all([request(path), request('/api/settings/outlook')]);
      grants = current;
      showOutlook(outlook);
      // Tests wait for this marker before reading the switches (they start unchecked until the saved modes arrive).
      const modes = document.querySelector('#outlook-modes');
      if (modes) modes.dataset.loaded = 'true';
      render();
    } catch (error) { setText(status, errorText(error)); }
  }

  async function change(data) {
    if (busy) return;
    busy = true;
    try {
      await request(path, { data });
      await load();
      setText(status, message('hostGrants.saved'));
    } catch (error) { setText(status, errorText(error)); }
    finally {
      busy = false;
    }
  }
  return load;
}
