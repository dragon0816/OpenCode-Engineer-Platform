import { ShareConnection } from '../share-platform/connection.ts';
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

export function sharePlatformManagement(root: string, store: WebStore, knowledge?: KnowledgeStore, portable?: PortableContext,
  plugins?: PluginRegistry) {
  const connection = new ShareConnection(new ShareStorage(root));
  const features = new ShareFeatures(connection);
  const catalog = new ShareCatalog(connection, features);
  // Plugin and MCP items reuse the Plugins registry consent and the MCP settings validators.
  const items = new ShareItems(connection.storage, store, plugins);
  const installations = new ShareInstallations(store, catalog, knowledge && new ShareKnowledge(knowledge, store), items);
  const publishing = new SharePublishing(connection, store.capabilityLibrary(), knowledge, portable,
    { registry: plugins, mcpServers: () => store.customMcpServers(), features });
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
    if (method !== 'POST') throw new HttpError(404, 'route-not-found');
    const input = await body();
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
        case '/remove': return installations.remove(input.asset);
        case '/revoke': return installations.revoke(input.asset);
        case '/submissions': return publishing.list();
        case '/publish-preview': return publishing.preview(input);
        case '/submit': return publishing.submit(input);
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
  // A packed Application (.oepapp or .oepplugin) chosen in the publish form arrives as raw bytes.
  return Object.assign(handle, { stagePlugin: (bytes: Buffer) => connection.operate(() => publishing.stagePlugin(bytes)),
    cachedStatus: () => connection.status(), cachedCatalog: () => installations.view(),
    // The OEP Knowledge Service signs in with the person's Marketplace account.
    marketplaceTicket: (audience: string) => connection.identityTicket(audience),
    cachedBinding: () => catalog.binding()?.key });
}
