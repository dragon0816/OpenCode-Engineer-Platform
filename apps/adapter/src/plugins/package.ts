import { createHash } from 'node:crypto';
import semver from 'semver';
import { workflowRef } from '../runs/capability-library.ts';
import { fileLimit, manifestLimit, payloadPath, readArchive, requirePlugin } from './zip.ts';

export const pluginID = /^[a-z][a-z\d-]{0,29}(?:\.[a-z][a-z\d-]{0,29}){1,3}$/;
export const digestPattern = /^[a-f\d]{64}$/;
export const sha256 = (bytes: Uint8Array) => createHash('sha256').update(bytes).digest('hex');
export const compatibleWith = (oepVersion: string, range: string) => semver.satisfies(oepVersion, range);

export function strictJSON(bytes: Uint8Array): unknown {
  let source: string;
  let parsed: unknown;
  try {
    source = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(bytes);
    parsed = JSON.parse(source);
  } catch { requirePlugin(false); }
  const levels: (Set<string> | null)[] = [];
  // JSON.parse checks grammar first. Quoted tokens include their escaped delimiters.
  for (const token of source.matchAll(/"(?:[^"\\]|\\.)*"\s*:?|[{}\[\]]/g)) {
    const value = token[0];
    if (value === '{') levels.push(new Set());
    else if (value === '[') levels.push(null);
    else if (value === '}' || value === ']') levels.pop();
    else if (value.endsWith(':')) {
      const key = JSON.parse(value.slice(0, -1)) as string;
      const fields = levels.at(-1);
      requirePlugin(fields && !fields.has(key));
      fields.add(key);
    }
  }
  return parsed;
}

function object(value: unknown, required: readonly string[], optional: readonly string[] = []) {
  requirePlugin(value && typeof value === 'object' && !Array.isArray(value));
  const record = value as Record<string, unknown>;
  requirePlugin(required.every((key) => Object.hasOwn(record, key)) &&
    Object.keys(record).every((key) => required.includes(key) || optional.includes(key)));
  return record;
}

function string(value: unknown, limit = 160) {
  requirePlugin(typeof value === 'string' && value.trim() && value.length <= limit && !/[\p{Cc}\p{Cf}\p{Cs}]/u.test(value));
  return value;
}

function array<T>(value: unknown, parse: (item: unknown) => T, limit = 32) {
  requirePlugin(Array.isArray(value) && value.length <= limit);
  return value.map(parse);
}

function unique(values: readonly string[]) { requirePlugin(new Set(values).size === values.length); }

export function version(value: unknown) {
  const text = string(value, 64);
  requirePlugin(/^\d+\.\d+\.\d+(?:-[a-z\d.-]+)?(?:\+[a-z\d.-]+)?$/i.test(text) && semver.valid(text));
  return text;
}

const keyPattern = /^[a-z][a-z\d]*(?:[.-][a-z\d]+)*$/;
const messageKey = (value: unknown) => {
  const text = string(value, 80);
  requirePlugin(keyPattern.test(text));
  return text;
};

export const locales = ['zh-TW', 'en'] as const;
type Locale = typeof locales[number];
type Localized = Record<Locale, string>;
export const intakeSources = ['telegram', 'web', 'schedule', 'delegation'] as const;
export const intakeKinds = ['url', 'file', 'text'] as const;
export const intakeByteLimit = 8 * 1024 * 1024;
export type IntakeSource = typeof intakeSources[number];
export type IntakeKind = typeof intakeKinds[number];
type IntakeSelector = { type: 'telegram' | 'delegation'; assistant: string; account?: string } |
  { type: 'web'; page: string } | { type: 'schedule' };
const localized = (value: unknown) => {
  const labels = object(value, locales);
  return { 'zh-TW': string(labels['zh-TW'], 240), en: string(labels.en, 240) };
};
export const operations = ['data.read', 'data.write', 'worker.run', 'review.submit', 'publish.request', 'progress.emit',
  'knowledge.read', 'credentials.use'] as const;
export const categories = ['knowledge-building', 'workflow-automation', 'channels', 'dashboard', 'tools'] as const;
export const dataScopes = ['none', 'plugin-workspace'] as const;
export const modelBrokers = ['none', 'approved-gateway'] as const;
export const sourceBrokers = ['none', 'approved-sources'] as const;
export const eventImportance = ['normal', 'important'] as const;
export const handlerKinds = ['owner', 'assistant', 'skill', 'workflow', 'worker'] as const;
export const knowledgeEditionActivated = 'knowledge.edition.activated';
export const knowledgeBasePattern = /^(?:\*|[\p{L}\p{N}][\p{L}\p{N}._:@/-]{0,191}\*?)$/u;
export const credentialName = /^(?!oep-)[a-z][a-z0-9-]{0,62}$/;
export const networkHost = /^(?:[a-z\d](?:[a-z\d-]{0,61}[a-z\d])?\.)+[a-z](?:[a-z\d-]{0,61}[a-z\d])?$/;
type Operation = typeof operations[number];

function choice<T extends string>(value: unknown, choices: readonly T[]): T {
  requirePlugin(choices.includes(value as T));
  return value as T;
}

type EventHandler = { kind: 'owner' } | { kind: 'worker'; worker: string } | { kind: 'assistant'; assistantId: string } |
  { kind: 'skill'; assistantId: string; skill: string } | { kind: 'workflow'; assistantId: string; workflow: string };

// Application manifests use oep.app/v1. oep.plugin/v1 is the name from before the rename and has the same rules.
// A package's page and intake files use the family of its manifest.
export const manifestFormats = ['oep.app/v1', 'oep.plugin/v1'] as const;
export type ManifestFormat = typeof manifestFormats[number];
const formatFamily = (format: ManifestFormat) => format.slice(0, -'/v1'.length);

export function parseManifest(raw: Buffer) {
  requirePlugin(raw.length <= manifestLimit);
  const manifest = object(strictJSON(raw), ['format', 'id', 'version', 'publisher', 'oepCompatibility',
    'permissions', 'components', 'files'], ['name', 'category', 'events']);
  const format = choice(manifest.format, manifestFormats);
  const family = formatFamily(format);
  const id = string(manifest.id);
  requirePlugin(pluginID.test(id));
  const label = manifest.name === undefined ? undefined : object(manifest.name, locales);
  const name: Localized = label ? { 'zh-TW': string(label['zh-TW']), en: string(label.en) } : { 'zh-TW': id, en: id };
  const category = manifest.category === undefined ? undefined : choice(manifest.category, categories);
  const publisher = string(manifest.publisher);
  const oepCompatibility = string(manifest.oepCompatibility, 256);
  requirePlugin(semver.validRange(oepCompatibility) !== null);
  const files = array(manifest.files, (item) => {
    const row = object(item, ['path', 'size', 'sha256']);
    const path = string(row.path, 200);
    const digest = string(row.sha256, 64);
    requirePlugin(payloadPath(path) && typeof row.size === 'number' && Number.isSafeInteger(row.size) &&
      row.size >= 0 && row.size <= fileLimit && digestPattern.test(digest));
    return { path, size: row.size, sha256: digest };
  }, 256);
  unique(files.map((file) => file.path.toLowerCase()));
  const fileNames = new Set(files.map((file) => file.path));
  const file = (value: unknown, extension: string) => {
    const path = string(value, 200);
    requirePlugin(path.endsWith(extension) && fileNames.has(path));
    return path;
  };
  const componentID = (value: unknown) => {
    const name = string(value);
    requirePlugin(name.startsWith(id + '.') && keyPattern.test(name));
    return name;
  };
  const events = array(manifest.events === undefined ? [] : manifest.events, (value) => {
    const event = object(value, ['type', 'description', 'importance', 'handler'], ['effects']);
    const handler = object(event.handler, ['kind'], ['assistantId', 'skill', 'workflow', 'worker']);
    const type = event.type === knowledgeEditionActivated ? knowledgeEditionActivated : componentID(event.type);
    const kind = choice(handler.kind, handlerKinds);
    let target: EventHandler;
    if (kind === 'owner') {
      object(handler, ['kind']);
      target = { kind };
    } else if (kind === 'worker') {
      object(handler, ['kind', 'worker']);
      requirePlugin(type === knowledgeEditionActivated);
      target = { kind, worker: componentID(handler.worker) };
    } else {
      object(handler, kind === 'assistant' ? ['kind', 'assistantId'] : ['kind', 'assistantId', kind]);
      const assistantId = string(handler.assistantId, 80);
      requirePlugin(/^[a-z\d][a-z\d_-]*$/.test(assistantId));
      if (kind === 'skill') {
        const skill = string(handler.skill, 64);
        requirePlugin(/^[a-z\d]+(?:-[a-z\d]+)*$/.test(skill));
        target = { kind, assistantId, skill };
      } else if (kind === 'workflow') {
        const workflow = string(handler.workflow, 338);
        requirePlugin(workflowRef(workflow) === workflow);
        target = { kind, assistantId, workflow };
      } else target = { kind, assistantId };
    }
    const effects = event.effects === undefined ? undefined : array(event.effects, (value) => {
      const id = string(value, 100);
      requirePlugin(/^(?:files|workbook|(?:workflow|mcp):[a-f0-9]{64})$/.test(id));
      return id;
    }, 32);
    unique(effects ?? []);
    requirePlugin(!effects?.length || kind !== 'owner' && kind !== 'worker');
    return { type, description: localized(event.description),
      importance: choice(event.importance, eventImportance), handler: target,
      ...(effects?.length && { effects }) };
  }, 16);
  unique(events.map(({ type }) => type));
  const requested = object(manifest.permissions, ['operations', 'dataScope', 'workers', 'modelBroker', 'sourceBroker'],
    ['intakeSources', 'knowledgeBases', 'credentialNames', 'outboundHosts']);
  const scopes = (value: unknown, limit: number, pattern: RegExp, count = 32) => {
    const entries = array(value, item => {
      const name = string(item, limit);
      requirePlugin(pattern.test(name));
      return name;
    }, count);
    unique(entries);
    requirePlugin(entries.length > 0);
    return entries;
  };
  const permissions = {
    operations: array(requested.operations, (operation): Operation => choice(operation, operations)),
    dataScope: choice(requested.dataScope, dataScopes),
    workers: array(requested.workers, componentID),
    modelBroker: choice(requested.modelBroker, modelBrokers),
    sourceBroker: choice(requested.sourceBroker, sourceBrokers),
    ...(requested.intakeSources !== undefined && { intakeSources: array(requested.intakeSources, value => choice(value, intakeSources), 4) }),
    ...(requested.knowledgeBases !== undefined && { knowledgeBases: scopes(requested.knowledgeBases, 385, knowledgeBasePattern) }),
    ...(requested.credentialNames !== undefined && { credentialNames: scopes(requested.credentialNames, 63, credentialName, 16) }),
    ...(requested.outboundHosts !== undefined && { outboundHosts: scopes(requested.outboundHosts, 253, networkHost) }),
  };
  unique(permissions.operations);
  unique(permissions.workers);
  unique(permissions.intakeSources ?? []);
  requirePlugin(!permissions.operations.some((op) => op.startsWith('data.')) || permissions.dataScope === 'plugin-workspace');
  requirePlugin(!permissions.knowledgeBases || permissions.operations.includes('knowledge.read'));
  requirePlugin(permissions.operations.includes('credentials.use') === Boolean(permissions.credentialNames));
  requirePlugin(!(permissions.credentialNames || permissions.outboundHosts) || permissions.operations.includes('worker.run'));
  requirePlugin(events.every(({ handler }) => handler.kind !== 'worker' || permissions.workers.includes(handler.worker)));

  const definitions = object(manifest.components, ['skills', 'workflows', 'pythonWorkers', 'dataSchemas',
    'pages', 'panels', 'reviewTypes', 'collections'], ['intake']);
  const entry = (extension: string) => (value: unknown) => {
    const component = object(value, ['id', 'version', 'entry']);
    return { id: componentID(component.id), version: version(component.version), entry: file(component.entry, extension) };
  };
  const view = (value: unknown) => {
    const component = object(value, ['id', 'version', 'entry', 'titleKey', 'strings']);
    const strings = object(component.strings, locales);
    return { id: componentID(component.id), version: version(component.version), entry: file(component.entry, '.json'),
      titleKey: messageKey(component.titleKey), strings: { 'zh-TW': file(strings['zh-TW'], '.json'), en: file(strings.en, '.json') } };
  };
  const components = {
    skills: array(definitions.skills, entry('.json')),
    workflows: array(definitions.workflows, entry('.json')),
    pythonWorkers: array(definitions.pythonWorkers, (value) => {
      const worker = object(value, ['id', 'version', 'entry'], ['dependencies', 'timeoutMs']);
      const dependencies = array(worker.dependencies ?? [], (value) => {
        const dependency = object(value, ['distribution', 'module']);
        const distribution = string(dependency.distribution, 80);
        const module = string(dependency.module, 80);
        requirePlugin(/^[a-z\d][a-z\d_.-]*$/i.test(distribution) && /^[a-z_][a-z\d_]*$/i.test(module));
        return { distribution, module };
      }, 16);
      unique(dependencies.map(({ distribution }) => distribution.toLowerCase().replace(/[._-]+/g, '-')));
      const timeoutMs = worker.timeoutMs ?? 120_000;
      requirePlugin(typeof timeoutMs === 'number' && Number.isSafeInteger(timeoutMs) && timeoutMs >= 1_000 && timeoutMs <= 600_000);
      return { ...entry('.py')({ id: worker.id, version: worker.version, entry: worker.entry }), dependencies, timeoutMs };
    }),
    dataSchemas: array(definitions.dataSchemas, entry('.json')),
    pages: array(definitions.pages, view),
    panels: array(definitions.panels, view),
    reviewTypes: array(definitions.reviewTypes, (value) => {
      const item = object(value, ['id', 'version', 'schema']);
      return { id: componentID(item.id), version: version(item.version), schema: componentID(item.schema) };
    }),
    collections: array(definitions.collections, (value) => {
      const item = object(value, ['id', 'version', 'schema', 'uniqueKey', 'readScope', 'writeScope', 'requiresReview']);
      requirePlugin(typeof item.requiresReview === 'boolean');
      return { id: componentID(item.id), version: version(item.version), schema: componentID(item.schema),
        uniqueKey: messageKey(item.uniqueKey), readScope: choice(item.readScope, ['plugin-workspace']),
        writeScope: choice(item.writeScope, ['plugin-workspace']), requiresReview: item.requiresReview };
    }),
    intake: array(definitions.intake === undefined ? [] : definitions.intake, value => {
      const rule = object(value, ['format', 'id', 'description', 'sources', 'match', 'handler'], ['settings', 'priority', 'default']);
      requirePlugin(rule.format === family + '.intake/v1');
      const selectors = array(rule.sources, (value): IntakeSelector => {
        const selector = object(value, ['type'], ['assistant', 'account', 'page']);
        const type = choice(selector.type, intakeSources);
        requirePlugin(permissions.intakeSources?.includes(type));
        if (type === 'web') return { type, page: componentID(object(value, ['type', 'page']).page) };
        if (type === 'schedule') { object(value, ['type']); return { type }; }
        object(value, ['type', 'assistant'], type === 'telegram' ? ['account'] : []);
        const assistant = string(selector.assistant, 80);
        requirePlugin(/^[a-z][a-z\d-]*$/.test(assistant) && (assistant !== 'bi' || id === 'oep.bi-knowledge'));
        const account = selector.account === undefined ? undefined : string(selector.account, 100);
        requirePlugin(account === undefined || /^telegram-[a-z\d-]+$/.test(account));
        return { type, assistant, ...(account && { account }) };
      }, 12);
      requirePlugin(selectors.length > 0);
      unique(selectors.map(selector => JSON.stringify(selector)));
      requirePlugin(permissions.sourceBroker === 'approved-sources' && permissions.operations.includes('worker.run'));
      const match = object(rule.match, ['kinds'], ['schemes', 'hosts', 'extensions', 'mimeTypes', 'maxBytes']);
      const kinds = array(match.kinds, value => choice(value, intakeKinds), 3);
      requirePlugin(kinds.length > 0);
      unique(kinds);
      function patterns(value: unknown, kind: IntakeKind, pattern: RegExp) {
        if (value === undefined) return;
        const values = array(value, item => string(item, 150), 24);
        requirePlugin(kinds.includes(kind) && values.length > 0 && values.every(item => pattern.test(item)));
        unique(values);
        return values;
      }
      const maxBytes = match.maxBytes;
      requirePlugin(maxBytes === undefined || typeof maxBytes === 'number' && Number.isSafeInteger(maxBytes) &&
        maxBytes >= 1 && maxBytes <= intakeByteLimit);
      const handler = object(rule.handler, ['worker'], ['pipeline']);
      const worker = componentID(handler.worker);
      const pipeline = handler.pipeline === undefined ? undefined : choice(handler.pipeline, ['bi'] as const);
      requirePlugin(permissions.workers.includes(worker) && (!pipeline || id === 'oep.bi-knowledge' &&
        worker === 'oep.bi-knowledge.document'));
      const settings = array(rule.settings === undefined ? [] : rule.settings, value => {
        const setting = object(value, ['key', 'label', 'required'], ['default']);
        requirePlugin(typeof setting.required === 'boolean');
        return { key: messageKey(setting.key), label: localized(setting.label), required: setting.required,
          default: setting.default === undefined ? undefined : string(setting.default, 240) };
      }, 12);
      unique(settings.map(setting => setting.key));
      const priority = rule.priority === undefined ? 0 : rule.priority;
      requirePlugin(typeof priority === 'number' && Number.isInteger(priority) && priority >= -1000 && priority <= 1000);
      requirePlugin(rule.default === undefined || typeof rule.default === 'boolean');
      return { format: rule.format, id: componentID(rule.id), description: localized(rule.description), sources: selectors,
        match: { kinds, schemes: patterns(match.schemes, 'url', /^https?$/),
          hosts: patterns(match.hosts, 'url', /^(?:\*\.)?(?:[a-z\d](?:[a-z\d-]{0,61}[a-z\d])?\.)+[a-z](?:[a-z\d-]{0,61}[a-z\d])?$/),
          extensions: patterns(match.extensions, 'file', /^\.[a-z\d]{1,16}$/),
          mimeTypes: patterns(match.mimeTypes, 'file', /^[a-z\d][a-z\d.+-]*\/[a-z\d][a-z\d.+-]*$/), maxBytes },
        handler: { worker, pipeline }, settings, priority, default: rule.default === true };
    }, 16),
  };
  unique(Object.values(components).flat().map((item) => item.id));
  requirePlugin(permissions.workers.every((worker) => components.pythonWorkers.some(({ id }) => id === worker)) &&
    (permissions.operations.includes('worker.run') === (permissions.workers.length > 0)) &&
    components.pythonWorkers.every(({ id }) => permissions.workers.includes(id)) &&
    (components.collections.length === 0 || permissions.operations.includes('data.read') && permissions.operations.includes('data.write')) &&
    (components.reviewTypes.length === 0 || permissions.operations.includes('review.submit')) &&
    components.intake.every(rule => rule.sources.every(selector => selector.type !== 'web' ||
      components.pages.some(page => page.id === selector.page))) &&
    [...components.reviewTypes, ...components.collections].every(({ schema }) => components.dataSchemas.some(({ id }) => id === schema)));
  return { format, id, version: version(manifest.version), name, category, publisher, oepCompatibility, permissions, components, files, events };
}

export type PluginManifest = ReturnType<typeof parseManifest>;
export type IntakeRule = PluginManifest['components']['intake'][number];
export type PluginEvent = PluginManifest['events'][number];
type View = { id: string; title: Localized; paragraphs: Localized[];
  settings?: true;
  actions?: { worker: string; label: Localized; panel?: string; reviewType?: string }[] };

function readViews(manifest: PluginManifest, payload: ReadonlyMap<string, Buffer>) {
  const views: View[] = [];
  const json = (path: string) => {
    const bytes = payload.get('payload/' + path);
    requirePlugin(bytes && bytes.length <= manifestLimit);
    return strictJSON(bytes);
  };
  for (const component of [...manifest.components.pages, ...manifest.components.panels]) {
    const page = object(json(component.entry), ['format', 'paragraphs'], ['actions', 'settings']);
    requirePlugin(page.format === formatFamily(manifest.format) + '.page/v1');
    const settings = page.settings;
    requirePlugin(settings === undefined || settings === true && manifest.components.pages.some(({ id }) => id === component.id) &&
      manifest.permissions.operations.includes('data.read') && manifest.permissions.operations.includes('data.write'));
    const keys = array(page.paragraphs, messageKey, 16);
    const actions = array(page.actions ?? [], (value) => {
      const action = object(value, ['worker', 'labelKey'], ['panel', 'reviewType']);
      const worker = string(action.worker);
      const panel = action.panel === undefined ? undefined : string(action.panel);
      const reviewType = action.reviewType === undefined ? undefined : string(action.reviewType);
      requirePlugin(manifest.components.pages.some(({ id }) => id === component.id) &&
        manifest.permissions.workers.includes(worker) &&
        (panel === undefined || manifest.components.panels.some(({ id }) => id === panel)) &&
        (reviewType === undefined || manifest.components.reviewTypes.some(({ id }) => id === reviewType)));
      return { worker, labelKey: messageKey(action.labelKey), panel, reviewType };
    }, 8);
    const catalogs = locales.map((language) => object(json(component.strings[language]),
      [...new Set([component.titleKey, ...keys, ...actions.map(({ labelKey }) => labelKey)])]));
    const label = (key: string): Localized => ({ 'zh-TW': string(catalogs[0][key], 2000), en: string(catalogs[1][key], 2000) });
    views.push({ id: component.id, title: label(component.titleKey), paragraphs: keys.map(label),
      ...(settings && { settings }),
      ...(actions.length ? { actions: actions.map(({ labelKey, ...action }) => ({ ...action, label: label(labelKey) })) } : {}) });
  }
  for (const component of [...manifest.components.dataSchemas, ...manifest.components.skills, ...manifest.components.workflows]) {
    const value = json(component.entry);
    requirePlugin(value && typeof value === 'object' && !Array.isArray(value));
  }
  return views;
}

export function verifyPackage(bytes: Buffer) {
  const entries = readArchive(bytes);
  const raw = entries.get('manifest.json');
  requirePlugin(raw);
  const manifest = parseManifest(raw);
  // manifest.sig is a reserved optional ZIP member with no effect on v1 admission.
  requirePlugin(entries.size === manifest.files.length + 1 + Number(entries.has('manifest.sig')));
  for (const file of manifest.files) {
    const bytes = entries.get('payload/' + file.path);
    requirePlugin(bytes?.length === file.size && sha256(bytes) === file.sha256, 'digest-mismatch');
    if (manifest.components.pythonWorkers.length) {
      requirePlugin(!/\.(?:pyd|dll|exe|com|sys|ocx|so|dylib|whl|pyc|pth|zip)$/i.test(file.path) &&
        !(bytes[0] === 0x4d && bytes[1] === 0x5a && bytes.length >= 64 &&
          bytes.readUInt32LE(60) <= bytes.length - 4 && bytes.readUInt32LE(bytes.readUInt32LE(60)) === 0x4550));
    }
  }
  const views = readViews(manifest, entries);
  return { manifest, digest: sha256(bytes), views, bytes, payload: entries };
}

export type VerifiedPlugin = ReturnType<typeof verifyPackage>;
