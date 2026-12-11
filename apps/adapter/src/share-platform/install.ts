import { createHash } from 'node:crypto';
import { gt, prerelease } from 'semver';
import { stringify } from 'yaml';
import { HttpError } from '../http/errors.ts';
import { rmSync } from 'node:fs';
import { readFile } from 'node:fs/promises';
import { parseSkill, readWorkflow } from '../runs/capability-library.ts';
import type { ShareContent } from '../runs/capability-library.ts';
import type { WebStore } from '../runs/web-store.ts';
import { array, assetKey, familyKey, identity, identityFromKey, readPackage, record, text } from './catalog.ts';
import type { CatalogItem, Identity, ShareCatalog } from './catalog.ts';
import type { ShareKnowledge } from './knowledge.ts';
import { invalidReply, portalRoutes } from './transport.ts';
import { datasetLimit, portableDatasetItem } from './portable-dataset.ts';
import { itemKindOf, packageSupport } from './features.ts';
import type { ShareDownloads } from './downloads.ts';
import { maxPackageBytes, readSkillPackage } from './package-formats.ts';
import type { ShareItems } from './items.ts';
import { descriptorLimit } from './mcp-descriptor.ts';
import { archiveLimit } from '../plugins/zip.ts';
import { ProposalFault } from '../runs/chat-proposals.ts';

type Device = { actor: string; id: string };
const digest = (bytes: Uint8Array | string) => createHash('sha256').update(bytes).digest('hex');
const unsupported = () => new HttpError(422, 'share-format-unsupported');
const hashMismatch = () => new HttpError(409, 'share-hash-mismatch');

function exactSelection(value: unknown, item: CatalogItem, device: Device, status: 'active' | 'revoked') {
  const selection = record(value);
  if (selection.actor !== device.actor || selection.bridge_id !== device.id || selection.kind !== item.kind ||
      assetKey(identity(selection.asset)) !== assetKey(item.asset) || selection.status !== status) throw invalidReply();
}

function syncArtifact(reply: Record<string, unknown>, requested: CatalogItem, device: Device, installed: Set<string>) {
  const authorization = record(reply.authorization);
  if (authorization.bridge_id !== device.id) throw invalidReply();
  const selections = new Map<string, string>();
  for (const value of array(authorization.selections, 5000)) {
    const selection = record(value);
    const key = assetKey(identity(selection.asset));
    if (selection.actor !== device.actor || selection.bridge_id !== device.id || selection.status !== 'active' ||
        typeof selection.kind !== 'string' || selections.has(key)) throw invalidReply();
    selections.set(key, selection.kind);
  }
  const plan = record(reply.plan);
  if (plan.actor !== device.actor || plan.bridge_id !== device.id) throw invalidReply();
  const packages = new Map<string, CatalogItem>();
  const identities = new Set<string>();
  for (const value of array(plan.packages, 5000)) {
    const item = readPackage(value, true);
    const key = assetKey(item.asset);
    if (selections.get(key) !== item.kind || installed.has(key) || packages.has(item.artifact) || identities.has(key)) throw invalidReply();
    packages.set(item.artifact, item);
    identities.add(key);
  }
  let output: Buffer | undefined;
  const artifacts = array(reply.artifacts, 5000);
  if (artifacts.length !== packages.size) throw invalidReply();
  for (const value of artifacts) {
    const artifact = record(value);
    const id = text(artifact.artifact_ref, 1024);
    const item = packages.get(id);
    if (!item || typeof artifact.content !== 'string') throw invalidReply();
    packages.delete(id);
    const bytes = Buffer.from(artifact.content, 'base64');
    if (!bytes.length || bytes.toString('base64') !== artifact.content) throw invalidReply();
    if (digest(bytes) !== item.sha256) throw hashMismatch();
    if (assetKey(item.asset) === assetKey(requested.asset)) {
      if (requested.kind !== item.kind || requested.sha256 !== item.sha256 || requested.artifact !== id) throw hashMismatch();
      output = bytes;
    }
  }
  if (!output) throw invalidReply();
  return output;
}

function artifactManifest(bytes: Uint8Array) {
  try {
    const source = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(bytes);
    const value = record(JSON.parse(source));
    // JSON.parse validates syntax. Walk the original tokens so equivalent escaped keys still collide.
    const scopes: (Set<string> | undefined)[] = [];
    let expectKey = false;
    for (const [part] of source.matchAll(/"(?:\\[\s\S]|[^"\\])*"|[{}\[\],]/g)) {
      if (part === '{' || part === '[') {
        if (scopes.length >= 64) throw unsupported();
        scopes.push(part === '{' ? new Set() : undefined);
        expectKey = part === '{';
      } else if (part === '}' || part === ']') {
        scopes.pop();
        expectKey = false;
      } else if (part === ',') expectKey = Boolean(scopes.at(-1));
      else if (expectKey) {
        const key = JSON.parse(part) as string;
        const fields = scopes.at(-1)!;
        if (fields.has(key)) throw unsupported();
        fields.add(key);
        expectKey = false;
      }
    }
    return value;
  } catch { throw unsupported(); }
}

const passiveSkill = (item: CatalogItem) => item.kind === 'skill' && !item.permissions.length && !item.dependencies.length &&
  item.risk !== 'high' && item.risk !== 'critical';
type Installed = { asset: Identity; kind: string; localId: string; sha256: string; modelEnabled?: boolean };
// A selector hint is a one-line description for the marketplace's Skill selector (1-240 characters there).
// OEP publishes one with every Skill and ignores it on install; it carries no command or executable content.
const descriptiveHint = (value: unknown) => value == null ||
  typeof value === 'string' && value.trim() !== '' && [...value].length <= 240;

export function libraryContent(item: CatalogItem, bytes: Buffer, binding: string): ShareContent {
  const manifest = artifactManifest(bytes);
  const metadata = record(manifest.metadata);
  if (assetKey(identity(metadata.identity)) !== assetKey(item.asset) || metadata.lifecycle !== 'published') throw unsupported();
  if (item.kind === 'workflow' && manifest.kind === 'workflow') {
    readWorkflow(bytes);
    return { kind: 'workflow', bytes };
  }
  if (!passiveSkill(item) || manifest.kind !== undefined && manifest.kind !== 'skill') throw unsupported();
  const supported = new Set(['schema_version', 'metadata', 'alias', 'kind', 'instructions', 'commands', 'rules',
    'default_command', 'script_tools', 'harness_guidance', 'procedure', 'selector_hint', 'asset_bindings', 'memory_spaces']);
  const hasEntries = (field: unknown) => field !== undefined && (!Array.isArray(field) || field.length !== 0);
  const technical = record(metadata.technical_policy ?? {});
  if (Object.keys(manifest).some((key) => !supported.has(key)) ||
      ['commands', 'rules', 'script_tools', 'asset_bindings', 'memory_spaces'].some((field) => hasEntries(manifest[field])) ||
      hasEntries(metadata.dependencies) || hasEntries(technical.required_permissions) ||
      technical.risk === 'high' || technical.risk === 'critical' || manifest.default_command != null ||
      manifest.harness_guidance != null || manifest.procedure != null && Object.keys(record(manifest.procedure)).length ||
      !descriptiveHint(manifest.selector_hint)) throw unsupported();
  const instructions = manifest.instructions;
  if (typeof instructions !== 'string' || !instructions.trim() || instructions.length > 240 * 1024) throw unsupported();
  const name = 'share-' + item.asset.name.slice(0, 38).replace(/-$/, '') + '-' + digest(binding + familyKey(item)).slice(0, 16);
  const description = [...(item.description || item.asset.namespace + '/' + item.asset.name)].slice(0, 1024).join('');
  const markdown = Buffer.from('---\n' + stringify({ name, description }) + '---\n' + instructions + '\n');
  return { kind: 'skill', name, files: new Map([['SKILL.md', markdown]]) };
}

export class ShareInstallations {
  private readonly store: WebStore;
  private readonly catalog: ShareCatalog;
  private readonly knowledge?: ShareKnowledge;
  private readonly items?: ShareItems;
  private readonly downloads?: ShareDownloads;

  constructor(store: WebStore, catalog: ShareCatalog, knowledge?: ShareKnowledge, items?: ShareItems, downloads?: ShareDownloads) {
    this.store = store;
    this.catalog = catalog;
    this.knowledge = knowledge;
    this.items = items;
    this.downloads = downloads;
  }

  private installable(item: CatalogItem) {
    // v2 package kinds (contract v2 §1.4): an agent plugin streams (§5.2), a Skill package may come inline (§5.1).
    if (item.kind === 'agent_plugin') {
      const features = this.catalog.supported();
      return Boolean(this.items?.available('agent_plugin') && this.downloads && features.downloads?.stream &&
        packageSupport(features, 'agent_plugin').install);
    }
    if (item.kind === 'skill_package') return packageSupport(this.catalog.supported(), 'skill_package').install;
    // Plugins and MCP servers need both a local installer and the marketplace's advertised support.
    const local = itemKindOf(item.kind);
    if (local) return Boolean(this.items?.available(local) && this.catalog.supported()[local].install);
    return item.kind === 'workflow' ||
      (item.kind === 'knowledge' || portableDatasetItem(item)) && Boolean(this.knowledge) || passiveSkill(item);
  }

  private receipts(binding = this.catalog.binding()): Installed[] {
    if (!binding) return [];
    return [
      // The family names the Marketplace kind: a Skill package installs as a library Skill (kind `skill`).
      ...this.store.capabilityLibrary().shareReceipts(binding.key).map(({ identity, family, source_sha, local_id }) =>
        ({ asset: identityFromKey(identity), kind: family.slice(0, family.indexOf('/')), sha256: source_sha, localId: local_id })),
      ...this.knowledge?.receipts(binding.key) ?? [],
      ...this.items?.receipts(binding.key) ?? [],
    ];
  }

  view(fresh = false) {
    const view = this.catalog.view(fresh);
    const entries = new Map(this.catalog.entries().map((entry) => [assetKey(entry.asset), entry]));
    const installed = this.receipts();
    const byFamily = new Map(installed.map((receipt) => [familyKey(receipt), receipt]));
    return { ...view, installed, items: view.items.map((item) => {
      const entry = entries.get(assetKey(item.asset))!;
      const local = byFamily.get(familyKey(entry));
      const isInstalled = Boolean(local && assetKey(local.asset) === assetKey(item.asset));
      return { ...item, installable: this.installable(entry), installed: isInstalled, modelEnabled: isInstalled && local?.modelEnabled,
        hashConflict: isInstalled && local?.sha256 !== item.sha256,
        update: Boolean(local && this.installable(entry) && !prerelease(item.asset.version) && gt(item.asset.version, local.asset.version)) };
    }) };
  }

  async install(requested: unknown, expectedHash: unknown, confirmed: unknown, owner = '',
    holdSelection?: (undo: () => Promise<void>) => void) {
    const shown = this.catalog.find(requested);
    if (confirmed !== true || expectedHash !== shown.sha256) {
      throw new HttpError(400, 'share-invalid-input');
    }
    if (!this.installable(shown)) throw unsupported();
    const connection = this.catalog.connection;
    const device = await connection.bridgeIdentity();
    await this.catalog.refresh();
    const item = this.catalog.find(shown.asset);
    if (shown.sha256 !== item.sha256 || shown.kind !== item.kind || shown.artifact !== item.artifact) throw hashMismatch();
    if (!this.installable(item) || JSON.stringify(shown.permissions) !== JSON.stringify(item.permissions) ||
        JSON.stringify(shown.dependencies) !== JSON.stringify(item.dependencies) || shown.risk !== item.risk) throw new HttpError(409, 'share-catalog-changed');
    const binding = this.catalog.binding()!;
    const exact = assetKey(item.asset);
    const family = familyKey(item);
    const library = this.store.capabilityLibrary();
    const dataset = portableDatasetItem(item);
    const seen = item.kind === 'knowledge' || dataset ? this.knowledge!.seen(item, binding.key)
      : itemKindOf(item.kind) || item.kind === 'agent_plugin' ? this.items!.seen(binding.key, item) : library.shareSeenDigest(binding.key, exact);
    if (seen !== undefined && seen !== item.sha256) throw hashMismatch();
    const receipts = this.receipts(binding);
    if (receipts.some((receipt) => assetKey(receipt.asset) === exact)) {
      return this.view(true);
    }
    const previous = holdSelection && !item.selected && this.catalog.entries()
      .find(entry => entry.selected && familyKey(entry) === family);
    const undo = holdSelection && !item.selected ? async () => {
      if (this.catalog.binding()?.key !== binding.key) throw new ProposalFault('outcome_unknown');
      await this.catalog.refresh();
      const selected = this.catalog.entries().filter(entry => entry.selected && familyKey(entry) === family);
      if (!selected.length && !previous || previous && selected.length === 1 && assetKey(selected[0].asset) === assetKey(previous.asset)) return;
      if (selected.length !== 1 || assetKey(selected[0].asset) !== exact || selected[0].sha256 !== item.sha256 ||
          this.receipts(binding).some(receipt => assetKey(receipt.asset) === exact)) throw new ProposalFault('outcome_unknown');
      if (previous) await this.select(this.catalog.find(previous.asset), device);
      else await this.revoke(item.asset);
    } : undefined;
    try {
      await this.select(item, device);
      const result = await this.installSelected(item, binding.key, device, receipts, exact, family, dataset, owner);
      if (undo && 'consent' in result) holdSelection!(() => connection.operate(undo));
      return result;
    } catch (error) {
      if (undo) {
        try { await undo(); }
        catch { throw new ProposalFault('outcome_unknown'); }
      }
      throw error;
    }
  }

  private async installSelected(item: CatalogItem, binding: string, device: Device, receipts: Installed[],
    exact: string, family: string, dataset: boolean, owner: string) {
    const connection = this.catalog.connection;
    const library = this.store.capabilityLibrary();
    if (item.kind === 'agent_plugin') {
      // The package streams to a part file and is verified against the catalog digest before it is read (§5.4).
      const file = await this.downloads!.fetch(item, maxPackageBytes.agent_plugin);
      try { return await this.items!.consentAgentPlugin(item, binding, file, owner); }
      finally { rmSync(file, { force: true }); }
    }
    if (item.kind === 'skill_package') {
      const bytes = await this.packageBytes(item, exact, maxPackageBytes.skill_package);
      const files = readSkillPackage(bytes);
      // The Skill keeps its own name (SKILL.md frontmatter), which is the asset name (contract v2 §2.1).
      const { name } = parseSkill(files);
      if (name !== item.asset.name) throw hashMismatch();
      library.installShare({ binding, family, identity: exact, sha256: item.sha256 }, { kind: 'skill', name, files });
      this.store.capabilitiesChanged();
      return this.view(true);
    }
    const local = itemKindOf(item.kind);
    if (local) {
      // Applications and MCP descriptors are downloaded directly and then go through the same local consent as a local file.
      const limit = local === 'plugin' ? archiveLimit : descriptorLimit;
      const reply = await connection.memberRequest(portalRoutes.download, { asset: item.asset });
      if (assetKey(identity(reply.asset)) !== exact || reply.kind !== item.kind || reply.sha256 !== item.sha256 ||
          typeof reply.content !== 'string' || reply.content.length > Math.ceil(limit / 3) * 4 ||
          typeof reply.size !== 'number' || !Number.isSafeInteger(reply.size) || reply.size < 1 || reply.size > limit) throw invalidReply();
      const artifact = Buffer.from(reply.content, 'base64');
      if (artifact.toString('base64') !== reply.content) throw invalidReply();
      if (artifact.length !== reply.size) throw hashMismatch();
      return this.items!.consent(item, binding, artifact, owner);
    }
    if (dataset) {
      const reply = await connection.memberRequest(portalRoutes.datasetDownload, { asset: item.asset });
      if (assetKey(identity(reply.asset)) !== exact || reply.sha256 !== item.sha256 ||
          typeof reply.snapshot !== 'string' || reply.snapshot.length > Math.ceil(datasetLimit / 3) * 4 ||
          typeof reply.size !== 'number' || reply.size < 1 || reply.size > datasetLimit) throw invalidReply();
      const artifact = Buffer.from(reply.snapshot, 'base64');
      if (artifact.toString('base64') !== reply.snapshot || artifact.length !== reply.size || digest(artifact) !== item.sha256) throw hashMismatch();
      this.knowledge!.installDataset(item, binding, artifact);
      return this.view(true);
    }
    const present = receipts.map((receipt) => receipt.asset);
    const bytes = syncArtifact(await connection.sync(present), item, device, new Set(present.map(assetKey)));
    if (item.kind === 'knowledge') this.knowledge!.install(item, binding, bytes, artifactManifest(bytes));
    else {
      library.installShare({ binding, family, identity: exact, sha256: item.sha256 }, libraryContent(item, bytes, binding));
      this.store.capabilitiesChanged();
    }
    return this.view(true);
  }

  /** A package up to 16 MiB comes inline (§5.1); a larger one, or one the marketplace refuses inline, streams (§5.2). */
  private async packageBytes(item: CatalogItem, exact: string, limit: number) {
    const connection = this.catalog.connection;
    if (this.downloads && this.catalog.supported().downloads?.stream && (item.size ?? 0) > 16 * 1024 * 1024) {
      const file = await this.downloads.fetch(item, limit);
      try { return await readFile(file); }
      finally { rmSync(file, { force: true }); }
    }
    const reply = await connection.memberRequest(portalRoutes.download, { asset: item.asset });
    if (assetKey(identity(reply.asset)) !== exact || reply.kind !== item.kind || reply.sha256 !== item.sha256 ||
        typeof reply.content !== 'string' || reply.content.length > Math.ceil(limit / 3) * 4 ||
        typeof reply.size !== 'number' || !Number.isSafeInteger(reply.size) || reply.size < 1 || reply.size > limit) throw invalidReply();
    const bytes = Buffer.from(reply.content, 'base64');
    if (bytes.toString('base64') !== reply.content) throw invalidReply();
    if (bytes.length !== reply.size || digest(bytes) !== item.sha256) throw hashMismatch();
    return bytes;
  }

  private async select(item: CatalogItem, device: Device) {
    if (item.selected) return;
    const catalog = this.catalog;
    const previous = catalog.entries().filter((entry) => entry.selected && familyKey(entry) === familyKey(item));
    if (previous.length > 1) throw invalidReply();
    const response = previous.length
      ? await catalog.connection.memberRequest(portalRoutes.replace, { bridge_id: device.id, current: previous[0].asset, replacement: item.asset })
      : await catalog.connection.memberRequest(portalRoutes.select, { bridge_id: device.id, asset: item.asset });
    if (previous.length) exactSelection(response.previous, previous[0], device, 'revoked');
    exactSelection(response.selection, item, device, 'active');
    catalog.setSelected(item, true);
  }

  remove(requested: unknown) {
    const binding = this.catalog.binding();
    if (!binding) throw new HttpError(409, 'share-bridge-required');
    let asset: Identity;
    try { asset = identity(requested); }
    catch { throw new HttpError(400, 'share-invalid-input'); }
    const exact = assetKey(asset);
    if (this.knowledge?.receipts(binding.key).some((receipt) => assetKey(receipt.asset) === exact)) this.knowledge.remove(binding.key, asset);
    else {
      this.store.capabilityLibrary().removeShare(binding.key, exact);
      this.store.capabilitiesChanged();
    }
    return this.view();
  }

  async revoke(requested: unknown) {
    const item = this.catalog.find(requested);
    const device = await this.catalog.connection.bridgeIdentity();
    const reply = await this.catalog.connection.memberRequest(portalRoutes.revokeAsset, { bridge_id: device.id, asset: item.asset });
    exactSelection(reply.selection, item, device, 'revoked');
    this.catalog.setSelected(item, false);
    return this.view();
  }
}
