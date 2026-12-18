// A fake OEP core and a fake Knowledge worker for developing and testing the page without OEP (design §9 S13: "against
// the call list of §6.2 with a fake bridge"). It keeps knowledge bases in memory and answers the page's bridge calls
// with core's real shapes (design §6.2, §6.2.1; S14 aligned them with core A and core B): runtime refusals arrive as
// `plugin-<code>` in error.detail.code, a worker failure is a succeeded job whose result is { error, params, reason }.
// Tests steer it through window.fake. Synthetic data only. Not part of the Application package.

const pause = ms => new Promise(resolve => setTimeout(resolve, ms));
const clone = value => structuredClone(value);
let counter = 0;
const nextId = prefix => `${prefix}-${++counter}`;
const sha = text => {
  // A stable fake SHA-256 (64 hex characters) from a name; not a real hash.
  let a = 0x811c9dc5;
  let out = '';
  for (let round = 0; out.length < 64; round++) {
    for (const char of text + round) a = Math.imul(a ^ char.charCodeAt(0), 0x01000193) >>> 0;
    out += a.toString(16).padStart(8, '0');
  }
  return out.slice(0, 64);
};
const stem = name => name.replace(/^.*[\\/]/, '').replace(/\.[^.]+$/, '');
const slug = name => stem(name).toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '') || 'card';

/** A refusal shaped as the runtime's PluginError: the bridge passes detail { code: 'plugin-<code>', params } to the page. */
export function refusal(code, params) {
  const prefixed = 'plugin-' + code;
  return Object.assign(new Error(code), { code: prefixed, detail: { code: prefixed, ...(params && { params }) } });
}

/** A worker failure as app A answers it: the job succeeds with { error, params, reason } (dispatch.py). */
const workerFailure = (code, params = {}) => ({ error: code, params, reason: { code, en: 'Synthetic worker reason', 'zh-TW': '合成的原因' } });

const exampleSkill = { name: 'example-instrument-specs', tags: { product: { required: true }, topic: { required: true, values: ['calibration', 'interface', 'safety', 'specifications'] } }, sections: ['Specifications', 'Procedure'] };

// ---- 1.0.5: synthetic file bytes for 1 原始資料's preview (raw-bytes) ----

/** A small valid PDF of `pages` pages, each with one line of Helvetica text (ASCII only, offsets counted exactly). */
export function syntheticPdf(lines) {
  const objects = ['<< /Type /Catalog /Pages 2 0 R >>', ''];
  const kids = [];
  for (const line of lines) {
    const page = objects.length + 1;
    const stream = `BT /F1 20 Tf 60 700 Td (${line.replace(/[()\\]/g, '')}) Tj ET 0.2 0.4 0.8 rg 60 600 300 40 re f`;
    objects.push(`<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Contents ${page + 1} 0 R /Resources << /Font << /F1 << /Type /Font /Subtype /Type1 /BaseFont /Helvetica >> >> >> >>`);
    objects.push(`<< /Length ${stream.length} >>\nstream\n${stream}\nendstream`);
    kids.push(`${page} 0 R`);
  }
  objects[1] = `<< /Type /Pages /Kids [${kids.join(' ')}] /Count ${kids.length} >>`;
  let text = '%PDF-1.4\n';
  const offsets = [];
  objects.forEach((body, index) => { offsets.push(text.length); text += `${index + 1} 0 obj\n${body}\nendobj\n`; });
  const xref = text.length;
  text += `xref\n0 ${objects.length + 1}\n0000000000 65535 f \n` + offsets.map(at => String(at).padStart(10, '0') + ' 00000 n \n').join('');
  text += `trailer\n<< /Size ${objects.length + 1} /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF\n`;
  return new TextEncoder().encode(text);
}

/** A synthetic PNG chart drawn on a canvas of the host page. */
function syntheticPng() {
  const canvas = document.createElement('canvas');
  canvas.width = 480;
  canvas.height = 300;
  const context = canvas.getContext('2d');
  context.fillStyle = '#ffffff';
  context.fillRect(0, 0, 480, 300);
  context.fillStyle = '#1b2630';
  context.font = '20px sans-serif';
  context.fillText('Synthetic X100 response chart', 24, 36);
  [[60, 120], [140, 80], [220, 160], [300, 200], [380, 140]].forEach(([x, height], index) => {
    context.fillStyle = ['#2f6fb2', '#3f8f5f', '#b2742f', '#8a4fb2', '#b23f5a'][index];
    context.fillRect(x, 270 - height, 56, height);
  });
  const binary = atob(canvas.toDataURL('image/png').split(',')[1]);
  return Uint8Array.from(binary, char => char.charCodeAt(0));
}

/** A synthetic web page with things the preview must not run or load: a script, an event attribute, a remote image. */
export const syntheticHtml = `<!doctype html><html><head><meta charset="utf-8"><title>X100 overview</title>
<style>h1 { color: red; }</style>
<script>parent.postMessage('kb-html-script-ran', '*'); document.title = 'script ran';</script></head>
<body onload="parent.postMessage('kb-html-body-ran', '*')" style="background: red" class="synthetic-body"><h1>X100 overview</h1><p onclick="parent.postMessage('kb-html-click-ran', '*')">Synthetic overview of the fictional X100 bench instrument.</p>
<table><thead><tr><th>Property</th><th>Value</th></tr></thead><tbody><tr><td>Calibration interval</td><td>18 months</td></tr></tbody></table>
<p><a href="https://example.com/x100">Example link</a> <img src="https://example.com/remote.png" alt="remote"></p>
<form action="https://example.com/submit"><input name="q"></form><iframe src="https://example.com/"></iframe></body></html>`;

function card(id, title, tags, origin, raw) {
  return { id, title, tags, origin, raw, relations: [], sections: [
    { name: 'Summary', body: `${title}. Synthetic example text.` },
    { name: 'Evidence', body: `> Synthetic quoted passage. [raw 1, p. 1]` },
    { name: 'Specifications', body: '| Property | Value |\n| --- | --- |\n| Example | 42 |' },
  ] };
}

export function createFake() {
  const fake = {
    git: 'found',
    repos: new Map(),
    helpers: [{ id: 'claude-code', label: 'Claude Code', provider: 'claude-code', ready: true },
      { id: 'codex', label: 'Codex', provider: 'codex', ready: false, reason: 'probe-timeout' }],
    /** What helpers.list { recheck: true } finds next, per helper id. */
    recheck: {},
    service: { state: 'connected', repositories: [{ repositoryId: 'svc-shared-procedures', kbId: 'kb-procedures', name: 'example-procedures' },
      { repositoryId: 'svc-example-manuals', kbId: 'kb-manuals', name: 'example-manuals' }] },
    /** The next refusal of repo.remote (push/pull/create): { code, params }. */
    remoteRefusal: null,
    /** What the next pull brings: number of new cards. */
    pullCards: 1,
    /** The next helpers.run failure: { code, params }. */
    helperFailure: null,
    /** Picks the next files.pick calls return, in order: { names: [...], kind?, count? } or 'cancel'. */
    picks: [],
    picked: new Map(),
    /** A job op that fails next: { op, code }. */
    jobFailure: null,
    /** raw-text marks to answer instead of the located quotes. */
    rawMarks: null,
    jobDelay: 60,
    /** 1.0.5: bytes per raw-bytes answer (core's repo.read range is 128 KiB), and every raw-bytes request made. */
    rangeBytes: 131072,
    byteReads: [],
    calls: [],
    opened: [],
    downloads: [],
    emit: () => {},
    jobs: new Map(),
  };

  // ---- seed data ----
  function addRepo({ id, title, about = '', remote = null, cards = [], raw = [], kind = 'import', undoable }) {
    const kb = { id, title, about, created: '2026-12-01T09:00:00Z', remote, skill: clone(exampleSkill), commits: [], dirty: false, indexHead: null,
      skillRaw: raw.map(item => item.sha256), selection: { raw: new Set(), cards: new Set() } };
    commit(kb, kind, new Map(cards.map(item => [item.id, item])), new Map(raw.map(item => [item.sha256, item])), undoable);
    kb.indexHead = kb.commits.at(-1).id;
    fake.repos.set(id, kb);
    return kb;
  }
  function commit(kb, kind, cards, raw, undoable) {
    // Core computes undoable: only an import commit this OEP made (not one that came with a clone or a pull).
    const head = { id: sha(kb.id + kb.commits.length + kind).slice(0, 40), time: new Date(Date.UTC(2026, 11, 17, 10, 2 + kb.commits.length)).toISOString(), kind,
      undoable: kind === 'import' && undoable !== false };
    kb.commits.push({ ...head, cards: clone(cards), raw: clone(raw) });
    return head;
  }
  const head = kb => kb.commits.at(-1);
  fake.seed = () => {
    const raw = ['x100-user-manual.pdf', 'x200-datasheet.pdf'].map(name => ({ sha256: sha(name), path: `raw/${sha(name).slice(0, 12)}-${slug(name)}.pdf`, name }));
    const cards = [
      card('x100-calibration-interval', 'X100 calibration interval', { product: ['X100'], topic: ['calibration'] }, 'skill', [{ n: 1, ...raw[0], locator: 'p. 12' }]),
      card('x100-front-panel', 'X100 front panel overview', { product: ['X100'], topic: ['interface'] }, 'skill', [{ n: 1, ...raw[0], locator: 'p. 3' }]),
      card('x200-safety-notes', 'X200 safety notes', { product: ['X200'], topic: ['safety'] }, 'import', [{ n: 1, ...raw[1], locator: 'p. 2' }]),
    ];
    cards[0].relations = [{ type: 'part-of', card: 'x100-front-panel', title: 'X100 front panel overview', direction: 'out', resolved: true },
      { type: 'see-also', card: 'x100-accessories', direction: 'out', resolved: false }];
    addRepo({ id: 'example-instruments', title: 'Example instruments', about: 'Specifications of example instruments', cards, raw });
    addRepo({ id: 'example-procedures', title: 'Example procedures', about: '', remote: { serviceId: 'svc', repositoryId: 'svc-shared-procedures', kbId: 'kb-procedures' },
      cards: [card('proc-warm-up', 'Warm-up procedure', { product: ['X100'], topic: ['specifications'] }, 'import', [{ n: 1, ...raw[1] }])], raw: [raw[1]],
      kind: 'import', undoable: false });
  };

  /** 1.0.5: adds preview files to a knowledge base (one commit): HTML, PDF, PNG, Word, and a PDF too large to load by itself. */
  fake.addPreviewFiles = (id = 'example-instruments') => {
    const kb = fake.repos.get(id);
    const files = [
      ['x100-overview.html', new TextEncoder().encode(syntheticHtml)],
      ['x100-datasheet.pdf', syntheticPdf(['Synthetic X100 datasheet page 1', 'Synthetic X100 datasheet page 2'])],
      ['x100-response-chart.png', syntheticPng()],
      ['x100-service-notes.docx', new TextEncoder().encode('PK synthetic docx bytes')],
      ['x900-large-scan.pdf', null],
    ];
    const raw = new Map(head(kb).raw);
    for (const [name, data] of files) {
      const item = { sha256: sha(name), path: `raw/${sha(name).slice(0, 12)}-${name}`, name, data, bytes: data ? data.length : 3 * 1024 * 1024 + 4321 };
      raw.set(item.sha256, item);
    }
    commit(kb, 'import', new Map(head(kb).cards), raw);
    kb.indexHead = head(kb).id;
    return [...raw.values()].filter(item => item.data !== undefined).map(({ sha256, path, name }) => ({ sha256, path, name }));
  };

  /** 1.0.5 ④ 資料庫內容: the index as tables, from the indexed commit (as kbapp/index.py builds them). */
  function indexTables(kb) {
    const state = kb.commits.find(item => item.id === kb.indexHead);
    const cards = [...state.cards.values()].filter(item => !kb.selection.cards.has(item.id));
    const tags = [];
    for (const item of cards) for (const [name, values] of Object.entries(item.tags ?? {})) for (const value of values) if (!tags.some(tag => tag[1] === name && tag[2] === value)) tags.push([tags.length + 1, name, value]);
    return {
      meta: { columns: ['key', 'value'], rows: [['format', 'oep.kb-index/1'], ['built_from', kb.indexHead], ['skill_name', kb.skill?.name ?? '']] },
      cards: { columns: ['id', 'format', 'origin', 'title', 'path', 'summary', 'body'], rows: cards.map(item =>
        [item.id, 'oep.card/1', item.origin, item.title, `cards/${item.id}.md`, item.sections?.[0]?.body ?? '', (item.sections ?? []).map(section => section.body).join('\n\n')]) },
      raw: { columns: ['path', 'sha256', 'bytes', 'media_type', 'text_chars'], rows: [...state.raw.values()].map(item =>
        [item.path, item.sha256, item.bytes ?? 2048, /\.pdf$/.test(item.name) ? 'application/pdf' : 'text/plain', /blank|x200/.test(item.name) ? null : 1200]) },
      tags: { columns: ['id', 'name', 'value'], rows: tags },
      card_tags: { columns: ['card_id', 'tag_id'], rows: cards.flatMap(item => Object.entries(item.tags ?? {}).flatMap(([name, values]) =>
        values.map(value => [item.id, tags.find(tag => tag[1] === name && tag[2] === value)[0]]))) },
      relations: { columns: ['from_id', 'type', 'to_id', 'resolved'], rows: cards.flatMap(item => (item.relations ?? []).map(relation =>
        [item.id, relation.type, relation.card, relation.resolved === false ? 0 : 1])) },
    };
  }
  const compareCells = (a, b) => (a === null) - (b === null) || (typeof a === 'number' && typeof b === 'number' ? a - b : String(a) < String(b) ? -1 : String(a) > String(b) ? 1 : 0);
  const shownCell = value => typeof value === 'string' && value.length > 2000 ? { text: value.slice(0, 2000), cut: value.length } : value;

  /** The fake's read-only SQL: SELECT <columns | *> FROM <table> [LIMIT n]; anything that would write is refused as SQLite would. */
  const writes = new Set(['INSERT', 'UPDATE', 'DELETE', 'REPLACE', 'CREATE', 'DROP', 'ALTER', 'ATTACH', 'DETACH', 'PRAGMA',
    'VACUUM', 'REINDEX', 'ANALYZE', 'BEGIN', 'COMMIT', 'ROLLBACK', 'SAVEPOINT', 'RELEASE', 'END']);
  function fakeQuery(kb, sql, explain) {
    const text = String(sql ?? '').trim();
    if (!text) return { failed: { kind: 'empty', message: '' } };
    if (/;\s*\S/.test(text)) return { failed: { kind: 'multiple', message: 'You can only execute one statement at a time.' } };
    const word = text.split(/\s+/)[0].toUpperCase().replace(/;$/, '');
    // As SQLite does: a statement it knows that would change something is refused by the authorizer; a word it does
    // not know (a typo such as SELEC) is a syntax error.
    if (writes.has(word)) return { failed: { kind: 'write', message: 'not authorized', statement: word } };
    if (word !== 'SELECT' && word !== 'WITH') return { failed: { kind: 'sql', message: 'near "' + text.split(/\s+/)[0] + '": syntax error' } };
    // 1.0.6: a recursive query without an end stops at the worker's step budget (review S6).
    if (/recursive/i.test(text)) return { failed: { kind: 'slow', message: 'interrupted' } };
    if (explain) {
      const from = /\bfrom\s+(\w+)/i.exec(text)?.[1] ?? 'cards';
      return { columns: ['id', 'parent', 'notused', 'detail'], rows: [[2, 0, 0, 'SCAN ' + from]], shown: 1, more: false, cap: 500, explain: true, cut: false };
    }
    const match = /^select\s+(.+?)\s+from\s+(\w+)(?:\s+limit\s+(\d+))?\s*;?$/i.exec(text);
    if (!match) return { failed: { kind: 'sql', message: 'near "' + text.split(/\s+/).slice(-1)[0] + '": syntax error' } };
    const table = indexTables(kb)[match[2]];
    if (!table) return { failed: { kind: 'sql', message: 'no such table: ' + match[2] } };
    const wanted = match[1].trim() === '*' ? table.columns : match[1].split(',').map(name => name.trim());
    const missing = wanted.find(name => !table.columns.includes(name));
    if (missing) return { failed: { kind: 'sql', message: 'no such column: ' + missing } };
    const cap = fake.queryCap ?? 500;
    const rows = table.rows.slice(0, match[3] ? Number(match[3]) : undefined).map(row => wanted.map(name => shownCell(row[table.columns.indexOf(name)])));
    return { columns: wanted, rows: rows.slice(0, cap), shown: Math.min(cap, rows.length), more: rows.length > cap, cap };
  }

  // ---- the bridge calls of design §6.2 ----
  const listRepo = kb => ({ id: kb.id, title: kb.title, about: kb.about, created: kb.created, updated: head(kb)?.time ?? kb.created, remote: kb.remote,
    head: head(kb) ? (({ id, time, kind, undoable }) => ({ id, time, kind, undoable }))(head(kb)) : null });
  const need = id => {
    const kb = fake.repos.get(id);
    if (!kb) throw refusal('file-not-found');
    return kb;
  };
  const checkHead = (kb, expected) => { if (expected && expected !== head(kb).id) throw refusal('repo-changed'); };
  const pickNames = handles => handles.flatMap(handle => fake.picked.get(handle)?.names ?? []);

  const methods = {
    'repo.list': () => ({ git: fake.git, repos: fake.git === 'missing' ? [] : [...fake.repos.values()].map(listRepo) }),
    'repo.create': ({ id, title, about }) => {
      if (fake.git === 'missing') throw refusal('git-missing');
      if (fake.repos.has(id)) throw refusal('repo-exists');
      const kb = { id, title, about, created: new Date().toISOString(), remote: null, skill: null, commits: [], dirty: false, indexHead: null, skillRaw: [],
        selection: { raw: new Set(), cards: new Set() } };
      fake.repos.set(id, kb);
      return listRepo(kb);
    },
    // Core's record of a knowledge base (title, about); the worker's settings job commits kb.json.
    'repo.update': ({ id, title, about }) => {
      const kb = need(id);
      if (typeof title === 'string') kb.title = title;
      if (typeof about === 'string') kb.about = about;
      return listRepo(kb);
    },
    'repo.delete': ({ id }) => { need(id); fake.repos.delete(id); return { deleted: id }; },
    'repo.revert': ({ id, expectedHead }) => {
      const kb = need(id);
      checkHead(kb, expectedHead);
      if (kb.dirty) throw refusal('repo-dirty');
      const last = head(kb);
      if (!last.undoable) throw refusal('repo-undo-unavailable');
      const before = kb.commits.at(-2);
      commit(kb, 'undo', new Map(before.cards), new Map(before.raw));
      return { head: head(kb).id };
    },
    'repo.discard': ({ id }) => { need(id).dirty = false; return { head: head(fake.repos.get(id))?.id ?? null }; },
    // { connection: null | { serviceId, origin, username, … } }; connect needs the address (design §6.2, core B).
    'repo.service': ({ action, url }) => {
      if (action === 'connect') {
        if (typeof url !== 'string' || !url) throw refusal('runtime-input');
        fake.service.state = 'connected';
      }
      if (action === 'disconnect') fake.service.state = 'signed-out';
      return { connection: fake.service.state === 'connected'
        ? { serviceId: 'svc', origin: 'https://knowledge.example.com', username: 'example-member', auth: 'marketplace' } : null };
    },
    'repo.serviceList': () => {
      if (fake.service.state !== 'connected') throw refusal('service-signed-out', { issue: 'service-auth' });
      const local = new Map([...fake.repos.values()].filter(kb => kb.remote).map(kb => [kb.remote.repositoryId, kb.id]));
      return { repositories: fake.service.repositories.map(item => ({ ...item, local: local.get(item.repositoryId) ?? null })) };
    },
    'repo.clone': ({ repositoryId }) => {
      const item = fake.service.repositories.find(entry => entry.repositoryId === repositoryId);
      if (!item) throw refusal('repo-invalid');
      const id = item.name;
      const title = id.replace(/-/g, ' ').replace(/^./, char => char.toUpperCase());
      const raw = [{ sha256: sha(id), path: `raw/${sha(id).slice(0, 12)}.pdf`, name: id + '.pdf' }];
      const kb = addRepo({ id, title, about: '', remote: { serviceId: 'svc', repositoryId, kbId: item.kbId },
        cards: [card(id + '-overview', title + ' overview', { product: ['X300'], topic: ['interface'] }, 'import', [{ n: 1, ...raw[0] }])],
        raw, undoable: false });
      kb.indexHead = null;
      return listRepo(kb);
    },
    'repo.remote': async ({ id, action, expectedHead }) => {
      // Like core: every action names the HEAD it expects (null for a repository without commits).
      if (expectedHead !== null && typeof expectedHead !== 'string') throw refusal('runtime-input');
      const kb = need(id);
      await pause(fake.jobDelay);
      if (fake.remoteRefusal) {
        const { code, params } = fake.remoteRefusal;
        fake.remoteRefusal = null;
        throw refusal(code, params);
      }
      if (fake.service.state !== 'connected') throw refusal('service-signed-out', { issue: 'service-auth' });
      checkHead(kb, expectedHead);
      if (action === 'create') {
        kb.remote = { serviceId: 'svc', repositoryId: 'svc-' + kb.id, kbId: 'kb-' + kb.id };
        return { head: head(kb).id, remote: { repositoryId: kb.remote.repositoryId, kbId: kb.remote.kbId }, pushed: true };
      }
      if (action === 'push') return { head: head(kb).id, pushed: true };
      if (action === 'pull') {
        if (!fake.pullCards) return { head: head(kb).id, updated: false };
        const cards = new Map(head(kb).cards);
        for (let index = 0; index < fake.pullCards; index++) {
          const added = card(`pulled-${cards.size + 1}`, `Pulled card ${cards.size + 1}`, { product: ['X100'], topic: ['safety'] }, 'import', []);
          cards.set(added.id, added);
        }
        commit(kb, 'pull', cards, new Map(head(kb).raw));
        return { head: head(kb).id, updated: true };
      }
      throw refusal('runtime-input');
    },
    'files.pick': ({ kind }) => {
      const next = fake.picks.shift();
      if (!next || next === 'cancel') return { cancelled: true };
      const handle = nextId('pick');
      const names = next.names ?? [];
      fake.picked.set(handle, { kind, names });
      return { handle, kind, count: next.count ?? names.length, names: kind === 'folder' ? [next.folder ?? 'folder'] : names };
    },
    'helpers.list': ({ recheck } = {}) => {
      if (recheck) {
        fake.helpers = fake.helpers.map(helper => fake.recheck[helper.id] ? { id: helper.id, ...fake.recheck[helper.id] } : helper);
        fake.recheck = {};
      }
      return { helpers: clone(fake.helpers) };
    },
    'helpers.run': async ({ helper, inputs }) => {
      // Core's input shape: { repo?: { id, paths }, outputs?: [handle | { handle, paths }] } (design §6.2, core B).
      if (!inputs || typeof inputs !== 'object' || Array.isArray(inputs) || Object.keys(inputs).some(key => key !== 'repo' && key !== 'outputs')) {
        throw refusal('runtime-input');
      }
      await pause(fake.jobDelay);
      if (fake.helperFailure) {
        const { code, params } = fake.helperFailure;
        fake.helperFailure = null;
        throw refusal(code, params);
      }
      const state = fake.helpers.find(item => item.id === helper);
      if (!state?.ready) throw refusal('helper-failed', { helper, failure: 'unavailable', reason: state?.reason ?? 'missing' });
      return { output: nextId('helper-out'), files: [{ path: 'card.md', bytes: 100 }] };
    },
    'jobs.start': async ({ input, picks = [], repo }) => {
      // fake.startDelay: ms before OEP answers jobs.start (a cancel can come meanwhile).
      if (fake.startDelay) await pause(fake.startDelay);
      const id = nextId('job');
      fake.jobs.set(id, { input, picks, repo, watched: false });
      return { id, state: 'running', percent: 0 };
    },
    'jobs.cancel': ({ id }) => { const job = fake.jobs.get(id); if (job) job.cancelled = true; return null; },
    'jobs.status': ({ id }) => ({ id, state: fake.jobs.has(id) ? 'running' : 'failed' }),
  };

  // ---- the fake worker (app A's jobs, as the page sees them) ----
  /** fake.dbFailures: { op: count } — the next database loads of an op that fail (review B2: they wait for 重試). */
  function dbFails(op) {
    const left = fake.dbFailures?.[op] ?? 0;
    if (left > 0) fake.dbFailures[op] = left - 1;
    return left > 0;
  }
  function runJob(job) {
    const { input, picks, repo } = job;
    if (fake.jobFailure && fake.jobFailure.op === (input.op === 'run' ? input.kind : input.op)) {
      const { code } = fake.jobFailure;
      fake.jobFailure = null;
      return workerFailure(code);
    }
    const kb = repo?.id ? fake.repos.get(repo.id) : null;
    switch (input.op) {
      case 'skill-check': {
        const [name] = pickNames(picks);
        if (/bad/i.test(name ?? '')) return { ok: false, code: 'header-invalid', params: { line: 4 } };
        return { ok: true, name: slug(name ?? 'skill').replace(/^skill$/, 'example-skill'), tags: 2, sections: 2 };
      }
      case 'run': return runStep(kb, input, picks);
      case 'place': return place(kb, input, picks);
      case 'process': return { next: { input: { ...input, op: 'place' }, picks: true } };
      case 'index': kb.indexHead = head(kb).id; return { summary: { kind: 'index', builtFrom: kb.indexHead } };
      case 'summary': {
        if (!kb.indexHead) return workerFailure('index-unavailable');
        const state = kb.commits.find(item => item.id === kb.indexHead);
        return { cards: state.cards.size, raw: state.raw.size, builtFrom: kb.indexHead };
      }
      case 'browse': return browse(kb, input);
      case 'card': {
        const found = head(kb).cards.get(input.id);
        if (!found) return workerFailure('card-not-found');
        const card = { ...clone(found), ...(kb.selection.cards.has(input.id) && { used: false }) };
        // fake.cardAnswer(card): the answer as pageops.fit_card or dispatch._fit shapes a card too large for the frame.
        return fake.cardAnswer ? fake.cardAnswer(card) : card;
      }
      case 'raw-list': {
        const rows = [...head(kb).raw.values()].sort((a, b) => a.path.localeCompare(b.path)).map(item => ({
          // fake.unknownSizes: the index has no size (review N8: unknown, never 0).
          sha256: item.sha256, path: item.path, name: item.path.replace(/^raw\/[0-9a-f]{12,64}-/, '').replace(/^raw\//, ''),
          bytes: fake.unknownSizes ? null : item.bytes ?? 2048 + item.name.length * 100,
          converted: !/blank/i.test(item.name), chars: 1200, processed: kb.skillRaw.includes(item.sha256),
          cards: [...head(kb).cards.values()].filter(entry => entry.raw?.some(source => source.sha256 === item.sha256)).length,
          used: !kb.selection.raw.has(item.sha256) }));
        return { raw: rows, total: rows.length, next: null };
      }
      case 'card-list': {
        const rows = [...head(kb).cards.values()].sort((a, b) => a.id.localeCompare(b.id))
          .map(({ id, title, tags, origin }) => ({ id, title, tags, origin, used: !kb.selection.cards.has(id) }));
        return { cards: rows, total: rows.length, next: null };
      }
      case 'verify': {
        const all = [...head(kb).cards.values()];
        const rejected = all.filter(item => /legacy/.test(item.id)).map(item => ({ name: item.id + '.md', code: 'tag-value', params: { tag: 'topic', value: 'legacy' } }));
        return { checked: all.length, accepted: all.length - rejected.length, rejected, rejectedTotal: rejected.length };
      }
      case 'select': {
        if (input.expectedHead && input.expectedHead !== head(kb).id) return workerFailure('repo-changed');
        let changed = false;
        for (const [key, set] of [['raw', kb.selection.raw], ['cards', kb.selection.cards]]) {
          for (const [item, used] of Object.entries(input[key] ?? {})) {
            if (used && set.delete(item)) changed = true;
            if (!used && !set.has(item)) { set.add(item); changed = true; }
          }
        }
        if (!changed) return { changed: false, head: head(kb).id };
        commit(kb, 'settings', new Map(head(kb).cards), new Map(head(kb).raw));
        return { changed: true, head: head(kb).id };
      }
      case 'settings': {
        if (input.title === kb.title && (input.about ?? '') === (kb.about ?? '')) return { changed: false, head: head(kb).id };
        commit(kb, 'settings', new Map(head(kb).cards), new Map(head(kb).raw));
        return { changed: true, head: head(kb).id, title: input.title, about: input.about ?? '' };
      }
      // 1.0.5: one range of a raw file's bytes (kbapp/pageops.py raw_bytes_job), and ④ 資料庫內容 (kbapp/dbview.py).
      case 'raw-bytes': {
        const item = [...head(kb).raw.values()].find(entry => entry.path === input.path);
        fake.byteReads.push({ path: input.path, offset: input.offset });
        if (!item) return workerFailure('raw-missing');
        const data = item.data ?? new TextEncoder().encode('%PDF-1.4 synthetic ' + item.name);
        const size = item.data === null ? item.bytes : data.length;
        const offset = Number(input.offset ?? 0);
        const part = (item.data === null ? new Uint8Array(Math.max(0, Math.min(fake.rangeBytes, size - offset))) : data.subarray(offset, offset + fake.rangeBytes));
        let binary = '';
        for (const byte of part) binary += String.fromCharCode(byte);
        const next = offset + part.length < size && part.length ? offset + part.length : null;
        return { path: item.path, offset, size, base64: btoa(binary), next };
      }
      case 'db-tables': {
        if (!kb.indexHead) return workerFailure('index-unavailable');
        if (dbFails('db-tables')) return workerFailure('model-unavailable');
        // 1.0.6: sqlite_schema first, marked as a helper table like SQLite's own (kbapp/dbview.py).
        return { builtFrom: kb.indexHead, tables: [
          { name: 'sqlite_schema', rows: Object.keys(indexTables(kb)).length, columns: ['type', 'name', 'tbl_name', 'rootpage', 'sql'], helper: true },
          ...Object.entries(indexTables(kb)).sort(([a], [b]) => a.localeCompare(b))
            .map(([name, table]) => ({ name, rows: table.rows.length, columns: table.columns, helper: false }))] };
      }
      case 'db-schema': {
        if (!kb.indexHead) return workerFailure('index-unavailable');
        if (dbFails('db-schema')) return workerFailure('model-unavailable');
        const table = indexTables(kb)[input.table];
        if (!table) return { failed: { kind: 'table', message: 'no such table: ' + input.table } };
        const types = { bytes: 'INTEGER', text_chars: 'INTEGER', tag_id: 'INTEGER', resolved: 'INTEGER' };
        const keyed = ['cards', 'raw', 'tags', 'meta'].includes(input.table);
        return { table: input.table, columns: table.columns.map((name, index) => ({ name, type: types[name] ?? (name === 'id' && input.table === 'tags' ? 'INTEGER' : 'TEXT'),
          notnull: name !== 'text_chars', default: name === 'resolved' ? '1' : null, pk: index === 0 && keyed ? 1 : 0 })),
          sql: `CREATE TABLE ${input.table} (${table.columns.join(', ')}) STRICT`,
          indexes: input.table === 'card_tags' ? [{ name: 'card_tags_tag', unique: false, origin: 'c', columns: ['tag_id'], sql: 'CREATE INDEX card_tags_tag ON card_tags (tag_id)' }] : [] };
      }
      case 'db-rows': {
        if (!kb.indexHead) return workerFailure('index-unavailable');
        if (dbFails('db-rows')) return workerFailure('model-unavailable');
        // fake.dbStripped: the answer as dispatch._fit cuts one too large for the worker frame (no columns or rows).
        if (fake.dbStripped) { fake.dbStripped = false; return { table: input.table, total: 3, columnsCount: 7, rowsCount: 3, details: 'result.json' }; }
        const table = indexTables(kb)[input.table];
        if (!table) return { failed: { kind: 'table', message: 'no such table: ' + input.table } };
        const page = fake.dbPage ?? 50;
        const column = table.columns.indexOf(input.sort);
        const sorted = column < 0 ? table.rows : [...table.rows].sort((a, b) => compareCells(a[column], b[column]) * (input.desc ? -1 : 1));
        const offset = Number(input.offset ?? 0);
        return { table: input.table, columns: table.columns, rows: sorted.slice(offset, offset + page).map(row => row.map(shownCell)), total: table.rows.length,
          offset, limit: page, sort: column < 0 ? null : input.sort, desc: column >= 0 && Boolean(input.desc), cut: false };
      }
      case 'db-query': {
        if (!kb.indexHead) return workerFailure('index-unavailable');
        if (dbFails('db-query')) return workerFailure('model-unavailable');
        return fakeQuery(kb, input.sql, input.explain);
      }
      case 'raw-text': {
        const item = head(kb).raw.get(input.sha256);
        if (!item || /blank/i.test(item.name)) return workerFailure('text-unavailable');
        const text = `Synthetic text rendition of ${item.name}.\n\nPage 1\nSynthetic quoted passage. More synthetic text follows here.\n`;
        // fake.rawMarks: marks as given (overlapping or out of range), to test that the page clamps them.
        const marks = fake.rawMarks ?? (input.quotes ?? []).map(quote => [text.indexOf(quote), text.indexOf(quote) + quote.length]).filter(([start]) => start >= 0);
        return { sha256: input.sha256, text, offset: 0, length: text.length, marks, found: marks.length > 0 };
      }
      // Stage 5 測試 (kbapp/bench.py): the question set in questions.json and one benchmark question per run. Like the
      // worker (1.0.4) the set is read in pages, changed by id and imported in the worker; a commit that changes only
      // the questions carries a current index over to the new HEAD. fake.questionPage sets the page size;
      // fake.questionsFail makes reading the set fail (a page in the middle, to show a partial set is never kept).
      case 'questions': {
        const all = kb.questions ?? [];
        const start = Number(input.cursor ?? 0) || 0;
        if (fake.questionsFail && (start > 0 || all.length <= (fake.questionPage ?? 50))) return workerFailure(fake.questionsFail);
        const size = fake.questionPage ?? 50;
        const next = start + size < all.length ? String(start + size) : null;
        return { questions: clone(all.slice(start, start + size)), total: all.length, skipped: 0, next };
      }
      case 'questions-save': {
        if (input.expectedHead && input.expectedHead !== head(kb).id) return workerFailure('repo-changed');
        if (!Array.isArray(input.changes)) return workerFailure('run-invalid');
        let questions = clone(kb.questions ?? []);
        const saved = [];
        for (const change of input.changes) {
          if (change?.delete) questions = questions.filter(item => item.id !== change.delete);
          else if (change?.put && String(change.put.query ?? '').trim()) {
            const question = { id: change.put.id, query: String(change.put.query).trim(), answer: change.put.answer ?? null,
              class: change.put.class ?? 'answerable', evidence: [...change.put.evidence ?? []] };
            questions = questions.some(item => item.id === question.id) ? questions.map(item => item.id === question.id ? question : item) : [...questions, question];
            saved.push(question);
          }
        }
        if (JSON.stringify(questions) === JSON.stringify(kb.questions ?? [])) return { changed: false, head: head(kb).id, total: questions.length, saved };
        kb.questions = questions;
        commitQuestions(kb);
        return { changed: true, head: head(kb).id, total: questions.length, saved };
      }
      case 'questions-import': {
        if (input.expectedHead && input.expectedHead !== head(kb).id) return workerFailure('repo-changed');
        // Like the worker: lenient. A name with "broken" has two lines that cannot be read.
        const names = pickNames(picks);
        const found = names.flatMap(name => [
          { id: 'imp-' + slug(name) + '-1', query: 'What is the X100 calibration interval?', answer: '18 months', class: 'answerable', evidence: ['x100-calibration-interval'] },
          { id: 'imp-' + slug(name) + '-2', query: 'Which product has a front panel overview?', answer: null, class: 'answerable', evidence: [] },
          { id: 'imp-' + slug(name) + '-3', query: 'What is the X900 battery life?', answer: null, class: 'no-evidence', evidence: [] }]);
        const key = item => String(item.query ?? '').trim().toLowerCase().replace(/\s+/g, ' ');
        const questions = clone(kb.questions ?? []);
        const seen = new Set(questions.map(key));
        for (const item of found) if (!seen.has(key(item))) { seen.add(key(item)); questions.push(item); }
        const added = questions.length - (kb.questions ?? []).length;
        const result = { files: names.length, found: found.length, added, skipped: names.filter(name => /broken/i.test(name)).length * 2,
          total: questions.length, changed: added > 0, head: head(kb).id };
        if (!added) return result;
        kb.questions = questions;
        commitQuestions(kb);
        return { ...result, head: head(kb).id };
      }
      case 'ask': return askStep(kb, input);
      default: throw Object.assign(new Error('runtime-input'), { code: 'runtime-input' });
    }
  }

  // A settings commit of questions.json; the index built for the commit before it now names the new commit.
  function commitQuestions(kb) {
    const current = kb.indexHead === head(kb).id;
    commit(kb, 'settings', new Map(head(kb).cards), new Map(head(kb).raw));
    if (current) kb.indexHead = head(kb).id;
  }

  // One benchmark question: retrieval by title words, then an answer (and a judgement when an answer is expected). A
  // question with "fail" fails with a model error; one the cards do not cover gets "not in the knowledge base".
  function askStep(kb, input) {
    const question = input.question ?? {};
    const text = String(question.query ?? '');
    if (/fail/i.test(text)) return workerFailure('model-unavailable');
    const cards = [...head(kb).cards.values()].filter(item => !kb.selection.cards.has(item.id));
    const words = text.toLowerCase().split(/[^a-z0-9]+/).filter(word => word.length > 2 && !['what', 'which', 'the', 'has', 'does'].includes(word));
    const found = cards.filter(item => words.some(word => item.title.toLowerCase().includes(word)));
    if (input.processor !== 'gateway' && !input.step) {
      return { next: { input: { ...input, step: 'answered' }, stage: ['.index/index.sqlite'], helperPrompt: 'Synthetic answer prompt',
        helpers: [{ label: text.slice(0, 80), inputs: [{ output: '$self', path: 'question.md' }] }] } };
    }
    const cited = found.slice(0, 2).map(item => ({ id: item.id, title: item.title, known: true }));
    const answered = cited.length > 0;
    const checks = { refusal: null, cards: null, answer: null };
    let match;
    if (question.class === 'no-evidence') {
      checks.refusal = { ok: !answered };
      match = !answered;
    } else {
      if (question.evidence?.length) {
        const missing = question.evidence.filter(id => !cited.some(card => card.id === id));
        checks.cards = { ok: !missing.length, missing };
      }
      // A question with "unclear" gets a judge reply that cannot be read (無法判斷).
      if (question.answer) {
        checks.answer = !answered ? { ok: false, reason: '' } : /unclear/i.test(text) ? { ok: null, reason: 'Synthetic unreadable judgement.' }
          : { ok: /18/.test(question.answer), reason: 'Synthetic judgement.' };
      }
      const applied = [checks.cards, checks.answer].filter(Boolean);
      match = applied.length ? applied.every(check => check.ok === true) : answered;
    }
    const applied = [checks.refusal, checks.cards, checks.answer].filter(Boolean);
    const outcome = match ? 'match' : applied.every(check => check.ok !== false) && applied.some(check => check.ok === null) ? 'unknown' : 'mismatch';
    return { summary: { id: question.id, found: answered, cited, retrieved: found.length, checks, match, outcome,
      answer: answered ? `Synthetic answer from ${cited.map(card => card.title).join(' and ')}: every 18 months.` : 'The cards do not say.' } };
  }

  function runStep(kb, input, picks) {
    if (input.kind === 'create') {
      // Like the worker (place.init): kb.json takes the id, title and about from the run input.
      if (input.id !== kb.id || typeof input.title !== 'string') return workerFailure('run-invalid');
      kb.skill = clone(exampleSkill);
      kb.skill.name = slug(pickNames(picks)[0] ?? 'skill');
      commit(kb, 'create', new Map(), new Map());
      kb.indexHead = head(kb).id;
      const builtin = !pickNames(picks).length;
      if (builtin) { kb.skill.name = 'General (built-in)'; kb.skill.tags = {}; }
      return { summary: { kind: 'create', commit: head(kb).id, skill: { name: kb.skill.name, tags: Object.keys(kb.skill.tags).length, builtin, adjusted: false } } };
    }
    if (kb.dirty) return workerFailure('repo-dirty');
    if (input.expectedHead && input.expectedHead !== head(kb).id) return workerFailure('repo-changed');
    if (input.kind === 'cards') return place(kb, { ...input, op: 'place' }, picks);
    if (input.kind === 'store') return storeStep(kb, input, picks);
    if (input.kind === 'generate') return generateStep(kb, input);
    // ① and 更換 Skill: convert first, then the processor, then placement (design §2.4).
    const names = input.kind === 'skill' ? kb.skillRaw.map(item => head(kb).raw.get(item)?.name ?? item) : pickNames(picks);
    const readable = names.filter(name => !/\.(tiff?|bmp|gif|webp|heic)$/i.test(name) && !/blank/i.test(name));
    const placeInput = { ...input, op: 'place' };
    if (input.processor === 'gateway') return { next: { input: { ...input, op: 'process' }, picks: true } };
    // The worker sends the prompt once for all tasks (next.helperPrompt), as kbapp/chain.py does.
    return { next: { input: placeInput, picks: true, stage: ['cards/', 'skill/'], helperPrompt: 'Synthetic runner prompt',
      helpers: readable.map(name => ({ label: name, inputs: [{ repo: 'skill/SKILL.md' }, { output: '$self', path: `text/${slug(name)}.txt` }] })) } };
  }

  // ① 原始資料: convert and keep the picked files (no cards). Steps: start → convert → place, as kbapp/chain.py.
  function storeStep(kb, input, picks) {
    const names = pickNames(picks);
    // Like the worker's conversion: images must be PNG or JPEG, a scan without readable text is refused.
    const usable = names.filter(name => !/\.(tiff?|bmp|gif|webp|heic)$/i.test(name) && !/blank/i.test(name));
    if (!input.step) return { next: { input: { ...input, step: 'convert' }, picks: true } };
    if (input.step === 'convert') {
      return { next: { input: { ...input, step: 'place' }, picks: true, counts: { files: names.length, converted: usable.length, rejected: names.length - usable.length } } };
    }
    const raw = new Map(head(kb).raw);
    const stored = [];
    const existing = [];
    for (const name of usable) {
      const source = { sha256: sha(name), path: `raw/${sha(name).slice(0, 12)}-${slug(name)}${name.match(/\.[^.]+$/)?.[0] ?? ''}`, name };
      if (raw.has(source.sha256)) { existing.push(source); continue; }
      raw.set(source.sha256, source);
      stored.push(source);
    }
    const rejected = names.filter(name => !usable.includes(name))
      .map(name => /blank/i.test(name) ? { name, code: 'no-text', params: { warning: 'local-unavailable' } } : { name, code: 'image-format' });
    let committed = null;
    if (stored.length) {
      commit(kb, 'import', new Map(head(kb).cards), raw);
      kb.indexHead = head(kb).id;
      committed = head(kb).id;
    }
    const ocr = usable.filter(name => /scan/i.test(name)).length;
    return { summary: { kind: 'store', commit: committed, accepted: 0, updated: 0, stored, existing, rejected, removed: [], ocr } };
  }

  // ② 擷取卡片: cards for the used raw files without cards yet. Steps: start → generate (or helpers) → place.
  function generateStep(kb, input) {
    const pending = [...head(kb).raw.values()].filter(item => !kb.skillRaw.includes(item.sha256) && !kb.selection.raw.has(item.sha256) && !/blank/i.test(item.name));
    if (!input.step) {
      if (!pending.length) return { summary: { kind: 'generate', commit: null, accepted: 0, updated: 0, rejected: [], removed: [], ocr: 0, pending: 0 } };
      const step = input.processor === 'gateway' ? 'generate' : 'prepare';
      return { next: { input: { ...input, step, raw: pending.map(item => item.sha256) }, counts: { files: pending.length } } };
    }
    const chosen = pending.filter(item => (input.raw ?? []).includes(item.sha256));
    if (input.step === 'generate') return { next: { input: { ...input, step: 'place' }, counts: { processed: chosen.length, cards: chosen.length } } };
    if (input.step === 'prepare') {
      return { next: { input: { ...input, step: 'place' }, stage: ['cards/', 'skill/'], helperPrompt: 'Synthetic runner prompt',
        helpers: chosen.map(item => ({ label: item.name, inputs: [{ repo: 'skill/SKILL.md' }, { output: '$self', path: `text/${slug(item.name)}.txt` }] })) } };
    }
    if (input.expectedHead && input.expectedHead !== head(kb).id) return workerFailure('repo-changed');
    const cards = new Map(head(kb).cards);
    const summary = { kind: 'generate', accepted: 0, updated: 0, rejected: [], removed: [], ocr: 0, files: [] };
    for (const item of chosen) {
      kb.skillRaw.push(item.sha256);
      const outcome = { sha256: item.sha256, name: item.name, cards: 0, refused: 0, outcome: 'empty' };
      summary.files.push(outcome);
      // The model wrote no card for this file (nothing refused, nothing made).
      if (/empty/i.test(item.name)) continue;
      if (/bad/i.test(item.name)) {
        summary.rejected.push({ name: slug(item.name) + '.md', code: 'tag-required', params: { tag: 'topic' }, sha256: item.sha256 });
        Object.assign(outcome, { refused: 1, outcome: 'rejected', reason: { code: 'tag-required', params: { tag: 'topic' } } });
        continue;
      }
      const id = slug(item.name);
      if (cards.has(id)) summary.updated++;
      else summary.accepted++;
      Object.assign(outcome, { cards: 1, outcome: 'cards' });
      cards.set(id, card(id, stem(item.name).replace(/[-_]/g, ' '), { product: ['X100'], topic: ['specifications'] }, 'skill', [{ n: 1, ...item, locator: 'p. 1' }]));
    }
    if (summary.accepted || summary.updated) {
      commit(kb, 'import', cards, new Map(head(kb).raw));
      kb.indexHead = head(kb).id;
      summary.commit = head(kb).id;
    } else summary.commit = null;
    return { summary };
  }

  function place(kb, input, picks) {
    const cards = new Map(head(kb).cards);
    const raw = new Map(head(kb).raw);
    const summary = { accepted: 0, updated: 0, rejected: [], removed: [], ocr: 0 };
    const names = pickNames(picks);
    if (input.kind === 'skill') {
      // Like the worker (1.0.6): a Skill change with no Skill picked uses the built-in general Skill, which finds
      // cards in files the old Skill left empty.
      const builtin = !names.length;
      kb.skill.name = builtin ? 'General (built-in)' : slug(names[0]);
      for (const [id, item] of cards) {
        if (item.origin === 'skill') { summary.accepted++; continue; }
        if (/legacy|x200/.test(id)) { cards.delete(id); summary.removed.push({ id, title: item.title, code: 'tag-value', params: { tag: 'topic', value: item.tags.topic?.[0] ?? '' } }); }
      }
      summary.files = [];
      for (const sha256 of kb.skillRaw) {
        const item = raw.get(sha256);
        if (!item) continue;
        if (builtin && /empty/i.test(item.name) && !cards.has(slug(item.name))) {
          cards.set(slug(item.name), card(slug(item.name), stem(item.name).replace(/[-_]/g, ' '), { topic: ['general'] }, 'skill', [{ n: 1, ...item, locator: 'p. 1' }]));
          summary.accepted++;
        }
        const count = [...cards.values()].filter(entry => entry.raw?.some(source => source.sha256 === sha256)).length;
        summary.files.push({ sha256, name: item.name, cards: count, refused: 0, outcome: count ? 'cards' : 'empty' });
      }
    } else {
      for (const name of names) {
        if (input.kind === 'raw' && /\.(tiff?|bmp|gif|webp|heic)$/i.test(name)) { summary.rejected.push({ name, code: 'image-format' }); continue; }
        if (input.kind === 'raw' && /blank/i.test(name)) { summary.rejected.push({ name, code: 'no-text', params: { warning: 'local-unavailable' } }); continue; }
        if (input.kind === 'cards' && !/\.md$/i.test(name)) {
          raw.set(sha(name), { sha256: sha(name), path: `raw/${sha(name).slice(0, 12)}-${slug(name)}.bin`, name });
          continue;
        }
        if (/scan/i.test(name)) summary.ocr++;
        if (/bad/i.test(name)) { summary.rejected.push({ name: input.kind === 'cards' ? name : slug(name) + '.md', code: 'tag-required', params: { tag: 'topic' } }); continue; }
        if (/orphan/i.test(name)) { summary.rejected.push({ name, code: 'raw-missing', params: { sha256: sha(name) } }); continue; }
        if (/weird/i.test(name)) { summary.rejected.push({ name, code: 'card-other', reason: 'Synthetic worker reason' }); continue; }
        const id = slug(name);
        if (cards.has(id)) summary.updated++;
        const source = { sha256: sha(name), path: `raw/${sha(name).slice(0, 12)}-${id}.pdf`, name };
        if (input.kind === 'raw') { raw.set(source.sha256, source); kb.skillRaw.push(source.sha256); }
        cards.set(id, card(id, stem(name).replace(/[-_]/g, ' '), { product: ['X100'], topic: ['specifications'] }, input.kind === 'raw' ? 'skill' : 'import',
          [{ n: 1, ...source, locator: 'p. 1' }]));
        summary.accepted++;
      }
    }
    if (summary.accepted || summary.removed.length) {
      commit(kb, input.kind === 'skill' ? 'skill' : 'import', cards, raw);
      kb.indexHead = head(kb).id;
      summary.commit = head(kb).id;
    } else summary.commit = null;
    return { summary };
  }

  function browse(kb, input) {
    if (!kb.indexHead) return workerFailure('index-unavailable');
    const state = kb.commits.find(item => item.id === kb.indexHead);
    // Cards left out with 選用 are not in the index the agent tools read.
    const all = [...state.cards.values()].filter(item => !kb.selection.cards.has(item.id)).sort((a, b) => a.title.localeCompare(b.title));
    const related = input.related?.card;
    const linked = item => !related || item.relations?.some(relation => relation.card === related && (!input.related.type || relation.type === input.related.type))
      || state.cards.get(related)?.relations?.some(relation => relation.card === item.id && (!input.related.type || relation.type === input.related.type));
    const wanted = Object.entries(input.tags ?? {});
    const words = String(input.title ?? '').toLowerCase().split(/\s+/).filter(Boolean);
    const matched = all.filter(item => wanted.every(([name, values]) => values.some(value => item.tags[name]?.includes(value)))
      && words.every(word => item.title.toLowerCase().includes(word)) && linked(item));
    const start = Number(input.cursor ?? 0);
    const page = 20;
    const vocabulary = Object.entries(kb.skill?.tags ?? {}).map(([name, rule]) => {
      const counts = new Map((rule.values ?? []).map(value => [value, 0]));
      for (const item of all) for (const value of item.tags[name] ?? []) counts.set(value, (counts.get(value) ?? 0) + 1);
      return { name, values: [...counts].map(([value, count]) => ({ value, count })) };
    });
    const result = { builtFrom: kb.indexHead, skill: { name: kb.skill?.name ?? '' }, counts: { cards: all.length, raw: state.raw.size }, vocabulary,
      relations: ['part-of', 'see-also'],
      cards: matched.slice(start, start + page).map(({ id, title, tags }) => ({ id, title, tags })),
      next: start + page < matched.length ? String(start + page) : null };
    // 1.0.6: the question set's first page rides along with the browse (kbapp/pageops.py browse_job).
    if (input.questions && !fake.questionsFail) {
      const questions = kb.questions ?? [];
      const size = fake.questionPage ?? 50;
      result.questionSet = { questions: clone(questions.slice(0, size)), total: questions.length, skipped: 0, next: size < questions.length ? String(size) : null };
    }
    return result;
  }

  /** jobs.watch: the job runs once watched, reports progress and its end as job.update events. */
  fake.watch = async id => {
    const job = fake.jobs.get(id);
    if (!job || job.watched) return;
    job.watched = true;
    await pause(fake.jobDelay);
    fake.emit('job.update', { id, state: 'running', percent: 50 });
    await pause(fake.jobDelay);
    // A query with /* hold */ runs until it is cancelled (1.0.6 second review #5: no time limit, 取消 stops it).
    if (job.input?.op === 'db-query' && String(job.input.sql ?? '').includes('/* hold */')) {
      while (!job.cancelled) await pause(20);
    }
    if (job.cancelled) { fake.emit('job.update', { id, state: 'cancelled', percent: 50 }); fake.jobs.delete(id); return; }
    try {
      const result = runJob(job);
      fake.emit('job.update', { id, state: 'succeeded', percent: 100, result, output: 'out-' + id });
    } catch (error) {
      fake.emit('job.update', { id, state: 'failed', percent: 50, error: error.code ?? 'plugin-runtime-failed' });
    }
    fake.jobs.delete(id);
  };

  fake.call = async (method, params) => {
    fake.calls.push({ method, params: clone(params) });
    if (!Object.hasOwn(methods, method)) throw refusal('runtime-forbidden');
    return clone(await methods[method](params));
  };
  fake.kb = id => fake.repos.get(id);
  fake.head = id => head(fake.repos.get(id));
  return fake;
}
