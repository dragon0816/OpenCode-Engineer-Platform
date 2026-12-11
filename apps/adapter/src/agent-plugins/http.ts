// /api/agent-plugins (PROPOSAL_APPLICATIONS_AND_PLUGINS D.6). Separate from the Application routes under /api/plugins.
import { createReadStream, rmSync } from 'node:fs';
import { open } from 'node:fs/promises';
import type { IncomingMessage, ServerResponse } from 'node:http';
import { pipeline } from 'node:stream/promises';
import { send } from '../../../../scripts/phase0/probe-http.ts';
import { isLocalAbsoluteFolder } from '../../../../packages/knowledge/src/repository-files.ts';
import { header } from '../http/auth.ts';
import { liftBodyDeadline } from '../http/body-deadline.ts';
import { HttpError } from '../http/errors.ts';
import type { WebMessageCode } from '../http/messages.ts';
import type { ReferencePicker } from '../runs/reference-picker.ts';
import { AgentPluginError, type AgentPluginFailure, mib, pluginLimits } from './files.ts';
import { gitSource } from './git.ts';
import type { AgentPluginBindings } from './bindings.ts';
import type { AgentPluginRegistry } from './registry.ts';

/** Phase 3: per-agent enable, settings and commands. `apply` reloads changed plugin servers; false means restart OEP's runtime. */
export type AgentPluginAgents = {
  bindings: AgentPluginBindings;
  agents(): { id: string; name: string }[];
  apply(): Promise<boolean>;
};

const failures: Record<AgentPluginFailure, [number, WebMessageCode]> = {
  invalid: [400, 'agent-plugin-invalid'],
  'not-found': [404, 'agent-plugin-not-found'],
  'preview-expired': [409, 'agent-plugin-preview-expired'],
  'source-unavailable': [422, 'agent-plugin-source-unavailable'],
  'git-missing': [422, 'agent-plugin-git-missing'],
  'rollback-unavailable': [409, 'agent-plugin-rollback-unavailable'],
  'integrity-failed': [409, 'agent-plugin-integrity-failed'],
  'zip-required': [409, 'agent-plugin-zip-required'],
  busy: [409, 'agent-plugin-busy'],
  'wrong-plugin': [409, 'agent-plugin-wrong-plugin'],
  unchanged: [409, 'agent-plugin-unchanged'],
};
const withReason = new Set<AgentPluginFailure>(['invalid', 'source-unavailable', 'wrong-plugin']);
const lifecycle = ['update', 'reload-folder', 'update-check', 'rollback', 'uninstall', 'trust-current', 'settings', 'export'];
const agentId = /^[A-Za-z0-9_-]{1,80}$/;
const pluginName = /^[A-Za-z0-9][A-Za-z0-9_-]{0,63}$/;
const requestInvalid = () => new HttpError(400, 'agent-plugin-request-invalid');

/**
 * Writes an uploaded plugin ZIP to a file in the staging folder as it arrives (up to 512 MiB, never held in memory) and
 * previews it. The file is removed afterwards; the preview keeps its own staged copy.
 */
async function zipUpload(registry: AgentPluginRegistry, request: IncomingMessage, preview: (file: string, filename: string) => Promise<unknown>) {
  const length = Number(header(request, 'content-length'));
  if (header(request, 'content-encoding') || !Number.isSafeInteger(length) || length < 22) {
    throw new HttpError(413, 'agent-plugin-invalid', { reason: 'The ZIP file is empty' });
  }
  if (length > pluginLimits.archiveBytes) {
    throw new HttpError(413, 'agent-plugin-too-large', { limit: mib(pluginLimits.archiveBytes) });
  }
  let filename = 'plugin.zip';
  try {
    const value = decodeURIComponent(header(request, 'x-oep-filename') ?? '');
    if (value && value.length <= 255 && !/[\\/:\p{Cc}]/u.test(value)) filename = value;
  } catch { /* Keep the default name; the ZIP content decides. */ }
  // A 512 MiB upload may take longer than the 30 s other request bodies get; the listener's one-hour ceiling still applies.
  liftBodyDeadline(request);
  const file = registry.uploadFile();
  try {
    const handle = await open(file, 'wx');
    let offset = 0;
    try {
      for await (const chunk of request as AsyncIterable<Buffer>) {
        if (offset + chunk.length > length) throw requestInvalid();
        await handle.write(chunk, 0, chunk.length, offset);
        offset += chunk.length;
      }
    } finally { await handle.close(); }
    if (offset !== length) throw requestInvalid();
    return await preview(file, filename);
  } finally { rmSync(file, { force: true }); }
}

/** Sends an exported plugin ZIP as a download and removes the file afterwards. */
async function sendExport(response: ServerResponse, exported: { file: string; filename: string; bytes: number }) {
  try {
    response.writeHead(200, { 'Content-Type': 'application/zip', 'Content-Length': String(exported.bytes), 'Cache-Control': 'no-store',
      'X-Content-Type-Options': 'nosniff', 'Content-Disposition': `attachment; filename*=UTF-8''${encodeURIComponent(exported.filename)}` });
    await pipeline(createReadStream(exported.file), response);
  } finally { rmSync(exported.file, { force: true }); }
}

function only(input: Record<string, unknown>, keys: string[]) {
  if (Object.keys(input).some(key => !keys.includes(key))) throw requestInvalid();
}

export async function serveAgentPlugins(registry: AgentPluginRegistry, path: string, request: IncomingMessage, response: ServerResponse,
  owner: string, body: () => Promise<Record<string, unknown>>, picker: ReferencePicker, signal: AbortSignal, plugins?: AgentPluginAgents) {
  const get = request.method === 'GET';
  const zip = header(request, 'content-type') === 'application/octet-stream';
  const list = () => registry.list();
  const restart = async () => plugins && !await plugins.apply() ? { restartRequired: true } : {};
  try {
    if (path === '/api/agent-plugins' && get) {
      send(response, 200, { plugins: list(), agents: plugins?.agents() ?? [] });
      return;
    }
    // An export held by 匯出 for this browser session, streamed to the browser's download once (see holdExport).
    if (path.startsWith('/api/agent-plugins/-/exports/') && get) {
      const ticket = path.slice('/api/agent-plugins/-/exports/'.length);
      if (!/^[a-f\d]{8}-[a-f\d]{4}-[a-f\d]{4}-[a-f\d]{4}-[a-f\d]{12}$/.test(ticket)) throw new HttpError(404, 'agent-plugin-not-found');
      await sendExport(response, registry.takeExport(ticket, owner));
      return;
    }
    // The `/plugin:command` entries of an agent's enabled plugins, for the composer (C.3). "-" is never a plugin name.
    if (path.startsWith('/api/agent-plugins/-/commands/') && get) {
      const agent = path.slice('/api/agent-plugins/-/commands/'.length);
      if (!agentId.test(agent)) throw requestInvalid();
      send(response, 200, { commands: plugins?.bindings.commands(agent) ?? [] });
      return;
    }
    if (path === '/api/agent-plugins/preview' && !get) {
      if (zip) {
        send(response, 200, await zipUpload(registry, request, (file, filename) => registry.previewZipFile(file, filename, owner, undefined, signal)));
        return;
      }
      const input = await body();
      only(input, ['source']);
      const source = input.source as Record<string, unknown> | undefined;
      if (!source || typeof source !== 'object') throw requestInvalid();
      if (source.kind === 'folder') {
        only(source, ['kind', 'path', 'pick', 'locale']);
        let folder = source.path;
        if (source.pick === true) {
          if (folder !== undefined || source.locale !== 'en' && source.locale !== 'zh-TW') throw requestInvalid();
          [folder] = await picker('folder', source.locale, signal);
          if (folder === undefined) { send(response, 200, { cancelled: true }); return; }
        }
        if (typeof folder !== 'string' || folder.length > 2048 || !isLocalAbsoluteFolder(folder)) {
          throw new HttpError(400, 'agent-plugin-invalid', { reason: 'Choose a local folder by its full path' });
        }
        send(response, 200, await registry.previewFolderAsync(folder, owner, undefined, signal));
        return;
      }
      if (source.kind === 'git') {
        only(source, ['kind', 'url', 'ref']);
        send(response, 200, await registry.previewGit(gitSource(source.url, source.ref), owner, undefined, signal));
        return;
      }
      throw requestInvalid();
    }
    if (path === '/api/agent-plugins/install' && !get) {
      const input = await body();
      only(input, ['token', 'enableFor']);
      if (typeof input.token !== 'string' || input.token.length > 36) throw requestInvalid();
      const enableFor = input.enableFor ?? [];
      if (!Array.isArray(enableFor) || enableFor.length > 200 || enableFor.some(id => typeof id !== 'string' || !agentId.test(id))) throw requestInvalid();
      if (enableFor.length && !plugins) throw requestInvalid();
      const active = new Set(plugins?.agents().map(({ id }) => id));
      if (enableFor.some(id => !active.has(id as string))) throw new AgentPluginError('invalid', 'Choose active agents');
      const installed = await registry.installAsync(input.token, owner);
      // 「同時啟用於」: only the agents the owner left checked in the dialog (§F 6).
      if (plugins && enableFor.length) {
        plugins.bindings.enable(installed.name, enableFor as string[]);
        plugins.bindings.sync(installed.name);
      }
      send(response, 200, { ...installed, plugins: list(), ...await restart() });
      return;
    }
    const [, , , name, action, ...extra] = path.split('/');
    if (!name || !pluginName.test(name) || extra.length) throw new HttpError(404, 'agent-plugin-not-found');
    if (get && action === undefined) {
      send(response, 200, { ...registry.detail(name), ...(plugins && { settings: plugins.bindings.settings(name) }) });
      return;
    }
    if (get && action === 'settings' && plugins) {
      registry.detail(name);
      send(response, 200, { settings: plugins.bindings.settings(name) });
      return;
    }
    if (get || !lifecycle.includes(action)) throw new HttpError(404, 'agent-plugin-not-found');
    if (action === 'update' && zip) {
      send(response, 200, await zipUpload(registry, request, (file, filename) => registry.previewZipFile(file, filename, owner, name, signal)));
      return;
    }
    const input = await body();
    if (action === 'settings') {
      if (!plugins) throw new HttpError(404, 'agent-plugin-not-found');
      only(input, ['values']);
      const values = input.values;
      if (!values || typeof values !== 'object' || Array.isArray(values) || Object.keys(values).length > 50) throw requestInvalid();
      plugins.bindings.saveSettings(name, values as Record<string, unknown>);
      send(response, 200, { settings: plugins.bindings.settings(name), ...await restart() });
      return;
    }
    only(input, action === 'uninstall' ? ['keepData'] : action === 'export' ? ['link'] : []);
    // 匯出: the plugin's own files as a ZIP for 從 ZIP 安裝 on another OEP (no settings, secrets or OEP records). With
    // `link`, the ZIP is held for one GET by this session instead (the page's download link), else it is the response.
    if (action === 'export') {
      if (input.link !== undefined && typeof input.link !== 'boolean') throw requestInvalid();
      const exported = await registry.exportZip(name, signal);
      if (input.link !== true) {
        await sendExport(response, exported);
        return;
      }
      if (signal.aborted) {
        rmSync(exported.file, { force: true });
        return;
      }
      const ticket = registry.holdExport(exported, owner);
      send(response, 200, { download: `/api/agent-plugins/-/exports/${ticket}`, filename: exported.filename, bytes: exported.bytes });
      return;
    }
    if (action === 'update' || action === 'reload-folder') send(response, 200, await registry.previewUpdate(name, owner, signal));
    else if (action === 'trust-current') send(response, 200, { ...await registry.trustCurrentAsync(name, owner, signal), ...await restart() });
    else if (action === 'update-check') send(response, 200, { plugin: await registry.checkUpdate(name, signal), plugins: list() });
    else if (action === 'rollback') {
      registry.rollback(name);
      send(response, 200, { plugins: list(), ...await restart() });
    } else {
      if (input.keepData !== undefined && typeof input.keepData !== 'boolean') throw requestInvalid();
      send(response, 200, { ...registry.uninstall(name, input.keepData === true), plugins: list(), ...await restart() });
    }
  } catch (error) {
    if (error instanceof AgentPluginError) {
      const [status, code] = failures[error.code];
      throw new HttpError(status, code, withReason.has(error.code) ? { reason: error.reason ?? '' } : undefined);
    }
    throw error;
  }
}
