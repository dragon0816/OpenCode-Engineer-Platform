// Host contract for Applications authored in the OEP-plugin repository (@oep/plugin-sdk, renamed @oep/app-sdk in 1c).
// The fixtures in tests/fixtures/plugin-sdk are copies of the SDK's templates and manifest JSON Schema.
// Contract 1.2.0 (the Applications rename) leads the SDK: the SDK adopts these fixtures in its phase 1c.
// This test fails when OEP's Application rules change without a matching SDK schema and contract version update.
// See docs/DECISIONS.md "OEP-plugin is the plugin authoring home" for the bump rules.
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { cpSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import semver from 'semver';
import { packPlugin } from '../../scripts/plugins/package.mjs';
import {
  categories, credentialName, manifestFormats, dataScopes, eventImportance, handlerKinds, intakeByteLimit, intakeKinds, intakeSources,
  knowledgeBasePattern, knowledgeEditionActivated, modelBrokers, networkHost, operations, sourceBrokers,
} from '../../apps/adapter/src/plugins/package.ts';
import { archiveLimit, entryLimit, fileLimit, manifestLimit } from '../../apps/adapter/src/plugins/zip.ts';

const fixtures = fileURLToPath(new URL('../fixtures/plugin-sdk/', import.meta.url));
const repo = fileURLToPath(new URL('../../', import.meta.url));
const contract = JSON.parse(readFileSync(join(fixtures, 'contract.json'), 'utf8'));
const schema = JSON.parse(readFileSync(join(fixtures, 'manifest.schema.json'), 'utf8'));

// The host sources that define what a plugin package and its generic RPC surface may contain.
function hostRuleSources() {
  const read = (path: string) => readFileSync(join(repo, path), 'utf8').replaceAll('\r\n', '\n');
  const runtime = read('apps/adapter/src/plugins/runtime.ts');
  const events = read('apps/adapter/src/plugins/events.ts');
  const call = runtime.slice(runtime.indexOf('  async call(grant: Grant'));
  const payload = events.slice(events.indexOf('export function eventPayload'));
  assert.ok(call.length > 200 && payload.length > 100, 'The plugin runtime sections moved; update hostRuleSources');
  return {
    'apps/adapter/src/plugins/package.ts': read('apps/adapter/src/plugins/package.ts'),
    'apps/adapter/src/plugins/zip.ts': read('apps/adapter/src/plugins/zip.ts'),
    'apps/adapter/src/plugins/runtime.ts#call': call,
    'apps/adapter/src/plugins/events.ts#eventPayload': payload.slice(0, payload.indexOf('\n}\n') + 3),
    'apps/adapter/src/plugins/knowledge.ts': read('apps/adapter/src/plugins/knowledge.ts'),
    'apps/adapter/src/plugins/network.ts': read('apps/adapter/src/plugins/network.ts'),
  };
}

function fingerprint() {
  const hash = createHash('sha256');
  for (const [name, text] of Object.entries(hostRuleSources())) hash.update(name + '\n' + text + '\n');
  return hash.digest('hex');
}

test('the SDK contract record is complete and consistent', () => {
  assert.ok(semver.valid(contract.sdkVersion) && semver.valid(contract.contractVersion));
  assert.ok(semver.validRange(contract.hostCompatibility));
  assert.equal(contract.format, 'oep.app/v1');
  assert.deepEqual(contract.formats, [...manifestFormats]);
  assert.equal(schema['x-oep-contract-version'], contract.contractVersion);
  assert.equal(schema['x-oep-host-compatibility'], contract.hostCompatibility);
  assert.deepEqual(contract.hostRules.files, Object.keys(hostRuleSources()));
});

test('the host plugin rules match the fingerprint recorded with the SDK contract', () => {
  assert.equal(fingerprint(), contract.hostRules.sha256, [
    'OEP plugin host rules changed. Check the sources listed in contract.json under hostRules.files.',
    'If plugin acceptance, the archive format, limits or the generic RPC surface changed: update the OEP-plugin SDK',
    '(parser, schema, rpc.ts, tests), bump contractVersion/hostCompatibility/sdkVersion there, copy the schema and',
    'templates into tests/fixtures/plugin-sdk, and record it in docs/DECISIONS.md.',
    'If nothing a plugin can observe changed, only refresh contract.json hostRules.sha256.',
    'New fingerprint: ' + fingerprint(),
  ].join('\n'));
});

for (const name of ['hello', 'knowledge']) {
  test(`the host accepts the SDK ${name} template and packs the same bytes as the SDK`, () => {
    const expected = contract.templates[name];
    const { manifest, digest, views } = packPlugin(join(fixtures, name));
    assert.equal(manifest.id, expected.id);
    assert.equal(manifest.version, expected.version);
    assert.equal(manifest.oepCompatibility, contract.hostCompatibility);
    assert.equal(digest, expected.sha256, 'The host packer and the SDK packer must produce identical archives');
    assert.ok(views.length >= 1);
  });
}

test('the schema enums and limits equal the host parser', () => {
  const p = schema.properties;
  assert.deepEqual(p.format.enum, contract.formats);
  assert.deepEqual(p.category.enum, [...categories]);
  assert.deepEqual(p.permissions.properties.operations.items.enum, [...operations]);
  assert.deepEqual(p.permissions.properties.dataScope.enum, [...dataScopes]);
  assert.deepEqual(p.permissions.properties.modelBroker.enum, [...modelBrokers]);
  assert.deepEqual(p.permissions.properties.sourceBroker.enum, [...sourceBrokers]);
  assert.deepEqual(p.permissions.properties.intakeSources.items.enum, [...intakeSources]);
  assert.equal(p.permissions.properties.knowledgeBases.items.pattern, knowledgeBasePattern.source);
  assert.equal(p.permissions.properties.credentialNames.items.pattern, credentialName.source);
  assert.equal(p.permissions.properties.outboundHosts.items.pattern, networkHost.source);
  assert.deepEqual(p.events.items.properties.importance.enum, [...eventImportance]);
  assert.deepEqual(schema.$defs.handler.oneOf.map((form: { properties: { kind: { const: string } } }) => form.properties.kind.const),
    [...handlerKinds]);
  assert.deepEqual(schema.$defs.intakeRule.properties.match.properties.kinds.items.enum, [...intakeKinds]);
  assert.equal(p.files.maxItems, entryLimit - 2);
  assert.equal(p.files.items.properties.size.maximum, fileLimit);
  assert.equal(schema.$defs.intakeRule.properties.match.properties.maxBytes.maximum, intakeByteLimit);
  assert.deepEqual(contract.limits, { archiveBytes: archiveLimit, payloadFileBytes: fileLimit, manifestBytes: manifestLimit });
});

test('the SDK RPC method list equals the generic methods the runtime dispatches', () => {
  const call = hostRuleSources()['apps/adapter/src/plugins/runtime.ts#call'];
  // documents.ocr is answered before call() (the job's OCR methods, genericOcr); it is a generic worker method too.
  const runtime = readFileSync(join(repo, 'apps/adapter/src/plugins/runtime.ts'), 'utf8');
  const ocr = runtime.slice(runtime.indexOf('  private genericOcr('), runtime.indexOf('  private staging('));
  assert.ok(ocr.length > 100, 'genericOcr moved; update this test');
  const ocrMethods = [...ocr.matchAll(/\['([a-z]+\.[a-z]+)'\]/g)].map(([, method]) => method);
  assert.deepEqual(ocrMethods, ['documents.ocr']);
  const methods = [...new Set([...call.matchAll(/case '([a-z]+(?:\.[a-z][a-zA-Z]*)+)'/g)].map(([, method]) => method)), ...ocrMethods]
    .filter((method) => !method.startsWith('bi.') && !method.startsWith('intake.')).sort();
  assert.deepEqual(methods, [...contract.rpcMethods].sort());
});

// A small JSON Schema checker for the keywords the SDK schema uses. It is independent of the SDK's own checker,
// so the two implementations and the host parser must agree on the cases below.
function schemaErrors(value: unknown) {
  const errors: string[] = [];
  const canonical = (item: unknown): string => Array.isArray(item) ? '[' + item.map(canonical).join(',') + ']' :
    item && typeof item === 'object' ? '{' + Object.keys(item).sort().map(key => key + ':' + canonical((item as Record<string, unknown>)[key])).join(',') + '}' :
      JSON.stringify(item);
  const kind = (item: unknown) => item === null ? 'null' : Array.isArray(item) ? 'array' :
    typeof item === 'number' ? (Number.isInteger(item) ? 'integer' : 'number') : typeof item;
  function visit(node: Record<string, any>, item: unknown, path: string, out: string[]) {
    if (node.$ref) visit(node.$ref.slice(2).split('/').reduce((at: any, key: string) => at[key], schema), item, path, out);
    if ('const' in node && canonical(node.const) !== canonical(item)) out.push(path + ' const');
    if (node.enum && !node.enum.some((choice: unknown) => canonical(choice) === canonical(item))) out.push(path + ' enum');
    if (node.type && kind(item) !== node.type) { out.push(path + ' type'); return; }
    if (typeof item === 'string') {
      const length = [...item].length;
      if (length < (node.minLength ?? 0) || length > (node.maxLength ?? Infinity)) out.push(path + ' length');
      if (node.pattern && !new RegExp(node.pattern, 'u').test(item)) out.push(path + ' pattern');
    }
    if (typeof item === 'number' && (item < (node.minimum ?? -Infinity) || item > (node.maximum ?? Infinity))) out.push(path + ' range');
    if (Array.isArray(item)) {
      if (item.length < (node.minItems ?? 0) || item.length > (node.maxItems ?? Infinity)) out.push(path + ' items');
      if (node.uniqueItems && new Set(item.map(canonical)).size !== item.length) out.push(path + ' unique');
      if (node.items) item.forEach((entry, index) => visit(node.items, entry, path + '/' + index, out));
    }
    if (item && typeof item === 'object' && !Array.isArray(item)) {
      for (const key of node.required ?? []) if (!Object.hasOwn(item, key)) out.push(path + ' required ' + key);
      for (const [key, entry] of Object.entries(item)) {
        if (node.properties && Object.hasOwn(node.properties, key)) visit(node.properties[key], entry, path + '/' + key, out);
        else if (node.additionalProperties === false) out.push(path + '/' + key + ' additional');
      }
    }
    for (const part of node.allOf ?? []) visit(part, item, path, out);
    if (node.oneOf) {
      const passing = node.oneOf.filter((part: Record<string, any>) => { const found: string[] = []; visit(part, item, path, found); return !found.length; });
      if (passing.length !== 1) out.push(path + ' oneOf');
    }
  }
  visit(schema, value, '', errors);
  return errors;
}

type Manifest = Record<string, any>;
const cases: { name: string; template?: string; edit: (manifest: Manifest) => void; page?: string; host: boolean; schema: boolean }[] = [
  { name: 'unchanged hello', edit: () => {}, host: true, schema: true },
  { name: 'older oep.plugin/v1 family', edit: m => { m.format = 'oep.plugin/v1'; }, page: 'oep.plugin.page/v1', host: true, schema: true },
  { name: 'older oep.plugin/v1 knowledge', template: 'knowledge', edit: m => { m.format = 'oep.plugin/v1'; },
    page: 'oep.plugin.page/v1', host: true, schema: true },
  { name: 'manifest and page from different families', edit: m => { m.format = 'oep.plugin/v1'; }, host: false, schema: true },
  { name: 'page from the older family', edit: () => {}, page: 'oep.plugin.page/v1', host: false, schema: true },
  { name: 'unknown format', edit: m => { m.format = 'oep.app/v2'; }, host: false, schema: false },
  { name: 'unchanged knowledge', template: 'knowledge', edit: () => {}, host: true, schema: true },
  { name: 'every category', edit: m => { m.category = 'dashboard'; }, host: true, schema: true },
  { name: 'unknown category', edit: m => { m.category = 'games'; }, host: false, schema: false },
  { name: 'unknown top-level field', edit: m => { m.signingKeyId = 'k'; }, host: false, schema: false },
  { name: 'one-segment id', edit: m => { m.id = 'hello'; }, host: false, schema: false },
  { name: 'version without patch', edit: m => { m.version = '1.0'; }, host: false, schema: false },
  { name: 'unknown operation', edit: m => { m.permissions.operations.push('network.fetch'); }, host: false, schema: false },
  { name: 'repeated operation', edit: m => { m.permissions.operations.push('worker.run'); }, host: false, schema: false },
  { name: 'missing component array', edit: m => { delete m.components.panels; }, host: false, schema: false },
  { name: 'worker timeout below minimum', edit: m => { m.components.pythonWorkers[0].timeoutMs = 999; }, host: false, schema: false },
  { name: 'worker timeout at maximum', edit: m => { m.components.pythonWorkers[0].timeoutMs = 600_000; }, host: true, schema: true },
  { name: 'assistant handler without assistantId', edit: m => { m.events[0].handler = { kind: 'assistant' }; }, host: false, schema: false },
  { name: 'workflow handler', edit: m => {
    m.events[0].handler = { kind: 'workflow', assistantId: 'main', workflow: 'example/summarize@1.0.0' }; m.events[0].effects = ['files'];
  }, host: true, schema: true },
  { name: 'dashboard permissions and activation worker', edit: m => {
    m.permissions.operations.push('knowledge.read', 'credentials.use');
    m.permissions.knowledgeBases = ['demo-*', 'other/synthetic'];
    m.permissions.credentialNames = ['synthetic-deploy'];
    m.permissions.outboundHosts = ['deploy.example.invalid'];
    m.events[0].type = knowledgeEditionActivated;
    m.events[0].handler = { kind: 'worker', worker: m.permissions.workers[0] };
  }, host: true, schema: true },
  { name: 'interior knowledge glob', edit: m => {
    m.permissions.operations.push('knowledge.read'); m.permissions.knowledgeBases = ['demo-*-suffix'];
  }, host: false, schema: false },
  { name: 'wildcard network host', edit: m => { m.permissions.outboundHosts = ['*.example.invalid']; }, host: false, schema: false },
  { name: 'host-reserved credential name', edit: m => {
    m.permissions.operations.push('credentials.use'); m.permissions.credentialNames = ['oep-synthetic'];
  }, host: false, schema: false },
  { name: 'credentials without names', edit: m => { m.permissions.operations.push('credentials.use'); }, host: false, schema: true },
  { name: 'knowledge scope without permission', edit: m => { m.permissions.knowledgeBases = ['*']; }, host: false, schema: true },
  { name: 'activation worker missing from permissions', edit: m => {
    m.events[0].type = knowledgeEditionActivated;
    m.events[0].handler = { kind: 'worker', worker: 'example.hello.other' };
  }, host: false, schema: true },
  { name: 'unknown importance', edit: m => { m.events[0].importance = 'urgent'; }, host: false, schema: false },
  { name: 'reserved device name entry', edit: m => { m.components.pythonWorkers[0].entry = 'con.py'; }, host: false, schema: false },
  // Cross-field rules are listed in the schema's x-oep-rules; only the host parser (and the SDK validator) enforce them.
  { name: 'data operation without plugin-workspace', edit: m => { m.permissions.operations.push('data.read'); }, host: false, schema: true },
  { name: 'owner handler with effects', edit: m => { m.events[0].effects = ['files']; }, host: false, schema: true },
  { name: 'review type without review.submit', template: 'knowledge', edit: m => {
    m.permissions.operations = m.permissions.operations.filter((op: string) => op !== 'review.submit');
  }, host: false, schema: true },
];

for (const item of cases) {
  test(`schema and host parser agree: ${item.name}`, () => {
    const parent = process.env.OEP_DATA_DIR ?? join(repo, '.phase0');
    mkdirSync(parent, { recursive: true });
    const root = mkdtempSync(join(parent, 'plugin-sdk-'));
    try {
      const template = join(fixtures, item.template ?? 'hello');
      cpSync(join(template, 'payload'), join(root, 'payload'), { recursive: true });
      if (item.page) {
        const page = join(root, 'payload', 'page.json');
        writeFileSync(page, readFileSync(page, 'utf8').replace('oep.app.page/v1', item.page));
      }
      const manifest = JSON.parse(readFileSync(join(template, 'manifest.json'), 'utf8'));
      item.edit(manifest);
      writeFileSync(join(root, 'manifest.json'), JSON.stringify(manifest, null, 2) + '\n');
      let accepted = true;
      try { packPlugin(root); } catch { accepted = false; }
      assert.equal(accepted, item.host, 'host parser');
      assert.deepEqual(schemaErrors(manifest).length === 0, item.schema, JSON.stringify(schemaErrors(manifest)));
    } finally { rmSync(root, { recursive: true, force: true }); }
  });
}
