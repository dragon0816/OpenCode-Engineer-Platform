// S14 end to end for the Knowledge pipeline Application (design docs/design/KNOWLEDGE_PIPELINE_APP.md §9 S14): the
// real Knowledge.oepapp in a real adapter, its real sandboxed Python worker, and the page's own run code
// (payload/ui/core.js and runs.js, the same modules the page loads) over the paired page route; the real page in
// Chromium for the create dialog and the Git-missing notice. Model calls go to a Gateway stand-in (the runtime's
// appModels.generate seam), never the real Gateway; scanned pages go through documents.ocr with the real Windows OCR
// and a synthetic image model behind the runtime's ocrVision seam. The knowledge service is the pinned Gitea test
// server with a synthetic Marketplace on loopback. Claude Code and Codex helpers have unit coverage only (no real
// accounts): a field-test item. Synthetic data only, in a temporary OEP_DATA_DIR folder.
import assert from 'node:assert/strict';
import { X509Certificate } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { gunzipSync } from 'node:zlib';
import { test, type TestContext } from 'node:test';
import { setTimeout as delay } from 'node:timers/promises';
import { certificate } from '../../apps/kb-server/src/certificate.ts';
import { loadConfig } from '../../apps/kb-server/src/config.ts';
import { downloadGitea } from '../../apps/kb-server/src/pin.ts';
import { startAdapter } from '../../apps/adapter/src/main.ts';
import { findGit } from '../../apps/adapter/src/knowledge-git/git.ts';
import type { ApplicationToolDefinition } from '../../apps/adapter/src/opencode/broker-mcp.ts';
import { GenerateError } from '../../apps/adapter/src/opencode/app-models.ts';
import { verifyPackage } from '../../apps/adapter/src/plugins/package.ts';
import type { Runtime } from '../../apps/launcher/src/runtime.ts';
import { KnowledgeStore } from '../../packages/knowledge/src/store.ts';
import { packKnowledgePlugin } from '../../scripts/plugins/knowledge.mjs';
import { frozenBi, packKbSourcesPlugin } from '../../scripts/plugins/bi.mjs';
import { syntheticMarketplace } from '../fixtures/knowledge/marketplace.ts';
import { hostedKnowledge, memoryCredentials } from '../fixtures/knowledge/openlab.ts';
import { applicationFrame, type AppFrame } from './application-frame.ts';
import { chromium } from './chromium.ts';
import { dataDirectory } from './test-data.ts';

const app = 'oep.knowledge';
const route = '/api/applications/' + app;
const pageId = app + '.home';
type Json = Record<string, any>;

// The page's own modules, loaded as the page loads them (plain ES modules, no build step).
const ui = (name: string) => pathToFileURL(resolve('plugins/knowledge/payload/ui', name)).href;
const { createCore } = await import(ui('core.js')) as { createCore: (oep: unknown) => PageCore };
const { run } = await import(ui('runs.js')) as {
  run: (core: PageCore, spec: Json, options?: { onStep?: (step: Json) => void; signal?: AbortSignal }) => Promise<Json> };
type PageCore = { call: (method: string, params?: Json) => Promise<any>; job: (spec: Json) => Promise<{ result: Json; output: string | null }> };

// The worker needs pypdfium2 (its declared dependency); OEP_PYTHON names an interpreter that has it.
function pythonReady() {
  if (process.platform !== 'win32' || !findGit() || !process.env.OEP_PYTHON) return false;
  try { execFileSync(process.env.OEP_PYTHON, ['-I', '-c', 'import pypdfium2'], { stdio: 'ignore' }); return true; } catch { return false; }
}
const ready = pythonReady();

// ---- Synthetic data -------------------------------------------------------------------------------------------------

const SKILL = `---
name: example-instrument-specs
description: Turns example instrument manuals into one card per specification topic.
card-format: oep.card/1
tags:
  product:
    required: true
  topic:
    required: true
    multiple: false
    values: [calibration, interface, safety, specifications]
relations: [part-of, replaces, see-also]
sections:
  - name: Specifications
  - name: Procedure
---
Make one card per product and topic. Quote the manual word for word in Evidence.
`;
const NARROW_SKILL = SKILL.replace('values: [calibration, interface, safety, specifications]', 'values: [calibration, interface]');
const RAW_A = 'Synthetic manual for the fictional X100 bench instrument.\n\nCalibration interval: 18 months.\n';
const RAW_B = 'Synthetic manual for the fictional X200 bench instrument.\n\nInterface: one front panel.\n';
// Forty paragraphs: the Gateway stand-in refuses the whole text at once, so the worker splits it (runner.py).
const RAW_LONG = Array.from({ length: 40 }, (_, index) =>
  `Paragraph ${String(index + 1).padStart(2, '0')}. The fictional X300 keeps its calibration record in section ${index + 1}.`).join('\n\n') + '\n';
const sha = (text: string | Buffer) => createHash('sha256').update(text).digest('hex');
const SHA_A = sha(RAW_A);

function card(id: string, rawSha: string, topic = 'calibration', tags = `  product: [X100]\n  topic: [${topic}]\n`) {
  return `---\nformat: oep.card/1\nid: ${id}\ntitle: ${id.replace(/-/g, ' ')}\ntags:\n${tags}raw:\n  - sha256: ${rawSha}\n    locator: p. 1\n---\n` +
    '\n## Summary\nThe X100 is calibrated every 18 months.\n\n## Evidence\n> Calibration interval: 18 months. [raw 1, p. 1]\n\n' +
    '## Specifications\n| Property | Value |\n| --- | --- |\n| Calibration interval | 18 months |\n';
}

/** A PDF with one text page and one image-only ("scanned") page (the app's tests build the same in fixtures.py). */
function scannedPdf() {
  const objects = new Map<number, Buffer>();
  objects.set(1, Buffer.from('<< /Type /Catalog /Pages 2 0 R >>'));
  objects.set(3, Buffer.from('<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>'));
  const pixels = Buffer.from(Array.from({ length: 64 }, (_, index) => index * 4));
  objects.set(4, Buffer.concat([Buffer.from('<< /Type /XObject /Subtype /Image /Width 8 /Height 8 /ColorSpace /DeviceGray ' +
    '/BitsPerComponent 8 /Length 64 >>\nstream\n'), pixels, Buffer.from('\nendstream')]));
  const pages: [string, string][] = [['text', 'Synthetic X400 manual, page one.'], ['image', '']];
  const kids: number[] = [];
  let number = 5;
  for (const [kind, text] of pages) {
    const page = number, content = number + 1;
    number += 2;
    kids.push(page);
    const stream = kind === 'text' ? `BT\n/F1 6 Tf\n4 90 Td\n(${text}) Tj\nET` : 'q 80 0 0 80 10 10 cm /Im0 Do Q';
    objects.set(content, Buffer.from(`<< /Length ${stream.length} >>\nstream\n${stream}\nendstream`));
    objects.set(page, Buffer.from(`<< /Type /Page /Parent 2 0 R /MediaBox [0 0 100 100] /Contents ${content} 0 R ` +
      '/Resources << /Font << /F1 3 0 R >> /XObject << /Im0 4 0 R >> >> >>'));
  }
  objects.set(2, Buffer.from(`<< /Type /Pages /Kids [${kids.map(kid => kid + ' 0 R').join(' ')}] /Count ${kids.length} >>`));
  const parts: Buffer[] = [Buffer.from('%PDF-1.4\n')];
  let offset = parts[0].length;
  const offsets = new Map<number, number>();
  for (const key of [...objects.keys()].sort((a, b) => a - b)) {
    offsets.set(key, offset);
    const part = Buffer.concat([Buffer.from(`${key} 0 obj\n`), objects.get(key)!, Buffer.from('\nendobj\n')]);
    parts.push(part);
    offset += part.length;
  }
  const count = Math.max(...objects.keys()) + 1;
  let xref = `xref\n0 ${count}\n0000000000 65535 f \n`;
  for (let key = 1; key < count; key++) xref += String(offsets.get(key)).padStart(10, '0') + ' 00000 n \n';
  parts.push(Buffer.from(xref + `trailer\n<< /Size ${count} /Root 1 0 R >>\nstartxref\n${offset}\n%%EOF\n`));
  return Buffer.concat(parts);
}

// ---- The Gateway stand-in and the OCR seam ----------------------------------------------------------------------------

const MARK = '<<<CARD>>>';
function gatewayStandIn() {
  const calls = { generate: 0, split: 0, vision: 0 };
  const appModels = { generate: async (_system: string, user: string) => {
    calls.generate++;
    if (user.includes('Paragraph 01.') && user.includes('Paragraph 40.')) {
      calls.split++;
      throw new GenerateError('context-too-long');
    }
    const found = /Raw file SHA-256: ([0-9a-f]{64})/.exec(user);
    assert.ok(found, 'every card prompt names its raw file');
    const topic = /Interface:/.test(user) ? 'interface' : 'calibration';
    // The same text gives the same card id, as a Skill change expects of the model (it replaces the Skill's cards).
    const start = /Characters (\d+)/.exec(user)?.[1] ?? '0';
    return { content: `${MARK}\n${card(`gen-${found[1].slice(0, 8)}-${start}`, found[1], topic)}`, finish: 'stop' };
  } };
  const ocrVision = {
    select: () => 'synthetic-vision',
    probeSupport: async () => 'supported',
    recognize: async () => { calls.vision++; return { text: 'Synthetic scanned X400 page. Calibration interval: 24 months.' }; },
  };
  return { calls, appModels, ocrVision };
}

// ---- Harness ---------------------------------------------------------------------------------------------------------

type Adapter = Awaited<ReturnType<typeof launch>>;

async function launch(root: string, options: { picks?: string[][]; git?: string | null; credentials?: ReturnType<typeof memoryCredentials>;
  gateway?: ReturnType<typeof gatewayStandIn> } = {}) {
  const web = join(root, 'web');
  mkdirSync(web, { recursive: true });
  const picks = options.picks ?? [];
  let offered: readonly ApplicationToolDefinition[] = [];
  const gateway = options.gateway ?? gatewayStandIn();
  const runtime = { root, version: '1.0.66', alias: 'synthetic-gateway', aliases: ['synthetic-gateway'], builtInAliases: ['synthetic-gateway'],
    aliasHealth: () => [], redact: (value: string) => value,
    knowledge: { reviewStore: new KnowledgeStore(join(root, 'knowledge.sqlite')), propose: async () => ({ content: 'unused' }), overview: () => [],
      ocrVision: gateway.ocrVision },
    appModels: gateway.appModels,
    setApplicationTools: (next: readonly ApplicationToolDefinition[]) => { offered = next; },
    endpoint: { request: async () => new Response(null, { status: 503 }) } } as unknown as Runtime;
  // Every adapter gets in-memory credentials: nothing here reaches the real Credential Manager.
  const adapter = await startAdapter(web, runtime, () => {}, false, undefined, undefined, undefined, undefined,
    async () => picks.shift() ?? [], { dataRoot: root, version: '1.0.66', appRepositoryGit: options.git,
      knowledgeSourceCredentials: options.credentials ?? memoryCredentials(), openAppFolder: async () => {} });
  const launchURL = new URL(adapter.pairURL());
  const origin = launchURL.origin;
  const paired = await fetch(origin + '/api/pair', { method: 'POST',
    headers: { Origin: origin, 'Content-Type': 'application/json' }, body: JSON.stringify({ ticket: launchURL.hash.slice(6) }) });
  const cookie = paired.headers.get('set-cookie')!.split(';')[0];
  const { csrf } = await paired.json();
  const request = (path: string, body?: { data?: unknown; bytes?: Uint8Array; headers?: Record<string, string> }) => {
    const post = body?.data !== undefined || body?.bytes !== undefined;
    return fetch(origin + path, { method: post ? 'POST' : 'GET',
      headers: { Cookie: cookie, Origin: origin, 'X-OEP-CSRF': csrf,
        ...(post ? { 'Content-Type': body?.bytes ? 'application/octet-stream' : 'application/json' } : {}), ...body?.headers },
      body: body?.bytes ? Buffer.from(body.bytes) : post ? JSON.stringify(body?.data) : undefined });
  };
  const json = async (response: Response, want = 200) => {
    const value = await response.json();
    assert.equal(response.status, want, JSON.stringify(value));
    return value;
  };
  return { adapter, root, picks, gateway, request, json, offered: () => offered };
}

/** Installs Knowledge 1.0.0 (once per data folder) and returns the page's core: the page's core.js over the paired route. */
async function knowledgePage(at: Adapter, install = true) {
  const { bytes, digest } = packKnowledgePlugin();
  if (install) {
    const { token } = await at.json(await at.request('/api/applications/preview', { bytes }));
    await at.json(await at.request('/api/applications/install', { data: { token } }));
  }
  const page = await at.json(await at.request(`${route}/pages/${pageId}/${digest}`));
  const post = (method: string, params: Json) =>
    at.request(route + '/runtime', { data: { method, params }, headers: { 'X-OEP-Plugin': page.token } });
  const listeners = new Map<string, ((data: Json) => void)[]>();
  const watches = new Map<string, AbortController>();
  // The bridge as the page sees it (APPLICATION_SELF_CONTAINED_UI): call() and job events. jobs.watch is the frame's
  // event stream; here it follows jobs.status.
  const oep = {
    on: (event: string, listener: (data: Json) => void) => listeners.set(event, [...listeners.get(event) ?? [], listener]),
    async call(method: string, params: Json = {}) {
      if (method === 'jobs.watch') {
        const stop = new AbortController();
        watches.set(params.id, stop);
        void (async () => {
          while (!stop.signal.aborted) {
            const update = await (await post('jobs.status', { id: params.id })).json();
            for (const listener of listeners.get('job.update') ?? []) listener(update);
            if (!['starting', 'running', 'queued'].includes(update.state)) return;
            await delay(150);
          }
        })();
        return {};
      }
      if (method === 'jobs.unwatch') { watches.get(params.id)?.abort(); return {}; }
      const response = await post(method, params);
      const body = await response.json();
      if (!response.ok) throw Object.assign(new Error(body.error), { detail: body.errorDetail ?? {} });
      return body;
    },
  };
  return { core: createCore(oep), digest };
}

/** files.pick through the OEP picker: the next pick returns these synthetic files. */
async function pick(at: Adapter, core: PageCore, folder: string, files: Record<string, string | Buffer>) {
  mkdirSync(folder, { recursive: true });
  const paths = Object.entries(files).map(([name, data]) => { const path = join(folder, name); writeFileSync(path, data); return path; });
  at.picks.push(paths);
  const picked = await core.call('files.pick', { kind: 'file' });
  assert.equal(picked.count, paths.length);
  return picked.handle as string;
}

const head = async (core: PageCore, id: string) => (await core.call('repo.list')).repos.find((repo: Json) => repo.id === id)?.head;

// ---- 1. Runs, tools and the grant ------------------------------------------------------------------------------------

test('create with a Skill, path ① with a split and a scanned page, path ② with hash matching, refusals, undo, Skill change C1, '
  + 'index, the four tools from a Gateway turn and the grant after a restart', { skip: !ready, timeout: 900_000 }, async () => {
  const root = dataDirectory();
  const gateway = gatewayStandIn();
  let at = await launch(root, { gateway });
  try {
    const { core } = await knowledgePage(at);
    // The broker offers the four read-only tools once Knowledge is enabled.
    assert.deepEqual(at.offered().map(({ name }) => name), ['oep_kb_list', 'oep_kb_find', 'oep_kb_read_card', 'oep_kb_read_raw']);
    assert.equal((await core.call('repo.list')).git, 'found');

    // Create (list.js): the Skill is checked by a job, then repo.create and the create run make the first commit.
    const skill = await pick(at, core, join(root, 'in', 'skill'), { 'SKILL.md': SKILL });
    const checked = await core.job({ input: { op: 'skill-check' }, picks: [skill] });
    assert.equal(checked.result.ok, true, JSON.stringify(checked.result));
    await core.call('repo.create', { id: 'example-kb', title: 'Example instruments', about: 'Synthetic' });
    const created = await run(core, { kb: 'example-kb', input: { op: 'run', kind: 'create', id: 'example-kb', title: 'Example instruments',
      about: 'Synthetic' }, picks: [skill], processor: 'gateway' });
    assert.equal(created.kind, 'create');
    assert.match(created.commit, /^[0-9a-f]{40}$/);
    assert.equal((await head(core, 'example-kb')).kind, 'skill');
    const kbFolder = join(root, 'plugin-data', app, 'repos', 'example-kb');
    assert.equal(JSON.parse(readFileSync(join(kbFolder, 'kb.json'), 'utf8')).title, 'Example instruments');

    // Path ① on the Gateway stand-in: two text files, a long one the model refuses whole (split), a scanned PDF page
    // through documents.ocr, and an image format the app does not take.
    const raw = await pick(at, core, join(root, 'in', 'raw'), { 'x100.txt': RAW_A, 'x200.txt': RAW_B, 'x300.txt': RAW_LONG,
      'x400.pdf': scannedPdf(), 'picture.gif': Buffer.from('GIF89a\x01\x00\x01\x00\x00\x00\x00;', 'latin1') });
    const steps: string[] = [];
    const first = await run(core, { kb: 'example-kb', input: { op: 'run', kind: 'raw', expectedHead: created.commit }, picks: [raw],
      processor: 'gateway', stage: ['kb.json', 'skill/'] }, { onStep: step => steps.push(step.phase) });
    assert.ok(steps.includes('job') && !steps.includes('helper'), 'a Gateway run is worker jobs only, no helper runs');
    // Five cards: one per short file, two for the long file's halves, one for the PDF; four raw files are stored.
    assert.equal(first.accepted, 5, JSON.stringify(first));
    assert.deepEqual(first.stored.map((item: Json) => item.name), ['x100.txt', 'x200.txt', 'x300.txt', 'x400.pdf']);
    assert.deepEqual(first.rejected.map((item: Json) => [item.name, item.code]), [['picture.gif', 'image-format']]);
    assert.ok(first.ocr >= 1, 'the scanned page went through documents.ocr');
    assert.ok(gateway.calls.vision >= 1, 'Windows OCR found no text in the synthetic scan; the image model read it');
    assert.ok(gateway.calls.split >= 1, 'the long file was refused whole and split by the worker');
    assert.equal((await head(core, 'example-kb')).kind, 'import');
    const afterRaw = (await head(core, 'example-kb')).id;
    const skillRaw = JSON.parse(readFileSync(join(kbFolder, 'kb.json'), 'utf8')).skillRaw;
    assert.equal(skillRaw.length, 4);

    // Path ② with hash matching: a card whose raw file is in the same pick, one whose raw file is already in the KB, a
    // card missing a required tag, and a card naming a raw file nobody has.
    const orphan = 'e'.repeat(64);
    const cards = await pick(at, core, join(root, 'in', 'cards'), {
      'x100-manual.md': card('x100-manual', SHA_A), 'x100.txt': RAW_A,
      'x500-safety.md': card('x500-safety', sha('Synthetic X500 safety sheet.\n'), 'safety'), 'x500.txt': 'Synthetic X500 safety sheet.\n',
      'bad-card.md': card('bad-card', SHA_A, 'calibration', '  product: [X100]\n'),
      'orphan.md': card('orphan', orphan) });
    const second = await run(core, { kb: 'example-kb', input: { op: 'run', kind: 'cards', expectedHead: afterRaw }, picks: [cards],
      processor: 'gateway', stage: ['kb.json', 'skill/'] });
    assert.equal(second.accepted, 2, JSON.stringify(second));
    assert.deepEqual(second.rejected.map((item: Json) => [item.name, item.code, item.params]).sort(),
      [['bad-card.md', 'tag-required', { tag: 'topic' }], ['orphan.md', 'raw-missing', { sha256: orphan }]]);
    const imported = await head(core, 'example-kb');
    assert.equal(imported.kind, 'import');
    assert.equal(imported.undoable, true);

    // Undo (the page's repo.revert) takes the import back; a stale HEAD is refused with the page's code.
    await assert.rejects(core.call('repo.revert', { id: 'example-kb', expectedHead: afterRaw }), { code: 'repo-changed' });
    await core.call('repo.revert', { id: 'example-kb', expectedHead: imported.id });
    const undone = await head(core, 'example-kb');
    assert.notEqual(undone.id, imported.id);
    assert.equal(readFileSync(join(kbFolder, 'kb.json'), 'utf8').includes(sha('Synthetic X500 safety sheet.\n')), false);
    // Run it again, then change the Skill (C1): the safety topic is gone, so the imported safety card is removed and the
    // Skill's own cards are made again.
    const cardsAgain = await pick(at, core, join(root, 'in', 'cards2'), {
      'x500-safety.md': card('x500-safety', sha('Synthetic X500 safety sheet.\n'), 'safety'), 'x500.txt': 'Synthetic X500 safety sheet.\n' });
    const again = await run(core, { kb: 'example-kb', input: { op: 'run', kind: 'cards', expectedHead: undone.id }, picks: [cardsAgain],
      processor: 'gateway', stage: ['kb.json', 'skill/'] });
    assert.equal(again.accepted, 1, JSON.stringify(again));
    const narrow = await pick(at, core, join(root, 'in', 'skill2'), { 'SKILL.md': NARROW_SKILL });
    const changed = await run(core, { kb: 'example-kb', input: { op: 'run', kind: 'skill', expectedHead: again.commit }, picks: [narrow],
      processor: 'gateway', stage: ['kb.json', 'skill/'] });
    assert.deepEqual(changed.removed.map((item: Json) => [item.id, item.code, item.params]),
      [['x500-safety', 'tag-value', { tag: 'topic', value: 'safety' }]]);
    assert.ok(changed.updated >= 4, JSON.stringify(changed));
    assert.equal((await head(core, 'example-kb')).kind, 'skill');
    assert.match(readFileSync(join(kbFolder, 'skill', 'SKILL.md'), 'utf8'), /values: \[calibration, interface\]/);

    // Index (kb.js): rebuilt from the KB's files; the summary job reads it back.
    const now = await head(core, 'example-kb');
    const index = await run(core, { kb: 'example-kb', input: { op: 'index', expectedHead: now.id }, processor: 'gateway',
      stage: ['kb.json', 'skill/', 'cards/', '.index/text/'] });
    assert.equal(index.builtFrom, now.id);
    const counts = (await core.job({ input: { op: 'summary' }, repo: { id: 'example-kb', stage: ['.index/summary.json'] } })).result;
    assert.equal(counts.builtFrom, now.id);
    assert.deepEqual([counts.cards, counts.raw], [5, 5], JSON.stringify(counts));

    // The four tools from a Gateway turn: no grant, no tools; the Agents page grant opens them.
    const tools = at.adapter.applicationTools!;
    assert.deepEqual(tools.names('main'), []);
    const main = (await at.json(await at.request('/api/agents'))).agents.find(({ id }: Json) => id === 'main');
    await at.json(await at.request('/api/agents/main', { data: { action: 'edit', revision: main.revision, appReads: [app + '/example-kb'] } }));
    assert.deepEqual(tools.names('main'), ['oep_kb_list', 'oep_kb_find', 'oep_kb_read_card', 'oep_kb_read_raw']);
    const signal = () => AbortSignal.timeout(120_000);
    const listed = await tools.run('oep_kb_list', {}, 'main', signal()) as Json;
    assert.deepEqual(listed.kbs?.map((kb: Json) => kb.id) ?? listed.knowledgeBases?.map((kb: Json) => kb.id), ['example-kb'], JSON.stringify(listed));
    const found = await tools.run('oep_kb_find', { kb: 'example-kb', tags: { topic: ['calibration'] } }, 'main', signal()) as Json;
    assert.ok(found.cards.length >= 1, JSON.stringify(found));
    const read = await tools.run('oep_kb_read_card', { kb: 'example-kb', id: found.cards[0].id }, 'main', signal()) as Json;
    assert.equal(read.id, found.cards[0].id);
    const rawText = await tools.run('oep_kb_read_raw', { kb: 'example-kb', sha256: SHA_A }, 'main', signal()) as Json;
    assert.match(JSON.stringify(rawText), /Calibration interval: 18 months/);
    await assert.rejects(tools.run('oep_kb_find', { kb: 'other-kb' }, 'main', signal()), { code: 'not-granted' });

    // The grant is kept in agent_app_reads: after a restart the tools are offered and answer at once.
    await at.adapter.close();
    at = await launch(root, { gateway });
    await knowledgePage(at, false);
    assert.deepEqual(at.offered().map(({ name }) => name), ['oep_kb_list', 'oep_kb_find', 'oep_kb_read_card', 'oep_kb_read_raw']);
    assert.deepEqual(at.adapter.applicationTools!.names('main'), ['oep_kb_list', 'oep_kb_find', 'oep_kb_read_card', 'oep_kb_read_raw']);
    const again2 = await at.adapter.applicationTools!.run('oep_kb_find', { kb: 'example-kb', tags: {} }, 'main', signal()) as Json;
    assert.ok(again2.cards.length >= 1);
  } finally { await at.adapter.close(); }
});

// ---- 2. The real page in Chromium ------------------------------------------------------------------------------------

const q = (selector: string) => JSON.stringify(selector);
const text = (selector: string) => `(document.querySelector(${q(selector)})?.textContent ?? '')`;

async function openPage(t: TestContext, at: Adapter, browser: Awaited<ReturnType<typeof chromium>>) {
  await browser.command('Page.navigate', { url: at.adapter.pairURL() });
  const entry = `[data-plugin-page="${pageId}"]`;
  await browser.ready(`Boolean(document.querySelector('${entry}'))`, 30_000);
  await browser.evaluate(`document.querySelector('${entry}').click()`);
  await browser.ready(`document.querySelector('iframe.application-frame')?.hasAttribute('data-ready')`, 30_000);
  const frame = await applicationFrame(browser, app);
  t.after(() => frame.detach().catch(() => {}));
  return frame;
}

async function click(frame: AppFrame, selector: string, timeout?: number) {
  await frame.ready(`Boolean(document.querySelector(${q(selector)})) && !document.querySelector(${q(selector)}).disabled`, timeout);
  await frame.dom(`document.querySelector(${q(selector)}).click()`);
}

test('the real page: create a KB with a Skill against real core, and the Git-missing notice', { skip: !ready, timeout: 600_000 }, async t => {
  const root = dataDirectory();
  const browser = await chromium(join(root, 'chromium'));
  t.after(() => browser.close());
  await browser.command('Emulation.setDeviceMetricsOverride', { width: 1100, height: 900, deviceScaleFactor: 1, mobile: false });

  const at = await launch(join(root, 'found'));
  t.after(() => at.adapter.close());
  await knowledgePage(at);
  const skillFolder = join(root, 'in');
  mkdirSync(skillFolder, { recursive: true });
  writeFileSync(join(skillFolder, 'SKILL.md'), SKILL);
  at.picks.push([join(skillFolder, 'SKILL.md')]);
  const frame = await openPage(t, at, browser);
  await click(frame, '#new-kb', 30_000);
  await frame.ready(`document.querySelector('#create-dialog')?.open`);
  await frame.dom(`(() => { const field = document.querySelector('#create-name'); field.value = 'Example devices';
    field.dispatchEvent(new Event('input', { bubbles: true })); })()`);
  await click(frame, '#create-skill');
  // 1.0.1: the Skill is taken as it is (no check); the dialog names the file.
  await frame.ready(`${text('#create-skill-state')} === '已選擇：SKILL.md'`, 120_000);
  await click(frame, '#create-submit');
  await frame.ready(`${text('#kb-title')} === 'Example devices'`, 300_000);
  await frame.ready(`Boolean(document.querySelector('#raw-empty, #raw-list'))`, 120_000);
  const listed = (await at.json(await at.request(route + '/runtime', { data: { method: 'repo.list', params: {} },
    headers: { 'X-OEP-Plugin': (await at.json(await at.request(`${route}/pages/${pageId}/${packKnowledgePlugin().digest}`))).token } }))).repos;
  assert.deepEqual(listed.map((repo: Json) => [repo.title, repo.head?.kind]), [['Example devices', 'skill']]);

  // Git missing: OEP cannot find Git, and the page says how to install it instead of a list.
  const missing = await launch(join(root, 'missing'), { git: null });
  t.after(() => missing.adapter.close());
  await knowledgePage(missing);
  const notice = await openPage(t, missing, browser);
  await notice.ready(`Boolean(document.querySelector('#git-missing'))`, 30_000);
  assert.match(await notice.dom<string>(text('#git-message')), /Git for Windows/);
  assert.equal(await notice.dom('document.querySelectorAll("#new-kb, #kb-rows").length'), 0);
});

// ---- 3. The knowledge service ----------------------------------------------------------------------------------------

test('knowledge service from the page calls: connect, create, clone, push, fast-forward pull and the 413 refusal',
  { skip: !ready, timeout: 900_000 }, async t => {
    const root = dataDirectory();
    const binary = resolve(process.env.OEP_KB_TEST_GITEA ?? '.phase0/kb-assets/gitea.exe');
    await downloadGitea(binary);
    const marketTls = await certificate(loadConfig({ OEP_KB_ROOT: join(root, 'marketplace-tls'), OEP_KB_GITEA: binary }));
    const market = await syntheticMarketplace(marketTls);
    t.after(() => market.close());
    const actor = 'Synthetic_Curator';
    market.account(actor, 'synthetic-password');
    const host = await hostedKnowledge(root, { OEP_KB_MARKETPLACE_ORIGIN: market.origin,
      OEP_KB_MARKETPLACE_FINGERPRINT: new X509Certificate(marketTls.cert).fingerprint256 });
    t.after(() => host.close());

    // Two computers: each its own OEP data folder, credentials in memory and the synthetic Marketplace sign-in.
    const computers = [];
    for (const name of ['a', 'b']) {
      const at = await launch(join(root, name));
      t.after(() => at.adapter.close());
      at.adapter.knowledgeService.useMarketplace(async audience => ({ ticket: market.ticket(actor, audience), actor }));
      const { core } = await knowledgePage(at);
      assert.deepEqual(await core.call('repo.service', { action: 'status' }), { connection: null });
      await assert.rejects(core.call('repo.serviceList'), { code: 'service-signed-out' });
      const connected = await core.call('repo.service', { action: 'connect', url: host.proxyOrigin });
      assert.equal(connected.connection.origin, host.proxyOrigin);
      computers.push({ at, core });
    }
    const [a, b] = computers;

    // A makes a KB and publishes it (kb.js publish: repo.remote create with the HEAD it expects).
    const skill = await pick(a.at, a.core, join(root, 'in', 'skill'), { 'SKILL.md': SKILL });
    await a.core.call('repo.create', { id: 'shared-kb', title: 'Shared instruments', about: '' });
    const created = await run(a.core, { kb: 'shared-kb', input: { op: 'run', kind: 'create', id: 'shared-kb', title: 'Shared instruments',
      about: '' }, picks: [skill], processor: 'gateway' });
    await assert.rejects(a.core.call('repo.remote', { id: 'shared-kb', action: 'create' }), { code: 'runtime-input' });
    const published = await a.core.call('repo.remote', { id: 'shared-kb', action: 'create', expectedHead: created.commit });
    assert.equal(published.pushed, true);

    // B lists and copies it (list.js clone), imports cards and pushes; A takes the update as a fast-forward.
    const offered = (await b.core.call('repo.serviceList')).repositories;
    assert.deepEqual(offered.map(({ name, local }: Json) => [name, local]), [['Shared instruments', null]]);
    const cloned = await b.core.call('repo.clone', { repositoryId: offered[0].repositoryId });
    assert.equal(cloned.id, 'shared-kb');
    const cards = await pick(b.at, b.core, join(root, 'in', 'cards'), { 'x100-manual.md': card('x100-manual', SHA_A), 'x100.txt': RAW_A });
    const imported = await run(b.core, { kb: 'shared-kb', input: { op: 'run', kind: 'cards', expectedHead: cloned.head.id }, picks: [cards],
      processor: 'gateway', stage: ['kb.json', 'skill/'] });
    assert.equal(imported.accepted, 1);
    assert.deepEqual(await b.core.call('repo.remote', { id: 'shared-kb', action: 'push', expectedHead: imported.commit }),
      { head: imported.commit, pushed: true });
    const pulled = await a.core.call('repo.remote', { id: 'shared-kb', action: 'pull', expectedHead: created.commit });
    assert.deepEqual(pulled, { head: imported.commit, updated: true });
    // After a pull the page cannot undo the pulled commit (head.undoable is false).
    assert.equal((await head(a.core, 'shared-kb')).undoable, false);

    // The service's request size limit comes back as service-refused { reason: too-large, limit } (HTTP 413).
    const more = await pick(b.at, b.core, join(root, 'in', 'more'), { 'x200-manual.md': card('x200-manual', sha(RAW_B), 'interface'),
      'x200.txt': RAW_B });
    const next = await run(b.core, { kb: 'shared-kb', input: { op: 'run', kind: 'cards', expectedHead: imported.commit }, picks: [more],
      processor: 'gateway', stage: ['kb.json', 'skill/'] });
    host.rejectPush(true);
    await assert.rejects(b.core.call('repo.remote', { id: 'shared-kb', action: 'push', expectedHead: next.commit }),
      (error: Json) => error.code === 'service-refused' && error.params.reason === 'too-large' && error.params.limit > 0);
    host.rejectPush(false);
  });

// ---- 4. Legacy Applications side by side ------------------------------------------------------------------------------

test('Knowledge 1.0.0 beside the legacy Knowledge-Base 1.2.21 and BI Knowledge 1.9.8', { skip: !ready, timeout: 600_000 }, async t => {
  const root = dataDirectory();
  const at = await launch(root);
  t.after(() => at.adapter.close());
  const kb = await packKbSourcesPlugin();
  const bi = gunzipSync(readFileSync(join('plugins', 'frozen', frozenBi.file)));
  for (const [bytes, id] of [[kb.bytes, 'oep.kb-sources'], [bi, 'oep.bi-knowledge']] as const) {
    const previewed = await at.json(await at.request('/api/plugins/preview', { bytes: Uint8Array.from(bytes),
      headers: { 'X-OEP-Filename': encodeURIComponent(id + '.oepapp') } }));
    await at.json(await at.request('/api/plugins/install', { data: { token: previewed.token, consent: true } }));
  }
  const { core } = await knowledgePage(at);
  const installed = await at.json(await at.request('/api/applications')) as Json[];
  assert.deepEqual(installed.map(plugin => [plugin.id, plugin.version, plugin.status]).sort(),
    [['oep.bi-knowledge', '1.9.8', 'enabled'], ['oep.kb-sources', '1.2.21', 'enabled'], [app, '1.0.1', 'enabled']]);
  // Each opens its own page; Knowledge works with its own repositories while the legacy apps are installed.
  for (const [id, page, digest] of [['oep.kb-sources', 'oep.kb-sources.build', verifyPackage(kb.bytes).digest],
    ['oep.bi-knowledge', 'oep.bi-knowledge.build', verifyPackage(bi).digest]]) {
    await at.json(await at.request(`/api/plugins/${id}/pages/${page}/${digest}`));
  }
  await core.call('repo.create', { id: 'beside-kb', title: 'Beside the legacy apps' });
  assert.deepEqual((await core.call('repo.list')).repos.map((repo: Json) => repo.id), ['beside-kb']);
  // The legacy builders still list their own knowledge bases (none here) without seeing Knowledge's repositories.
  assert.ok(!JSON.stringify(await at.json(await at.request('/api/applications'))).includes('beside-kb'));
});
