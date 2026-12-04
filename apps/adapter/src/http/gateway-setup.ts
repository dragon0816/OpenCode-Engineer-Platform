import { createHash } from 'node:crypto';
import { validateHeaderValue } from 'node:http';
import { isLoopbackGateway, localGatewayHealth, readGatewayKey } from '../llm-gateway/detect.ts';
import type { FoundGateway } from '../llm-gateway/detect.ts';
import type { BuiltinGatewayView } from '../llm-gateway/control.ts';
import { discoverGatewayModels, gatewayAliases, gatewayCredentialNames, gatewayPing, localGatewayRestarting, maxSelectedModels, savedRemoteGatewayNames } from '../opencode/gateway.ts';
import type { GatewayConnection, GatewayModelCatalog } from '../opencode/gateway.ts';
import type { CredentialEnvironment } from '../runs/custom-mcp-credentials.ts';
import type { WebStore } from '../runs/web-store.ts';
import { HttpError } from './errors.ts';

type BuiltinTestTarget = { address?: string; status: () => Promise<BuiltinGatewayView> };
type BuiltinTestRecovery = BuiltinTestTarget & { prepare?: () => Promise<BuiltinGatewayView>; pending: boolean };

function matchesBuiltinTestAddress(address: string, builtinAddress?: string) {
  if (!builtinAddress) return false;
  const actual = new URL(address);
  const builtin = new URL(builtinAddress);
  return isLoopbackGateway(actual) && actual.protocol === builtin.protocol && actual.port === builtin.port &&
    actual.pathname === builtin.pathname;
}

function stoppedForSignIn(view: BuiltinGatewayView) {
  return view.installed && view.managed && view.state === 'stopped' &&
    (view.issue?.code === 'token-missing' || view.issue?.code === 'token-expired');
}

export function gatewayAddress(url: unknown) {
  const raw = typeof url === 'string' && url.length <= 2048 ? url.trim() : '';
  const address = /^https?:\/\//i.test(raw) && !/[\u0000-\u0020\u007f\\?#]/.test(raw) ? URL.parse(raw) : null;
  return address && !address.username && !address.password ? address.href : undefined;
}

function isLocalAddress(url: unknown) {
  const address = gatewayAddress(url);
  return Boolean(address && isLoopbackGateway(new URL(address)));
}

function editableGatewayAddress(url: unknown) {
  if (typeof url !== 'string' || url.length > 2048) return;
  const raw = url.trim().replaceAll('\\', '/');
  if (!raw || raw.startsWith('/')) return;
  const hasProtocol = /^https?:\/\//i.test(raw);
  if (/^https?:\/\/\//i.test(raw) || (!hasProtocol && /^[a-z][a-z\d+.-]*:/i.test(raw) && !/^[\w.-]+:\d+(?:\/|$)/.test(raw))) return;
  const address = gatewayAddress(hasProtocol ? raw : 'http://' + raw);
  if (!address) return;
  const normalized = new URL(address);
  normalized.pathname = normalized.pathname.replace(/\/+$/, '').replace(/\/v1$/, '') + '/v1';
  return normalized.href;
}

function gatewayInput(input: Record<string, unknown>) {
  const url = gatewayAddress(input.url);
  if (!url) throw new HttpError(400, 'gateway-setup-address');
  const key = input.key === undefined ? '' : input.key;
  if (typeof key !== 'string' || key.length > 4096 || /\s/.test(key)) throw new HttpError(400, 'gateway-setup-key');
  try { validateHeaderValue('authorization', key); }
  catch { throw new HttpError(400, 'gateway-setup-key'); }
  return { url, key };
}

const fingerprint = ({ url, key }: GatewayConnection) =>
  createHash('sha256').update(JSON.stringify([url, key])).digest('hex');

async function checkConnection(connection: GatewayConnection, fetchGateway: typeof fetch, preferred?: string, builtin = false) {
  const deadline = AbortSignal.timeout(10_000);
  let first = true;
  let issue: HttpError | undefined;
  const probe: typeof fetch = async (target, options) => {
    const required = first || options?.method === 'POST';
    first = false;
    try {
      const response = await fetchGateway(target, { ...options, signal: deadline });
      if (required) {
        if (response.status === 401 && builtin) issue = new HttpError(400, 'gateway-setup-sign-in');
        else if (response.status === 401 && !connection.key) issue = new HttpError(400, 'gateway-setup-key-needed');
        else if ([400, 401, 403].includes(response.status)) issue = new HttpError(400, 'gateway-setup-denied');
        else if (response.status >= 300 && response.status < 400) issue = new HttpError(400, 'gateway-setup-redirect');
        else if (response.status >= 500) issue = new HttpError(400, 'gateway-setup-unreachable');
      }
      return response;
    } catch (error) {
      if (required) {
        const code = (error as { cause?: { code?: string } } | null)?.cause?.code ?? '';
        issue = new HttpError(400, localGatewayRestarting(connection.url, error) ? 'gateway-setup-refused' :
          /CERT|TLS|SSL/.test(code) ? 'gateway-setup-tls' : 'gateway-setup-unreachable');
      }
      throw error;
    }
  };
  const options = { ...connection, fetch: probe };
  const catalog = await discoverGatewayModels(options, deadline);
  const completion = catalog && preferred !== undefined
    ? !deadline.aborted && await gatewayPing(options)(catalog.ids.includes(preferred) ? preferred : catalog.ids[0]) : true;
  if (deadline.aborted) throw new HttpError(400, 'gateway-setup-timeout');
  if (!catalog) throw issue ?? new HttpError(400, 'gateway-setup-models');
  if (!completion) throw issue ?? new HttpError(400, 'gateway-setup-completion');
  return catalog;
}

export function gatewaySetup(store: WebStore, credentials: CredentialEnvironment, fetchGateway = fetch,
  effective?: { url?: string; key?: string }) {
  const names = [...gatewayCredentialNames];
  const tested = new Map<string, { hash: string; expires: number; catalog: GatewayModelCatalog }>();
  const testing = new Set<string>();
  const current = () => {
    if (effective) return effective;
    try {
      const values = credentials.readCredentials(names);
      return { url: values[names[0]], key: values[names[1]] };
    } catch { throw new HttpError(503, 'credential-access'); }
  };
  const savedRemote = () => {
    try {
      const [urlName, keyName] = savedRemoteGatewayNames;
      const values = credentials.readCredentials([...savedRemoteGatewayNames]);
      const url = gatewayAddress(values[urlName]);
      if (url && !isLocalAddress(url)) return { url, key: values[keyName] ?? '' };
    } catch { /* The active connection can still be used. */ }
  };
  const isActiveBuiltin = (url: string) => store.gatewayUsesBuiltin() && gatewayAddress(current().url) === url;
  function edit(input: Record<string, unknown>, save = false) {
    const fields = save ? ['url', 'key', 'alias', 'savedRemote'] : ['url', 'key', 'savedRemote'];
    if (Object.keys(input).some((name) => !fields.includes(name)) ||
        ('alias' in input && typeof input.alias !== 'string')) {
      throw new HttpError(400, 'invalid-json');
    }
    if ('savedRemote' in input) {
      if (input.savedRemote !== true || 'url' in input || 'key' in input) throw new HttpError(400, 'invalid-json');
      const remote = savedRemote();
      if (!remote) throw new HttpError(400, 'gateway-setup-address');
      return gatewayInput(remote);
    }
    const active = current();
    const url = 'url' in input ? editableGatewayAddress(input.url) : gatewayAddress(active.url);
    if ('url' in input && !url) throw new HttpError(400, 'gateway-settings-address');
    const connection = gatewayInput({ key: store.gatewayUsesBuiltin() ? '' : active.key, ...input, url });
    if (isActiveBuiltin(connection.url)) connection.key = '';
    return connection;
  }
  function match(session: string, connection: GatewayConnection) {
    const result = tested.get(session);
    if (result && result.expires >= Date.now() && result.hash === fingerprint(connection)) return result;
  }
  async function test(session: string, connection: GatewayConnection, preferred?: string, builtin = isActiveBuiltin(connection.url)) {
    if (testing.has(session)) throw new HttpError(409, 'model-check-busy');
    tested.delete(session);
    testing.add(session);
    let catalog: GatewayModelCatalog | undefined;
    try {
      catalog = await checkConnection(connection, fetchGateway, preferred, builtin);
      return catalog;
    } finally {
      if (catalog) {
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
      const effective = current();
      const active = effective.url ? effective : { url: previous[names[0]], key: previous[names[1]] };
      const remoteNames = [...savedRemoteGatewayNames];
      const retainRemote = active.url && gatewayAddress(active.url) && !isLocalAddress(active.url) && isLocalAddress(url);
      const entries: [string, string][] = [[names[0], url], [names[1], key]];
      if (retainRemote) {
        Object.assign(previous, credentials.readCredentials(remoteNames));
        entries.unshift([remoteNames[0], active.url!], [remoteNames[1], active.key ?? '']);
      }
      for (const [name, value] of entries) {
        if ((previous[name] ?? null) === value) continue;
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
  function setupConnection(input: Record<string, unknown>, remoteRequested: boolean) {
    if (input.key === undefined) {
      const stored = remoteRequested ? savedRemote() : store.gatewayHandoffNeedsModel() ? current() : undefined;
      if (stored?.url && gatewayAddress(input.url) === gatewayAddress(stored.url)) return gatewayInput({ ...input, key: stored.key });
    }
    return gatewayInput(input);
  }
  return {
    async hasWorkingConnection() {
      const previous = current();
      try {
        await checkConnection(gatewayInput(previous), fetchGateway);
        return true;
      } catch { return false; }
    },
    /** Only a verified candidate gets a save step. */
    async prepareHandoff(input: { url: string; key?: string; defaultModel?: string; builtin?: boolean; defaultToFirst?: boolean }) {
      try {
        const connection = gatewayInput(input.builtin ? { url: editableGatewayAddress(input.url) } : input);
        const catalog = await checkConnection(connection, fetchGateway, undefined, input.builtin);
        const alias = input.defaultModel && catalog.ids.includes(input.defaultModel) ? input.defaultModel
          : input.defaultToFirst ? catalog.ids[0] : undefined;
        return { stage: alias ? 'configured' : 'select-model', connection, catalog,
          save: (selected = alias) => persist(connection, () => store.saveGatewayHandoff(catalog, gatewayAliases, selected, input.builtin)) } as const;
      } catch (error) {
        return { stage: !input.builtin && error instanceof HttpError && error.detail.code === 'gateway-setup-key-needed'
          ? 'key-unavailable' : 'models-failed' } as const;
      }
    },
    state() {
      const { url, key } = current();
      const builtin = store.gatewayUsesBuiltin();
      return { url: gatewayAddress(url) ?? null, keyConfigured: !builtin && Boolean(key), ...(builtin && { builtin }) };
    },
    savedRemoteAddress() { return savedRemote()?.url; },
    savedRemoteConnection: savedRemote,
    async testEdit(session: string, input: Record<string, unknown>, defaultAlias: string,
      recovery?: BuiltinTestRecovery) {
      const pending = recovery?.pending && !Object.keys(input).length && !current().url;
      let connection = pending ? undefined : edit(input);
      const local = connection && !input.key && matchesBuiltinTestAddress(connection.url, recovery?.address);
      if (local && connection) connection.key = '';
      const builtin = pending || local || (connection && isActiveBuiltin(connection.url));
      if (recovery && builtin) {
        const current = await recovery.status();
        const hasSignInDiagnosis = stoppedForSignIn(current) && Boolean(current.refreshError);
        const status = recovery.prepare && !hasSignInDiagnosis ? await recovery.prepare() : current;
        if (stoppedForSignIn(status) || recovery.prepare && (pending || status.managed) && (status.issue || status.state !== 'serving')) {
          return { gatewayStatus: status, models: undefined, needsDefault: undefined, builtin: undefined };
        }
        if (status.managed) connection = gatewayInput({ url: `http://127.0.0.1:${status.port}/v1` });
      }
      const catalog = await test('edit:' + session, connection ?? edit(input), defaultAlias, builtin);
      return { models: catalog.ids, needsDefault: !catalog.ids.includes(defaultAlias), ...(builtin && { builtin: true }) };
    },
    saveEdit<T>(session: string, input: Record<string, unknown>, builtIns: readonly string[], defaultAlias: string,
      apply: (save: () => void, connection: GatewayConnection, requestedAlias?: string) => T) {
      const connection = edit(input, true);
      const catalog = match('edit:' + session, connection)?.catalog;
      if (input.alias !== undefined && !catalog?.ids.includes(input.alias as string)) {
        throw new HttpError(400, 'gateway-settings-default');
      }
      const alias = catalog?.ids.includes(defaultAlias) ? defaultAlias : input.alias as string | undefined;
      const builtin = isActiveBuiltin(connection.url);
      return apply(() => persist(connection, () => store.saveGatewayConnection(catalog, builtIns, alias, builtin)), connection,
        input.alias as string | undefined);
    },
    async test(session: string, input: Record<string, unknown>, remoteRequested = false, target?: BuiltinTestTarget) {
      const connection = setupConnection(input, remoteRequested);
      const builtin = !connection.key && matchesBuiltinTestAddress(connection.url, target?.address);
      if (builtin && target) {
        const status = await target.status();
        if (stoppedForSignIn(status)) return { gatewayStatus: status };
      }
      const catalog = await test(session, connection, undefined, builtin || isActiveBuiltin(connection.url));
      return { models: catalog.ids, maxSelected: maxSelectedModels };
    },
    save(session: string, input: Record<string, unknown>, remoteRequested = false) {
      const connection = setupConnection(input, remoteRequested);
      const catalog = match(session, connection)?.catalog;
      if (!catalog) throw new HttpError(400, 'gateway-setup-retest');
      const { selected, alias, locale } = input;
      if (!Array.isArray(selected) || !selected.length || selected.length > maxSelectedModels ||
          new Set(selected).size !== selected.length || !selected.every((id) => catalog.ids.includes(id)) ||
          typeof alias !== 'string' || !selected.includes(alias)) throw new HttpError(400, 'invalid-model-selection', { max: maxSelectedModels });
      if (locale !== 'zh-TW' && locale !== 'en') throw new HttpError(400, 'invalid-json');
      const builtin = isActiveBuiltin(connection.url) && !connection.key;
      persist(connection, () => store.saveSetupModels(catalog, gatewayAliases, selected, alias, locale, builtin));
    },
  };
}

export async function prepareLocalGateway(setup: ReturnType<typeof gatewaySetup>, found: FoundGateway, fetchGateway: typeof fetch,
  builtin: boolean, fallbackModel?: string) {
  if (found.source !== 'health' && !await localGatewayHealth(found, fetchGateway)) return { stage: 'not-running', save: undefined } as const;
  const key = !builtin && found.keyFile && found.keyName
    ? await readGatewayKey(found.keyFile, found.keyName).catch(() => undefined) : undefined;
  return setup.prepareHandoff({ url: found.baseUrl, key, defaultModel: found.defaultModel ?? fallbackModel, builtin,
    defaultToFirst: builtin || fallbackModel !== undefined });
}
