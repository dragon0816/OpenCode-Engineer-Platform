import { createHash } from 'node:crypto';
import { rcompare, SemVer } from 'semver';
import { HttpError } from '../http/errors.ts';
import type { ShareConnection } from './connection.ts';
import { ShareFeatures } from './features.ts';
import type { Features } from './features.ts';
import { invalidReply, portalRoutes } from './transport.ts';

export type Identity = { namespace: string; name: string; version: string };
export type CatalogItem = {
  asset: Identity; kind: string; description: string; publisher: string; categories: string[];
  displayName?: string; changelog?: string; reviewedAt?: string;
  visibility: string; permissions: string[]; dependencies: Identity[]; risk?: string;
  sha256: string; artifact: string; selected: boolean;
  // Package kinds (contract v2 §6.4): size, media type and content digest of the stored package, and display hints. Only
  // what OEP reads from the downloaded, verified package is authoritative.
  size?: number; mediaType?: string; contentDigest?: string;
  declaration?: { sideEffects: string; dataScope: string }; inspection?: Record<string, number | string>;
};
type CachedCatalog = { binding: string; refreshed: string; items: CatalogItem[]; features?: Features };
const cacheLimit = 4 * 1024 * 1024;
const slug = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;
const symbol = /^[a-zA-Z_][a-zA-Z0-9_.-]*$/;
const match = (value: unknown, pattern: RegExp) => typeof value === 'string' && value.length <= 128 && pattern.test(value);

export function record(value: unknown): Record<string, unknown> {
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw invalidReply();
  return value as Record<string, unknown>;
}

export function array(value: unknown, max: number): unknown[] {
  if (!Array.isArray(value) || value.length > max) throw invalidReply();
  return value;
}

export function text(value: unknown, max: number) {
  if (typeof value !== 'string' || value.length > max || !value.trim()) throw invalidReply();
  return value;
}

const optionalText = (value: unknown, max: number) =>
  typeof value === 'string' && value.length <= max ? value.trim() || undefined : undefined;

export function version(value: unknown) {
  const raw = text(value, 128);
  try {
    const parsed = new SemVer(raw);
    if (parsed.version + (parsed.build.length ? '+' + parsed.build.join('.') : '') !== raw) throw invalidReply();
    return raw;
  } catch { throw invalidReply(); }
}

export function identity(value: unknown): Identity {
  const { namespace, name, version: source } = record(value);
  if (!match(namespace, slug) || !match(name, slug)) throw invalidReply();
  return { namespace: String(namespace), name: String(name), version: version(source) };
}

const enumText = (value: unknown, options: readonly string[]) => {
  if (typeof value !== 'string' || !options.includes(value)) throw invalidReply();
  return value;
};
const visibility = (value: unknown) => enumText(value, ['private', 'team', 'organization', 'public']);
const publisher = (value: unknown) => {
  const { id } = record(value);
  if (!match(id, symbol)) throw invalidReply();
  return String(id);
};

function labels(value: unknown, pattern: RegExp) {
  return array(value ?? [], 128).map((part) => {
    if (!match(part, pattern)) throw invalidReply();
    return String(part);
  });
}

export const assetKey = (asset: Identity) => asset.namespace + '/' + asset.name + '@' + asset.version;
export function identityFromKey(key: string) {
  const [namespace, name, version] = key.split(/[/@]/);
  return identity({ namespace, name, version });
}
// Both marketplace kinds of an Application, `plugin` and the newer `application`, are one family (DECISIONS 2026-12-08).
export const familyKey = (item: Pick<CatalogItem, 'asset' | 'kind'>) =>
  (item.kind === 'application' ? 'plugin' : item.kind) + '/' + item.asset.namespace + '/' + item.asset.name;

// Optional review stamp for plugin and MCP entries. Published entries are approved by definition.
function reviewDate(value: unknown) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return undefined;
  const { status, reviewed_at: at } = value as Record<string, unknown>;
  return status === 'approved' && typeof at === 'string' && at.length <= 64 && Number.isFinite(Date.parse(at))
    ? new Date(at).toISOString() : undefined;
}

function declaration(value: unknown) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return undefined;
  const { side_effects: sideEffects, data_scope: dataScope } = value as Record<string, unknown>;
  return typeof sideEffects === 'string' && sideEffects.length <= 500 && typeof dataScope === 'string' && dataScope.length <= 2000
    ? { sideEffects, dataScope } : undefined;
}

// The members' part of the inspection report (contract v2 §7.2 `summary`): counts and the antivirus state only.
function inspectionSummary(value: unknown) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return undefined;
  const summary: Record<string, number | string> = {};
  for (const key of ['files', 'bytes', 'executables', 'mcp_servers', 'hooks', 'warnings']) {
    const count = (value as Record<string, unknown>)[key];
    if (typeof count === 'number' && Number.isSafeInteger(count) && count >= 0) summary[key] = count;
  }
  const antivirus = (value as Record<string, unknown>).antivirus;
  if (antivirus === 'pass' || antivirus === 'error' || antivirus === 'not_configured') summary.antivirus = antivirus;
  return Object.keys(summary).length ? summary : undefined;
}

export function readPackage(value: unknown, selected: boolean): CatalogItem {
  const item = record(value);
  const metadata = record(item.metadata);
  const pkg = record(metadata.package);
  const technical = record(metadata.technical_policy ?? {});
  if (!match(item.kind, /^[a-z][a-z0-9_-]*$/) || metadata.lifecycle !== 'published' ||
      !match(pkg.sha256, /^[a-f0-9]{64}$/)) throw invalidReply();
  return {
    asset: identity(metadata.identity), kind: String(item.kind), description: item.description == null ? '' : text(item.description, 8192),
    displayName: optionalText(item.display_name ?? metadata.display_name, 256),
    changelog: optionalText(item.changelog ?? metadata.changelog, 8192),
    reviewedAt: reviewDate(metadata.review),
    publisher: publisher(metadata.owner), categories: labels(metadata.categories, slug), visibility: visibility(metadata.visibility),
    permissions: labels(technical.required_permissions, symbol), dependencies: array(metadata.dependencies ?? [], 128).map(identity),
    risk: technical.risk === undefined ? undefined : enumText(technical.risk, ['low', 'medium', 'high', 'critical']),
    sha256: String(pkg.sha256), artifact: text(pkg.artifact_ref, 1024), selected,
    ...(typeof pkg.size === 'number' && Number.isSafeInteger(pkg.size) && pkg.size > 0 && { size: pkg.size }),
    ...(match(pkg.media_type, /^application\/[a-z0-9.+-]+$/) && { mediaType: String(pkg.media_type) }),
    ...(match(pkg.content_digest, /^[a-f0-9]{64}$/) && { contentDigest: String(pkg.content_digest) }),
    ...(declaration(metadata.declaration) && { declaration: declaration(metadata.declaration) }),
    ...(inspectionSummary(metadata.inspection_summary) && { inspection: inspectionSummary(metadata.inspection_summary) }),
  };
}

export function publicItem(item: CatalogItem) {
  const { artifact: _artifact, ...visible } = item;
  return visible;
}

export class ShareCatalog {
  readonly connection: ShareConnection;
  readonly features: ShareFeatures;

  constructor(connection: ShareConnection, features = new ShareFeatures(connection)) {
    this.connection = connection;
    this.features = features;
  }

  // Plugin and MCP support advertised by the marketplace for the current account.
  supported() { return this.features.current(this.cache()?.features); }

  binding() {
    const { portal, bridge, member, device } = this.connection.status();
    if (!portal || !bridge || !member || member.needsSignIn || !device || device.needsEnrollment) return;
    const key = createHash('sha256').update(JSON.stringify([portal.origin, bridge.origin, member.actor, device.id])).digest('hex');
    return { id: device.id, actor: member.actor, key };
  }

  private cache() {
    const binding = this.binding();
    if (!binding) return;
    const saved = this.connection.storage.read<CachedCatalog>('catalog.json', cacheLimit);
    return saved?.binding === binding.key ? saved : undefined;
  }

  entries() { return this.cache()?.items ?? []; }

  setSelected(item: CatalogItem, selected: boolean) {
    const cached = this.cache();
    if (!cached) return;
    for (const entry of cached.items) {
      if (assetKey(entry.asset) === assetKey(item.asset)) entry.selected = selected;
      else if (selected && familyKey(entry) === familyKey(item)) entry.selected = false;
    }
    this.connection.storage.write('catalog.json', cached);
  }

  view(fresh = false) {
    const cached = this.cache();
    return { ready: Boolean(this.binding()), fresh, refreshed: cached?.refreshed, features: this.supported(),
      items: (cached?.items ?? []).map(publicItem) };
  }

  async refresh() {
    const binding = this.binding();
    if (!binding) throw new HttpError(409, 'share-bridge-required');
    const response = await this.connection.memberRequest(portalRoutes.catalog, { bridge_id: binding.id });
    if (response.bridge_id !== binding.id) throw invalidReply();
    const entries = array(response.entries, 5000).map((entry) => {
      const { package: value, selected } = record(entry);
      if (typeof selected !== 'boolean') throw invalidReply();
      return readPackage(value, selected);
    });
    if (new Set(entries.map(({ asset }) => assetKey(asset))).size !== entries.length) throw invalidReply();
    entries.sort((a, b) => familyKey(a).localeCompare(familyKey(b)) || rcompare(a.asset.version, b.asset.version));
    const features = await this.features.refresh();
    const next = { binding: binding.key, refreshed: new Date().toISOString(), items: entries, features };
    if (Buffer.byteLength(JSON.stringify(next)) > cacheLimit) throw invalidReply();
    this.connection.storage.write('catalog.json', next);
    return this.view(true);
  }

  find(requested: unknown) {
    let asset: Identity;
    try { asset = identity(requested); }
    catch { throw new HttpError(400, 'share-invalid-input'); }
    const item = this.cache()?.items.find((candidate) => assetKey(candidate.asset) === assetKey(asset));
    if (!item) throw new HttpError(404, 'share-platform-refused');
    return item;
  }

  async detail(requested: unknown) {
    const item = this.find(requested);
    let response: Record<string, unknown>;
    try {
      response = await this.connection.memberRequest(portalRoutes.manifest, { asset: item.asset });
    } catch (error) {
      if (error instanceof HttpError && error.status === 413) return { ...publicItem(item), summaryOnly: true };
      throw error;
    }
    const found = readPackage(response.package, item.selected);
    if (assetKey(found.asset) !== assetKey(item.asset) || found.kind !== item.kind || found.sha256 !== item.sha256 ||
        found.artifact !== item.artifact || response.artifact_sha256 != null && response.artifact_sha256 !== item.sha256) throw invalidReply();
    return { ...publicItem(found), displayName: found.displayName ?? item.displayName,
      changelog: optionalText(response.changelog, 8192) ?? found.changelog ?? item.changelog,
      publisher: publisher(response.owner), visibility: visibility(response.visibility),
      versions: array(response.versions ?? [], 5000).map(version).sort(rcompare),
      deprecated: response.deprecation != null,
      size: typeof response.artifact_size === 'number' && Number.isSafeInteger(response.artifact_size) && response.artifact_size >= 0
        ? response.artifact_size : undefined };
  }
}
