import { createHash, randomBytes, randomUUID } from 'node:crypto';
import { win32 } from 'node:path';
import { HttpError, WebMessageError } from '../http/errors.ts';
import { pluginErrors } from '../plugins/http.ts';
import type { PluginRegistry } from '../plugins/registry.ts';
import { PluginError } from '../plugins/zip.ts';
import { validateCustomRemoteMcp, validateCustomStdioMcp } from '../runs/custom-mcp.ts';
import type { CustomMcp } from '../runs/custom-mcp.ts';
import { projects } from '../runs/web-store.ts';
import type { WebStore } from '../runs/web-store.ts';
import { assetKey, familyKey, identity, identityFromKey, record } from './catalog.ts';
import type { CatalogItem } from './catalog.ts';
import { itemKindOf } from './features.ts';
import type { ItemKind } from './features.ts';
import { readDescriptor, summary } from './mcp-descriptor.ts';
import type { McpDescriptor } from './mcp-descriptor.ts';
import type { ShareStorage } from './storage.ts';
import { AgentPluginError } from '../agent-plugins/files.ts';
import type { AgentPluginRegistry } from '../agent-plugins/registry.ts';

// Marketplace receipts for plugins and MCP servers. The Plugins registry and MCP settings stay authoritative.
// An agent plugin (外掛) is installed while the registry holds that plugin with the same content digest: OEP keeps the
// files, not the ZIP, so the receipt records both the package digest and the plugin's set digest (contract v2 §2.1).
type ReceiptKind = ItemKind | 'agent_plugin';
type Receipt = { binding: string; kind: ReceiptKind; asset: string; family: string; sha256: string; localId: string;
  contentDigest?: string; state: 'installing' | 'installed'; at: string };
type PendingBase = { owner: string; binding: string; item: CatalogItem };
type PendingInput = PendingBase & ({ kind: 'plugin'; registryToken: string; pluginId: string } | { kind: 'mcp'; descriptor: McpDescriptor } |
  { kind: 'agent_plugin'; registryToken: string; pluginName: string; contentDigest: string });
type Pending = PendingInput & { expires: number };
type ItemState = { receipts: Receipt[] };

const stateLimit = 256 * 1024;
const consentLifetime = 5 * 60_000;
const digest = (bytes: Uint8Array) => createHash('sha256').update(bytes).digest('hex');
const unsupported = () => new HttpError(422, 'share-format-unsupported');
const mismatch = () => new HttpError(409, 'share-hash-mismatch');
const expired = () => new HttpError(409, 'share-consent-expired');
export const pluginAssetName = (id: string) => id.replaceAll('.', '-');

export function pluginFailure(error: unknown): never {
  if (error instanceof PluginError && Object.hasOwn(pluginErrors, error.code)) throw new HttpError(...pluginErrors[error.code]);
  throw error;
}

/**
 * The MCP server a descriptor creates, through the MCP settings validators: disabled, for the default project, with
 * secret names only. A stdio server is untrusted until the owner presses Trust. Used by Marketplace and file installs.
 */
export function mcpDefinition(descriptor: McpDescriptor, input: Record<string, unknown>): CustomMcp {
  const id = randomBytes(16).toString('hex');
  const common = { name: descriptor.name, enabled: false, deniedTools: [], appliesToProjects: ['default'],
    timeouts: descriptor.timeouts ?? { startup: 10_000, catalog: 10_000, execution: 60_000 },
    dataScope: descriptor.data_scope };
  const names = descriptor.env.map(({ name }) => name);
  try {
    if (descriptor.transport === 'stdio') {
      const { executable, cwd } = input;
      // The person picks a program already on this computer; its file name must match the published one.
      if (typeof executable !== 'string' || win32.basename(executable).toLowerCase() !== descriptor.command!.program.toLowerCase()) {
        throw new HttpError(400, 'share-mcp-program');
      }
      return validateCustomStdioMcp(id, { ...common, transport: 'stdio', command: [executable, ...descriptor.command!.args],
        cwd, environment: names }, projects.map((project) => project.id));
    }
    return validateCustomRemoteMcp(id, { ...common, transport: 'remote', url: descriptor.url, headers: names,
      localService: false }, projects.map((project) => project.id));
  } catch (error) {
    if (error instanceof WebMessageError) throw new HttpError(400, error.detail.code, error.detail.params);
    throw error;
  }
}

function provenance(item: CatalogItem) {
  return { asset: item.asset, kind: item.kind, publisher: item.publisher, sha256: item.sha256, review: 'approved' as const,
    ...(item.reviewedAt && { reviewedAt: item.reviewedAt }), ...(item.declaration && { declaration: item.declaration }),
    ...(item.inspection && { inspection: item.inspection }) };
}

/** Whether an installed plugin declares settings or `${NAME}` credential variables the owner must fill in (owner Q7). */
export function needsSettings(components: readonly { kind: string; details: Record<string, unknown> }[]) {
  const credential = /\$\{(?!CLAUDE_(?:PLUGIN_ROOT|PLUGIN_DATA|SKILL_DIR|PROJECT_DIR)\})[A-Za-z_][A-Za-z0-9_]*\}/;
  return components.some(({ kind, details }) => kind === 'setting' || kind === 'mcp' &&
    [details.env, details.headers].some(values => values && typeof values === 'object' &&
      Object.values(values as Record<string, unknown>).some(value => typeof value === 'string' && credential.test(value))));
}

export class ShareItems {
  private readonly storage: ShareStorage;
  private readonly store: WebStore;
  private readonly registry?: PluginRegistry;
  private readonly agentPlugins?: AgentPluginRegistry;
  private readonly pending = new Map<string, Pending>();

  constructor(storage: ShareStorage, store: WebStore, registry?: PluginRegistry, agentPlugins?: AgentPluginRegistry) {
    this.storage = storage;
    this.store = store;
    this.registry = registry;
    this.agentPlugins = agentPlugins;
  }

  available(kind: ItemKind | 'agent_plugin') { return kind === 'mcp' || Boolean(kind === 'agent_plugin' ? this.agentPlugins : this.registry); }

  private state(): ItemState { return this.storage.read<ItemState>('items.json', stateLimit) ?? { receipts: [] }; }

  private save(state: ItemState) {
    if (Buffer.byteLength(JSON.stringify(state)) > stateLimit) throw new HttpError(409, 'share-journal-full');
    this.storage.write('items.json', state);
  }

  private installedLocally(receipt: Receipt) {
    if (receipt.state !== 'installed') return false;
    if (receipt.kind === 'mcp') return this.store.customMcpServers().some(({ id }) => id === receipt.localId);
    if (receipt.kind === 'agent_plugin') {
      return Boolean(this.agentPlugins?.list().some(({ name, digest: current }) => name === receipt.localId && current === receipt.contentDigest));
    }
    return Boolean(this.registry?.list().some(({ id, digest: current }) => id === receipt.localId && current === receipt.sha256));
  }

  // Receipts whose local plugin or MCP server still exists. Removing them locally removes the installed state.
  receipts(binding: string) {
    return this.state().receipts.filter((receipt) => receipt.binding === binding && this.installedLocally(receipt))
      .map(({ asset, kind, sha256, localId }) => ({ asset: identityFromKey(asset), kind, sha256, localId }));
  }

  seen(binding: string, item: CatalogItem) {
    return this.state().receipts.find((receipt) => receipt.binding === binding && receipt.asset === assetKey(item.asset) &&
      this.installedLocally(receipt))?.sha256;
  }

  private remember(pending: PendingInput) {
    const now = Date.now();
    for (const [token, entry] of this.pending) if (entry.expires <= now) this.pending.delete(token);
    if (this.pending.size >= 8) this.pending.delete(this.pending.keys().next().value!);
    const token = randomUUID();
    this.pending.set(token, { ...pending, expires: now + consentLifetime });
    return token;
  }

  private take(token: unknown, owner: string, kind: ReceiptKind) {
    const entry = typeof token === 'string' ? this.pending.get(token) : undefined;
    if (!entry || entry.owner !== owner || entry.kind !== kind || entry.expires <= Date.now()) {
      if (typeof token === 'string') this.pending.delete(token);
      throw expired();
    }
    return entry;
  }

  // Verifies the downloaded bytes, then hands them to the local consent step for that item type.
  consent(item: CatalogItem, binding: string, artifact: Buffer, owner: string) {
    if (artifact.length < 1 || digest(artifact) !== item.sha256) throw mismatch();
    if (itemKindOf(item.kind) === 'plugin') {
      if (!this.registry) throw unsupported();
      let preview: ReturnType<PluginRegistry['preview']>;
      try { preview = this.registry.preview(artifact, owner); }
      catch (error) {
        if (error instanceof PluginError && error.code === 'digest-mismatch') throw mismatch();
        if (error instanceof PluginError && error.code === 'invalid-package') throw unsupported();
        pluginFailure(error);
      }
      // The registry preview must describe the exact catalog item that was selected.
      if (preview.digest !== item.sha256 || pluginAssetName(preview.id) !== item.asset.name || preview.version !== item.asset.version) {
        throw mismatch();
      }
      const { token: registryToken, ...visible } = preview;
      const token = this.remember({ kind: 'plugin', owner, binding, item, registryToken, pluginId: preview.id });
      return { consent: { kind: 'plugin' as const, token, preview: visible, marketplace: provenance(item) } };
    }
    const descriptor = readDescriptor(artifact);
    const metadata = record(descriptor.metadata ?? {});
    if (descriptor.metadata && (assetKey(identity(metadata.identity)) !== assetKey(item.asset) || metadata.lifecycle !== 'published')) {
      throw unsupported();
    }
    const token = this.remember({ kind: 'mcp', owner, binding, item, descriptor });
    return { consent: { kind: 'mcp' as const, token, descriptor: summary(descriptor), marketplace: provenance(item) } };
  }

  /**
   * A downloaded, verified agent plugin ZIP goes through the same preview and consent as 從 ZIP 安裝 (contract v2 §5.4,
   * design §1.5). The preview must describe the catalog item: its name, version and, when listed, its content digest.
   */
  async consentAgentPlugin(item: CatalogItem, binding: string, file: string, owner: string, signal?: AbortSignal) {
    if (!this.agentPlugins) throw unsupported();
    let preview: Awaited<ReturnType<AgentPluginRegistry['previewZipFile']>>;
    try { preview = await this.agentPlugins.previewZipFile(file, `${item.asset.name}-${item.asset.version}.zip`, owner, undefined, signal); }
    catch (error) {
      if (error instanceof AgentPluginError) throw new HttpError(400, 'agent-plugin-invalid', { reason: error.reason ?? '' });
      throw error;
    }
    if (preview.name.replaceAll('_', '-').replaceAll('.', '-') !== item.asset.name || preview.version !== item.asset.version ||
        item.contentDigest && preview.digest !== item.contentDigest) {
      this.agentPlugins.discardPreview(preview.token, owner);
      throw mismatch();
    }
    const { token: registryToken, paths: _paths, ...visible } = preview;
    const token = this.remember({ kind: 'agent_plugin', owner, binding, item, registryToken, pluginName: preview.name,
      contentDigest: preview.digest });
    return { consent: { kind: 'agent_plugin' as const, token, preview: visible, marketplace: provenance(item) } };
  }

  /** 安裝: installs the previewed plugin; the settings form opens next when it needs settings (owner Q7). */
  async installAgentPlugin(token: unknown, owner: string, signal?: AbortSignal) {
    const entry = this.take(token, owner, 'agent_plugin');
    if (entry.kind !== 'agent_plugin' || !this.agentPlugins) throw unsupported();
    try { await this.agentPlugins.installAsync(entry.registryToken, owner, signal); }
    catch (error) {
      if (error instanceof AgentPluginError && error.code === 'preview-expired') this.pending.delete(token as string);
      if (error instanceof AgentPluginError) throw new HttpError(409, 'share-install-conflict');
      throw error;
    }
    this.pending.delete(token as string);
    const current = this.agentPlugins.list().find(({ name }) => name === entry.pluginName);
    if (!current || current.digest !== entry.contentDigest || current.version !== entry.item.asset.version) {
      throw new HttpError(409, 'share-install-conflict');
    }
    this.record(entry, entry.pluginName, 'installed', entry.contentDigest);
    // The registry's reply stays inside: the page gets the catalog view, the plugin's name and whether settings follow.
    return { pluginName: current.name, settingsRequired: needsSettings(this.agentPlugins.detail(current.name).components) };
  }

  private record(entry: Pending, localId: string, state: Receipt['state'], contentDigest?: string) {
    const current = this.state();
    const asset = assetKey(entry.item.asset);
    const receipts = current.receipts.filter((receipt) => !(receipt.binding === entry.binding &&
      (receipt.asset === asset || receipt.family === familyKey(entry.item) && state === 'installed')));
    receipts.push({ binding: entry.binding, kind: entry.kind, asset, family: familyKey(entry.item), sha256: entry.item.sha256,
      localId, ...(contentDigest && { contentDigest }), state, at: new Date().toISOString() });
    this.save({ receipts });
  }

  // The Install click is the owner's request; plugin and MCP installs need no consent checkbox (DECISIONS 2026-11-30).
  installPlugin(token: unknown, allowIncompatible: unknown, owner: string) {
    if (allowIncompatible !== undefined && typeof allowIncompatible !== 'boolean') throw new HttpError(400, 'share-invalid-input');
    const entry = this.take(token, owner, 'plugin');
    if (entry.kind !== 'plugin' || !this.registry) throw unsupported();
    try { this.registry.install(entry.registryToken, allowIncompatible === true, owner); }
    catch (error) {
      if (error instanceof PluginError && error.code === 'preview-expired') this.pending.delete(token as string);
      pluginFailure(error);
    }
    this.pending.delete(token as string);
    const installed = this.registry.list().find(({ id }) => id === entry.pluginId);
    if (!installed || installed.digest !== entry.item.sha256 || installed.version !== entry.item.asset.version) {
      throw new HttpError(409, 'share-install-conflict');
    }
    this.record(entry, entry.pluginId, 'installed');
    return { pluginId: entry.pluginId };
  }

  installMcp(token: unknown, input: Record<string, unknown>, owner: string) {
    const entry = this.take(token, owner, 'mcp');
    if (entry.kind !== 'mcp') throw unsupported();
    const definition = mcpDefinition(entry.descriptor, input);
    const { id } = definition;
    this.record(entry, id, 'installing');
    try { this.store.saveCustomMcp(definition); }
    catch { throw new HttpError(409, 'share-mcp-limit'); }
    this.record(entry, id, 'installed');
    this.pending.delete(token as string);
    return { server: { id, name: definition.name, transport: definition.transport,
      environment: definition.environment.map(({ name }) => name) } };
  }
}
