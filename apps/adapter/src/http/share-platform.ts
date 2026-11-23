import { ShareConnection } from '../share-platform/connection.ts';
import { ShareCatalog } from '../share-platform/catalog.ts';
import { ShareStorage } from '../share-platform/storage.ts';
import { HttpError } from './errors.ts';

export function sharePlatformManagement(root: string) {
  const connection = new ShareConnection(new ShareStorage(root));
  const catalog = new ShareCatalog(connection);
  return async (action: string, method: string, body: () => Promise<Record<string, unknown>>) => {
    if (method === 'GET' && action === '') return connection.status();
    if (method === 'GET' && action === '/catalog') return catalog.view();
    if (method !== 'POST') throw new HttpError(404, 'route-not-found');
    const input = await body();
    return connection.operate<unknown>(() => {
      switch (action) {
        case '/configure': return connection.configure(input);
        case '/check': return connection.check();
        case '/sign-in': return connection.signIn(input);
        case '/sign-out': return connection.signOut();
        case '/enroll': return connection.enroll(input.confirmed);
        case '/catalog': return catalog.refresh();
        case '/detail': return catalog.detail(input.asset);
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
}
