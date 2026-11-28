// Adapted from dragon0816/agentic-engineering-platform aep_bi/cards/{domain_assign,domain_reach,packs,vault_checks,vault_skills,analyses}.py @ 861d0c0ca0813073f3944d4aff88818980beff2a, used with the rights holder's permission
import { parse } from 'yaml';
import { domainList, namedDomainTerm, normalizeDomain, type Domain } from '../../../../packages/knowledge/src/bi/domains.ts';
import type { RepositoryFolder } from '../../../../packages/knowledge/src/repository-files.ts';
import type { BiSchemaTemplate } from '../../../../packages/knowledge/src/bi/schema-template.ts';
import { sha256 } from '../../../../packages/knowledge/src/snapshot.ts';
import { defaults, type PipelineSettings, type Question } from './pipeline-settings.ts';

export type Skill = { id: string; label: string; description?: string; home?: string; appliesTo: string[]; cardTypes: string[]; instructions: string };
export type Analysis = { id: string; title: string; question: string; kind: 'sql' | 'python' | 'builtin'; code: string;
  scoped: boolean; params: Record<string, unknown>; chart?: Record<string, unknown>; requires?: Record<string, unknown>;
  builtin?: string; authored?: true };
export type DomainPacks = { domains: Domain[]; skills: Skill[]; questions: { home: string; name: string; questions: Question[] }[];
  analyses: Analysis[]; layouts: Record<string, { order: string[]; hidden: string[] }> };
const plain = (value: unknown): value is Record<string, unknown> => Boolean(value && typeof value === 'object' && !Array.isArray(value));
const bounded = (value: unknown, length: number) => typeof value === 'string' && value.isWellFormed() ? value.trim().slice(0, length).toWellFormed() : '';
const strings = (input: unknown, limit = 100) => Array.isArray(input) ? input.slice(0, limit).map(value => bounded(value, 300)).filter(Boolean) : [];
const read = (value: unknown) => {
  if (typeof value !== 'string') return value;
  try { return JSON.parse(value) as unknown; } catch { return; }
};
const homeKey = (value: string) => normalizeDomain(value).replace(/^(?:sources\/)?applications\//, '').split('/sources')[0];
const skillPath = /^(?:(?:applications\/[a-z0-9-]+|library(?:\/[a-z0-9-]+)?)\/)?skills\/([a-z0-9-]+)\/rev-([1-9]\d{0,5})-[a-z0-9._-]+\.md$/u;

export function exportPacks(folder: RepositoryFolder, units: Record<string, unknown>, domains: Domain[]): DomainPacks {
  const skills = new Map<string, Skill>();
  const questions = new Map<string, DomainPacks['questions'][number]>();
  const analyses: Analysis[] = [];
  const layouts: DomainPacks['layouts'] = Object.create(null);
  const homeAliases = new Map<string, string>();
  for (const [key, raw] of Object.entries(units)) {
    if (!key.startsWith('meta:home:')) continue;
    const value = read(raw);
    if (plain(value) && typeof value.domain === 'string' && value.domain) {
      homeAliases.set(homeKey(key.slice('meta:home:'.length)), normalizeDomain(value.domain));
    }
  }
  const home = (given: unknown) => {
    const name = homeKey(bounded(given, 100));
    return domains.find(domain => domain.id === (homeAliases.get(name) ?? name) || normalizeDomain(domain.label) === name)?.id ?? '';
  };
  const named = (text: string) => domains.filter(({ id, label }) => [id, label].some(term => namedDomainTerm(text, term)));
  const active = new Set<string>();
  let skillBytes = 0;
  function skill(path: string, stored: Record<string, unknown> = {}) {
    const match = skillPath.exec(path);
    if (!match || skills.size >= 100 || skillBytes >= 512_000) return;
    const scope = /^(?:applications|library)\/([^/]+)\/skills\//.exec(path)?.[1];
    const key = path.split('/').slice(0, -1).join('/');
    if (skills.has(key)) return;
    try {
      const markdown = folder.utf8(path, 24_000).replaceAll('\r\n', '\n');
      skillBytes += Buffer.byteLength(markdown);
      const parts = /^---\s*\n([\s\S]*?)\n---\s*\n([\s\S]*)$/u.exec(markdown);
      if (!parts) return;
      const head: unknown = parse(parts[1], { maxAliasCount: 0, customTags: [] });
      if (!plain(head) || (stored.role ?? head.role) !== 'extract') return;
      const instructions = bounded(parts[2], 18_000);
      if (!instructions) return;
      skills.set(key, { id: 'skill-' + sha256(path), label: bounded(head.name, 100) || match[1],
        home: scope && path.startsWith('applications/') ? home(scope) || scope : undefined,
        appliesTo: strings(stored.applies_to ?? head.applies_to), cardTypes: strings(head.card_types), instructions });
    } catch { /* An unavailable or malformed revision cannot be used for extraction. */ }
  }
  for (const [key, raw] of Object.entries(units)) {
    const value = read(raw);
    if (key.startsWith('skill:') && plain(value) && typeof value.path === 'string' && skillPath.test(value.path)) {
      active.add(value.path.slice(0, value.path.lastIndexOf('/')));
      skill(value.path, value);
    } else if (key.startsWith('check:question:') && plain(value) && questions.size < 100) {
      const name = bounded(key.slice('check:question:'.length).split('/')[0], 80);
      const question = bounded(value.question, 500).replace(/\s*\r?\n\s*/gu, ' ');
      if (!name || !question) continue;
      const prefix = /^\s*([^：:]{1,30})[：:]/u.exec(question)?.[1];
      const matches = named(question);
      const scope = value.home ? home(value.home) : home(prefix) || (matches.length === 1 ? matches[0].id : '');
      const id = JSON.stringify([scope, name]);
      const set = questions.get(id) ?? { home: scope, name, questions: [] };
      if (set.questions.length < 24) set.questions.push({ question, expect: null, must: strings(value.must, 24), mustNot: strings(value.must_not, 24) });
      questions.set(id, set);
    } else if (key.startsWith('analysis:') && plain(value) && analyses.length < 100) {
      const slug = key.slice('analysis:'.length);
      const code = bounded(value.code, 20_000);
      const title = bounded(value.title, 200);
      const params = plain(value.params) ? value.params : {};
      if (!/^[a-z0-9][a-z0-9-]{0,59}$/u.test(slug) || !code || !title || (value.kind !== 'sql' && value.kind !== 'python')) continue;
      const body = code.replace(/D = str\(PARAMS.get\("domain"\) or "[^"]+"\)/u, '');
      const scoped = (Object.hasOwn(params, 'domain') && /:domain\b|PARAMS(?:\.get\(|\[)\s*["']domain["']|\bD\b/u.test(body)) ||
        /:home\b|PARAMS(?:\.get\(|\[)\s*["']home["']/u.test(body);
      const builtin = value.kind === 'python' ? marketBuiltin(slug, code) : undefined;
      analyses.push({ id: 'analysis-' + slug, title, question: bounded(value.question, 1000), kind: builtin ? 'builtin' : value.kind,
        ...(builtin && { builtin }), code, scoped, params,
        ...(plain(value.chart) && { chart: value.chart }), ...(plain(value.requires) && { requires: value.requires }) });
    } else if ((key === 'meta:dashboard' || key.startsWith('meta:dashboard:')) && plain(value)) {
      const id = key === 'meta:dashboard' ? '' : home(key.slice('meta:dashboard:'.length));
      if (key !== 'meta:dashboard' && !id) continue;
      layouts[id] = { order: strings(value.order).map(slug => 'analysis-' + slug), hidden: strings(value.hidden).map(slug => 'analysis-' + slug) };
    }
  }
  const directories = ['library/skills', 'skills', ...domains.filter(({ id }) => /^[a-z0-9-]+$/u.test(id))
    .map(({ id }) => 'applications/' + id + '/skills')];
  for (const directory of directories) {
    for (const entry of folder.list(directory, true).filter(item => item.isDirectory()).slice(0, 100)) {
      const key = directory + '/' + entry.name;
      if (active.has(key) || skills.size >= 100 || !/^[a-z0-9-]+$/u.test(entry.name)) continue;
      const latest = folder.list(key).filter(item => item.isFile()).map(({ name }) => {
        const path = key + '/' + name;
        return { path, version: Number(skillPath.exec(path)?.[2] ?? 0) };
      }).filter(({ version }) => version).sort((a, b) => b.version - a.version)[0];
      if (latest) skill(latest.path);
    }
  }
  return { domains, skills: [...skills.values()], questions: [...questions.values()], analyses, layouts };
}

export function availableSkills(packs: DomainPacks | undefined, domain: string, template?: BiSchemaTemplate, authored?: Skill) {
  const builtin: Skill = { id: '', label: '', appliesTo: [], cardTypes: [], instructions: [
    'Extract distinct, named entities that match the requested card type and field rules.',
    'Quote the original passage for each value. Use schema aliases and normalized numbers or dates when the passage states them.',
    'For narrative fields, link an exact passage that supports the synthesis. For assessment fields, follow the schema values and omit the quote if it does not help explain the assessment.',
    'Omit fields the passage cannot support. Skip promotional filler and repeated mentions that add no evidence.',
  ].join('\n') };
  const folder = 'applications/' + domain + '/sources';
  return [builtin, ...[...(authored ? [authored] : []), ...(packs?.skills ?? [])].filter(skill => (!skill.home || skill.home === domain) &&
    (!skill.appliesTo.length || skill.appliesTo.some(prefix => folder === prefix || folder.startsWith(prefix + '/'))) &&
    (!skill.cardTypes.length || Boolean(template && skill.cardTypes.includes(template.cardType))))];
}

const starterViews: Analysis[] = [
  { id: 'analysis-recent-signals', title: 'Recent signals', question: 'What recent signals have supporting evidence?' },
  { id: 'analysis-funnel', title: 'Opportunity funnel by stage', question: 'Which opportunity stages are represented?' },
  { id: 'analysis-trend-priority', title: 'Trend priority', question: 'Which trends have the highest measurement impact and fit?' },
  { id: 'analysis-evidence-coverage', title: 'Evidence coverage by card type', question: 'Which types have source-backed cards?' },
].map(view => ({ ...view, kind: 'builtin', builtin: view.id.slice('analysis-'.length), code: '', params: {}, scoped: true }));

function marketBuiltin(slug: string, code: string) {
  const shared = code.startsWith("# The bi-market-default pack's shared helpers");
  if (!shared) return;
  // Match stock AEP definitions by a fingerprint of the original section. The
  // export can carry schema-specific prelude values. OEP never runs its Python.
  const section = stockSections.get(slug);
  const normalized = code.replaceAll('\r\n', '\n').trimEnd();
  return section && sha256(normalized.slice(-section[0])) === section[1] ? slug : undefined;
}

const stockSections = new Map<string, [number, string]>([
  // The shared prelude fills schema-dependent values. These sections are unchanged.
  ['recent-signals', [705, '3986085a77c65353788859dc1d8e5da8052f8d7a2389ea52f440081360bda9e0']],
  ['funnel', [492, '6a1309e44991f7d580738875da462439236ac6cdb14dbbed93998e0d7477b8c0']],
  ['trend-priority', [780, '68c22efee3a649679d408dce3e8836b3139f81945cd495cfea0f4288d47f8ec4']],
]);

export function domainPanels(packs: DomainPacks | undefined, domain: string, authored: Analysis[] = []) {
  const layout = packs?.layouts[domain];
  const hidden = new Set(layout?.hidden ?? []);
  const imported = (packs?.analyses ?? []).filter(item => !domain || item.scoped || layout?.order.includes(item.id));
  const available = imported.length ? imported : domain ? starterViews : [];
  const byId = new Map([...available, ...authored].map(item => [item.id, item]));
  const order = [...new Set([...(layout?.order ?? []), ...available.map(item => item.id)])];
  return { available: [...byId.values()], visible: order.filter(id => byId.has(id) && !hidden.has(id)) };
}

export function domainQuestions(packs: DomainPacks | undefined, domain: Domain | undefined) {
  const sets = new Map<string, PipelineSettings['testing']>();
  const entries = packs?.questions ?? [];
  for (const entry of entries.filter(set => set.home === (domain?.id ?? ''))) {
    sets.set(entry.name, { ...defaults.testing, name: entry.name, questions: entry.questions });
  }
  if (domain && !sets.size) {
    const name = domain.label.slice(0, 73).toWellFormed() + ' · BI';
    const questions: Question[] = [{ question: starterViews.at(-1)!.question, expect: null, check: 'coverage' }];
    sets.set(name, { ...defaults.testing, name, questions });
  }
  return sets;
}

export function applicationHomes(folder: RepositoryFolder) {
  return domainList(folder.list('applications', true).filter(entry => entry.isDirectory() && /^[a-z0-9-]+$/u.test(entry.name))
    .map(({ name }) => name));
}
