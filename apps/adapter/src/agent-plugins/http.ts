// /api/agent-plugins (PROPOSAL_APPLICATIONS_AND_PLUGINS D.6). Separate from the Application routes under /api/plugins.
import type { IncomingMessage, ServerResponse } from 'node:http';
import { send } from '../../../../scripts/phase0/probe-http.ts';
import { isLocalAbsoluteFolder } from '../../../../packages/knowledge/src/repository-files.ts';
import { header } from '../http/auth.ts';
import { HttpError } from '../http/errors.ts';
import type { WebMessageCode } from '../http/messages.ts';
import type { ReferencePicker } from '../runs/reference-picker.ts';
import { AgentPluginError, type AgentPluginFailure, pluginLimits } from './files.ts';
import { gitSource } from './git.ts';
import type { AgentPluginRegistry } from './registry.ts';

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
const lifecycle = ['update', 'reload-folder', 'update-check', 'rollback', 'uninstall', 'trust-current'];
const pluginName = /^[A-Za-z0-9][A-Za-z0-9_-]{0,63}$/;
const requestInvalid = () => new HttpError(400, 'agent-plugin-request-invalid');

async function zipUpload(request: IncomingMessage) {
  const length = Number(header(request, 'content-length'));
  if (header(request, 'content-encoding') || !Number.isSafeInteger(length) || length < 22 || length > pluginLimits.archiveBytes) {
    throw new HttpError(413, 'agent-plugin-invalid', { reason: 'The ZIP file is empty or too large' });
  }
  let filename = 'plugin.zip';
  try {
    const value = decodeURIComponent(header(request, 'x-oep-filename') ?? '');
    if (value && value.length <= 255 && !/[\\/:\p{Cc}]/u.test(value)) filename = value;
  } catch { /* Keep the default name; the ZIP content decides. */ }
  const bytes = Buffer.alloc(length);
  let offset = 0;
  for await (const chunk of request as AsyncIterable<Buffer>) {
    if (offset + chunk.length > length) throw requestInvalid();
    offset += chunk.copy(bytes, offset);
  }
  if (offset !== length) throw requestInvalid();
  return { bytes, filename };
}

function only(input: Record<string, unknown>, keys: string[]) {
  if (Object.keys(input).some(key => !keys.includes(key))) throw requestInvalid();
}

export async function serveAgentPlugins(registry: AgentPluginRegistry, path: string, request: IncomingMessage, response: ServerResponse,
  owner: string, body: () => Promise<Record<string, unknown>>, picker: ReferencePicker, signal: AbortSignal) {
  const get = request.method === 'GET';
  const zip = header(request, 'content-type') === 'application/octet-stream';
  const list = () => registry.list();
  try {
    if (path === '/api/agent-plugins' && get) {
      send(response, 200, { plugins: list() });
      return;
    }
    if (path === '/api/agent-plugins/preview' && !get) {
      if (zip) {
        const { bytes, filename } = await zipUpload(request);
        send(response, 200, registry.previewZip(bytes, filename, owner));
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
        send(response, 200, registry.previewFolder(folder, owner));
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
      only(input, ['token']);
      if (typeof input.token !== 'string' || input.token.length > 36) throw requestInvalid();
      const installed = registry.install(input.token, owner);
      send(response, 200, { ...installed, plugins: list() });
      return;
    }
    const [, , , name, action, ...extra] = path.split('/');
    if (!name || !pluginName.test(name) || extra.length) throw new HttpError(404, 'agent-plugin-not-found');
    if (get && action === undefined) {
      send(response, 200, registry.detail(name));
      return;
    }
    if (get || !lifecycle.includes(action)) throw new HttpError(404, 'agent-plugin-not-found');
    if (action === 'update' && zip) {
      const { bytes, filename } = await zipUpload(request);
      send(response, 200, registry.previewZip(bytes, filename, owner, name));
      return;
    }
    const input = await body();
    only(input, action === 'uninstall' ? ['keepData'] : []);
    if (action === 'update' || action === 'reload-folder') send(response, 200, await registry.previewUpdate(name, owner, signal));
    else if (action === 'trust-current') send(response, 200, registry.trustCurrent(name, owner));
    else if (action === 'update-check') send(response, 200, { plugin: await registry.checkUpdate(name, signal), plugins: list() });
    else if (action === 'rollback') {
      registry.rollback(name);
      send(response, 200, { plugins: list() });
    } else {
      if (input.keepData !== undefined && typeof input.keepData !== 'boolean') throw requestInvalid();
      send(response, 200, { ...registry.uninstall(name, input.keepData === true), plugins: list() });
    }
  } catch (error) {
    if (error instanceof AgentPluginError) {
      const [status, code] = failures[error.code];
      throw new HttpError(status, code, withReason.has(error.code) ? { reason: error.reason ?? '' } : undefined);
    }
    throw error;
  }
}
