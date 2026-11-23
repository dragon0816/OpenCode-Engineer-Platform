import { createHash } from 'node:crypto';
import { validateHeaderValue } from 'node:http';
import { discoverGatewayModels, gatewayAliases, gatewayCredentialNames, maxSelectedModels } from '../opencode/gateway.ts';
import type { GatewayModelCatalog } from '../opencode/gateway.ts';
import type { CredentialEnvironment } from '../runs/custom-mcp-credentials.ts';
import type { WebStore } from '../runs/web-store.ts';
import { HttpError } from './errors.ts';

function gatewayInput(input: Record<string, unknown>) {
  const { url, key } = input;
  const address = typeof url === 'string' && url.length <= 2048 ? URL.parse(url.trim()) : null;
  if (!address || !['http:', 'https:'].includes(address.protocol) || address.username || address.password ||
      address.search || address.hash) throw new HttpError(400, 'gateway-setup-address');
  if (address.protocol === 'http:' && !['127.0.0.1', 'localhost', '[::1]'].includes(address.hostname)) {
    throw new HttpError(400, 'gateway-setup-https');
  }
  if (typeof key !== 'string' || !key.trim() || key.length > 4096 || /\s/.test(key)) throw new HttpError(400, 'gateway-setup-key');
  try { validateHeaderValue('authorization', key); }
  catch { throw new HttpError(400, 'gateway-setup-key'); }
  return { url: address.href, key };
}

const fingerprint = ({ url, key }: ReturnType<typeof gatewayInput>) =>
  createHash('sha256').update(JSON.stringify([url, key])).digest('hex');

export function gatewaySetup(store: WebStore, credentials: CredentialEnvironment, fetchGateway = fetch) {
  const tested = new Map<string, { hash: string; expires: number; catalog: GatewayModelCatalog }>();
  const testing = new Set<string>();
  return {
    async test(session: string, input: Record<string, unknown>) {
      const connection = gatewayInput(input);
      if (testing.has(session)) throw new HttpError(409, 'model-check-busy');
      tested.delete(session);
      testing.add(session);
      let first = true;
      let issue: HttpError | undefined;
      try {
        const catalog = await discoverGatewayModels({ ...connection, fetch: async (target, options) => {
          const models = first;
          first = false;
          try {
            const response = await fetchGateway(target, options);
            if (models) {
              if ([400, 401, 403].includes(response.status)) issue = new HttpError(400, 'gateway-setup-denied');
              else if (response.status >= 300 && response.status < 400) issue = new HttpError(400, 'gateway-setup-redirect');
              else if (response.status >= 500) issue = new HttpError(400, 'gateway-setup-unreachable');
            }
            return response;
          } catch (error) {
            if (models) {
              const code = (error as { cause?: { code?: string } }).cause?.code ?? '';
              issue = new HttpError(400, /CERT|TLS|SSL/.test(code) ? 'gateway-setup-tls' : 'gateway-setup-unreachable');
            }
            throw error;
          }
        } });
        if (!catalog) throw issue ?? new HttpError(400, 'gateway-setup-models');
        if (tested.size >= 32) tested.delete(tested.keys().next().value!);
        tested.set(session, { hash: fingerprint(connection), expires: Date.now() + 10 * 60_000, catalog });
        return { models: catalog.ids, maxSelected: maxSelectedModels };
      } finally { testing.delete(session); }
    },
    save(session: string, input: Record<string, unknown>) {
      const connection = gatewayInput(input);
      const match = tested.get(session);
      if (!match || match.expires < Date.now() || match.hash !== fingerprint(connection)) {
        throw new HttpError(400, 'gateway-setup-retest');
      }
      const { selected, alias, locale } = input;
      if (!Array.isArray(selected) || !selected.length || selected.length > maxSelectedModels ||
          new Set(selected).size !== selected.length || !selected.every((id) => match.catalog.ids.includes(id)) ||
          typeof alias !== 'string' || !selected.includes(alias)) throw new HttpError(400, 'invalid-model-selection', { max: maxSelectedModels });
      if (locale !== 'zh-TW' && locale !== 'en') throw new HttpError(400, 'invalid-json');
      const names = [...gatewayCredentialNames];
      let previous: ReturnType<CredentialEnvironment['readCredentials']>;
      const written: string[] = [];
      try {
        previous = credentials.readCredentials(names);
        for (const [name, value] of [[names[0], connection.url], [names[1], connection.key]]) {
          credentials.writeCredential(name, value);
          written.push(name);
        }
        store.saveSetupModels(match.catalog, gatewayAliases, selected, alias, locale);
      } catch {
        for (const name of written.reverse()) {
          try { credentials.writeCredential(name, previous![name] ?? null); }
          catch { /* Report the original failure without credential values. */ }
        }
        throw new HttpError(503, 'credential-save-failed');
      }
      tested.clear();
    },
  };
}
