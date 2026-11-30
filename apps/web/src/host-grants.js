import { errorText, request } from './api.js';
import { message, setText } from './i18n.js';

export function hostGrantMode(mode) {
  return message('hostGrants.' + mode);
}

export function bindHostGrants() {
  const find = id => document.getElementById(id);
  const status = find('host-grant-status');
  const list = find('host-grant-list');
  const folder = find('host-folder-form');
  const outlook = find('host-outlook-form');
  const outlookMode = find('host-outlook-mode');
  const outlookExpiry = find('host-outlook-expiry');
  const path = '/api/settings/host-grants';
  let grants = [];
  let busy = false;
  const expiry = id => {
    const value = find(id).value;
    return value ? new Date(value).getTime() : null;
  };
  const office = () => grants.find(grant => grant.kind === 'outlook');
  const expired = grant => grant.expiresAt !== null && grant.expiresAt <= Date.now();

  function render() {
    outlookMode.value = office() && !expired(office()) ? 'drafts-only' : 'off';
    outlookExpiry.disabled = outlookMode.value === 'off';
    outlookExpiry.value = '';
    if (outlookMode.value === 'drafts-only' && office().expiresAt !== null) {
      const date = new Date(office().expiresAt);
      outlookExpiry.value = new Date(+date - date.getTimezoneOffset() * 60_000).toISOString().slice(0, 16);
    }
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

  async function load() {
    try {
      ({ grants } = await request(path));
      render();
    } catch (error) { setText(status, errorText(error)); }
  }

  async function change(data) {
    if (busy) return;
    busy = true;
    for (const form of [folder, outlook]) form.querySelector('button').disabled = true;
    try {
      await request(path, { data });
      await load();
      setText(status, message('hostGrants.saved'));
    } catch (error) { setText(status, errorText(error)); }
    finally {
      busy = false;
      for (const form of [folder, outlook]) form.querySelector('button').disabled = false;
    }
  }
  folder.addEventListener('submit', event => {
    event.preventDefault();
    if (event.isTrusted) void change({ action: 'approve', kind: 'folder', resource: find('host-folder-path').value.trim(),
      mode: find('host-folder-mode').value, expiresAt: expiry('host-folder-expiry') });
  });
  outlookMode.addEventListener('change', () => { outlookExpiry.disabled = outlookMode.value === 'off'; });
  outlook.addEventListener('submit', event => {
    event.preventDefault();
    if (!event.isTrusted) return;
    if (outlookMode.value === 'drafts-only') {
      if (office() && !expired(office()) && expiry('host-outlook-expiry') === office().expiresAt) return;
      void change({ action: 'approve', kind: 'outlook', mode: 'drafts-only', expiresAt: expiry('host-outlook-expiry') });
    } else if (office()) void change({ action: 'revoke', id: office().id });
  });
  return load;
}
