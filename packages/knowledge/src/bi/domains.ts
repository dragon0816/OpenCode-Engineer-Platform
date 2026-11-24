// Adapted from dragon0816/agentic-engineering-platform feature_plugins/bi_knowledge/python/aep_bi/cards/{homes,domain_assign,extract}.py @ 861d0c0ca0813073f3944d4aff88818980beff2a, used with the rights holder's permission
import { createHash } from 'node:crypto';
import type { Card } from '../snapshot.ts';

export type Domain = { id: string; label: string; description?: string; scope?: string[]; keywords?: string[];
  classification?: 'public' | 'confidential' | 'unclassified' };
export type DomainAssignment = Pick<Domain, 'id' | 'label' | 'classification'> & {
  basis: 'hint' | 'evidence' | 'ambiguous' | 'unclassified' | 'owner'; matches?: string[];
  evidence?: { domain: string; term: string; quote: string; locator?: string }[];
};
export const unclassified: Domain = { id: 'unclassified', label: 'Unclassified' };
export const defaultDomains: Domain[] = [
  { id: 'aidc', label: 'AIDC', keywords: ['AI data center', 'GPU cluster', 'accelerator interconnect'] },
  { id: 'aerospace', label: 'Aerospace', keywords: ['avionics', 'aircraft', 'spacecraft', 'satellite', 'flight control'] },
  { id: 'robotics', label: 'Robotics', keywords: ['robot arm', 'industrial robot', 'robotic actuator', 'mobile robot'] },
  { id: 'wireless', label: 'Wireless', keywords: ['radio access network', '5G NR', 'Wi-Fi', 'wireless communications'] },
];

export const domainId = /^[\p{L}\p{N}][\p{L}\p{N}._-]{0,99}$/u;
export const normalizeDomain = (value: string) => value.trim().normalize('NFKC').toLowerCase();
export const validDomainLabel = (value: unknown): value is string => typeof value === 'string' &&
  Boolean(value.trim()) && value.length <= 100 && value.isWellFormed() && !/[\p{Cc}\p{Cf}]/u.test(value);

export function domainList(value: unknown): Domain[] {
  const domains = new Map<string, Domain>();
  for (const entry of Array.isArray(value) ? value : [value]) {
    const { id, label, name, description, scope, keywords, classification } = typeof entry === 'string' ? { id: entry, label: entry } : entry ?? {};
    const title = label ?? name ?? id;
    if (!validDomainLabel(id) || !validDomainLabel(title)) continue;
    const normalized = normalizeDomain(id);
    if (normalized === unclassified.id) continue;
    const key = domainId.test(normalized) ? normalized : 'domain-' + createHash('sha256').update(normalized).digest('hex');
    const previous = domains.get(key);
    const terms = (raw: unknown) => (Array.isArray(raw) ? raw : typeof raw === 'string' ? raw.split(/[,，;；\n]/u) : [])
      .filter(validDomainLabel).map(term => term.trim()).slice(0, 40);
    const definition: Domain = { ...previous, id: key, label: title.trim() };
    if (previous?.classification !== 'confidential' &&
        (classification === 'confidential' || classification === 'public' || classification === 'unclassified')) {
      definition.classification = classification;
    }
    if (typeof description === 'string' && description.length <= 2000 && description.isWellFormed()) definition.description = description.trim();
    for (const [kind, entries] of [['scope', scope], ['keywords', keywords]] as const) {
      if (entries !== undefined) definition[kind] = [...new Set([...(definition[kind] ?? []), ...terms(entries)])].slice(0, 40);
    }
    domains.set(key, definition);
  }
  return [...domains.values()];
}

export function cardDomains(card: Card, legacy?: unknown): Domain[] {
  if (card.domainAssignment) {
    const { id, label, classification } = card.domainAssignment;
    return [{ id, label, ...(classification && { classification }) }];
  }
  const { domain, application_folder, applicationFolder, folder } = card.fields;
  const domains = domainList(domain ?? application_folder ?? applicationFolder ?? folder ?? legacy);
  return domains.length ? domains : [unclassified];
}

type DomainQuote = { quote: string; locator?: string };

export function namedDomainTerm(text: string, term: string) {
  const escaped = normalizeDomain(term).replace(/[.*+?^${}()|[\]\\]/g, '\\$&').replace(/[\s_-]+/g, '[\\s_-]*');
  return escaped && new RegExp(/\p{Script=Han}/u.test(term) ? escaped :
    `(?<![\\p{L}\\p{N}])${escaped}(?![\\p{L}\\p{N}])`, 'u').test(normalizeDomain(text));
}

export function assignDomain(domains: readonly Domain[], hint: Domain | undefined,
  quotes: readonly (string | DomainQuote)[], includeEvidence = false): DomainAssignment {
  if (hint) return { id: hint.id, label: hint.label, basis: 'hint' };
  const inputs = quotes.map(item => typeof item === 'string' ? { quote: item } : item);
  const matches = new Map<string, Domain>();
  const evidence: NonNullable<DomainAssignment['evidence']> = [];
  for (const { id, label, description, scope = [], keywords = [] } of domains) {
    if (id === unclassified.id) continue;
    // Descriptions contribute phrases, avoiding generic single-word matches.
    const phrases = description?.split(/[,，;；.。\n]/u).map(piece => piece.trim())
      .filter(piece => piece.length >= 4 && piece.length <= 100 && (/\s|\p{Script=Han}/u.test(piece))) ?? [];
    for (const term of new Set([id, label, ...keywords, ...scope, ...phrases])) {
      const citation = inputs.find(({ quote }) => namedDomainTerm(quote, term));
      if (!citation) continue;
      matches.set(id, { id, label });
      if (evidence.length < 20) {
        const normalizedQuote = normalizeDomain(citation.quote);
        const at = Math.max(0, normalizedQuote.indexOf(normalizeDomain(term)) - 100);
        evidence.push({ domain: label, term, ...(citation.locator && { locator: citation.locator }),
          quote: citation.quote.slice(at, at + 400).toWellFormed() });
      }
    }
  }
  const detail = includeEvidence && evidence.length ? { evidence } : {};
  if (matches.size === 1) return { ...matches.values().next().value!, basis: 'evidence', ...detail };
  return matches.size ? { ...unclassified, basis: 'ambiguous', matches: [...matches.values()].map(({ label }) => label), ...detail } :
    { ...unclassified, basis: 'unclassified' };
}
