// 能力 → 外掛: Claude Code-style plugins (PROPOSAL_APPLICATIONS_AND_PLUGINS D.3). Install from a folder, a ZIP or Git,
// review the preview (the install consent), and update, roll back or remove. Phase 3: choose the agents a new plugin is
// turned on for (only the agent whose settings opened the install is preselected, §F 6) and fill in plugin settings.
import { errorText, request, uploadWithProgress } from './api.js';
import { bindCapabilitySearch, capabilityAction as action, capabilityBadge, capabilityCard, capabilityText as element } from './capability-cards.js';
import { getLocale, message, setText, t } from './i18n.js';

const find = (id) => document.getElementById(id);
const api = '/api/agent-plugins';
/** The largest plugin ZIP OEP accepts, the same as the installed-size limit (DECISIONS 2026-12-10). */
const zipLimit = 512 * 1024 * 1024;

function roundedSize(bytes) {
  if (bytes >= 1024 * 1024) return `${(bytes / 1024 / 1024).toFixed(bytes >= 100 * 1024 * 1024 ? 0 : 1)} MiB`;
  return `${Math.max(1, Math.round(bytes / 1024))} KiB`;
}

/**
 * A size in MiB or KiB, as the install dialog and the size error show it. Given the `limit` it is over, a size that would
 * read the same as the limit (512 MiB + 1 B) gets one decimal place, rounded up, so it never reads as equal.
 */
export function sizeText(bytes, limit) {
  const text = roundedSize(bytes);
  if (limit === undefined || bytes <= limit || text !== roundedSize(limit)) return text;
  if (bytes >= 1024 * 1024) return `${(Math.ceil(bytes / 1024 / 1024 * 10) / 10).toFixed(1)} MiB`;
  return `${(Math.ceil(bytes / 1024 * 10) / 10).toFixed(1)} KiB`;
}

/** A status line with a progress bar: `value` from 0 to 1, or undefined while the length of the work is unknown. */
function progressLine(target, text, value) {
  const bar = element('progress', undefined, 'agent-plugin-progress');
  bar.max = 1;
  if (value !== undefined) bar.value = value;
  setText(target, text);
  target.append(' ', bar);
  target.setAttribute('aria-busy', 'true');
}

function doneLine(target) { target.removeAttribute('aria-busy'); }
const statusLabels = {
  available: message('agentPlugins.status-available'),
  'claude-code-only': message('agentPlugins.status-claude-code-only'),
  unsupported: message('agentPlugins.status-unsupported'),
  'missing-program': message('agentPlugins.status-missing-program'),
};
const statusTones = { available: 'active', 'claude-code-only': 'neutral', unsupported: 'neutral', 'missing-program': 'error' };
const kindHeadings = [
  ['skill', message('agentPlugins.kind-skill')],
  ['command', message('agentPlugins.kind-command')],
  ['agent', message('agentPlugins.kind-agent')],
  ['mcp', message('agentPlugins.kind-mcp')],
  ['setting', message('agentPlugins.kind-setting')],
  ['lsp', message('agentPlugins.kind-lsp')],
  ['output-style', message('agentPlugins.kind-output-style')],
  ['workflow', message('agentPlugins.kind-workflow')],
  ['monitor', message('agentPlugins.kind-monitor')],
  ['theme', message('agentPlugins.kind-theme')],
  ['bin', message('agentPlugins.kind-bin')],
];

const kindLabel = (kind) => kind === 'hook' ? t('agentPlugins.hooks-heading') : resolveHeading(kind);
function resolveHeading(kind) {
  const heading = kindHeadings.find(([item]) => item === kind)?.[1];
  return typeof heading === 'function' ? heading() : heading ?? kind;
}

function button(text, run, className) {
  const node = action(text, run);
  if (className) node.className = className;
  return node;
}

function code(text) {
  const node = element('code', text);
  node.dataset.uiContent = '';
  return node;
}

function sourceText(source) {
  if (source.kind === 'folder') return message('agentPlugins.source-folder', { path: source.path });
  if (source.kind === 'zip') return message('agentPlugins.source-zip', { file: source.filename });
  return message('agentPlugins.source-git', { url: source.url, ref: source.ref ?? 'HEAD', commit: source.commit.slice(0, 12) });
}

function countText(counts) {
  return message('agentPlugins.counts', { skills: counts.skill, commands: counts.command, agents: counts.agent, mcp: counts.mcp });
}

function componentItem(plugin, component) {
  const item = element('li', undefined, 'agent-plugin-component');
  const label = component.kind === 'command' || component.kind === 'skill' ? `/${plugin}:${component.name}` :
    component.kind === 'agent' ? `${plugin}:${component.name}` : component.name;
  const title = element('strong', label);
  title.dataset.uiContent = '';
  item.append(title, ' ', capabilityBadge(statusLabels[component.status], statusTones[component.status]));
  const details = component.details;
  if (details.description) {
    const text = element('p', details.description);
    text.dataset.uiContent = '';
    item.append(text);
  }
  if (component.kind === 'mcp') {
    if (details.transport === 'stdio') {
      item.append(element('p', message('agentPlugins.mcp-command')), code(details.commandLine));
      if (details.resolvedCommandLine && details.resolvedCommandLine !== details.commandLine) {
        item.append(element('p', message('agentPlugins.mcp-resolved')), code(details.resolvedCommandLine));
      }
      if (details.downloads) item.append(element('p', message('agentPlugins.mcp-downloads')));
      if (details.program === 'unknown') item.append(element('p', message('agentPlugins.mcp-program-unknown')));
      const env = Object.entries(details.env ?? {});
      if (env.length) {
        item.append(element('p', message('agentPlugins.mcp-env')),
          ...env.map(([name, value]) => {
            const line = element('div');
            line.append(code(`${name}=${value ?? message('agentPlugins.mcp-env-hidden')}`));
            return line;
          }));
      }
    } else {
      item.append(element('p', message('agentPlugins.mcp-url')), code(details.url));
      const headers = Object.keys(details.headers ?? {});
      if (headers.length) item.append(element('p', message('agentPlugins.mcp-headers', { names: headers.join(', ') })));
    }
    if (details.userConfig?.length) item.append(element('p', message('agentPlugins.mcp-settings', { names: details.userConfig.join(', ') })));
  }
  if (component.kind === 'setting' && details.sensitive) item.append(element('p', message('agentPlugins.setting-sensitive')));
  // Plugin agents run as sub-agents on Gateway agents (phase 3b) and natively on the Claude Code helper (phase 4).
  if (component.kind === 'agent') item.append(element('p', message('agentPlugins.agent-deferred')));
  if (details.preprocessing) item.append(element('p', message('agentPlugins.skill-preprocessing')));
  if (details.ignored?.length) item.append(element('p', message('agentPlugins.agent-ignored', { fields: details.ignored.join(', ') })));
  return item;
}

/**
 * What an agent that uses the Claude Code helper gets (phase 4): Claude Code loads the plugin itself, and in v1 starts its MCP
 * servers itself too (owner decision 2026-12-08), so OEP's MCP broker, folder grants and audit do not cover those calls.
 */
function claudeHelperSection(components) {
  const section = element('section', undefined, 'agent-plugin-claude-helper');
  section.dataset.agentPluginKind = 'claude-code';
  section.append(element('h3', message('agentPlugins.claude-heading')), element('p', message('agentPlugins.claude-native')));
  if (components.some(item => item.kind === 'mcp')) section.append(element('p', message('agentPlugins.claude-mcp')));
  return section;
}

/**
 * What an agent that uses the Codex helper gets (phase 5): OEP maps the plugin onto Codex (Skills in Codex's own Skill
 * folder, commands expanded by OEP, agent templates as Codex agent roles), and Codex starts the MCP servers through OEP's
 * launcher; as on Claude Code, OEP's MCP broker, folder grants and audit do not cover those calls in v1.
 */
function codexHelperSection(components) {
  const section = element('section', undefined, 'agent-plugin-codex-helper');
  section.dataset.agentPluginKind = 'codex';
  section.append(element('h3', message('agentPlugins.codex-heading')), element('p', message('agentPlugins.codex-mapped')));
  if (components.some(item => item.kind === 'mcp')) section.append(element('p', message('agentPlugins.codex-mcp')));
  return section;
}

/** One section per component kind, and hooks in their own 「Hook（尚未支援）」 section (D.4). */
export function componentSections(plugin, components) {
  const sections = [];
  for (const [kind, heading] of kindHeadings) {
    const items = components.filter(item => item.kind === kind);
    if (!items.length) continue;
    const list = element('ul', undefined, 'agent-plugin-components');
    list.append(...items.map(item => componentItem(plugin, item)));
    const section = element('section');
    section.dataset.agentPluginKind = kind;
    section.append(element('h3', heading), list);
    sections.push(section);
  }
  if (components.some(item => ['skill', 'command', 'agent', 'mcp'].includes(item.kind))) {
    sections.push(claudeHelperSection(components), codexHelperSection(components));
  }
  const hooks = components.filter(item => item.kind === 'hook');
  if (hooks.length) {
    const section = element('section', undefined, 'agent-plugin-hooks');
    section.dataset.agentPluginKind = 'hook';
    const list = element('ul');
    list.append(...hooks.map(({ name }) => {
      const item = element('li', name);
      item.dataset.uiContent = '';
      return item;
    }));
    section.append(element('h3', message('agentPlugins.hooks-heading')), element('p', message('agentPlugins.hooks-note')), list);
    sections.push(section);
  }
  return sections;
}

export function bindAgentPlugins(view) {
  const dialog = find('agent-plugin-dialog');
  const list = find('agent-plugins-list');
  const status = find('agent-plugins-status');
  const file = find('agent-plugin-file');
  const filter = bindCapabilitySearch(find('agent-plugin-search'), list);
  let plugins = [];
  let agents = [];
  let busy = false;
  let zipTarget;
  // The agent whose settings opened this tab with 安裝外掛; the install dialog preselects only that agent.
  let openingAgent;
  const agentLabel = (id) => agents.find(agent => agent.id === id)?.name || id;

  function render() {
    list.replaceChildren(...plugins.map(plugin => {
      const failed = plugin.state === 'integrity-failed';
      const badge = failed ? capabilityBadge(message('agentPlugins.state-integrity-failed'), 'error') :
        plugin.updateAvailable ? capabilityBadge(message('agentPlugins.update-available'), 'pending') :
          capabilityBadge(message('agentPlugins.state-ready'), 'active');
      const card = capabilityCard({ title: plugin.displayName ?? plugin.name, identity: `${plugin.name}@${plugin.version}`,
        description: plugin.description, badge, state: plugin.state });
      card.dataset.agentPlugin = plugin.name;
      card.append(element('p', countText(plugin.counts)), element('p', sourceText(plugin.source)),
        element('p', message('agentPlugins.enabled-on', { count: plugin.enabledOn.length })));
      if (plugin.counts.hook) card.append(element('p', message('agentPlugins.hooks-count', { count: plugin.counts.hook })));
      const actions = element('div', undefined, 'plugin-actions');
      if (failed) actions.append(button(message('agentPlugins.trust-current'), () => void lifecycle(plugin, 'trust-current'), 'button-primary'));
      actions.append(button(message('agentPlugins.details'), () => void details(plugin)));
      if (plugin.source.kind === 'zip') actions.append(button(message('agentPlugins.update'), () => chooseZip(plugin.name)));
      else actions.append(button(message('agentPlugins.update'), () => void lifecycle(plugin, 'update')));
      if (plugin.source.kind === 'folder') actions.append(button(message('agentPlugins.reload-folder'), () => void lifecycle(plugin, 'reload-folder')));
      if (plugin.source.kind !== 'zip') actions.append(button(message('agentPlugins.check-update'), () => void lifecycle(plugin, 'update-check')));
      if (plugin.previousVersion) actions.append(button(message('agentPlugins.rollback'), () => confirmRollback(plugin)));
      if (!failed) actions.append(button(message('agentPlugins.export'), () => void exportPlugin(plugin)));
      if (!failed) {
        const share = button(message('share.upload-to-marketplace'), () =>
          document.dispatchEvent(new CustomEvent('oep:marketplace-publish', { detail: { kinds: ['agent_plugin'], id: 'installed:' + plugin.name } })));
        share.dataset.shareAgentPlugin = plugin.name;
        actions.append(share);
      }
      actions.append(button(message('agentPlugins.uninstall'), () => confirmUninstall(plugin)));
      card.append(actions);
      return card;
    }));
    if (!plugins.length) list.append(element('li', message('agentPlugins.empty')));
    filter();
  }

  async function refresh() {
    try {
      ({ plugins, agents = [] } = await request(api));
      render();
    } catch (error) { setText(status, errorText(error)); }
  }

  function openDialog(title, content, actions) {
    const opener = document.activeElement;
    const heading = element('h2', title);
    heading.id = 'agent-plugin-dialog-title';
    const alert = element('p', undefined, 'plugin-dialog-error');
    alert.setAttribute('role', 'alert');
    const controls = element('div', undefined, 'settings-actions');
    const cancel = button(message('ui.cancel'), () => dialog.close());
    cancel.autofocus = true;
    controls.append(cancel);
    const working = element('p', undefined, 'agent-plugin-working');
    working.setAttribute('aria-live', 'polite');
    for (const { text, run, className, busyText } of actions) {
      const confirm = button(text, async () => {
        for (const control of controls.querySelectorAll('button')) control.disabled = true;
        alert.replaceChildren();
        // A large plugin takes a few seconds to check and store: the dialog says so instead of looking stuck.
        if (busyText) progressLine(working, busyText);
        busy = true;
        try {
          await run();
          dialog.close();
        } catch (error) { setText(alert, errorText(error)); }
        finally {
          busy = false;
          working.replaceChildren();
          doneLine(working);
          for (const control of controls.querySelectorAll('button')) control.disabled = false;
        }
      }, className);
      controls.append(confirm);
    }
    dialog.replaceChildren(heading, ...content, working, alert, controls);
    dialog.addEventListener('close', () => { if (opener?.isConnected) opener.focus(); }, { once: true });
    dialog.showModal();
  }

  function applied(result, text) {
    if (result.plugins) plugins = result.plugins;
    render();
    setText(status, result.restartRequired ? message('agentPlugins.restart-required') : text);
  }

  /** 「同時啟用於」: one checkbox per active agent, only the opening agent checked (§F 6). */
  function agentChoices() {
    const group = element('fieldset', undefined, 'agent-choices');
    group.id = 'agent-plugin-enable-for';
    group.append(element('legend', message('agentPlugins.enable-for')));
    const inputs = agents.map(agent => {
      const input = element('input');
      input.type = 'checkbox';
      input.value = agent.id;
      input.checked = agent.id === openingAgent;
      const label = element('label');
      const name = element('span', agent.name || agent.id);
      name.dataset.uiContent = '';
      label.append(input, ' ', name);
      group.append(label);
      return input;
    });
    if (!agents.length) group.append(element('p', message('agentPlugins.no-agents')));
    return { group, selected: () => inputs.filter(input => input.checked).map(input => input.value) };
  }

  function review(preview) {
    const content = [];
    const name = element('p');
    const title = element('strong', preview.displayName ?? preview.name);
    title.dataset.uiContent = '';
    name.append(title, ' ', code(preview.name));
    content.push(name, element('p', preview.current ? message('agentPlugins.version-change', { current: preview.current.version, version: preview.version }) :
      message('agentPlugins.version', { version: preview.version })));
    if (preview.author) content.push(element('p', message('agentPlugins.author', { author: preview.author })));
    if (preview.description) {
      const text = element('p', preview.description);
      text.dataset.uiContent = '';
      content.push(text);
    }
    content.push(element('p', sourceText(preview.source)), element('p', message('agentPlugins.digest', { digest: preview.digest })),
      element('p', message('agentPlugins.files-size', { count: preview.fileCount, size: sizeText(preview.totalBytes ?? 0) })));
    if (preview.trustCurrent) content.push(element('p', message('agentPlugins.trust-help')));
    else if (preview.unchanged) content.push(element('p', message('agentPlugins.unchanged')));
    if (preview.changes) {
      const changes = element('ul', undefined, 'agent-plugin-changes');
      for (const { kind, name: item } of preview.changes.added) changes.append(element('li', message('agentPlugins.change-added', { kind: kindLabel(kind), name: item })));
      for (const { kind, name: item } of preview.changes.removed) changes.append(element('li', message('agentPlugins.change-removed', { kind: kindLabel(kind), name: item })));
      for (const item of preview.changes.changedMcp) changes.append(element('li', message('agentPlugins.change-mcp', { name: item })));
      for (const item of preview.changes.newHooks) changes.append(element('li', message('agentPlugins.change-hook', { name: item })));
      if (changes.childElementCount) content.push(element('h3', message('agentPlugins.changes')), changes);
    }
    if (preview.fileChanges) {
      const files = element('ul', undefined, 'agent-plugin-changes');
      const lines = [...preview.fileChanges.changed.map(path => message('agentPlugins.file-changed', { path })),
        ...preview.fileChanges.added.map(path => message('agentPlugins.file-added', { path })),
        ...preview.fileChanges.removed.map(path => message('agentPlugins.file-removed', { path }))];
      for (const line of lines) {
        const item = element('li', line);
        item.dataset.uiContent = '';
        files.append(item);
      }
      if (files.childElementCount) content.push(element('h3', message('agentPlugins.file-changes')), files);
    }
    content.push(...componentSections(preview.name, preview.components));
    if (preview.warnings.length) {
      const warnings = element('details', undefined, 'capability-item-details');
      const items = element('ul');
      items.append(...preview.warnings.map(text => {
        const item = element('li', text);
        item.dataset.uiContent = '';
        return item;
      }));
      warnings.append(element('summary', message('agentPlugins.warnings', { count: preview.warnings.length })), items);
      content.push(warnings);
    }
    content.push(element('p', message('agentPlugins.consent')));
    const choices = preview.current || preview.trustCurrent ? undefined : agentChoices();
    if (choices) content.push(choices.group);
    const verb = preview.trustCurrent ? message('agentPlugins.trust-current') : preview.current ? message('agentPlugins.update') :
      message('agentPlugins.install-action');
    openDialog(preview.current ? message('agentPlugins.review-update') : message('agentPlugins.review-install'), content, [{
      text: verb, className: 'button-primary', busyText: message('agentPlugins.installing'),
      run: async () => {
        const enableFor = choices?.selected() ?? [];
        applied(await request(api + '/install', { data: { token: preview.token, ...(enableFor.length && { enableFor }) } }),
          message('agentPlugins.saved'));
        if (choices) openingAgent = undefined;
        // Owner decision 2026-12-11 (Q7): a plugin with settings still to fill in opens them right after it is installed.
        if (preview.components?.some(component => component.kind === 'setting')) setTimeout(() => void openSettings(preview.name, true), 0);
      },
    }]);
  }

  async function previewWith(run) {
    if (busy || dialog.open) return;
    busy = true;
    progressLine(status, message('agentPlugins.reading'));
    try {
      const preview = await run();
      status.replaceChildren();
      if (!preview.cancelled) review(preview);
    } catch (error) { setText(status, errorText(error)); }
    finally {
      busy = false;
      doneLine(status);
    }
  }

  /**
   * 匯出: the plugin's own files as a ZIP (no settings or secrets), saved with the browser's or the desktop app's download.
   * OEP writes the ZIP and answers with a one-time link for this session; the download streams it to disk, so a 512 MiB
   * plugin is never held in the page.
   */
  async function exportPlugin(plugin) {
    if (busy) return;
    busy = true;
    progressLine(status, message('agentPlugins.exporting'));
    try {
      const { download, filename } = await request(`${api}/${encodeURIComponent(plugin.name)}/export`, { data: { link: true } });
      const link = element('a');
      link.href = download;
      link.download = filename;
      link.click();
      status.dataset.exported = filename;
      setText(status, message('agentPlugins.exported', { file: filename }));
    } catch (error) {
      setText(status, errorText(error));
      // The stored copy changed: OEP marked the plugin, so its card stops showing 「Ready」.
      if (error.detail?.code === 'agent-plugin-integrity-failed') void refresh();
    } finally {
      busy = false;
      doneLine(status);
    }
  }

  async function details(plugin) {
    try {
      const detail = await request(`${api}/${encodeURIComponent(plugin.name)}`);
      const content = [element('p', message('agentPlugins.version', { version: detail.version })), element('p', sourceText(detail.source)),
        element('p', message('agentPlugins.digest', { digest: detail.digest })), element('p', countText(detail.counts))];
      if (detail.state === 'integrity-failed') content.push(element('p', message('agentPlugins.integrity-help')));
      const enabled = element('p', detail.enabledOn.length ? message('agentPlugins.enabled-agents', { agents: detail.enabledOn.map(agentLabel).join(', ') }) :
        message('agentPlugins.enabled-none'));
      enabled.dataset.uiContent = '';
      content.push(enabled, ...componentSections(detail.name, detail.components));
      const form = detail.settings?.length ? settingsForm(detail.settings) : undefined;
      if (form) content.push(form.section);
      const location = element('p', message('agentPlugins.location', { path: detail.paths.root }));
      location.dataset.uiContent = '';
      content.push(location);
      openDialog(detail.displayName ?? detail.name, content, form ? [{ text: message('agentPlugins.save-settings'), className: 'button-primary',
        run: async () => applied(await request(`${api}/${encodeURIComponent(detail.name)}/settings`, { data: { values: form.values() } }),
          message('agentPlugins.settings-saved')) }] : []);
      if (detail.state !== plugin.state) void refresh();
    } catch (error) { setText(status, errorText(error)); }
  }

  /** A setting with no saved value: a credential not stored yet, or an empty text or number. */
  const unset = (setting) => setting.sensitive ? !setting.configured : setting.type !== 'boolean' && (setting.value ?? '') === '';

  async function openSettings(name, onlyUnset = false) {
    if (dialog.open) return;
    if (onlyUnset) {
      try {
        const detail = await request(`${api}/${encodeURIComponent(name)}`);
        if (!detail.settings?.some(unset) || dialog.open) return;
      } catch { return; }
    }
    if (!plugins.some(plugin => plugin.name === name)) await refresh();
    const plugin = plugins.find(item => item.name === name);
    if (plugin) await details(plugin);
  }
  // A plugin installed from the Marketplace page opens its settings here too.
  document.addEventListener('oep:agent-plugin-settings', (event) => void openSettings(event.detail.name, true));

  /** Plugin settings (userConfig); a sensitive value is a password field saved in the Windows credential store. */
  function settingsForm(settings) {
    const section = element('section', undefined, 'agent-plugin-settings');
    section.append(element('h3', message('agentPlugins.settings')));
    const controls = settings.map(setting => {
      const input = element('input');
      input.id = `agent-plugin-setting-${setting.key}`;
      input.dataset.setting = setting.key;
      if (setting.sensitive) {
        input.type = 'password';
        input.autocomplete = 'off';
        if (setting.configured) input.placeholder = t('agentPlugins.setting-saved');
      } else if (setting.type === 'boolean') {
        input.type = 'checkbox';
        input.checked = (setting.value ?? setting.default) === true;
      } else {
        input.type = setting.type === 'number' ? 'number' : 'text';
        input.value = setting.value ?? '';
        if (setting.default !== undefined && setting.default !== null) input.placeholder = String(setting.default);
      }
      const label = element('label');
      label.htmlFor = input.id;
      const name = element('span', setting.title || setting.key);
      name.dataset.uiContent = '';
      label.append(name, setting.required ? ` ${t('agentPlugins.setting-required')}` : '');
      const row = element('div', undefined, 'agent-plugin-setting');
      row.append(label, input);
      if (setting.description) {
        const help = element('small', setting.description);
        help.dataset.uiContent = '';
        row.append(help);
      }
      section.append(row);
      return { setting, input };
    });
    return { section, values: () => Object.fromEntries(controls.flatMap(({ setting, input }) => {
      if (setting.sensitive) return input.value ? [[setting.key, input.value]] : [];
      if (setting.type === 'boolean') return [[setting.key, input.checked]];
      if (setting.type === 'number') return [[setting.key, input.value === '' ? null : Number(input.value)]];
      return [[setting.key, input.value.trim() || null]];
    })) };
  }

  async function lifecycle(plugin, operation) {
    if (operation === 'update-check') {
      try {
        const result = await request(`${api}/${encodeURIComponent(plugin.name)}/update-check`, { data: {} });
        applied(result, result.plugin.updateAvailable ? message('agentPlugins.update-found') :
          result.plugin.latest?.error ? message('agentPlugins.update-check-failed') : message('agentPlugins.up-to-date'));
      } catch (error) { setText(status, errorText(error)); }
      return;
    }
    await previewWith(() => request(`${api}/${encodeURIComponent(plugin.name)}/${operation}`, { data: {} }));
  }

  function confirmRollback(plugin) {
    openDialog(message('agentPlugins.rollback'), [element('p', message('agentPlugins.rollback-help', { version: plugin.previousVersion }))], [{
      text: message('agentPlugins.rollback'), className: 'button-primary',
      run: async () => applied(await request(`${api}/${encodeURIComponent(plugin.name)}/rollback`, { data: {} }), message('agentPlugins.saved')),
    }]);
  }

  function confirmUninstall(plugin) {
    const keep = element('input');
    keep.type = 'checkbox';
    keep.id = 'agent-plugin-keep-data';
    const label = element('label');
    label.append(keep, ' ', element('span', message('agentPlugins.keep-data')));
    openDialog(message('agentPlugins.uninstall'), [element('p', message('agentPlugins.uninstall-help', { name: plugin.name })), label], [{
      text: message('agentPlugins.uninstall'), className: 'button-danger',
      run: async () => {
        const result = await request(`${api}/${encodeURIComponent(plugin.name)}/uninstall`, { data: { keepData: keep.checked } });
        applied(result, result.cleanupPending ? message('agentPlugins.cleanup-pending') : message('agentPlugins.removed'));
      },
    }]);
  }

  function chooseZip(target) {
    zipTarget = target;
    file.value = '';
    file.click();
  }

  /** Uploads a plugin ZIP with a progress bar, then shows a busy line while OEP checks and unpacks it. */
  function previewZip(input, target) {
    if (input.size > zipLimit) {
      setText(status, message('agentPlugins.too-large', { file: input.name, size: sizeText(input.size, zipLimit), limit: sizeText(zipLimit) }));
      return;
    }
    return previewWith(() => uploadWithProgress(target ? `${api}/${encodeURIComponent(target)}/update` : api + '/preview', input, {
      pluginFile: input.name,
      onProgress: (sent, total) => sent < total ?
        progressLine(status, message('agentPlugins.uploading', { percent: Math.floor(sent / total * 100) }), sent / total) :
        progressLine(status, message('agentPlugins.unpacking')),
    }));
  }

  find('agent-plugin-choose-zip').addEventListener('click', () => chooseZip());
  file.addEventListener('change', () => {
    if (file.files[0]) void previewZip(file.files[0], zipTarget);
  });
  find('agent-plugin-pick-folder').addEventListener('click', () => void previewWith(() =>
    request(api + '/preview', { data: { source: { kind: 'folder', pick: true, locale: getLocale() } } })));
  find('agent-plugin-folder-form').addEventListener('submit', (event) => {
    event.preventDefault();
    void previewWith(() => request(api + '/preview', { data: { source: { kind: 'folder', path: find('agent-plugin-folder').value.trim() } } }));
  });
  find('agent-plugin-git-form').addEventListener('submit', (event) => {
    event.preventDefault();
    const ref = find('agent-plugin-git-ref').value.trim();
    void previewWith(() => request(api + '/preview', { data: { source: { kind: 'git', url: find('agent-plugin-git-url').value.trim(),
      ...(ref && { ref }) } } }));
  });
  // A dropped ZIP on this tab is a plugin; other drops keep going to the Applications handler.
  const panel = find('capability-agent-plugin-panel');
  panel.addEventListener('drop', (event) => {
    const files = event.dataTransfer?.files;
    if (files?.length !== 1 || !/\.(?:zip|plugin)$/i.test(files[0].name)) return;
    event.preventDefault();
    event.stopPropagation();
    delete view.dataset.pluginDrop;
    void previewZip(files[0]);
  });
  dialog.addEventListener('cancel', (event) => { if (busy) event.preventDefault(); });
  view.addEventListener('capability-tab', (event) => {
    if (event.detail === 'agent-plugins') void refresh();
    else openingAgent = undefined;
  });
  return { refresh, openFor: (agentId) => { openingAgent = agentId; } };
}
