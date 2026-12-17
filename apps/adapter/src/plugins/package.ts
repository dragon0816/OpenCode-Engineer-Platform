import { createHash } from 'node:crypto';
import semver from 'semver';
import { workflowRef } from '../runs/capability-library.ts';
import { fileLimit, manifestLimit, payloadPath, PluginError, readArchive, requirePlugin } from './zip.ts';

export const pluginID = /^[a-z][a-z\d-]{0,29}(?:\.[a-z][a-z\d-]{0,29}){1,3}$/;
export const digestPattern = /^[a-f\d]{64}$/;
export const sha256 = (bytes: Uint8Array) => createHash('sha256').update(bytes).digest('hex');
export const compatibleWith = (oepVersion: string, range: string) => semver.satisfies(oepVersion, range);

/**
 * The page bridge this OEP speaks (docs/design/APPLICATION_SELF_CONTAINED_UI.md §2.3, §2.5). A page with a `ui` entry
 * names the bridge versions it needs as a SemVer range; the parser refuses a range this OEP cannot serve.
 */
export const bridgeVersion = '1.0.0';
/** The first OEP release that shows Application page code (owner answers 2026-12-11, §8.1). */
export const uiMinimumOep = '1.0.60';
/** The file types an Application page may ship under ui/, with the exact Content-Type the UI route sends. */
export const uiTypes: Readonly<Record<string, string>> = {
  '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.mjs': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8', '.json': 'application/json; charset=utf-8', '.svg': 'image/svg+xml',
  '.png': 'image/png', '.webp': 'image/webp', '.woff2': 'font/woff2', '.wasm': 'application/wasm',
};
export const uiByteLimit = 8 * 1024 * 1024;

/** The Content-Security-Policy of every file of a page's own code (§2.2). `'self'` is the UI route of that grant. */
export function applicationUiPolicy(workbenchOrigin: string) {
  return ["default-src 'none'", "script-src 'self'", "style-src 'self'", "img-src 'self' blob: data:", "font-src 'self'",
    'worker-src blob:', "connect-src 'none'", 'frame-src blob:', "form-action 'none'", "base-uri 'none'", "object-src 'none'",
    'frame-ancestors ' + workbenchOrigin, 'sandbox allow-scripts allow-forms allow-downloads'].join('; ');
}

export const applicationUiPermissions = 'camera=(), microphone=(), geolocation=(), usb=(), serial=(), hid=(), clipboard-read=(), payment=()';

/** The headers of every file of a page's own code, in OEP and in the SDK preview (apps/app-sdk/src/preview.ts). */
export function applicationUiHeaders(workbenchOrigin: string): Record<string, string> {
  return {
    'Content-Security-Policy': applicationUiPolicy(workbenchOrigin),
    // Not same-site as first designed: the frame's opaque origin makes its own no-cors requests (stylesheets, images)
    // cross-site, and same-site would block them (phase 0 spike, DECISIONS 2026-12-12). The grant in the path still
    // limits who can read the files.
    'Cross-Origin-Resource-Policy': 'cross-origin',
    'Referrer-Policy': 'no-referrer',
    'Permissions-Policy': applicationUiPermissions,
    'X-Content-Type-Options': 'nosniff',
    'Cache-Control': 'no-store',
    // Module scripts and fonts are CORS requests from the frame's opaque origin. They carry no credentials.
    'Access-Control-Allow-Origin': '*',
  };
}

export const uiFolder = 'ui/';
const uiEntryPattern = /^ui\/(?:[a-z\d_-]+\/)*[a-z\d_-][a-z\d_.-]*\.html$/i;
export const uiExtension = (path: string) => /\.[a-z\d]+$/i.exec(path)?.[0].toLowerCase() ?? '';

/** A readable refusal for page code, so the SDK and the install preview say what to fix. */
function refuseUi(detail: string): never {
  const error = new PluginError('invalid-package');
  error.message = 'invalid-package: ' + detail;
  throw error;
}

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
/**
 * The first-party knowledge builders that may run OEP's knowledge inbox (the `bi` Telegram assistant, its schedule and
 * delegation intake, handler pipeline `bi`), each with its document worker. BI Knowledge had it first; Knowledge-Base
 * takes it over from 1.2.9 (DECISIONS 2026-12-16).
 */
export const inboxApplications: Readonly<Record<string, string>> = {
  'oep.bi-knowledge': 'oep.bi-knowledge.document', 'oep.kb-sources': 'oep.kb-sources.document',
};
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
    'pages', 'panels', 'reviewTypes', 'collections'], ['intake', 'agentTools']);
  const entry = (extension: string) => (value: unknown) => {
    const component = object(value, ['id', 'version', 'entry']);
    return { id: componentID(component.id), version: version(component.version), entry: file(component.entry, extension) };
  };
  const view = (withUi: boolean) => (value: unknown) => {
    const component = object(value, ['id', 'version', 'entry', 'titleKey', 'strings'], withUi ? ['ui'] : []);
    const strings = object(component.strings, locales);
    return { id: componentID(component.id), version: version(component.version), entry: file(component.entry, '.json'),
      titleKey: messageKey(component.titleKey), strings: { 'zh-TW': file(strings['zh-TW'], '.json'), en: file(strings.en, '.json') },
      ...(component.ui !== undefined && { ui: pageUi(component.ui) }) };
  };
  // Page code (§2.2): only in oep.app/v1 manifests, only for packages that refuse every OEP before 1.0.60 except the
  // 0.0.0 development build, and only for a bridge range this OEP serves.
  const pageUi = (value: unknown) => {
    if (format !== 'oep.app/v1') refuseUi('a page ui entry needs the oep.app/v1 manifest format');
    const ui = object(value, ['entry', 'bridge'], ['minHeight']);
    const entry = string(ui.entry, 200);
    if (!uiEntryPattern.test(entry) || !fileNames.has(entry)) refuseUi('ui.entry must name an .html file under ui/ listed in files');
    const bridge = string(ui.bridge, 64);
    if (semver.validRange(bridge) === null) refuseUi('ui.bridge must be a SemVer range such as ^1.0');
    if (!semver.satisfies(bridgeVersion, bridge)) {
      const error = new PluginError('bridge-unsupported');
      error.message = `bridge-unsupported: this OEP serves page bridge ${bridgeVersion}, the page needs ${bridge}`;
      throw error;
    }
    if (semver.intersects(oepCompatibility, '>0.0.0 <' + uiMinimumOep)) {
      refuseUi(`a package with page code must declare oepCompatibility >=${uiMinimumOep} (older OEP releases cannot show it)`);
    }
    const minHeight = ui.minHeight ?? 480;
    requirePlugin(typeof minHeight === 'number' && Number.isInteger(minHeight) && minHeight >= 200 && minHeight <= 4000);
    return { entry, bridge, minHeight };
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
    pages: array(definitions.pages, view(true)),
    panels: array(definitions.panels, view(false)),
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
        requirePlugin(/^[a-z][a-z\d-]*$/.test(assistant) && (assistant !== 'bi' || Object.hasOwn(inboxApplications, id)));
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
      requirePlugin(permissions.workers.includes(worker) && (!pipeline || Object.hasOwn(inboxApplications, id) &&
        worker === inboxApplications[id]));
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
  const agentTools = definitions.agentTools === undefined ? [] : parseAgentTools(definitions.agentTools, format, permissions);
  requirePlugin(permissions.workers.every((worker) => components.pythonWorkers.some(({ id }) => id === worker)) &&
    (permissions.operations.includes('worker.run') === (permissions.workers.length > 0)) &&
    components.pythonWorkers.every(({ id }) => permissions.workers.includes(id)) &&
    (components.collections.length === 0 || permissions.operations.includes('data.read') && permissions.operations.includes('data.write')) &&
    (components.reviewTypes.length === 0 || permissions.operations.includes('review.submit')) &&
    components.intake.every(rule => rule.sources.every(selector => selector.type !== 'web' ||
      components.pages.some(page => page.id === selector.page))) &&
    [...components.reviewTypes, ...components.collections].every(({ schema }) => components.dataSchemas.some(({ id }) => id === schema)));
  return { format, id, version: version(manifest.version), name, category, publisher, oepCompatibility, permissions,
    components: { ...components, agentTools }, files, events };
}

const toolSchemaLimit = 8 * 1024;
export const agentToolName = /^oep_[a-z\d]+(?:_[a-z\d]+){1,6}$/;

/**
 * Agent tools an Application offers to agents it is granted to (Knowledge pipeline design §5, §6.2): a name, an English
 * description for the model, an input JSON Schema, the worker that answers in a read-only tool job, and which of the
 * app's repositories it reads: the one an argument names (`{ argument }`), or every one granted to the agent
 * (`{ granted: true }`), with the repository paths core stages for the job.
 */
function parseAgentTools(value: unknown, format: ManifestFormat, permissions: { workers: string[]; dataScope: string }) {
  requirePlugin(format === 'oep.app/v1' && permissions.dataScope === 'plugin-workspace');
  const tools = array(value, item => {
    const tool = object(item, ['name', 'description', 'inputSchema', 'worker', 'repository', 'stage']);
    const name = string(tool.name, 64);
    // `oep_<words>`, outside OEP's own prefixes; the broker also never lets one replace an OEP tool (permissions.ts).
    requirePlugin(agentToolName.test(name) && !/^oep_(?:custom|knowledge|help|file|web|browser|build|capability)(?:_|$)/.test(name));
    const description = string(tool.description, 1024);
    const schema = tool.inputSchema;
    requirePlugin(schema && typeof schema === 'object' && !Array.isArray(schema) && JSON.stringify(schema).length <= toolSchemaLimit &&
      (schema as Record<string, unknown>).type === 'object');
    const worker = string(tool.worker);
    requirePlugin(permissions.workers.includes(worker));
    const scope = object(tool.repository, [], ['argument', 'granted']);
    let repository: { argument: string } | { granted: true };
    if (scope.argument !== undefined) {
      object(scope, ['argument']);
      const argument = string(scope.argument, 64);
      const properties = (schema as { properties?: Record<string, unknown>; required?: unknown }).properties;
      const required = (schema as { required?: unknown }).required;
      requirePlugin(/^[a-z][a-z\d_]*$/i.test(argument) && properties && typeof properties === 'object' &&
        Object.hasOwn(properties, argument) && Array.isArray(required) && required.includes(argument));
      repository = { argument };
    } else {
      object(scope, ['granted']);
      requirePlugin(scope.granted === true);
      repository = { granted: true };
    }
    const stage = array(tool.stage, path => {
      const text = string(path, 200);
      requirePlugin(text.split('/').every(part => part && part !== '.' && part !== '..' && !/^\.git$/i.test(part)));
      return text;
    }, 16);
    return { name, description, inputSchema: schema as Record<string, unknown>, worker, repository, stage };
  }, 16);
  unique(tools.map(({ name }) => name));
  return tools;
}

export type PluginManifest = ReturnType<typeof parseManifest>;
export type IntakeRule = PluginManifest['components']['intake'][number];
export type PluginEvent = PluginManifest['events'][number];
type View = { id: string; title: Localized; paragraphs: Localized[];
  settings?: true; ui?: { entry: string; bridge: string; minHeight: number };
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
    const ui = 'ui' in component ? component.ui : undefined;
    views.push({ id: component.id, title: label(component.titleKey), paragraphs: keys.map(label),
      ...(settings && { settings }), ...(ui && { ui }),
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
  const ui = checkUi(manifest, entries);
  return { manifest, digest: sha256(bytes), views, bytes, payload: entries, ui };
}

const decodeText = (bytes: Buffer, path: string) => {
  try { return new TextDecoder('utf-8', { fatal: true }).decode(bytes); }
  catch { refuseUi(path + ' is not UTF-8 text'); }
};
const externalReference = /\b(?:src|href|action|data|poster|srcset)\s*=\s*["']?\s*(?:https?:)?\/\//i;

/**
 * The UI files of a package (§5 "Validation of UI assets"), checked the same way by the SDK and at install: only the
 * page file types, no HTML except the declared entries, 8 MiB in all, no inline script, event attributes,
 * `javascript:` URLs, `<base>` or remote references in HTML, and no remote imports in scripts. The production CSP
 * blocks all of these anyway; the check gives a readable error instead of a blank page. `eval` and `new Function`
 * are warnings: the CSP refuses them at run time.
 */
export function checkUi(manifest: PluginManifest, entries: ReadonlyMap<string, Buffer>) {
  const pages = manifest.components.pages.flatMap(page => 'ui' in page && page.ui ? [page.ui] : []);
  const files = manifest.files.filter(({ path }) => path.startsWith(uiFolder));
  if (!pages.length) {
    if (files.length && manifest.format === 'oep.app/v1') refuseUi('files under ui/ need a page with a ui entry');
    return undefined;
  }
  const declared = new Set(pages.map(({ entry }) => entry));
  const warnings: string[] = [];
  let bytes = 0;
  for (const { path, size } of files) {
    const extension = uiExtension(path);
    if (!Object.hasOwn(uiTypes, extension)) refuseUi(`${path}: page files may be ${Object.keys(uiTypes).join(' ')}`);
    bytes += size;
    if (bytes > uiByteLimit) refuseUi('the files under ui/ exceed 8 MiB');
    const data = entries.get('payload/' + path)!;
    if (extension === '.html') {
      if (!declared.has(path)) refuseUi(`${path}: only the declared ui.entry pages may be HTML`);
      const html = decodeText(data, path);
      for (const [, attributes, body] of html.matchAll(/<script\b([^>]*)>([\s\S]*?)<\/script\s*>/gi)) {
        if (body.trim() || !/\bsrc\s*=/i.test(attributes)) refuseUi(`${path}: inline <script> is not allowed; load a .js file`);
      }
      if (/<[a-z][^>]*\son[a-z]+\s*=/i.test(html)) refuseUi(`${path}: event attributes such as onclick are not allowed`);
      if (/javascript:/i.test(html)) refuseUi(`${path}: javascript: URLs are not allowed`);
      if (/<base\b/i.test(html)) refuseUi(`${path}: <base> is not allowed`);
      if (/<meta\b[^>]*http-equiv/i.test(html)) refuseUi(`${path}: <meta http-equiv> is not allowed`);
      if (/\sstyle\s*=/i.test(html) || /<style\b/i.test(html)) refuseUi(`${path}: inline styles are not allowed; load a .css file`);
      if (externalReference.test(html)) refuseUi(`${path}: remote references are not allowed; ship the file under ui/`);
    } else if (extension === '.js' || extension === '.mjs') {
      const script = decodeText(data, path);
      if (/\bimport\s*(?:[\w*{}\s,$]*\bfrom\s*)?\(?\s*['"`](?:https?:)?\/\//.test(script)) {
        refuseUi(`${path}: remote imports are not allowed; bundle the module under ui/`);
      }
      if (/\beval\s*\(|\bnew\s+Function\s*\(/.test(script)) warnings.push(`${path}: eval or new Function is blocked by the page CSP`);
    } else if (extension === '.css') {
      if (/@import\s+(?:url\()?\s*['"]?(?:https?:)?\/\//i.test(decodeText(data, path)) ||
        /url\(\s*['"]?(?:https?:)?\/\//i.test(decodeText(data, path))) refuseUi(`${path}: remote URLs are not allowed in CSS`);
    }
  }
  for (const entry of declared) if (!files.some(({ path }) => path === entry)) refuseUi(`${entry} is missing`);
  return { pages: pages.length, files: files.length, bytes, bridge: [...new Set(pages.map(({ bridge }) => bridge))].join(' '), warnings };
}

export type VerifiedPlugin = ReturnType<typeof verifyPackage>;
