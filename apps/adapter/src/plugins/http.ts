import { createReadStream, statSync } from 'node:fs';
import type { IncomingMessage, ServerResponse } from 'node:http';
import { basename } from 'node:path';
import { pipeline } from 'node:stream/promises';
import { send } from '../../../../scripts/phase0/probe-http.ts';
import { header } from '../http/auth.ts';
import { sendDocumentPreview } from '../http/document-preview.ts';
import { HttpError } from '../http/errors.ts';
import type { WebMessageCode } from '../http/messages.ts';
import { readAs } from '../share-platform/package-formats.ts';
import { applicationUiHeaders, pluginID } from './package.ts';
import type { PluginRegistry } from './registry.ts';
import type { PluginEvents } from './events.ts';
import { sourceLimit, type PluginRuntime } from './runtime.ts';
import { archiveLimit, PluginError } from './zip.ts';

/** The page's error for a known PluginError code, with its params as `detail.params`; undefined for other codes. */
export function pluginHttpError(error: PluginError) {
  if (!Object.hasOwn(pluginErrors, error.code)) return;
  const [status, code] = pluginErrors[error.code];
  return new HttpError(status, code, error.params);
}

export const pluginErrors: Record<string, [number, WebMessageCode]> = {
  'invalid-package': [400, 'plugin-invalid-package'],
  'bridge-unsupported': [409, 'plugin-bridge-unsupported'],
  'digest-mismatch': [400, 'plugin-digest-mismatch'],
  'compatibility-consent': [409, 'plugin-compatibility-consent'],
  'preview-expired': [409, 'plugin-preview-expired'],
  'version-conflict': [409, 'plugin-version-conflict'],
  'migration-unsupported': [409, 'plugin-migration-unsupported'],
  'operation-pending': [409, 'plugin-operation-pending'],
  'integrity-failed': [409, 'plugin-integrity-failed'],
  'reinstall-required': [409, 'plugin-reinstall-required'],
  'not-installed': [404, 'plugin-not-installed'],
  'page-not-found': [404, 'plugin-not-installed'],
  'no-rollback': [409, 'plugin-rollback-unavailable'],
  'rollback-unavailable': [409, 'plugin-rollback-unavailable'],
  disabled: [409, 'plugin-disabled'],
  'python-dependencies': [422, 'plugin-python-dependencies'],
  'runtime-forbidden': [403, 'plugin-runtime-forbidden'],
  'inbox-owned': [403, 'plugin-inbox-owned'],
  'runtime-input': [400, 'plugin-runtime-input'],
  'runtime-busy': [409, 'plugin-runtime-busy'],
  'event-undeclared': [403, 'plugin-event-undeclared'],
  'event-input': [400, 'plugin-event-input'],
  'event-rate': [429, 'plugin-event-rate'],
  'event-not-found': [404, 'plugin-event-not-found'],
  'event-state': [409, 'plugin-event-state'],
  // The generic Application calls of the Knowledge pipeline design §6.2; the page sees `plugin-<code>`.
  'git-missing': [424, 'plugin-git-missing'],
  'repo-dirty': [409, 'plugin-repo-dirty'],
  'repo-changed': [409, 'plugin-repo-changed'],
  'repo-diverged': [409, 'plugin-repo-diverged'],
  'repo-exists': [409, 'plugin-repo-exists'],
  'repo-undo-unavailable': [409, 'plugin-repo-undo-unavailable'],
  'repo-failed': [422, 'plugin-repo-failed'],
  'file-not-found': [404, 'plugin-file-not-found'],
  'service-refused': [502, 'plugin-service-refused'],
  'service-unavailable': [503, 'plugin-service-unavailable'],
  'service-signed-out': [409, 'plugin-service-signed-out'],
  'service-unreachable': [503, 'plugin-service-unreachable'],
  'repo-invalid': [422, 'plugin-repo-invalid'],
  'index-unavailable': [409, 'plugin-index-unavailable'],
  'helper-missing': [409, 'plugin-helper-missing'],
  'helper-signed-out': [409, 'plugin-helper-signed-out'],
  'helper-failed': [502, 'plugin-helper-failed'],
};

// /api/applications is the canonical prefix. /api/plugins, the name from before the rename, answers through the same
// handler for all of 1.x: an open page from before an upgrade, an older desktop shell and older proposals still use it.
export const applicationsRoute = '/api/applications';
const legacyApplicationsRoute = '/api/plugins';

/** The canonical Application route for a request path, or undefined when the path is not an Application route. */
export function applicationRoute(path: string) {
  for (const prefix of [applicationsRoute, legacyApplicationsRoute]) {
    if (path === prefix || path.startsWith(prefix + '/')) return applicationsRoute + path.slice(prefix.length);
  }
}

const uiRoute = /^\/api\/applications\/([a-z][a-z\d.-]{0,127})\/ui\/([a-f\d]{8}-(?:[a-f\d]{4}-){3}[a-f\d]{12})\/((?:[a-z\d_][a-z\d._-]*\/){0,8}[a-z\d_][a-z\d._-]*)$/i;

// The page CSP lives with the package rules, so the SDK preview serves the same policy (apps/app-sdk/src/preview.ts).
export { applicationUiHeaders, applicationUiPermissions, applicationUiPolicy } from './package.ts';

/**
 * GET /api/applications/<id>/ui/<grant>/<path>: a file of a page's own code. It is answered before the workbench's
 * cookie check: the frame has an opaque origin, so its script and style requests carry no cookies and count as
 * cross-site. The page grant in the path is the capability (bound to the Application, its package and expiry). Returns
 * false when the path is not a UI route.
 */
export function serveApplicationUi(runtime: PluginRuntime, path: string, request: IncomingMessage, response: ServerResponse,
  workbenchOrigin: string) {
  if (!path.startsWith(applicationsRoute + '/') || !path.includes('/ui/')) return false;
  const match = uiRoute.exec(path);
  if (!match) return false;
  if (request.method !== 'GET') throw new HttpError(405, 'method-not-allowed');
  if (header(request, 'host') !== new URL(workbenchOrigin).host) throw new HttpError(403, 'unexpected-host');
  const [, id, token, file] = match;
  let asset: ReturnType<PluginRuntime['uiAsset']>;
  try { asset = runtime.uiAsset(id, token, file); }
  catch (error) {
    if (error instanceof PluginError) throw new HttpError(404, 'plugin-page-unavailable');
    throw error;
  }
  // A page document only in a frame, never as a top-level page or an object.
  const destination = header(request, 'sec-fetch-dest');
  if (asset.html && destination && destination !== 'iframe') throw new HttpError(404, 'plugin-page-unavailable');
  response.removeHeader('X-Frame-Options');
  for (const [name, value] of Object.entries(applicationUiHeaders(workbenchOrigin))) response.setHeader(name, value);
  response.writeHead(200, { 'Content-Type': asset.type, 'Content-Length': asset.bytes.length }).end(asset.bytes);
  return true;
}

/** Content types of the read-only repository preview (§6.2 `nav.open` repo-file); anything else downloads. */
const previewTypes: Readonly<Record<string, string>> = {
  '.txt': 'text/plain; charset=utf-8', '.md': 'text/plain; charset=utf-8', '.markdown': 'text/plain; charset=utf-8',
  '.csv': 'text/plain; charset=utf-8', '.json': 'text/plain; charset=utf-8', '.yaml': 'text/plain; charset=utf-8',
  '.yml': 'text/plain; charset=utf-8', '.log': 'text/plain; charset=utf-8', '.html': 'text/html; charset=utf-8',
  '.htm': 'text/html; charset=utf-8', '.svg': 'image/svg+xml', '.pdf': 'application/pdf', '.png': 'image/png',
  '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.gif': 'image/gif', '.webp': 'image/webp',
};
/** HTML and SVG from a repository may carry anything: no script, style, frame, form or request runs (§6.2). */
export const repoPreviewPolicy = "default-src 'none'; sandbox";

/**
 * GET /api/applications/<id>/repo-preview/<token>: one file of an Application's own repository, read-only, through a
 * link `repo.preview` minted for this workbench session. `.git/` and links never reach here (AppRepositories.file).
 */
async function serveRepoPreview(runtime: PluginRuntime, id: string, token: string, owner: string, response: ServerResponse) {
  const path = runtime.previewFile(id, owner, token);
  const extension = /\.[a-z\d]+$/i.exec(path)?.[0].toLowerCase() ?? '';
  const type = Object.hasOwn(previewTypes, extension) ? previewTypes[extension] : 'application/octet-stream';
  const strict = type.startsWith('text/html') || type === 'image/svg+xml';
  const name = encodeURIComponent(basename(path));
  response.writeHead(200, { 'Content-Type': type, 'Content-Length': statSync(path).size, 'X-Content-Type-Options': 'nosniff',
    'Cache-Control': 'no-store', 'Referrer-Policy': 'no-referrer',
    ...(strict && { 'Content-Security-Policy': repoPreviewPolicy }),
    'Content-Disposition': (type === 'application/octet-stream' ? 'attachment' : 'inline') + "; filename*=UTF-8''" + name });
  await pipeline(createReadStream(path), response);
}

/** The request body as bytes. `minimum` is 22 (an empty ZIP) unless the caller also explains files of other kinds. */
export async function upload(request: IncomingMessage, minimum = 22) {
  if (header(request, 'content-type') !== 'application/octet-stream' || header(request, 'content-encoding')) {
    throw new HttpError(415, 'plugin-invalid-package');
  }
  const length = Number(header(request, 'content-length'));
  if (!Number.isSafeInteger(length) || length < minimum || length > archiveLimit) throw new HttpError(413, 'plugin-invalid-package');
  const bytes = Buffer.alloc(length);
  let offset = 0;
  for await (const chunk of request as AsyncIterable<Buffer>) {
    if (offset + chunk.length > length) throw new HttpError(413, 'plugin-invalid-package');
    chunk.copy(bytes, offset);
    offset += chunk.length;
  }
  if (offset !== length) throw new HttpError(400, 'plugin-invalid-package');
  return bytes;
}

export async function servePlugins(registry: PluginRegistry, runtime: PluginRuntime, path: string, request: IncomingMessage, response: ServerResponse,
  owner: string, body: () => Promise<Record<string, unknown>>, mailbox: PluginEvents) {
  const get = request.method === 'GET';
  const list = () => registry.list().map(plugin => ({ ...plugin, mailbox: mailbox.summary(plugin.id) }));
  let runtimeRoute = false;
  try {
    if (path === applicationsRoute && get) {
      send(response, 200, list());
      return;
    }
    if (path === applicationsRoute + '/preview' && !get) {
      // 從檔案匯入 on the Applications page: a Skill, Workflow, MCP, plugin or knowledge file gets the message that names its
      // page (capability-file-is-*), so small JSON files are read too; the package check still refuses anything else.
      const bytes = await upload(request, 1);
      send(response, 200, readAs(bytes, 'application', () => registry.preview(bytes, owner)));
      return;
    }
    if (path === applicationsRoute + '/install' && !get) {
      const input = await body();
      // consent is accepted from older pages and ignored.
      if (Object.keys(input).some((key) => !['token', 'consent', 'allowIncompatible'].includes(key)) ||
        typeof input.token !== 'string' || input.token.length > 36 || input.consent !== undefined && typeof input.consent !== 'boolean' ||
        input.allowIncompatible !== undefined && typeof input.allowIncompatible !== 'boolean') throw new HttpError(400, 'plugin-invalid-package');
      registry.install(input.token, input.allowIncompatible === true, owner);
      send(response, 200, { plugins: list() });
      return;
    }
    const [, , , id, action, page, digest, ...extra] = path.split('/');
    if (!id || !pluginID.test(id) || extra.length) throw new HttpError(404, 'plugin-not-installed');
    if (action === 'mailbox' && digest === undefined && (get || page === undefined)) {
      const input = get ? undefined : await body();
      const plugin = registry.list().find(plugin => plugin.id === id);
      if (!plugin || (!plugin.events?.length && !mailbox.summary(id))) throw new HttpError(404, 'plugin-not-installed');
      const before = page === undefined ? undefined : Number(page);
      if (page !== undefined && (!/^\d+$/.test(page) || !Number.isSafeInteger(before) || Number(before) < 1)) {
        throw new HttpError(400, 'plugin-event-input');
      }
      send(response, 200, input ? mailbox.change(id, input) : mailbox.list(id, before));
      return;
    }
    if (get && action === 'repo-preview' && page && digest === undefined) {
      await serveRepoPreview(runtime, id, page, owner, response);
      return;
    }
    if (get && action === 'pages' && page && digest) {
      send(response, 200, runtime.page(id, page, digest, owner));
      return;
    }
    if (action === 'runtime') {
      runtimeRoute = true;
      if (!get && page === 'revoke' && digest === undefined) {
        // The host ends a frame's grant after a second document load or when the page closes (§2.2 navigation lock).
        runtime.revoke(id, owner, header(request, 'x-oep-plugin') ?? '');
        send(response, 200, {});
        return;
      }
      const grant = runtime.authorize(id, owner, header(request, 'x-oep-plugin'));
      // The host's keep-alive for a page on screen: authorizing moved the grant's expiry on.
      if (!get && page === 'renew' && digest === undefined) send(response, 200, {});
      else if (get && page === 'events' && digest) runtime.stream(grant, digest, response);
      else if (get && page === 'panels' && digest) send(response, 200, runtime.panel(grant, digest));
      else if (get && page === 'pdf' && digest) {
        const data = runtime.originalPDF(grant, digest);
        if (!data) throw new HttpError(404, 'file-not-found');
        sendDocumentPreview(response, data, true);
      }
      else if (!get && page === 'sources' && digest === undefined) {
        const length = Number(header(request, 'content-length'));
        const file = header(request, 'x-oep-filename');
        if (header(request, 'content-type') !== 'application/octet-stream' || header(request, 'content-encoding') ||
          !Number.isSafeInteger(length) || length < 1 || length > sourceLimit || !file || file.length > 2400) {
          throw new HttpError(400, 'plugin-runtime-input');
        }
        const bytes = Buffer.alloc(length);
        let at = 0;
        for await (const chunk of request.iterator({ destroyOnReturn: false }) as AsyncIterable<Buffer>) {
          if (at + chunk.length > length) throw new HttpError(400, 'plugin-runtime-input');
          at += chunk.copy(bytes, at);
        }
        if (at !== length) throw new HttpError(400, 'plugin-runtime-input');
        send(response, 201, runtime.addSource(grant, decodeURIComponent(file), bytes, false, header(request, 'x-oep-source-mime')));
      } else if (!get && page === undefined) {
        const { method, params = {}, ...rest } = await body();
        // Method names may be camelCase after the dot (repo.serviceList), as the frame's bridge allows.
        if (typeof method !== 'string' || !/^[a-z]+\.[a-z][a-zA-Z]*(?:\.[a-z][a-zA-Z]*)?$/.test(method) || Object.keys(rest).length ||
          !params || typeof params !== 'object' || Array.isArray(params)) throw new HttpError(400, 'plugin-runtime-input');
        if (method.startsWith('knowledge.') || method.startsWith('settings.')) response.setHeader('Cache-Control', 'no-store');
        if (method === 'bi.inspect' || method === 'bi.source' || method === 'bi.create' || method === 'bi.attach' || method === 'helpers.run' ||
          // A closed page stops a sign-in or listing; a clone, push or pull runs to its end (only disabling the app stops it).
          method === 'repo.service' || method === 'repo.serviceList') {
          const client = new AbortController();
          const disconnect = () => client.abort();
          response.once('close', disconnect);
          try {
            if (response.destroyed) return;
            const result = await runtime.call(grant, method, params as Record<string, unknown>, undefined, client.signal);
            if (!client.signal.aborted) send(response, 200, result);
          } catch (error) {
            if (!client.signal.aborted) throw error;
          } finally { response.off('close', disconnect); }
        } else send(response, 200, await runtime.call(grant, method, params as Record<string, unknown>));
      } else throw new HttpError(404, 'plugin-not-installed');
      return;
    }
    if (!get && page === undefined && ['enable', 'disable', 'rollback', 'uninstall', 'trust-current'].includes(action)) {
      const input = await body();
      if (Object.keys(input).some((key) => key !== 'allowIncompatible') ||
          input.allowIncompatible !== undefined && typeof input.allowIncompatible !== 'boolean') throw new HttpError(400, 'plugin-invalid-package');
      const cleanup = action === 'uninstall' ? registry.uninstall(id) : undefined;
      const preview = action === 'trust-current' ? registry.trustCurrent(id, owner) : undefined;
      if (action === 'enable') registry.enable(id, input.allowIncompatible === true);
      if (action === 'disable') registry.disable(id);
      if (action === 'rollback') registry.rollback(id, input.allowIncompatible === true);
      send(response, 200, { plugins: list(), preview, ...cleanup });
      return;
    }
    throw new HttpError(404, 'plugin-not-installed');
  } catch (error) {
    const mapped = error instanceof PluginError ? pluginHttpError(error) : undefined;
    if (mapped) throw mapped;
    if (runtimeRoute && !(error instanceof HttpError)) throw new HttpError(422, 'plugin-runtime-failed');
    throw error;
  }
}
