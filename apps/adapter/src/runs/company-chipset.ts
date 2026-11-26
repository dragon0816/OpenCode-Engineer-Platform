// Ported from dragon0816/agentic-engineering-platform src/capabilities/chipset_report,
// used with the rights holder's permission.
import { badCompanyInput, hash, record, rows, string, type CompanyConnectors, type RecordValue } from './company-connectors.ts';

const normalize = (value: string) => value.normalize('NFKC').trim().toLowerCase().replace(/\s+/g, ' ');
const escape = (value: string) => value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
const words = (value: unknown) => rows(value ?? [], 200, item => string(item, 120).trim()).filter(Boolean);
const section = (value: unknown) => record(value ?? {});
const pairs = (value: unknown) => new Map(Object.entries(section(value)).map(([name, item]) => [normalize(name), string(item, 120)]));
const pattern = (value: unknown) => new RegExp(string(value, 150), 'i');
const clean = (value: unknown) => string(value ?? '', 2000).trim();
const matchKey = (value: string) => normalize(value).replace(/[^\p{L}\p{N}+]/gu, '');
type SourceRow = ReturnType<typeof sourceRow>;

function sourceRow(value: unknown) {
  const row = record(value);
  const fields = ['opp_id', 'brand', 'mfg', 'project_name', 'chipset_models', 'end_products', 'purpose', 'units', 'schedule', 'priority', 'status'] as const;
  return Object.fromEntries(fields.map(key => [key, typeof row[key] === 'number' ? String(row[key]) : clean(row[key])])) as
    Record<typeof fields[number], string>;
}

function sourceKey(row: SourceRow) {
  const opp = normalize(row.opp_id);
  return opp && !['n/a', 'na', 'tbd', 'tbc', '-'].includes(opp) ? 'opp:' + opp :
    'row:' + [row.brand, row.mfg, row.project_name].map(normalize).join('|');
}

function sourceChanges(previous: Map<string, SourceRow> | undefined, current: Map<string, SourceRow>) {
  if (!previous) return { firstRun: true, added: [], removed: [], changed: [], criticalCount: 0 };
  const added = [...current.keys()].filter(key => !previous.has(key));
  const removed = [...previous.keys()].filter(key => !current.has(key));
  const changed = [...current].flatMap(([key, row]) => {
    const prior = previous.get(key);
    if (!prior) return [];
    return (Object.keys(row) as (keyof SourceRow)[]).filter(field => normalize(prior[field]) !== normalize(row[field]))
      .map(field => ({ key, field, before: prior[field], after: row[field],
        critical: ['chipset_models', 'end_products', 'purpose'].includes(field) }));
  });
  return { firstRun: false, added, removed, changed, criticalCount: changed.filter(item => item.critical).length };
}

function ruleMap(value: unknown) {
  try {
    const config = record(value);
    const allowed = ['version', 'split', 'vendors', 'chipsetAliases', 'technology', 'brand', 'mfg', 'priority', 'status', 'dri', 'output'];
    if (Object.keys(config).some(key => !key.startsWith('_') && !allowed.includes(key))) throw badCompanyInput();
    const split = section(config.split);
    const vendor = section(config.vendors);
    const tech = record(config.technology);
    const status = section(config.status);
    const priority = section(config.priority);
    const dri = section(config.dri);
    const output = section(config.output);
    const canonical = words(tech.canonical);
    if (!canonical.length || new Set(canonical).size !== canonical.length) throw badCompanyInput();
    const known = (items: string[]) => {
      if (items.some(item => !canonical.includes(item))) throw badCompanyInput();
      return items;
    };
    return {
      alternatives: words(split.alternativeSeparators ?? ['/', ',']),
      groups: words(split.groupSeparators ?? [',']),
      compositions: words(split.compositionSeparators ?? ['+']),
      noise: new Set(words(split.noiseTokens ?? ['-', 'n/a', 'tbd']).map(normalize)),
      fillers: words(split.fillerWords).map(escape),
      multiplicity: pattern(split.multiplicitySuffix ?? '\\s*[*x]\\s*\\d+\\s*$'),
      dropPlaceholders: split.dropPlaceholders !== false,
      dropVendorOnly: split.dropVendorOnly !== false,
      vendorNames: pairs(vendor.nameTokens),
      vendorOrder: words(vendor.canonicalOrder),
      vendorPrefixes: rows(vendor.prefixRules ?? [], 100, item => {
        const entry = record(item);
        return { pattern: pattern(entry.pattern), vendor: string(entry.vendor, 120) };
      }),
      aliases: rows(config.chipsetAliases ?? [], 100, item => {
        const entry = record(item);
        return { pattern: pattern(entry.pattern), replace: string(entry.replace, 120).replace(/\\(\d+)/g, '$$$1') };
      }),
      canonical,
      unresolved: string(tech.unresolved ?? 'TBD', 120),
      keywords: Object.entries(section(tech.keywords)).map(([name, values]) => ({
        name: known([name])[0],
        patterns: words(values).map(word => new RegExp('(?:^|[^a-z0-9])' +
          word.split(/[ -]+/u).map(escape).join('[ -]?') + '(?:$|[^a-z0-9])', 'i')),
      })),
      chipsetTech: rows(tech.chipsetRules ?? [], 100, item => {
        const entry = record(item);
        return { pattern: pattern(entry.pattern), technologies: known(words(entry.technologies)) };
      }),
      excluded: new Set(words(status.excludeByDefault ?? ['lost']).map(normalize)),
      status: string(status.newRowStatus ?? 'Not Start', 120),
      priority: pairs(priority.map),
      priorityRank: section(priority.rank),
      unknownPriority: string(priority.unknown ?? '', 120),
      driByTech: pairs(dri.byTechnology), driByVendor: pairs(dri.byVendor), driFallback: string(dri.fallback ?? 'TBD', 120),
      brand: pairs(section(config.brand).aliases), manufacturer: pairs(section(config.mfg).aliases),
      watch: words(output.watchFields ?? ['schedule', 'units']),
    };
  } catch { throw badCompanyInput(); }
}

function splitModels(value: string, separators: string[]) {
  const parts: string[] = [];
  let start = 0;
  let nested = 0;
  for (let index = 0; index < value.length; index++) {
    if ('(['.includes(value[index])) nested++;
    if (')]'.includes(value[index])) nested = Math.max(0, nested - 1);
    const separator = !nested && separators.find(item => value.startsWith(item, index));
    if (separator) {
      parts.push(value.slice(start, index));
      index += separator.length - 1;
      start = index + 1;
    }
  }
  return [...parts, value.slice(start)].map(item => item.trim()).filter(Boolean);
}

function sourceMap(value: unknown, limit: number) {
  const byKey = new Map<string, SourceRow>();
  for (const row of rows(value, limit, sourceRow)) if (!byKey.has(sourceKey(row))) byKey.set(sourceKey(row), row);
  return byKey;
}

export async function prepareChipset(connectors: CompanyConnectors, loadMap: (profile: string) => unknown,
  profile: string, input: RecordValue, signal: AbortSignal) {
  const limit = input.max_rows ?? 100;
  if (typeof limit !== 'number' || !Number.isInteger(limit) || limit < 1 || limit > 500) throw badCompanyInput();
  const map = loadMap(profile);
  const rules = ruleMap(map);
  const snapshot = record(await connectors.read('chipset.snapshot', profile, { limit }, signal));
  const revision = string(snapshot.revision, 256);
  const targetSheet = string(snapshot.targetSheet, 31);
  const sheet = string(snapshot.sheet, 31);
  if (!revision || !targetSheet || !sheet || normalize(sheet) === normalize(targetSheet) ||
      /[\\/*?:\[\]]/.test(sheet + targetSheet) || typeof snapshot.capped !== 'boolean') throw badCompanyInput();
  const projects = rows(snapshot.rows, limit, sourceRow);
  const changes = sourceChanges(snapshot.previous === undefined ? undefined : sourceMap(snapshot.previous, 500), sourceMap(projects, limit));
  const existing = rows(snapshot.existing ?? [], 1000, item => {
    const row = record(item);
    return { key: matchKey(clean(row.chipset)), technology: clean(row.technology), status: clean(row.status), watch: section(row.watch) };
  });
  const grouped = new Map<string, { chipset: string; technology: string; vendor: string; projects: Map<string, SourceRow> }>();
  const dropped: { project: string; model: string }[] = [];
  let included = 0;
  for (const row of projects) {
    if (rules.excluded.has(normalize(row.status))) continue;
    included++;
    const keywords = (value: string) => rules.keywords.filter(entry => entry.patterns.some(item => item.test(value))).map(item => item.name);
    for (const token of splitModels(row.chipset_models, ['\n', ...rules.alternatives, ...rules.groups])) {
      const hinted = keywords(token.match(/\([^)]*\)|^[^:]+:/g)?.join(' ') ?? '');
      let model = token.replace(/\(([^)]*)\)/g, (match, content: string) => keywords(content).length ? '' : match)
        .replace(/^[^:]+:\s*/u, match => keywords(match).length ? '' : match).replace(rules.multiplicity, '').trim();
      if (rules.fillers.length) model = model.replace(new RegExp('\\s+(?:' + rules.fillers.join('|') + ')$', 'i'), '');
      for (const alias of rules.aliases) model = model.replace(alias.pattern, alias.replace);
      const vendorWord = [...rules.vendorNames].find(([name]) => normalize(model).startsWith(name + ' ') || normalize(model) === name);
      const modelWithoutVendor = vendorWord ? model.slice(vendorWord[0].length).trim() : model;
      if (!model || rules.dropPlaceholders && rules.noise.has(normalize(model)) || rules.dropVendorOnly && !modelWithoutVendor) {
        dropped.push({ project: row.project_name, model: token });
        continue;
      }
      const chipset = splitModels(model, rules.compositions).join(' + ') || model;
      const identity = matchKey(modelWithoutVendor);
      if (!identity) continue;
      const vendor = vendorWord?.[1] ?? rules.vendorPrefixes.find(entry => entry.pattern.test(modelWithoutVendor))?.vendor ?? '';
      const fromModel = rules.chipsetTech.filter(entry => entry.pattern.test(modelWithoutVendor)).flatMap(entry => entry.technologies);
      const technologies = [hinted, fromModel, keywords([row.end_products, row.purpose, row.project_name].join(' '))].find(value => value.length);
      for (const technology of technologies ? rules.canonical.filter(item => technologies.includes(item)) : [rules.unresolved]) {
        const key = JSON.stringify([identity, technology]);
        const group = grouped.get(key) ?? { chipset, technology, vendor, projects: new Map() };
        group.projects.set(sourceKey(row), row);
        grouped.set(key, group);
      }
    }
  }
  const rank = (priority: string) => Number(rules.priorityRank[priority] ?? Number.MAX_SAFE_INTEGER);
  const vendorRank = (vendor: string) => (rules.vendorOrder.indexOf(vendor) + 1 || rules.vendorOrder.length + 1);
  const output = [...grouped].map(([key, group]) => {
    const identity = (JSON.parse(key) as string[])[0];
    const prior = existing.find(item => item.key === identity && item.technology === group.technology);
    const other = existing.some(item => item.key === identity);
    const partial = existing.some(item => item.key.split('+').includes(identity) || identity.split('+').includes(item.key));
    const match = prior ? 'tracked' : other ? 'tracked-other-tech' : partial ? 'partial' : 'new';
    const entries = [...group.projects.values()];
    const companies = (field: 'brand' | 'mfg', aliases: Map<string, string>) => [...new Set(entries.flatMap(row =>
      row[field].split(/[\n;,]/u).map(item => aliases.get(normalize(item)) ?? item.trim()).filter(Boolean)))];
    const priority = entries.map(row => rules.priority.get(normalize(row.priority)) ?? rules.unknownPriority).sort((a, b) => rank(a) - rank(b))[0];
    const units = entries.map(row => row.units.replace(/,/g, '')).filter(item => /^\d+(?:\.\d+)?$/.test(item))
      .reduce((sum, item) => sum + Number(item), 0);
    const schedule = entries.map(row => row.schedule).filter(Boolean).sort((a, b) =>
      (Date.parse(a) || Number.MAX_SAFE_INTEGER) - (Date.parse(b) || Number.MAX_SAFE_INTEGER))[0] ?? '';
    const { projects: _projects, ...metadata } = group;
    const watch = { schedule, units };
    return { ...metadata, match, status: prior?.status || rules.status, priority, units, schedule,
      watchedChanges: prior ? rules.watch.filter(key => Object.hasOwn(watch, key) && Object.hasOwn(prior.watch, key) &&
        String(prior.watch[key]) !== String(watch[key as keyof typeof watch])) : [],
      dri: rules.driByTech.get(normalize(group.technology)) ?? rules.driByVendor.get(normalize(group.vendor)) ?? rules.driFallback,
      brands: companies('brand', rules.brand), manufacturers: companies('mfg', rules.manufacturer),
      projects: entries.map(row => ({ id: row.opp_id, name: row.project_name })) };
  }).sort((a, b) => vendorRank(a.vendor) - vendorRank(b.vendor) || a.chipset.localeCompare(b.chipset) ||
    rules.canonical.indexOf(a.technology) - rules.canonical.indexOf(b.technology));
  const summary = { targetSheet, sheet, projects: projects.length, included, rowsGenerated: output.length, dropped: dropped.length,
    unresolved: output.filter(row => row.technology === rules.unresolved).length, capped: snapshot.capped,
    sourceChanges: { firstRun: changes.firstRun, added: changes.added.length, removed: changes.removed.length,
      changed: changes.changed.length, critical: changes.criticalCount } };
  const warnings = [...(snapshot.capped ? ['source-row-limit'] : []), ...(dropped.length ? ['dropped-models'] : []),
    ...(summary.unresolved ? ['unresolved-technology'] : [])];
  return { summary, review: { ...summary, warnings, rows: output, changes, dropped },
    mutation: { revision, targetSheet, sheet, rows: output, sourceSnapshot: [...sourceMap(projects, limit).values()],
      rulesDigest: hash(map) }, complete: !snapshot.capped };
}
