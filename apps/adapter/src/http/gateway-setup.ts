import { createHash } from 'node:crypto';
import { validateHeaderValue } from 'node:http';
import { discoverGatewayModels, gatewayAliases, gatewayCredentialNames, gatewayPing, localGatewayRestarting, maxSelectedModels } from '../opencode/gateway.ts';
import type { GatewayConnection, GatewayModelCatalog } from '../opencode/gateway.ts';
import type { CredentialEnvironment } from '../runs/custom-mcp-credentials.ts';
import type { WebStore } from '../runs/web-store.ts';
import { HttpError } from './errors.ts';

function gatewayAddress(url: unknown) {
  const raw = typeof url === 'string' && url.length <= 2048 ? url.trim() : '';
  const address = /^https?:\/\//i.test(raw) && !/[\u0000-\u0020\u007f\\?#]/.test(raw) ? URL.parse(raw) : null;
  return address && !address.username && !address.password ? address.href : undefined;
}

function gatewayInput(input: Record<string, unknown>) {
  const url = gatewayAddress(input.url);
  if (!url) throw new HttpError(400, 'gateway-setup-address');
  const { key } = input;
  if (typeof key !== 'string' || !key.trim() || key.length > 4096 || /\s/.test(key)) throw new HttpError(400, 'gateway-setup-key');
  try { validateHeaderValue('authorization', key); }
  catch { throw new HttpError(400, 'gateway-setup-key'); }
  return { url, key };
}

const fingerprint = ({ url, key }: GatewayConnection) =>
  createHash('sha256').update(JSON.stringify([url, key])).digest('hex');

async function checkConnection(connection: GatewayConnection, fetchGateway: typeof fetch, preferred?: string) {
  let first = true;
  let issue: HttpError | undefined;
  const probe: typeof fetch = async (target, options) => {
    const required = first || options?.method === 'POST';
    first = false;
    try {
      const response = await fetchGateway(target, options);
      if (required) {
        if ([400, 401, 403].includes(response.status)) issue = new HttpError(400, 'gateway-setup-denied');
        else if (response.status >= 300 && response.status < 400) issue = new HttpError(400, 'gateway-setup-redirect');
        else if (response.status >= 500) issue = new HttpError(400, 'gateway-setup-unreachable');
      }
      return response;
    } catch (error) {
      if (required) {
        const code = (error as { cause?: { code?: string } } | null)?.cause?.code ?? '';
        issue = new HttpError(400, localGatewayRestarting(connection.url, error) ? 'local-gateway-restarting' :
          /CERT|TLS|SSL/.test(code) ? 'gateway-setup-tls' : 'gateway-setup-unreachable');
      }
      throw error;
    }
  };
  const options = { ...connection, fetch: probe };
  const catalog = await discoverGatewayModels(options);
  if (!catalog) throw issue ?? new HttpError(400, 'gateway-setup-models');
  if (preferred !== undefined && !await gatewayPing(options)(catalog.ids.includes(preferred) ? preferred : catalog.ids[0])) {
    throw issue ?? new HttpError(400, 'gateway-setup-completion');
  }
  return catalog;
}

export function gatewaySetup(store: WebStore, credentials: CredentialEnvironment, fetchGateway = fetch,
  effective?: { url?: string; key?: string }) {
  const names = [...gatewayCredentialNames];
  const tested = new Map<string, { hash: string; expires: number; catalog?: GatewayModelCatalog }>();
  const testing = new Set<string>();
  const current = () => {
    if (effective) return effective;
    try {
      const values = credentials.readCredentials(names);
      return { url: values[names[0]], key: values[names[1]] };
    } catch { throw new HttpError(503, 'credential-access'); }
  };
  function edit(input: Record<string, unknown>, save = false) {
    const fields = save ? ['url', 'key', 'alias', 'force'] : ['url', 'key'];
    if (Object.keys(input).some((name) => !fields.includes(name)) ||
        ('force' in input && input.force !== true) || ('alias' in input && typeof input.alias !== 'string')) {
      throw new HttpError(400, 'invalid-json');
    }
    const previous = current();
    return gatewayInput({ ...previous, ...input });
  }
  function match(session: string, connection: GatewayConnection) {
    const result = tested.get(session);
    if (result && result.expires >= Date.now() && result.hash === fingerprint(connection)) return result;
  }
  async function test(session: string, connection: GatewayConnection, preferred?: string) {
    if (testing.has(session)) throw new HttpError(409, 'model-check-busy');
    tested.delete(session);
    testing.add(session);
    let catalog: GatewayModelCatalog | undefined;
    try {
      catalog = await checkConnection(connection, fetchGateway, preferred);
      return catalog;
    } finally {
      if (catalog || preferred !== undefined) {
        if (tested.size >= 32) tested.delete(tested.keys().next().value!);
        tested.set(session, { hash: fingerprint(connection), expires: Date.now() + 10 * 60_000, catalog });
      }
      testing.delete(session);
    }
  }
  function persist({ url, key }: GatewayConnection, save: () => void) {
    let previous: ReturnType<CredentialEnvironment['readCredentials']> = {};
    const written: string[] = [];
    try {
      previous = credentials.readCredentials(names);
      for (const [name, value] of [[names[0], url], [names[1], key]]) {
        if (previous[name] === value) continue;
        written.push(name);
        credentials.writeCredential(name, value);
      }
      save();
    } catch {
      for (const name of written.reverse()) {
        try { credentials.writeCredential(name, previous[name] ?? null); }
        catch { /* Keep credential values out of the error response. */ }
      }
      throw new HttpError(503, 'credential-save-failed');
    }
    tested.clear();
  }
  function setupConnection(input: Record<string, unknown>) {
    if ((input.key === '' || input.key === undefined) && store.gatewayHandoffNeedsModel()) {
      const stored = current();
      if (gatewayAddress(input.url) === gatewayAddress(stored.url)) return gatewayInput({ ...input, key: stored.key });
    }
    return gatewayInput(input);
  }
  return {
    /** Checks a found gateway and returns the stage with a save step that stores it (key in Credential Manager). */
    async prepareHandoff(input: { url: string; key: string; defaultModel?: string }) {
      const connection = gatewayInput(input);
      let catalog: GatewayModelCatalog | undefined;
      let restarting = false;
      try { catalog = await checkConnection(connection, fetchGateway); }
      catch (error) { restarting = error instanceof HttpError && error.detail.code === 'local-gateway-restarting'; }
      const alias = input.defaultModel && catalog?.ids.includes(input.defaultModel) ? input.defaultModel : undefined;
      const stage = alias ? 'configured' : catalog ? 'select-model' : restarting ? 'local-gateway-restarting' : 'models-failed';
      return { stage, save: () => persist(connection, () => store.saveGatewayHandoff(catalog, gatewayAliases, alias)) } as const;
    },
    async applyHandoff(input: { url: string; key: string; defaultModel?: string }) {
      const { stage, save } = await this.prepareHandoff(input);
      save();
      return stage;
    },
    state() {
      const { url, key } = current();
      return { url: gatewayAddress(url) ?? null, keyConfigured: Boolean(key) };
    },
    async testEdit(session: string, input: Record<string, unknown>, defaultAlias: string) {
      const catalog = await test('edit:' + session, edit(input), defaultAlias);
      return { models: catalog.ids, needsDefault: !catalog.ids.includes(defaultAlias) };
    },
    saveEdit(session: string, input: Record<string, unknown>, builtIns: readonly string[], defaultAlias: string,
      apply: (save: () => void) => void) {
      const connection = edit(input, true);
      const result = match('edit:' + session, connection);
      if (!result || (!result.catalog && input.force !== true)) throw new HttpError(400, 'gateway-setup-retest');
      if (result.catalog && !result.catalog.ids.includes(defaultAlias) &&
          (typeof input.alias !== 'string' || !result.catalog.ids.includes(input.alias))) {
        throw new HttpError(400, 'gateway-settings-default');
      }
      const alias = result.catalog?.ids.includes(defaultAlias) ? defaultAlias : input.alias as string | undefined;
      apply(() => persist(connection, () => store.saveGatewayConnection(result.catalog, builtIns, alias)));
    },
    async test(session: string, input: Record<string, unknown>) {
      const catalog = await test(session, setupConnection(input));
      return { models: catalog.ids, maxSelected: maxSelectedModels };
    },
    save(session: string, input: Record<string, unknown>) {
      const connection = setupConnection(input);
      const catalog = match(session, connection)?.catalog;
      if (!catalog) throw new HttpError(400, 'gateway-setup-retest');
      const { selected, alias, locale } = input;
      if (!Array.isArray(selected) || !selected.length || selected.length > maxSelectedModels ||
          new Set(selected).size !== selected.length || !selected.every((id) => catalog.ids.includes(id)) ||
          typeof alias !== 'string' || !selected.includes(alias)) throw new HttpError(400, 'invalid-model-selection', { max: maxSelectedModels });
      if (locale !== 'zh-TW' && locale !== 'en') throw new HttpError(400, 'invalid-json');
      persist(connection, () => store.saveSetupModels(catalog, gatewayAliases, selected, alias, locale));
    },
  };
}
