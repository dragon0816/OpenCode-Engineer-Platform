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
type PageCore = { call: (method: string, params?: Json) => Promise<any>; job: (spec: Json, options?: { signal?: AbortSignal }) => Promise<{ result: Json; output: string | null }> };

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

/** A card for a Skill that declares no tags, relations or sections. */
function plainCard(id: string, rawSha: string) {
  return `---\nformat: oep.card/1\nid: ${id}\ntitle: ${id.replace(/-/g, ' ')}\nraw:\n  - sha256: ${rawSha}\n    locator: p. 1\n---\n` +
    '\n## Summary\nThe X100 is calibrated every 18 months.\n\n## Evidence\n> Calibration interval: 18 months. [raw 1, p. 1]\n';
}

/** A PDF with one text page and one image-only ("scanned") page (the app's tests build the same in fixtures.py). */
function scannedPdf(pages: [string, string][] = [['text', 'Synthetic X400 manual, page one.'], ['image', '']]) {
  const objects = new Map<number, Buffer>();
  objects.set(1, Buffer.from('<< /Type /Catalog /Pages 2 0 R >>'));
  objects.set(3, Buffer.from('<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>'));
  const pixels = Buffer.from(Array.from({ length: 64 }, (_, index) => index * 4));
  objects.set(4, Buffer.concat([Buffer.from('<< /Type /XObject /Subtype /Image /Width 8 /Height 8 /ColorSpace /DeviceGray ' +
    '/BitsPerComponent 8 /Length 64 >>\nstream\n'), pixels, Buffer.from('\nendstream')]));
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
  const calls = { generate: 0, split: 0, vision: 0, answer: 0, judge: 0 };
  const appModels = { generate: async (system: string, user: string) => {
    calls.generate++;
    // Stage 5 測試 (prompts/answer.md, prompts/judge.md): answer from the first card given, judge by the 18-month fact.
    if (system.startsWith('# Answer a question from a knowledge base')) {
      calls.answer++;
      const first = /<card id="([^"]+)">/.exec(user)?.[1];
      if (!first) return { content: 'Found: no\nCards: none\n\nThe knowledge base does not say.', finish: 'stop' };
      return { content: `Found: yes\nCards: ${first}\n\nThe X100 is calibrated every 18 months.`, finish: 'stop' };
    }
    if (system.startsWith('# Check an answer against the expected answer')) {
      calls.judge++;
      const expected = /<expected_answer>\n(.*)\n<\/expected_answer>/.exec(user)?.[1] ?? '';
      return { content: expected.includes('18 months') ? 'YES. Both give 18 months.' : 'NO. The answer gives 18 months.', finish: 'stop' };
    }
    if (user.includes('Paragraph 01.') && user.includes('Paragraph 40.')) {
      calls.split++;
      throw new GenerateError('context-too-long');
    }
    const found = /Raw file SHA-256: ([0-9a-f]{64})/.exec(user);
    assert.ok(found, 'every card prompt names its raw file');
    const topic = /Interface:/.test(user) ? 'interface' : 'calibration';
    // The same text gives the same card id, as a Skill change expects of the model (it replaces the Skill's cards).
    const start = /Characters (\d+)/.exec(user)?.[1] ?? '0';
    // A Skill without tags or sections (the runner says so in the prompt): a card with only Summary and Evidence.
    if (system.includes('This Skill declares no tags')) return { content: `${MARK}\n${plainCard(`gen-${found[1].slice(0, 8)}-${start}`, found[1])}`, finish: 'stop' };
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

// ---- 1b. The 1.0.1 stage jobs against real core ---------------------------------------------------------------------

// What the page stages for each job (payload/ui/kb.js firstStage).
const STAGE = {
  store: ['kb.json', 'skill/'], generate: ['kb.json', 'skill/', 'selection.json', '.index/'],
  index: ['kb.json', 'skill/', 'cards/', 'raw/', '.index/', 'selection.json'], browse: ['.index/'],
  rawList: ['kb.json', 'selection.json', '.index/index.sqlite'], cardList: ['cards/', 'selection.json'],
  verify: ['kb.json', 'skill/', 'cards/', '.index/index.sqlite'], select: ['selection.json'],
  questions: ['questions.json'], ask: ['.index/index.sqlite'],
  questionsSave: ['questions.json', '.index/index.sqlite', '.index/summary.json'],
};

test('stage jobs on real core: a header-less Skill, store, raw-list, select, generate, card-list, verify, settings, raw-text, raw-bytes and db-*',
  { skip: !ready, timeout: 900_000 }, async () => {
    const root = dataDirectory();
    const at = await launch(root);
    try {
      const { core } = await knowledgePage(at);
      const kb = 'stages-kb';
      const job = async (input: Json, stage: string[]) => (await core.job({ input, repo: { id: kb, stage } })).result;
      const now = async () => (await head(core, kb)).id as string;

      // A Skill file without a header is never refused: it becomes the body of a conforming Skill (1.0.1, owner).
      const skill = await pick(at, core, join(root, 'in', 'skill'), { 'notes.txt': 'Make one card per topic. Quote the manual word for word.\n' });
      await core.call('repo.create', { id: kb, title: 'Stage notes', about: '' });
      const created = await run(core, { kb, input: { op: 'run', kind: 'create', id: kb, title: 'Stage notes', about: '' }, picks: [skill],
        processor: 'gateway' });
      assert.deepEqual(created.skill, { name: 'Stage notes', tags: 0, builtin: false, adjusted: true });
      const kbFolder = join(root, 'plugin-data', app, 'repos', kb);
      assert.match(readFileSync(join(kbFolder, 'skill', 'SKILL.md'), 'utf8'), /^---\n[\s\S]*\n---\n[\s\S]*Make one card per topic/);

      // ① store: the raw files are kept (and converted) without cards; an image format is refused with its reason.
      const raw = await pick(at, core, join(root, 'in', 'raw'), { 'x100.txt': RAW_A, 'x200.txt': RAW_B,
        'picture.gif': Buffer.from('GIF89a\x01\x00\x01\x00\x00\x00\x00;', 'latin1') });
      const stored = await run(core, { kb, input: { op: 'run', kind: 'store', expectedHead: created.commit }, picks: [raw], processor: 'gateway',
        stage: STAGE.store });
      assert.deepEqual(stored.stored.map((item: Json) => item.name).sort(), ['x100.txt', 'x200.txt']);
      assert.deepEqual(stored.rejected.map((item: Json) => [item.name, item.code]), [['picture.gif', 'image-format']]);
      assert.equal((await head(core, kb)).kind, 'import');
      let rows = (await job({ op: 'raw-list' }, STAGE.rawList)).raw as Json[];
      assert.deepEqual(rows.map(row => [row.name, row.converted, row.processed, row.used]).sort(),
        [['x100.txt', true, false, true], ['x200.txt', true, false, true]]);

      // 選用: x200 is left out, committed as a settings commit; the page then rebuilds the index.
      const shaB = sha(RAW_B);
      const selected = await job({ op: 'select', raw: { [shaB]: false }, expectedHead: await now() }, STAGE.select);
      assert.equal(selected.changed, true);
      assert.equal((await head(core, kb)).kind, 'settings');
      await run(core, { kb, input: { op: 'index', expectedHead: await now() }, processor: 'gateway', stage: STAGE.index });

      // ② generate: cards only for the used raw file without cards; the card has no tags (the Skill declares none).
      const generated = await run(core, { kb, input: { op: 'run', kind: 'generate', expectedHead: await now() }, processor: 'gateway',
        stage: STAGE.generate });
      assert.equal(generated.accepted, 1, JSON.stringify(generated));
      assert.match(generated.commit, /^[0-9a-f]{40}$/);
      rows = (await job({ op: 'raw-list' }, STAGE.rawList)).raw as Json[];
      assert.deepEqual(rows.map(row => [row.sha256 === SHA_A, row.processed, row.used]).sort(), [[false, false, false], [true, true, true]]);
      const cards = (await job({ op: 'card-list' }, STAGE.cardList)).cards as Json[];
      assert.equal(cards.length, 1);
      assert.deepEqual([cards[0].used, Object.keys(cards[0].tags ?? {})], [true, []]);
      // Nothing left: the next ② run ends at once without a commit.
      const again = await run(core, { kb, input: { op: 'run', kind: 'generate', expectedHead: await now() }, processor: 'gateway',
        stage: STAGE.generate });
      assert.deepEqual([again.commit, again.pending], [null, 0]);
      // A raw list that is not SHA-256 hashes never reaches the output folders.
      await assert.rejects(core.job({ input: { op: 'run', kind: 'generate', processor: 'gateway', step: 'generate', raw: ['../escape'],
        expectedHead: await now() }, repo: { id: kb, stage: STAGE.generate } }), { code: 'run-invalid' });

      // ③ verify checks every card again; leaving the card out removes it from the index the agent tools read.
      const verified = await job({ op: 'verify' }, STAGE.verify);
      assert.deepEqual([verified.checked, verified.accepted, verified.rejected], [1, 1, []]);
      assert.equal((await job({ op: 'select', cards: { [cards[0].id]: false }, expectedHead: await now() }, STAGE.select)).changed, true);
      await run(core, { kb, input: { op: 'index', expectedHead: await now() }, processor: 'gateway', stage: STAGE.index });
      const browsed = await job({ op: 'browse', head: await now() }, STAGE.browse);
      assert.deepEqual([browsed.counts.cards, browsed.cards.length], [0, 0]);
      assert.equal(((await job({ op: 'card-list' }, STAGE.cardList)).cards as Json[])[0].used, false);

      // 設定: the name is committed to kb.json (Kind: settings), then core's record follows.
      const renamed = await job({ op: 'settings', title: 'Stage notes v2', about: 'Synthetic', expectedHead: await now() }, ['kb.json']);
      assert.equal(renamed.changed, true);
      assert.equal((await head(core, kb)).kind, 'settings');
      await core.call('repo.update', { id: kb, title: 'Stage notes v2', about: 'Synthetic' });
      assert.equal(JSON.parse(readFileSync(join(kbFolder, 'kb.json'), 'utf8')).title, 'Stage notes v2');
      assert.equal((await core.call('repo.list')).repos.find((repo: Json) => repo.id === kb).title, 'Stage notes v2');

      // raw-text: overlapping quotes are marked once, so the page repeats no text.
      const text = await job({ op: 'raw-text', sha256: SHA_A, quotes: ['Calibration interval: 18', 'interval: 18 months.'] },
        [`.index/text/${SHA_A}.txt`]);
      assert.equal(text.found, true);
      assert.equal(text.marks.length, 1);
      assert.equal(text.text.slice(text.marks[0][0], text.marks[0][1]), 'Calibration interval: 18 months.');

      // 1.0.5 raw-bytes: the stored file's bytes in ranges through core's repo.read (the job stages nothing).
      const rawPath = (await job({ op: 'raw-list' }, STAGE.rawList)).raw.find((row: Json) => row.sha256 === SHA_A).path as string;
      const first = await job({ op: 'raw-bytes', path: rawPath, offset: 0 }, []);
      assert.deepEqual([Buffer.from(first.base64, 'base64').toString('utf8'), first.size, first.next], [RAW_A, Buffer.byteLength(RAW_A), null]);
      await assert.rejects(core.job({ input: { op: 'raw-bytes', path: 'kb.json', offset: 0 }, repo: { id: kb, stage: [] } }), { code: 'run-invalid' });
      const large = await pick(at, core, join(root, 'in', 'large'), { 'large.txt': 'Synthetic line of a long manual.\n'.repeat(9000) });
      await run(core, { kb, input: { op: 'run', kind: 'store', expectedHead: await now() }, picks: [large], processor: 'gateway', stage: STAGE.store });
      const largePath = (await job({ op: 'raw-list' }, STAGE.rawList)).raw.find((row: Json) => row.name === 'large.txt').path as string;
      const parts: Buffer[] = [];
      for (let offset: number | null = 0; offset !== null;) {
        const part = await job({ op: 'raw-bytes', path: largePath, offset }, []);
        parts.push(Buffer.from(part.base64, 'base64'));
        offset = part.next;
      }
      assert.equal(parts.length, 3, 'three 128 KiB ranges');
      assert.equal(Buffer.concat(parts).toString('utf8'), 'Synthetic line of a long manual.\n'.repeat(9000));

      // 1.0.5 ④ 資料庫內容: the index read-only in the sandboxed worker.
      await run(core, { kb, input: { op: 'index', expectedHead: await now() }, processor: 'gateway', stage: STAGE.index });
      const tables = await job({ op: 'db-tables' }, ['.index/index.sqlite']);
      assert.equal(tables.tables.find((table: Json) => table.name === 'raw').rows, 3);
      assert.equal(tables.builtFrom, await now());
      const sorted = await job({ op: 'db-rows', table: 'raw', sort: 'bytes', desc: true }, ['.index/index.sqlite']);
      assert.equal(sorted.rows[0][sorted.columns.indexOf('path')], largePath);
      const query = await job({ op: 'db-query', sql: 'SELECT path FROM raw ORDER BY bytes' }, ['.index/index.sqlite']);
      assert.deepEqual([query.rows.length, query.rows.at(-1)[0], query.more], [3, largePath, false]);
      assert.equal((await job({ op: 'db-query', sql: 'DELETE FROM raw' }, ['.index/index.sqlite'])).failed.kind, 'write');
      assert.equal((await job({ op: 'db-query', sql: "ATTACH DATABASE 'x.db' AS x" }, ['.index/index.sqlite'])).failed.kind, 'write');
      assert.equal((await job({ op: 'db-query', sql: 'SELECT 1; SELECT 2' }, ['.index/index.sqlite'])).failed.kind, 'multiple');
      // 1.0.6: 結構 and 說明 (EXPLAIN QUERY PLAN) in the real worker; helper tables are marked.
      const schema = await job({ op: 'db-schema', table: 'raw' }, ['.index/index.sqlite']);
      assert.deepEqual(schema.columns.find((column: Json) => column.name === 'path'), { name: 'path', type: 'TEXT', notnull: true, default: null, pk: 1 }); // a STRICT table's primary key is NOT NULL
      assert.match(schema.sql, /^CREATE TABLE raw/);
      const plan = await job({ op: 'db-query', sql: "SELECT path FROM raw WHERE sha256 = 'x'", explain: true }, ['.index/index.sqlite']);
      assert.equal(plan.explain, true);
      assert.ok(plan.columns.includes('detail'));
      assert.equal(tables.tables.find((table: Json) => table.name === 'sqlite_schema').helper, true);
      assert.equal((await job({ op: 'db-tables' }, ['.index/index.sqlite'])).tables.find((table: Json) => table.name === 'raw').rows, 3);
      // 1.0.6 second review #5: a query has no time limit (few steps, each slow: about 20 s here); 取消 stops it in the
      // real worker, and the next query runs.
      const controller = new AbortController();
      const long = core.job({ input: { op: 'db-query', sql: "WITH RECURSIVE n(x) AS (SELECT 1 UNION ALL SELECT x + 1 FROM n WHERE x < 6000) " +
        "SELECT SUM(LENGTH(REPLACE(HEX(RANDOMBLOB(500000)), 'A', 'BB'))) FROM n" }, repo: { id: kb, stage: ['.index/index.sqlite'] } },
      { signal: controller.signal });
      const cancelledAt = setTimeout(() => controller.abort(), 3_000);
      const began = Date.now();
      await assert.rejects(long, (error: Json) => error.code === 'cancelled');
      clearTimeout(cancelledAt);
      assert.ok(Date.now() - began < 12_000, 'cancelled, not run to its end');
      assert.deepEqual((await job({ op: 'db-query', sql: 'SELECT COUNT(*) FROM raw' }, ['.index/index.sqlite'])).rows, [[3]]);
    } finally { await at.adapter.close(); }
  });

test('stage 5 測試 on real core: import a question set leniently, save it in the knowledge base, run every question with the Gateway',
  { skip: !ready, timeout: 900_000 }, async () => {
    const root = dataDirectory();
    const at = await launch(root);
    try {
      const { core } = await knowledgePage(at);
      const kb = 'bench-kb';
      const job = async (input: Json, stage: string[]) => (await core.job({ input, repo: { id: kb, stage } })).result;
      const now = async () => (await head(core, kb)).id as string;
      const skill = await pick(at, core, join(root, 'in', 'skill'), { 'SKILL.md': SKILL });
      await core.call('repo.create', { id: kb, title: 'Bench notes', about: '' });
      const created = await run(core, { kb, input: { op: 'run', kind: 'create', id: kb, title: 'Bench notes', about: '' }, picks: [skill],
        processor: 'gateway' });
      const raw = await pick(at, core, join(root, 'in', 'raw'), { 'x100.txt': RAW_A, 'x200.txt': RAW_B });
      await run(core, { kb, input: { op: 'run', kind: 'store', expectedHead: created.commit }, picks: [raw], processor: 'gateway', stage: STAGE.store });
      const generated = await run(core, { kb, input: { op: 'run', kind: 'generate', expectedHead: await now() }, processor: 'gateway',
        stage: STAGE.generate });
      assert.equal(generated.accepted, 2, JSON.stringify(generated));
      await run(core, { kb, input: { op: 'index', expectedHead: await now() }, processor: 'gateway', stage: STAGE.index });
      const cardA = `gen-${SHA_A.slice(0, 8)}-0`;

      // No questions.json yet: staging the missing file is fine and the set is empty.
      assert.deepEqual(await job({ op: 'questions' }, STAGE.questions), { questions: [], total: 0, skipped: 0, next: null });

      // Import (the legacy JSON format): unreadable entries are skipped and counted, the file is never refused.
      const file = await pick(at, core, join(root, 'in', 'questions'), { 'questions.json': JSON.stringify([
        { id: 'q-cal', query: 'What is the X100 calibration interval?', answer: '18 months', class: 'answerable', evidence: [cardA] },
        { query: 'What is the X100 calibration interval in years?', answer: '1.5 years and 12 months', class: 'answerable' },
        { query: '' }, 42,
        { id: 'q-none', query: 'What is the X900 battery life?', answer: null, class: 'no-evidence', evidence: [] },
      ]) });
      // 1.0.4: the worker adds the questions to the stored set and commits (Kind: settings); the page never sends the set.
      const indexed = await now();
      const imported = (await core.job({ input: { op: 'questions-import', expectedHead: indexed }, picks: [file],
        repo: { id: kb, stage: STAGE.questionsSave } })).result;
      assert.deepEqual([imported.skipped, imported.found, imported.added, imported.total, imported.changed], [2, 3, 3, 3, true]);
      assert.equal((await head(core, kb)).kind, 'settings');
      const kbFolder = join(root, 'plugin-data', app, 'repos', kb);
      assert.deepEqual(JSON.parse(readFileSync(join(kbFolder, 'questions.json'), 'utf8')).map((item: Json) => item.query),
        ['What is the X100 calibration interval?', 'What is the X100 calibration interval in years?', 'What is the X900 battery life?']);
      // An edit by id (questions-save changes): the same question again changes nothing; a delete of a missing id neither.
      const saved = await job({ op: 'questions-save', changes: [{ put: { id: 'q-none', query: 'What is the X900 battery life?',
        answer: null, class: 'no-evidence', evidence: [] } }, { delete: 'q-gone' }], expectedHead: await now() }, STAGE.questionsSave);
      assert.deepEqual([saved.changed, saved.total], [false, 3]);
      const { questions, next } = await job({ op: 'questions' }, STAGE.questions);
      assert.deepEqual([questions.length, next], [3, null]);
      // The questions.json commit carried the index over on real core: it names HEAD, so nothing is rebuilt.
      assert.notEqual(await now(), indexed);
      assert.equal((await job({ op: 'summary' }, ['.index/summary.json'])).builtFrom, await now());
      assert.equal((await job({ op: 'index-status', head: await now() }, ['.index/index.sqlite'])).stale, false);

      // Every question through the agent tools' retrieval and the Gateway: answer, cited cards and the checks.
      const results = [];
      for (const question of questions) {
        results.push(await run(core, { kb, input: { op: 'ask', question }, processor: 'gateway', stage: STAGE.ask }));
      }
      const [calibration, years, none] = results;
      assert.equal(calibration.match, true, JSON.stringify(calibration));
      assert.deepEqual(calibration.checks.cards, { ok: true, missing: [] });
      assert.equal(calibration.checks.answer.ok, true);
      assert.ok(calibration.cited.some((item: Json) => item.id === cardA && item.known), JSON.stringify(calibration.cited));
      assert.match(calibration.answer, /18 months/);
      // The judge says no: a mismatch, with the judge's reason.
      assert.equal(years.match, false, JSON.stringify(years));
      assert.equal(years.checks.answer.ok, false);
      assert.match(years.checks.answer.reason, /18 months/);
      // Nothing about the X900: the right answer is "not in the knowledge base".
      assert.equal(none.found, false, JSON.stringify(none));
      assert.equal(none.match, true);
      assert.deepEqual([at.gateway.calls.answer, at.gateway.calls.judge], [3, 2]);
      // A run changes nothing in the knowledge base.
      assert.equal((await head(core, kb)).kind, 'settings');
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

  // 1.0.5: a stored PDF previews in OEP's real app frame (the packaged pdf.js under the page's own CSP, its fonts through
  // assets.pdf), read from the repository in ranges by the raw-bytes job.
  writeFileSync(join(skillFolder, 'x500.pdf'), scannedPdf([['text', 'Synthetic X500 sheet, page one.'], ['text', 'Page two.']]));
  at.picks.push([join(skillFolder, 'x500.pdf')]);
  await click(frame, '#raw-files');
  await frame.ready(`${text('#raw-picked')} === '1 個檔案'`, 30_000);
  await click(frame, '#run-raw');
  await click(frame, '[data-preview]', 300_000);
  await frame.ready(`document.querySelector('#pdf-paper')?.dataset.rendered === '1'`, 120_000);
  assert.equal(await frame.dom<string>(text('#pdf-count')), '/ 2');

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
    [['oep.bi-knowledge', '1.9.8', 'enabled'], ['oep.kb-sources', '1.2.21', 'enabled'], [app, '1.0.6', 'enabled']]);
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
