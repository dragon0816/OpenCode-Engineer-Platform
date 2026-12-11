import { randomUUID } from 'node:crypto';
import { rmSync } from 'node:fs';
import { open } from 'node:fs/promises';
import type { IncomingMessage } from 'node:http';
import { join } from 'node:path';
import type { AgentPluginRegistry } from '../agent-plugins/registry.ts';
import { ShareConnection } from '../share-platform/connection.ts';
import { ShareDownloads } from '../share-platform/downloads.ts';
import { maxPackageBytes } from '../share-platform/package-formats.ts';
import { ShareUploads, contractTiming } from '../share-platform/uploads.ts';
import type { ShareTiming } from '../share-platform/uploads.ts';
import { ShareCatalog } from '../share-platform/catalog.ts';
import { ShareFeatures } from '../share-platform/features.ts';
import { ShareItems } from '../share-platform/items.ts';
import type { PluginRegistry } from '../plugins/registry.ts';
import { ShareInstallations } from '../share-platform/install.ts';
import { ShareKnowledge } from '../share-platform/knowledge.ts';
import { SharePublishing } from '../share-platform/publish.ts';
import { ShareStorage } from '../share-platform/storage.ts';
import type { WebStore } from '../runs/web-store.ts';
import type { KnowledgeStore } from '../../../../packages/knowledge/src/store.ts';
import { HttpError } from './errors.ts';
import type { PortableContext } from './knowledge-portable.ts';

const invalidRequest = () => new HttpError(400, 'share-invalid-input');

export function sharePlatformManagement(root: string, store: WebStore, knowledge?: KnowledgeStore, portable?: PortableContext,
  plugins?: PluginRegistry, agentPlugins?: AgentPluginRegistry, timing: ShareTiming = contractTiming) {
  const connection = new ShareConnection(new ShareStorage(root));
  const features = new ShareFeatures(connection);
  const catalog = new ShareCatalog(connection, features);
  // Package uploads and streamed downloads (contract v2 §4, §5) run outside the connection lock, one at a time.
  const uploads = new ShareUploads(connection, () => features.current(), timing);
  const downloads = new ShareDownloads(connection, timing);
  // Plugin and MCP items reuse the Plugins registry consent and the MCP settings validators.
  const items = new ShareItems(connection.storage, store, plugins, agentPlugins);
  const installations = new ShareInstallations(store, catalog, knowledge && new ShareKnowledge(knowledge, store), items, downloads);
  const publishing = new SharePublishing(connection, store.capabilityLibrary(), knowledge, portable,
    { registry: plugins, mcpServers: () => store.customMcpServers(), features, agentPlugins, uploads });
  downloads.cleanup();
  uploads.restore();
  const enrollAndRefresh = async () => {
    const state = await connection.enroll();
    if (state.enrollmentError) return state;
    try {
      await catalog.refresh();
      return { ...connection.status(), catalog: installations.view(true) };
    } catch (error) {
      return { ...connection.status(), catalogError: error instanceof HttpError ? error.detail.code : 'share-storage' };
    }
  };
  const handle = async (action: string, method: string, body: () => Promise<Record<string, unknown>>, owner = '',
    holdSelection?: (undo: () => Promise<void>) => void) => {
    if (method === 'GET' && action === '') return connection.status();
    if (method === 'GET' && action === '/catalog') return installations.view();
    if (method === 'GET' && action === '/submissions') return publishing.localState();
    if (method === 'GET' && action === '/uploads') return { uploads: uploads.list(), downloads: downloads.list() };
    if (method !== 'POST') throw new HttpError(404, 'route-not-found');
    const input = await body();
    // Pausing, resuming or cancelling an upload only changes the local queue; the worker talks to the Marketplace.
    if (action === '/upload-pause' || action === '/upload-resume' || action === '/upload-cancel') {
      if (typeof input.id !== 'string' || input.id.length > 64) throw invalidRequest();
      if (action === '/upload-pause') return { uploads: uploads.pause(input.id) };
      if (action === '/upload-resume') return { uploads: uploads.resume(input.id) };
      return { uploads: await uploads.cancel(input.id) };
    }
    return connection.operate<unknown>(() => {
      switch (action) {
        case '/configure': return connection.configure(input);
        case '/check': return Object.keys(input).length ? connection.checkSetup(input) : connection.check();
        case '/trust-setup': return connection.trustSetup(input);
        case '/sign-in': return connection.signIn(input).then(enrollAndRefresh);
        case '/sign-out': return connection.signOut();
        case '/retry-enrollment': return enrollAndRefresh();
        case '/catalog': return catalog.refresh().then(() => installations.view(true));
        case '/detail': return catalog.detail(input.asset);
        case '/install': return installations.install(input.asset, input.sha256, input.confirmed, owner, holdSelection);
        case '/install-plugin': {
          const installed = items.installPlugin(input.token, input.allowIncompatible, owner);
          return { ...installations.view(true), ...installed };
        }
        case '/install-mcp': {
          const installed = items.installMcp(input.token, input, owner);
          return { ...installations.view(true), ...installed };
        }
        case '/install-agent-plugin': return items.installAgentPlugin(input.token, owner)
          .then(installed => ({ ...installations.view(true), ...installed }));
        case '/remove': return installations.remove(input.asset);
        case '/revoke': return installations.revoke(input.asset);
        case '/submissions': return publishing.list();
        case '/publish-preview': return publishing.preview(input, owner);
        case '/submit': return publishing.submit(input, owner);
        case '/mcp-bundle': return publishing.stageBundle(input, owner);
        case '/deprecate': return publishing.deprecate(input);
        case '/reconcile-submission': return publishing.reconcile(input);
        case '/withdraw': return publishing.withdraw(input.id);
        case '/certificate':
        case '/trust':
        case '/clear-trust': {
          const { endpoint } = input;
          if (endpoint !== 'portal' && endpoint !== 'bridge') throw new HttpError(400, 'share-invalid-input');
          if (action === '/certificate') return connection.certificate(endpoint);
          if (action === '/trust') return connection.trust(endpoint, input.origin, input.fingerprint);
          return connection.clearTrust(endpoint);
        }
        default: throw new HttpError(404, 'route-not-found');
      }
    });
  };
  /**
   * A package file chosen in 送審 (agent plugin ZIP, Skill ZIP or Application) streams to the outbox folder, so a
   * 512 MiB plugin is never held in memory; its content decides the kind (contract v2 §2.2).
   */
  const stageFile = async (request: IncomingMessage, owner: string, signal?: AbortSignal) => {
    const length = Number(request.headers['content-length']);
    if (request.headers['content-encoding'] || !Number.isSafeInteger(length) || length < 1) throw invalidRequest();
    if (length > maxPackageBytes.agent_plugin) {
      throw new HttpError(413, 'share-upload-too-large', { limit: String(maxPackageBytes.agent_plugin) });
    }
    let fileName = 'package.zip';
    try {
      const value = decodeURIComponent(String(request.headers['x-oep-filename'] ?? ''));
      if (value && value.length <= 255 && !/[\\/:\p{Cc}]/u.test(value)) fileName = value;
    } catch { /* Keep the default name; the content decides the kind. */ }
    const file = join(connection.storage.folder('outbox'), `incoming-${randomUUID()}.part`);
    try {
      const handle = await open(file, 'wx');
      let offset = 0;
      try {
        for await (const chunk of request as AsyncIterable<Buffer>) {
          if (offset + chunk.length > length) throw invalidRequest();
          await handle.write(chunk, 0, chunk.length, offset);
          offset += chunk.length;
        }
      } finally { await handle.close(); }
      if (offset !== length) throw invalidRequest();
      return await connection.operate(() => publishing.stageFile(file, fileName, owner, signal));
    } finally { rmSync(file, { force: true }); }
  };
  // A packed Application (.oepapp or .oepplugin) chosen in the publish form arrives as raw bytes.
  return Object.assign(handle, { stagePlugin: (bytes: Buffer, owner = '') => connection.operate(() => publishing.stagePlugin(bytes, owner)),
    stageFile, close: () => uploads.close(),
    cachedStatus: () => connection.status(), cachedCatalog: () => installations.view(),
    // The OEP Knowledge Service signs in with the person's Marketplace account.
    marketplaceTicket: (audience: string) => connection.identityTicket(audience),
    cachedBinding: () => catalog.binding()?.key });
}
