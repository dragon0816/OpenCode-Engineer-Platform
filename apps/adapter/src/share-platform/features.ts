import { createHash } from 'node:crypto';
import { HttpError } from '../http/errors.ts';
import type { ShareConnection } from './connection.ts';
import { portalRoutes } from './transport.ts';

// Item types the marketplace must advertise before OEP offers them.
// See docs/design/MARKETPLACE_PLUGIN_MCP_CONTRACT.md §3.1 and MARKETPLACE_PACKAGES_V2_CONTRACT.md §3.
export const itemKinds = ['plugin', 'mcp'] as const;
export type ItemKind = typeof itemKinds[number];
/** The download-only package kinds a v2 marketplace adds (contract v2 §2.2): advertised entries only. */
export const packageItemKinds = ['agent_plugin', 'skill_package'] as const;
export type PackageItemKind = typeof packageItemKinds[number];
type Support = { install: boolean; submit: boolean };
/** What a v2 marketplace says about one wire kind: its size limit, media types and whether an administrator reviews it. */
export type KindLimits = { maxBytes?: number; mediaTypes?: string[]; review?: 'administrator' };
export type UploadLimits = { maxBytes: number; chunkBytes: number; maxOpen: number; quotaBytes: number; ttlSeconds: number };
// `kind` is set when the marketplace lists Applications under the newer kind `application` (DECISIONS 2026-12-08).
// The v2 fields are present only when the marketplace advertises them, so a v1 answer keeps its v1 shape.
export type Features = Record<ItemKind, Support & { kind?: 'application' }> & Partial<Record<PackageItemKind, Support>> & {
  limits?: Partial<Record<string, KindLimits>>; uploads?: UploadLimits; downloads?: { stream: boolean };
};

export const noFeatures = (): Features => ({ plugin: { install: false, submit: false }, mcp: { install: false, submit: false } });
export const isItemKind = (kind: unknown): kind is ItemKind => itemKinds.includes(kind as ItemKind);
// OEP reads both marketplace kinds, `plugin` and the newer `application`, as an Application.
export const itemKindOf = (kind: unknown): ItemKind | undefined => kind === 'application' ? 'plugin' : isItemKind(kind) ? kind : undefined;
// OEP submits Applications as `plugin` until the marketplace advertises `application`.
export const applicationWireKind = (features: Features): 'plugin' | 'application' => features.plugin.kind ?? 'plugin';
/** Install and submit support for a v2 package kind; false when the marketplace does not list it. */
export const packageSupport = (features: Features, kind: PackageItemKind): Support => features[kind] ?? { install: false, submit: false };

const chunkRange = [1024 * 1024, 32 * 1024 * 1024] as const;
const positive = (value: unknown, max = Number.MAX_SAFE_INTEGER) =>
  typeof value === 'number' && Number.isSafeInteger(value) && value > 0 && value <= max ? value : undefined;

function uploadLimits(value: unknown): UploadLimits | undefined {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return;
  const reply = value as Record<string, unknown>;
  const maxBytes = positive(reply.max_bytes);
  const chunkBytes = positive(reply.chunk_bytes);
  // Contract v2 §10: OEP accepts chunks from 1 to 32 MiB; anything else means the upload routes cannot be used.
  if (!maxBytes || !chunkBytes || chunkBytes < chunkRange[0] || chunkBytes > chunkRange[1] || Math.ceil(maxBytes / chunkBytes) > 1024) return;
  return { maxBytes, chunkBytes, maxOpen: positive(reply.max_open, 64) ?? 2, quotaBytes: positive(reply.quota_bytes) ?? maxBytes,
    ttlSeconds: positive(reply.ttl_seconds) ?? 86_400 };
}

export function readFeatures(value: unknown): Features {
  const features = noFeatures();
  if (!value || typeof value !== 'object' || Array.isArray(value)) return features;
  const reply = value as Record<string, unknown>;
  if (reply.schema_version !== '1' || !Array.isArray(reply.item_types) || reply.item_types.length > 64) return features;
  const limits: Partial<Record<string, KindLimits>> = {};
  for (const entry of reply.item_types) {
    if (!entry || typeof entry !== 'object' || Array.isArray(entry)) continue;
    const { kind, install, submit, max_artifact_bytes: max, media_types: media, review } = entry as Record<string, unknown>;
    const support = { install: install === true, submit: submit === true };
    // An `application` entry wins over an older `plugin` entry in the same reply.
    if (kind === 'application') features.plugin = { ...support, kind };
    else if (isItemKind(kind) && !(kind === 'plugin' && features.plugin.kind)) features[kind] = support;
    else if (packageItemKinds.includes(kind as PackageItemKind)) features[kind as PackageItemKind] = support;
    else continue;
    const mediaTypes = Array.isArray(media) && media.length <= 8 && media.every(item => typeof item === 'string' && item.length <= 128)
      ? media as string[] : undefined;
    const known: KindLimits = { ...(positive(max) && { maxBytes: max as number }), ...(mediaTypes && { mediaTypes }),
      ...(review === 'administrator' && { review }) };
    if (Object.keys(known).length && (kind !== 'plugin' || !features.plugin.kind)) limits[kind as string] = known;
  }
  const uploads = uploadLimits(reply.uploads);
  const downloads = reply.downloads && typeof reply.downloads === 'object' && (reply.downloads as Record<string, unknown>).stream === true;
  // The v2 fields appear only when a package kind or the upload and download routes are advertised.
  if (packageItemKinds.some(kind => features[kind]) || uploads || downloads) {
    if (Object.keys(limits).length) features.limits = limits;
    if (uploads) features.uploads = uploads;
    if (downloads) features.downloads = { stream: true };
  }
  return features;
}

export class ShareFeatures {
  private readonly connection: ShareConnection;
  private readonly known = new Map<string, Features>();

  constructor(connection: ShareConnection) {
    this.connection = connection;
  }

  private key() {
    const { portal, member } = this.connection.status();
    if (!portal || !member || member.needsSignIn) return;
    return createHash('sha256').update(JSON.stringify([portal.origin, member.actor])).digest('hex');
  }

  // The last answer for the signed-in account, or the cached catalog answer while offline.
  current(cached?: Features) {
    const key = this.key();
    return (key ? this.known.get(key) : undefined) ?? cached ?? noFeatures();
  }

  async refresh() {
    const key = this.key();
    let features: Features;
    try { features = readFeatures(await this.connection.memberRequest(portalRoutes.features, {})); }
    catch (error) {
      // Deployments without this contract answer 404. Other failures keep their meaning.
      if (!(error instanceof HttpError) || error.status !== 404) throw error;
      features = noFeatures();
    }
    if (key) this.known.set(key, features);
    return features;
  }

  forget() { this.known.clear(); }
}
