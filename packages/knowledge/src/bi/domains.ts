// Adapted from dragon0816/agentic-engineering-platform feature_plugins/bi_knowledge/python/aep_bi/cards/{homes,domain_assign,extract}.py @ 861d0c0ca0813073f3944d4aff88818980beff2a, used with the rights holder's permission
import { createHash } from 'node:crypto';
import type { Card } from '../snapshot.ts';

export type Domain = { id: string; label: string };
export type DomainAssignment = Domain & { basis: 'hint' | 'evidence' | 'ambiguous' | 'unclassified' | 'owner'; matches?: string[] };
export const unclassified: Domain = { id: 'unclassified', label: 'Unclassified' };
export const defaultDomains: Domain[] = [
  { id: 'aidc', label: 'AIDC' }, { id: 'aerospace', label: 'Aerospace' },
  { id: 'robotics', label: 'Robotics' }, { id: 'wireless', label: 'Wireless' },
];

export const domainId = /^[\p{L}\p{N}][\p{L}\p{N}._-]{0,99}$/u;
export const normalizeDomain = (value: string) => value.trim().normalize('NFKC').toLowerCase();
export const validDomainLabel = (value: unknown): value is string => typeof value === 'string' &&
  Boolean(value.trim()) && value.length <= 100 && value.isWellFormed() && !/[\p{Cc}\p{Cf}]/u.test(value);

export function domainList(value: unknown): Domain[] {
  const domains = new Map<string, Domain>();
  for (const entry of Array.isArray(value) ? value : [value]) {
    const { id, label } = typeof entry === 'string' ? { id: entry, label: entry } : entry ?? {};
    if (!validDomainLabel(id) || !validDomainLabel(label)) continue;
    const normalized = normalizeDomain(id);
    if (normalized === unclassified.id) continue;
    const key = domainId.test(normalized) ? normalized : 'domain-' + createHash('sha256').update(normalized).digest('hex');
    domains.set(key, { id: key, label: label.trim() });
  }
  return [...domains.values()];
}

export function cardDomains(card: Card, legacy?: unknown): Domain[] {
  if (card.domainAssignment) return [{ id: card.domainAssignment.id, label: card.domainAssignment.label }];
  const { domain, application_folder, applicationFolder, folder } = card.fields;
  const domains = domainList(domain ?? application_folder ?? applicationFolder ?? folder ?? legacy);
  return domains.length ? domains : [unclassified];
}

export function assignDomain(domains: readonly Domain[], hint: Domain | undefined, quotes: readonly string[]): DomainAssignment {
  if (hint) return { ...hint, basis: 'hint' };
  const evidence = quotes.map(normalizeDomain);
  const matches = domains.filter(({ id, label }) => id !== unclassified.id && [id, label].some(value => {
    const escaped = normalizeDomain(value).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    const pattern = new RegExp(/\p{Script=Han}/u.test(value) ? escaped : `(?<![\\p{L}\\p{N}])${escaped}(?![\\p{L}\\p{N}])`, 'u');
    return evidence.some(quote => pattern.test(quote));
  }));
  if (matches.length === 1) return { ...matches[0], basis: 'evidence' };
  return matches.length ? { ...unclassified, basis: 'ambiguous', matches: matches.map(({ label }) => label) } :
    { ...unclassified, basis: 'unclassified' };
}
