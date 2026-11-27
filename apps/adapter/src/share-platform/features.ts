import { createHash } from 'node:crypto';
import { HttpError } from '../http/errors.ts';
import type { ShareConnection } from './connection.ts';
import { portalRoutes } from './transport.ts';

// Item types the marketplace must advertise before OEP offers them.
// See docs/design/MARKETPLACE_PLUGIN_MCP_CONTRACT.md §3.1.
export const itemKinds = ['plugin', 'mcp'] as const;
export type ItemKind = typeof itemKinds[number];
export type Features = Record<ItemKind, { install: boolean; submit: boolean }>;

export const noFeatures = (): Features => ({ plugin: { install: false, submit: false }, mcp: { install: false, submit: false } });
export const isItemKind = (kind: unknown): kind is ItemKind => itemKinds.includes(kind as ItemKind);

export function readFeatures(value: unknown): Features {
  const features = noFeatures();
  if (!value || typeof value !== 'object' || Array.isArray(value)) return features;
  const reply = value as Record<string, unknown>;
  if (reply.schema_version !== '1' || !Array.isArray(reply.item_types) || reply.item_types.length > 64) return features;
  for (const entry of reply.item_types) {
    if (!entry || typeof entry !== 'object' || Array.isArray(entry)) continue;
    const { kind, install, submit } = entry as Record<string, unknown>;
    if (isItemKind(kind)) features[kind] = { install: install === true, submit: submit === true };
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
