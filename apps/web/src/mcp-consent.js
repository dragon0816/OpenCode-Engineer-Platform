// The MCP install dialog shared by Marketplace installs (share-platform.js) and 從檔案匯入 (mcp-settings.js). It shows
// what the server can do, asks for the local program and the secrets, and installs on the owner's click. The new
// server is disabled and untrusted; secrets go straight to the existing MCP credential storage.
import { errorText, request } from './api.js';
import { formatDate, message, setText } from './i18n.js';
import { executableFolder } from './mcp-config.js';

const transportLabels = { stdio: message('share.mcp-transport.stdio'), remote: message('share.mcp-transport.remote') };
const consentLabels = { stdio: message('share.mcp-consent.stdio'), remote: message('share.mcp-consent.remote') };
const effectLabels = { read: message('share.mcp-effect.read'), write: message('share.mcp-effect.write'), send: message('share.mcp-effect.send') };
const stripQuotes = (value) => value.trim().replace(/^"(.*)"$/, '$1');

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

/**
 * Opens the MCP install dialog. `consent` is `{ token, descriptor, marketplace? , file?, programPath? }`; `install(data)`
 * sends `{ token, executable?, cwd? }` and resolves with `{ server }`. `done(result, text)` runs after a successful install.
 */
export function showMcpConsent(dialog, consent, { install, done, proposal, decline }) {
  const { descriptor, marketplace } = consent;
  const opener = document.activeElement;
  const local = descriptor.transport === 'stdio';
  const heading = element('h2', consent.file ? message('capabilityFiles.mcp-file-title') : message('share.mcp-dialog-title'));
  heading.id = dialog.getAttribute('aria-labelledby') ?? 'share-mcp-title';
  const info = element('dl');
  info.className = 'share-asset-info';
  field(info, message('share.kind'), 'MCP');
  if (marketplace) {
    field(info, message('share.publisher'), marketplace.publisher);
    field(info, message('share.review-status'), marketplace.reviewedAt
      ? message('share.review-approved-date', { date: formatDate(Date.parse(marketplace.reviewedAt)) }) : message('share.review.approved'));
  } else field(info, message('capabilityFiles.source'), consent.fileName
    ? message('capabilityFiles.source-file', { file: consent.fileName }) : message('capabilityFiles.source-file-unnamed'));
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
  const fields = [];
  if (local) {
    // A file names a program but never carries it: say plainly whether this computer has it (owner request 2026-12-11).
    if (consent.file) {
      const found = consent.programPath;
      const note = element('p', found ? message('capabilityFiles.mcp-program-found', { path: found })
        : message('capabilityFiles.mcp-program-missing', { program: descriptor.command.program }));
      note.id = 'share-mcp-program-note';
      if (!found) note.className = 'share-error';
      fields.push(note);
      if (found) {
        program.value = found;
        // A program at a drive root keeps its slash (C:\), which the working-folder check requires.
        folder.value = executableFolder(found);
      }
    }
    fields.push(labelled(message('share.mcp-program-path', { program: descriptor.command.program }), program),
      element('p', message('share.mcp-program-help')), labelled(message('share.mcp-working-folder'), folder));
  }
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
  // The dialog says what the server can do; Install is the owner's click, with no consent checkbox (DECISIONS 2026-11-30).
  const consentLabel = element('p', consentLabels[descriptor.transport]);
  const alert = element('p');
  alert.className = 'share-error';
  alert.setAttribute('role', 'alert');
  const cancel = button(message('ui.cancel'), () => dialog.close());
  let completed = false;
  const confirm = button(message('share.mcp-install'), async event => {
    if (proposal && !event.isTrusted) return;
    confirm.disabled = cancel.disabled = true;
    alert.replaceChildren();
    try {
      const result = await install({ token: consent.token,
        ...(local && { executable: stripQuotes(program.value), cwd: stripQuotes(folder.value) }) });
      // Secrets go straight to the existing MCP credential storage, never through the marketplace or the file.
      let failure;
      for (const { name, control } of secrets) {
        const value = control.value;
        control.value = '';
        if (!value || failure) continue;
        try { await request('/api/settings/mcp/custom', { data: { action: 'credential', id: result.server.id, name, value } }); }
        catch (error) { failure = message('share.mcp-secret-failed', { name, error: errorText(error) }); }
      }
      completed = true;
      dialog.close();
      done(result, failure ?? message('share.mcp-installed'));
    } catch (error) {
      setText(alert, errorText(error));
      cancel.disabled = false;
      update();
    }
  });
  confirm.className = 'button-primary';
  confirm.id = 'share-mcp-install';
  const update = () => {
    confirm.disabled = local && (!program.value.trim() || !folder.value.trim());
  };
  for (const control of [program, folder]) control.addEventListener('input', update);
  update();
  const actions = element('div');
  actions.className = 'settings-actions';
  actions.append(cancel, confirm);
  const intro = element('p', consent.file ? message('capabilityFiles.mcp-file-intro') : message('share.mcp-intro'));
  dialog.replaceChildren(heading, intro, info, ...fields, consentLabel, alert, actions);
  dialog.addEventListener('close', () => {
    if (!completed) void decline?.(proposal);
    for (const { control } of secrets) control.value = '';
    if (opener?.isConnected) opener.focus();
  }, { once: true });
  dialog.showModal();
  cancel.focus();
}
