import { readFileSync, readdirSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { join, relative } from 'node:path';
import { zipSync } from 'fflate';
import { sha256 } from '../../../apps/adapter/src/plugins/package.ts';

export const sampleDirectory = fileURLToPath(new URL('synthetic/', import.meta.url));
/** The synthetic page code of the ui option (docs/design/APPLICATION_SELF_CONTAINED_UI.md), with the SDK's bridge client. */
export const sampleUiDirectory = fileURLToPath(new URL('ui/', import.meta.url));
export const appBridgeClient = fileURLToPath(new URL('../../../apps/app-sdk/lib/app-bridge.js', import.meta.url));
export type SampleUi = { bridge?: string; files?: Record<string, Buffer | string | undefined>; minHeight?: number };
export const sampleID = 'oep.synthetic';
export const samplePage = 'oep.synthetic.page';

export function samplePlugin(options: { version?: string; range?: string; body?: string; dataRead?: boolean;
  runtime?: boolean; timeoutMs?: number; dependency?: string; namespace?: string; intake?: 'valid' | 'ungranted'; events?: unknown;
  permissions?: { operations?: string[]; knowledgeBases?: string[]; credentialNames?: string[]; outboundHosts?: string[] };
  workerSource?: Buffer; settings?: true; format?: 'oep.app/v1' | 'oep.plugin/v1'; ui?: true | SampleUi;
  /** components.agentTools (Knowledge pipeline design §5); needs format oep.app/v1. */
  agentTools?: unknown[] } = {}) {
  if (options.ui) options = { range: '0.0.0 || >=1.0.60 <2.0.0', ...options, format: 'oep.app/v1' };
  const root = join(sampleDirectory, 'payload');
  const entries: Record<string, Buffer> = {};
  for (const file of readdirSync(root, { recursive: true, withFileTypes: true })) {
    if (!file.isFile()) continue;
    const path = join(file.parentPath, file.name);
    entries['payload/' + relative(root, path).replaceAll('\\', '/')] = readFileSync(path);
  }
  const manifest = JSON.parse(readFileSync(join(sampleDirectory, 'manifest.json'), 'utf8'));
  if (options.events !== undefined) manifest.events = options.events;
  if (options.intake) {
    const intake = join(sampleDirectory, '..', 'intake');
    manifest.components.intake = JSON.parse(readFileSync(join(intake, 'rules.json'), 'utf8'));
    manifest.permissions.intakeSources = options.intake === 'valid' ? ['telegram', 'web'] : ['web'];
    for (const name of ['summary-worker', 'table-worker']) {
      const id = sampleID + '.' + name;
      const entry = name + '.py';
      manifest.permissions.workers.push(id);
      manifest.components.pythonWorkers.push({ id, entry, version: '1.0.0' });
      entries['payload/' + entry] = readFileSync(join(intake, entry));
    }
  }
  if (options.version) manifest.version = options.version;
  if (options.range) manifest.oepCompatibility = options.range;
  if (options.runtime || options.intake) {
    manifest.components.pythonWorkers[0].timeoutMs = options.timeoutMs ?? 30_000;
  } else {
    // Preserve the slice 1 fixtures used by admission and migration assertions.
    manifest.permissions = { ...manifest.permissions, operations: ['worker.run'], dataScope: 'none',
      modelBroker: 'none', sourceBroker: 'none' };
    for (const name of ['panels', 'reviewTypes', 'dataSchemas', 'collections']) manifest.components[name] = [];
    const page = JSON.parse(entries['payload/page.json'].toString());
    delete page.actions;
    entries['payload/page.json'] = Buffer.from(JSON.stringify(page));
  }
  if (options.dataRead && !options.runtime) {
    manifest.permissions.operations.push('data.read');
    manifest.permissions.dataScope = 'plugin-workspace';
  }
  if (options.permissions) {
    const { operations = [], ...scopes } = options.permissions;
    Object.assign(manifest.permissions, scopes);
    manifest.permissions.operations.push(...operations);
  }
  if (options.workerSource) entries['payload/worker.py'] = options.workerSource;
  if (options.settings) {
    const page = JSON.parse(entries['payload/page.json'].toString());
    entries['payload/page.json'] = Buffer.from(JSON.stringify({ ...page, settings: true }));
  }
  for (const locale of ['en', 'zh-TW']) {
    const path = 'payload/' + locale + '.json';
    const messages = JSON.parse(entries[path].toString());
    if (!options.runtime && !options.intake) delete messages['page.run'];
    if (locale === 'en' && options.body) messages['page.body'] = options.body;
    entries[path] = Buffer.from(JSON.stringify(messages));
  }
  if (options.dependency) manifest.components.pythonWorkers[0].dependencies = [{
    distribution: options.dependency, module: options.dependency,
  }];
  if (options.namespace) {
    Object.assign(manifest, JSON.parse(JSON.stringify(manifest).replaceAll(sampleID, options.namespace)));
    for (const name of Object.keys(entries).filter((name) => name.endsWith('.json'))) {
      entries[name] = Buffer.from(entries[name].toString().replaceAll(sampleID, options.namespace));
    }
  }
  if (options.format === 'oep.app/v1') {
    // The same package in the Application family: manifest, pages, panels and intake rules all move together.
    manifest.format = options.format;
    for (const rule of manifest.components.intake ?? []) rule.format = 'oep.app.intake/v1';
    for (const name of ['payload/page.json', 'payload/panel.json']) {
      entries[name] = Buffer.from(entries[name].toString().replace('"oep.plugin.page/v1"', '"oep.app.page/v1"'));
    }
  }
  if (options.ui) {
    const ui = options.ui === true ? {} : options.ui;
    for (const name of readdirSync(sampleUiDirectory)) entries['payload/ui/' + name] = readFileSync(join(sampleUiDirectory, name));
    entries['payload/ui/app-bridge.js'] = readFileSync(appBridgeClient);
    for (const [name, value] of Object.entries(ui.files ?? {})) {
      if (value === undefined) delete entries['payload/ui/' + name];
      else entries['payload/ui/' + name] = Buffer.from(value);
    }
    manifest.components.pages[0].ui = { entry: 'ui/index.html', bridge: ui.bridge ?? '^1.0',
      ...(ui.minHeight !== undefined && { minHeight: ui.minHeight }) };
  }
  if (options.agentTools) manifest.components.agentTools = options.agentTools;
  manifest.files = Object.entries(entries).map(([path, bytes]) => ({ path: path.slice(8), size: bytes.length, sha256: sha256(bytes) }));
  entries['manifest.json'] = Buffer.from(JSON.stringify(manifest));
  return Buffer.from(zipSync(entries, { level: 0, mtime: new Date(2000, 0, 1) }));
}
