import assert from 'node:assert/strict';
import { execFileSync, spawn } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { once } from 'node:events';
import { existsSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { monitorEventLoopDelay } from 'node:perf_hooks';
import { createInterface } from 'node:readline/promises';
import { test, type TestContext } from 'node:test';
import { ChatService } from '../../apps/adapter/src/http/chat.ts';
import { HttpError } from '../../apps/adapter/src/http/errors.ts';
import { ProjectMemory } from '../../apps/adapter/src/runs/project-memory.ts';
import { projectMemoryGit } from '../../apps/adapter/src/runs/project-memory-worker.ts';
import { memoryTransaction } from '../../apps/adapter/src/runs/project-memory-transaction.ts';
import { atRepo, oepPython } from '../../apps/launcher/src/paths.ts';
import { walkProjectFolder } from '../../apps/adapter/src/runs/assistant-project-folders.ts';
import { fileReadArgs } from '../../apps/adapter/src/runs/controlled-files.ts';
import { checkedCopyPath } from '../../apps/adapter/src/runs/external-copy.ts';
import { defaultDocumentRoot, docsHistoryRoot, reservedDocumentPath } from '../../apps/adapter/src/runs/project-document-paths.ts';
import { decisionBlock, decisions, emptyDocument, markdownDocument, memoryHash, parseDocsOperation, parseTaskLine, projectMemoryLimits,
  taskLine, validateDocument } from '../../apps/adapter/src/runs/project-memory-format.ts';
import { ProjectLocks } from '../../apps/adapter/src/runs/turn-routing.ts';
import { WebStore } from '../../apps/adapter/src/runs/web-store.ts';
import type { RunRecord } from '../../packages/contracts/src/run.ts';
import { until } from '../../scripts/phase0/probe-http.ts';

const blankSignal = new AbortController().signal;
const identity = (path: string) => {
  const { dev, ino, birthtimeNs } = lstatSync(path, { bigint: true });
  return [dev, ino, birthtimeNs].join(':');
};
const git = (cwd: string, ...args: string[]) => execFileSync('git', ['-C', cwd, ...args], { encoding: 'utf8', windowsHide: true,
  stdio: ['ignore', 'pipe', 'ignore'] });
const date = '2026-01-01';
const time = Date.parse(date);
const redactMarker = 'SYNTHETIC-RUNTIME-REDACTION-MARKER';
const redact = (text: string) => text.replaceAll(redactMarker, '[redacted]');
const code = (expected: string) => (error: unknown) => (error as { detail?: { code: string } }).detail?.code === expected;

function fixture(t: TestContext) {
  mkdirSync('.phase0/tmp', { recursive: true });
  const container = mkdtempSync(join(process.cwd(), '.phase0/tmp/pd-'));
  t.after(() => rmSync(container, { recursive: true, force: true }));
  const path = join(container, 'p');
  mkdirSync(path);
  git(path, 'init', '-q');
  const binding = { path, revision: 1, identity: identity(path), access: 'write' };
  const roots: string[] = [defaultDocumentRoot];
  const writers = new ProjectLocks();
  const memory = new ProjectMemory({ get: agent => agent === 'isolated' ? undefined : binding, writers, documentRoots: () => roots,
    setDocumentRoot: (_, root) => {
      const usedDocs = roots.includes('docs') || roots.includes(docsHistoryRoot);
      roots.splice(0, roots.length, ...(root === 'docs' ? ['docs', defaultDocumentRoot] :
        usedDocs ? [defaultDocumentRoot, docsHistoryRoot] : [defaultDocumentRoot]));
    } }, redact);
  return { memory, path, binding, writers, container, roots };
}

async function verified(memory: ProjectMemory, options: { evidence?: NonNullable<RunRecord['projectMemory']>['evidence'];
  operations?: Record<string, string>[]; time?: number } = {}): Promise<RunRecord> {
  const { capture } = (await memory.capture('one', false))!;
  return { id: randomUUID(), state: 'verified', createdAt: options.time ?? time, finishedAt: options.time ?? time,
    workspace: '', mode: 'web-chat', errors: [], retries: 0, projectMemory: { ...capture,
      evidence: options.evidence ?? { applied: 0, staged: 1, commands: 0 }, operations: options.operations } };
}

async function withLockedFile(path: string, action: () => Promise<void>, exclusive = false) {
  const script = exclusive ? `
import ctypes as c, sys
from ctypes import wintypes as w
win = c.WinDLL('kernel32', use_last_error=True)
win.CreateFileW.argtypes = [w.LPCWSTR, w.DWORD, w.DWORD, c.c_void_p, w.DWORD, w.DWORD, w.HANDLE]
win.CreateFileW.restype = w.HANDLE
handle = win.CreateFileW(sys.argv[1], 0x80000000, 0, None, 3, 0, None)
if handle == c.c_void_p(-1).value:
    raise c.WinError(c.get_last_error())
print('locked', flush=True)
sys.stdin.read()
win.CloseHandle(w.HANDLE(handle))
` : `
import sys
with open(sys.argv[1], 'rb'):
    print('locked', flush=True)
    sys.stdin.read()
`;
  const child = spawn(oepPython(), ['-I', '-B', '-c', script, path], { windowsHide: true, stdio: ['pipe', 'pipe', 'inherit'] });
  const exit = once(child, 'close');
  const output = createInterface({ input: child.stdout });
  try {
    assert.equal((await output[Symbol.asyncIterator]().next()).value, 'locked');
    await action();
  } finally {
    output.close();
    child.stdin.end();
    assert.equal((await exit)[0], 0);
  }
}

test('document validation uses UTF-8 limits and common secret sanitization', () => {
  const task = { id: 'stable', status: 'blocked' as const, owner: 'one', date, text: '繁體中文'.repeat(35) };
  assert.ok(Buffer.byteLength(taskLine(task)) <= projectMemoryLimits.item);
  assert.equal(validateDocument('TASKS', markdownDocument('TASKS', taskLine(task)), redact).includes(task.text), true);
  assert.throws(() => validateDocument('TASKS', markdownDocument('TASKS', taskLine({ ...task, text: '繁體中文'.repeat(80) })), redact));
  assert.equal(validateDocument('PLAN', markdownDocument('PLAN', `${redactMarker}\n保留此行`), redact), '# Plan\n\n保留此行\n');
  assert.throws(() => parseDocsOperation({ action: 'decision', revision: 'a'.repeat(64), id: 'one', title: 'One',
    decision: 'Proceed', reason: redactMarker, alternatives: 'Wait' }, redact));
  assert.equal(fileReadArgs({ projectPath: 'docs/history/DECISIONS-2026.md', historyAfter: 2, historyQuery: '保留' }), true);
  assert.equal(fileReadArgs({ projectPath: 'docs/../history', historyQuery: '保留' }), false);
  assert.equal(reservedDocumentPath('docs/TASKS.md', ['docs']), true);
  assert.equal(reservedDocumentPath('docs/README.md', ['docs']), false);
  assert.equal(reservedDocumentPath('docs/history/x.md'), false);
  assert.equal(reservedDocumentPath('DOCS\\History', [docsHistoryRoot]), true);
  assert.throws(() => checkedCopyPath('x', '.oep/history/2026-01.md'));
});

test('TypeScript and the Windows task scanner agree on unusual task lines', { skip: process.platform !== 'win32' }, () => {
  const session = '41e87937-9e93-4776-bbe8-c2a85833d923';
  const typed = (field: string, text = 'Synthetic task', day = '2024-02-29') =>
    `- [WORK-1] [doing] [owner] [${day}] [${field}] ${text}`;
  const fallback = (text: string) => 'task-' + memoryHash('- [ ] ' + text).slice(0, 16);
  const rows = [
    { line: typed(session), key: ['work-1', 'doing'] },
    { line: typed('-', 'Synthetic task', '0000-02-29'), key: ['work-1', 'doing'] },
    { line: typed(session.toUpperCase()), key: null },
    { line: typed('a'.repeat(36)), key: null },
    { line: typed('-'.repeat(36)), key: null },
    { line: typed(session, 'Synthetic task', '2025-02-29'), key: null },
    { line: typed(session, '界'.repeat(200)), key: null },
    { line: typed(session, '\ufeffSynthetic task'), key: null },
    { line: typed(session, 'Before\u2028after'), key: null },
    { line: '- [ ] Before\u2029after', key: null },
    { line: '\u2028\u2029* [X] WORK-2: Unicode indent', key: ['work-2', 'done'] },
    { line: '\ufeff- [x] Anonymous task\u00a0', key: [fallback('Anonymous task'), 'done'] },
    { line: '- [ ] K-2: Unicode letter', key: [fallback('K-2: Unicode letter'), 'todo'] },
    { line: '- [ ] WORK-２: Unicode digit', key: [fallback('WORK-２: Unicode digit'), 'todo'] },
    { line: '\u0085- [ ] WORK-3: Non-JavaScript whitespace', key: null },
  ];
  const script = `
import json, sys
sys.path.insert(0, sys.argv[1])
from windows_project import task_status
print(json.dumps([task_status(line.encode('utf-8'), int(sys.argv[2])) for line in json.load(sys.stdin)]))
`;
  const parsed = execFileSync(oepPython(), ['-I', '-B', '-c', script, atRepo('workers/files'), String(projectMemoryLimits.item)], {
    input: JSON.stringify(rows.map(({ line }) => line)), encoding: 'utf8', windowsHide: true,
  });
  const expected = rows.map(({ key }) => key);
  assert.deepEqual(JSON.parse(parsed), expected);
  assert.deepEqual(rows.map(({ line }) => {
    const task = parseTaskLine(line, true);
    return task ? [task.id, task.status] : null;
  }), expected);
});

test('project documents share physical binding identity, exclude Git paths, reject tracked files and leave interrupted staging alone',
  { skip: process.platform !== 'win32' }, async t => {
    const { memory, path, binding, container } = fixture(t);
    const before = (await memory.read('one'));
    assert.equal(existsSync(join(path, '.oep')), false);
    await memory.save('one', 'HANDOFF', before.revision, '# Handoff\n\n## Goal and scope\n\nSynthetic objective\n', blankSignal);
    assert.match((await memory.read('successor')).markdown, /Synthetic objective/);
    assert.match(readFileSync(join(path, '.git/info/exclude'), 'utf8'), /\/\.oep\//);
    assert.equal(git(path, 'check-ignore', '.oep/HANDOFF.md', '.oep/history/2026-01.md').split(/\r?\n/).filter(Boolean).length, 2);
    const staging = join(path, '.oep/staging-a1.tmp');
    writeFileSync(staging, 'interrupted fixture');
    assert.match((await memory.read('one')).markdown, /Synthetic objective/);
    const plan = (await memory.read('one', 'PLAN'));
    const recovered = '# Plan\n\nRecover the interrupted transaction.\n';
    writeFileSync(join(path, '.oep/transaction.json'), JSON.stringify([
      { path: '.oep/PLAN.md', maximum: projectMemoryLimits.file, before: null, text: recovered },
    ]));
    await assert.rejects(memory.save('one', 'PLAN', plan.revision, '# Plan\n\nStale plan', blankSignal), code('project-memory-conflict'));
    assert.equal(readFileSync(join(path, '.oep/PLAN.md'), 'utf8'), recovered);
    assert.equal(readFileSync(join(path, '.oep/transaction.json'), 'utf8'), '');
    await assert.rejects(memory.save('one', 'HANDOFF', before.revision, '# Handoff\n\nStale text', blankSignal), code('project-memory-conflict'));
    const run = await verified(memory);
    binding.access = 'read';
    await assert.rejects(memory.record('one', randomUUID(), run, blankSignal), code('project-memory-read-only'));
    binding.access = 'write';
    git(path, 'add', '-f', '.oep/HANDOFF.md');
    assert.equal((await memory.read('one')).issue, 'project-memory-tracked');
    await assert.rejects(memory.record('one', randomUUID(), run, blankSignal), code('project-memory-tracked'));
    const next = join(container, 'other');
    mkdirSync(next);
    git(next, 'init', '-q');
    binding.path = next;
    binding.identity = identity(next);
    binding.revision++;
    assert.equal((await memory.read('one')).markdown, emptyDocument('HANDOFF'));
    await assert.rejects(memory.record('one', randomUUID(), run, blankSignal));
  });

test('startup replay settles lasting project memory errors and retries temporary unavailability after restart', async t => {
  const { memory, container } = fixture(t);
  const root = join(container, 'data');
  mkdirSync(root);
  const file = join(root, 'web.sqlite');
  const session = randomUUID();
  const failures = ['project-memory-read-only', 'project-memory-tracked', 'project-memory-unavailable'] as const;
  const attempts: string[] = [];
  const runs = await Promise.all(failures.map((_, index) => verified(memory, { time: time + index })));
  const runtime = { redact } as ConstructorParameters<typeof ChatService>[1];
  let store = new WebStore(file);
  store.createSession({ id: session, upstreamID: session, agent: 'inspector', alias: 'synthetic', createdAt: time });
  for (const run of runs) {
    store.saveTurn(session, { ...run, state: 'accepted', finishedAt: undefined }, run.id);
    store.change(run.id, 'running');
    store.change(run.id, 'verified', { finishedAt: run.finishedAt });
  }
  const [readOnly, tracked, unavailable] = runs.map(({ id }) => id);
  const start = (restarted: boolean) => {
    const chat = new ChatService(store, runtime, root, join(root, 'audit.jsonl'), () => {});
    t.mock.method(chat.projectMemory!, 'hasBinding', () => true);
    t.mock.method(chat.projectMemory!, 'record', async (_agent: string, _session: string, run: RunRecord) => {
      attempts.push(run.id);
      if (restarted && run.id === unavailable) return { revision: memoryHash('fixture'), changes: { handoff: true } };
      throw new HttpError(409, failures[runs.findIndex(({ id }) => id === run.id)]);
    });
    return chat;
  };
  const first = start(false);
  try {
    await until(async () => attempts.length === 3 && store.get(readOnly).projectMemorySettled &&
      store.get(tracked).projectMemorySettled ? true : undefined);
    assert.equal(store.get(unavailable).projectMemorySettled, undefined);
    assert.equal(store.get(unavailable).projectMemoryUpdate, undefined);
  } finally { await first.close(); store.close(); }
  store = new WebStore(file);
  const second = start(true);
  try {
    await until(async () => store.get(unavailable).projectMemoryUpdate);
    assert.deepEqual(attempts, [readOnly, tracked, unavailable, unavailable]);
    assert.equal(store.get(readOnly).projectMemorySettled, true);
    assert.equal(store.get(tracked).projectMemorySettled, true);
  } finally { await second.close(); store.close(); }
});

test('Windows sharing violations preserve the journal and settle a decision once after the lock is released',
  { skip: process.platform !== 'win32' }, async t => {
    const { memory, path, binding } = fixture(t);
    const owned = join(path, '.oep');
    mkdirSync(owned);
    const handoff = join(owned, 'HANDOFF.md');
    const journal = join(owned, 'transaction.json');
    const original = '# Handoff\r\n\r\nRotate the secret: see vault runbook, Cafe\u0301';
    writeFileSync(handoff, original);
    const before = await memory.read('one');
    const saved = original + '\r\n\r\nOwner follow-up\r\n';
    await withLockedFile(handoff, async () => {
      await assert.rejects(memory.save('one', 'HANDOFF', before.revision, saved, blankSignal), code('project-memory-unavailable'));
      assert.equal(readFileSync(handoff, 'utf8'), original);
      assert.match(readFileSync(journal, 'utf8'), /Owner follow-up/);
      assert.doesNotMatch(readFileSync(journal, 'utf8'), /vault runbook/);
    });
    assert.equal((await memory.read('one')).markdown, saved);
    assert.deepEqual(readFileSync(handoff), Buffer.from(saved));
    assert.equal(readFileSync(journal, 'utf8'), '');
    writeFileSync(handoff, original);

    const start = await memory.read('one', 'DECISIONS');
    const session = randomUUID();
    const decision = { action: 'decision', revision: start.revision, id: 'once', title: 'Once', decision: 'Continue', reason: 'Verified', alternatives: 'Pause' };
    const run = await verified(memory, { operations: [decision], evidence: { applied: 1, staged: 0, commands: 0 } });
    await withLockedFile(handoff, async () => {
      await assert.rejects(memory.record('one', session, run, blankSignal), code('project-memory-unavailable'));
      assert.equal(readFileSync(handoff, 'utf8'), original);
      assert.equal(existsSync(join(owned, 'documents.json')), false);
      assert.match(readFileSync(journal, 'utf8'), /Latest verification/);
    });
    const update = await memory.record('one', session, run, blankSignal);
    assert.equal(update?.changes.decisions, 1);
    assert.deepEqual(await memory.record('one', session, run, blankSignal), update);
    assert.equal(readFileSync(journal, 'utf8'), '');
    assert.deepEqual(readFileSync(handoff).subarray(0, Buffer.byteLength(original)), Buffer.from(original));
    assert.deepEqual(decisions((await memory.read('one', 'DECISIONS')).markdown).map(row => row.id), ['once']);

    await withLockedFile(join(owned, 'documents.json'), async () => {
      await assert.rejects(memory.read('one'), code('project-memory-unavailable'));
    }, true);
    await withLockedFile(join(owned, 'DECISIONS.md'), async () => {
      await assert.rejects(memoryTransaction(binding, worker => worker.file('.oep/DECISIONS.md',
        { operation: 'contains', id: 'once', maximum: projectMemoryLimits.file })), code('project-memory-unavailable'));
    }, true);
    assert.equal((await memory.read('one')).sessions[0].session, session);
    assert.ok(readdirSync(owned).every(name => !name.includes('.corrupt-')));

    writeFileSync(handoff, original);
    writeFileSync(journal, JSON.stringify([{ path: '.oep/HANDOFF.md', maximum: projectMemoryLimits.file, before: memoryHash(original),
      after: memoryHash(saved), patch: [[0, 2], saved.split('\r\n').slice(2).join('\r\n')] }]));
    assert.equal((await memory.read('one')).markdown, saved);
    assert.equal(readFileSync(journal, 'utf8'), '');
    assert.ok(readdirSync(owned).every(name => !name.includes('.corrupt-')));
  });

test('Git timeout defers exclusion maintenance while project documents stay writable',
  { skip: process.platform !== 'win32' }, async t => {
    const { memory, path } = fixture(t);
    const { revision } = await memory.read('one');
    const timeout = projectMemoryLimits.gitTimeout;
    const markdown = '# Handoff\n\nSynthetic note during a Git timeout.\n';
    try {
      projectMemoryLimits.gitTimeout = 1;
      const cancellation = new Int32Array(new SharedArrayBuffer(4));
      assert.equal(await projectMemoryGit('git.exe', path, ['version'], undefined, cancellation), null);
      assert.equal((await memory.save('one', 'HANDOFF', revision, markdown, blankSignal)).markdown, markdown);
      assert.throws(() => git(path, 'check-ignore', '.oep/HANDOFF.md'));
    } finally { projectMemoryLimits.gitTimeout = timeout; }
    const current = await memory.read('one');
    assert.equal((await memory.save('one', 'HANDOFF', current.revision, markdown + '\nAnother note.\n', blankSignal)).issue, undefined);
    assert.match(git(path, 'check-ignore', '.oep/HANDOFF.md'), /\.oep\/HANDOFF\.md/);
  });

test('overflowing the Git tracked history check blocks project document writes',
  { skip: process.platform !== 'win32' }, async t => {
    const { memory, path } = fixture(t);
    const blob = execFileSync('git', ['-C', path, 'hash-object', '-w', '--stdin'], {
      input: 'Synthetic owner history\n', encoding: 'utf8', windowsHide: true,
    }).trim();
    const entries = Array.from({ length: 2_000 }, (_, index) =>
      `100644 ${blob}\t.oep/history/${'x'.repeat(130)}-${index}.md\n`).join('');
    execFileSync('git', ['-C', path, 'update-index', '--index-info'], { input: entries, windowsHide: true });
    assert.ok(Buffer.byteLength(git(path, 'ls-files', '-z', '--', '.oep/history')) > projectMemoryLimits.gitBytes);
    const exclude = join(path, '.git/info/exclude');
    const original = readFileSync(exclude, 'utf8');
    assert.equal((await memory.read('one')).issue, 'project-memory-unavailable');
    await assert.rejects(memory.record('one', randomUUID(), await verified(memory), blankSignal), code('project-memory-unavailable'));
    assert.equal(readFileSync(exclude, 'utf8'), original);
    assert.equal(existsSync(join(path, '.oep')), false);
  });

test('docs mode preserves tracked owner files and repository guidance and records settled helper outcomes without transcripts',
  { skip: process.platform !== 'win32' }, async t => {
    const { memory, path } = fixture(t);
    const docs = join(path, 'docs');
    mkdirSync(docs);
    const guidance = '# Project guidance\n\n## Project documents\n\nKeep decisions in docs/DECISIONS.md.\n';
    writeFileSync(join(path, 'AGENTS.md'), guidance);
    writeFileSync(join(path, 'CLAUDE.md'), '# Project documents\n\nUpdate docs/HANDOFF.md after verification.\n');
    writeFileSync(join(docs, 'TASKS.md'), '# Existing tracker\n\n- [ ] WORK-1: Existing work\n');
    writeFileSync(join(docs, 'REQUIREMENTS.md'), '# Owner requirements\n\nMaintain this file.\n');
    git(path, 'add', 'docs/TASKS.md', 'docs/REQUIREMENTS.md');
    await memory.configure('one', (await memory.read('one')).revision, 'docs', blankSignal);
    assert.equal((await memory.read('one')).hasRequirements, true);
    assert.match((await memory.read('one', 'TASKS')).items[0].text, /Existing work/);
    assert.match((await memory.capture('one', true))!.projection, /Keep decisions in docs\/DECISIONS\.md/);
    assert.match(JSON.stringify((await memory.readReference('one', 'CLAUDE.md'))), /after verification/);
    const run = await verified(memory, { evidence: { applied: 1, staged: 0, commands: 0 } });
    run.projectMemory!.helperOutcome = 'completed';
    run.external = { provider: 'codex_cli', text: redactMarker, digest: 'synthetic', includesSources: false, reply: redactMarker };
    const result = await memory.record('one', randomUUID(), run, blankSignal);
    assert.equal(result?.changes.tasks, 1);
    const taskText = readFileSync(join(docs, 'TASKS.md'), 'utf8');
    const archive = readFileSync(join(docs, 'history/2026-01.md'), 'utf8');
    assert.match(taskText, /- \[ \] WORK-1: Existing work/);
    assert.match(taskText, /\[done\].*Codex completed/);
    assert.match(archive, /Codex completed/);
    assert.doesNotMatch(taskText + archive, new RegExp(redactMarker));
    const stopped = await verified(memory, { time: time + 1, evidence: { applied: 1, staged: 0, commands: 0 } });
    stopped.state = 'cancelled';
    stopped.external = run.external;
    stopped.projectMemory!.helperOutcome = 'cancelled';
    const stoppedUpdate = await memory.record('one', randomUUID(), stopped, blankSignal);
    assert.equal(stoppedUpdate?.changes.tasks, undefined);
    assert.match(readFileSync(join(docs, 'history/2026-01.md'), 'utf8'), /Codex cancelled/);
    assert.equal(readFileSync(join(path, 'AGENTS.md'), 'utf8'), guidance);
    assert.equal(existsSync(join(path, '.oep/TASKS.md')), false);
    assert.equal(walkProjectFolder(path, 64 * 1024, () => {}).files.some(([name]) => name.startsWith('.oep/')), false);
  });

test('size pressure archives older decisions and completed tasks while retaining open work',
  { skip: process.platform !== 'win32' }, async t => {
    const { memory, path } = fixture(t);
    const rows = Array.from({ length: 130 }, (_, index) => taskLine({ id: `done-${index}`, owner: 'one', status: 'done', date,
      text: `已結案 ${index} ${'繁體中文'.repeat(32)}` }));
    rows.push(taskLine({ id: 'open', owner: 'one', status: 'blocked', date, text: '等待查核結果' }));
    const before = (await memory.read('one', 'TASKS'));
    const after = await memory.save('one', 'TASKS', before.revision, markdownDocument('TASKS', rows.join('\n')), blankSignal);
    assert.match(after.markdown, /等待查核結果/);
    const taskArchive = readFileSync(join(path, '.oep/history/2026-01.md'), 'utf8');
    for (let index = 0; index < rows.length - 1; index++) assert.ok((after.markdown + taskArchive).includes(`[done-${index}]`));
    assert.ok(Buffer.byteLength(after.markdown) <= projectMemoryLimits.file);
    const decisionsDraft = Array.from({ length: 54 }, (_, index) => decisionBlock({ id: `decision-${index}`, date, title: `決策 ${index}`,
      decision: '採用'.repeat(75), reason: '理由'.repeat(75), alternatives: '其他'.repeat(75) }));
    const prior = (await memory.read('one', 'DECISIONS'));
    const saved = await memory.save('one', 'DECISIONS', prior.revision, markdownDocument('DECISIONS', decisionsDraft.join('\n\n')), blankSignal);
    assert.ok(Buffer.byteLength(saved.markdown) <= projectMemoryLimits.file);
    const archived = readFileSync(join(path, '.oep/history/DECISIONS-2026.md'), 'utf8');
    for (const decision of decisionsDraft) assert.ok((saved.markdown + archived).includes(decision));
    assert.match(JSON.stringify((await memory.readReference('one', '.oep/history', 'decision-0'))), /decision-0/);
  });

test('project document writes rebase independent changes, preserve the owner draft, and replay once',
  { skip: process.platform !== 'win32' }, async t => {
    const { memory, path, binding, writers } = fixture(t);
    const revision = (await memory.read('one', 'TASKS')).revision;
    const sessionOne = randomUUID(), sessionTwo = randomUUID();
    const one = await verified(memory), two = await verified(memory, { time: time + 1 });
    const manual = markdownDocument('TASKS', taskLine({ id: 'owner-item', status: 'blocked', owner: 'one', date, text: '保留原本的任務' }));
    writers.tryAcquire(binding.identity, 'fixture');
    const saving = memory.save('one', 'TASKS', revision, manual, blankSignal);
    const writing = Promise.all([memory.record('one', sessionOne, one, blankSignal), memory.record('one', sessionTwo, two, blankSignal)]);
    writers.release('fixture');
    await saving;
    const [first] = await writing;
    assert.equal((await memory.read('one', 'TASKS')).items.length, 3);
    assert.deepEqual(await memory.record('one', sessionOne, one, blankSignal), first);
    assert.equal((await memory.read('one', 'TASKS')).items[0].session, sessionTwo);
    assert.match((await memory.capture('one', true))!.projection, /保留原本的任務/);
    assert.equal((await memory.capture('one', false))!.projection, '');
    assert.equal((await memory.record('one', sessionTwo, { ...two, state: 'cancelled' }, blankSignal)), undefined);
    assert.equal((await memory.record('one', sessionTwo, { ...two, unsubmitted: true }, blankSignal)), undefined);
    const handoff = (await memory.read('one'));
    await memory.save('one', 'HANDOFF', handoff.revision, `${handoff.markdown}\n${redactMarker}\n`, blankSignal);
    assert.doesNotMatch(readFileSync(join(path, '.oep/HANDOFF.md'), 'utf8'), new RegExp(redactMarker));
    assert.doesNotMatch(JSON.stringify((await memory.diff('one', first!.revision))), new RegExp(redactMarker));
    await memory.configure('one', (await memory.read('one')).revision, 'docs', blankSignal);
    assert.equal((await memory.read('one')).root, 'docs');
    assert.match(readFileSync(join(path, '.git/info/exclude'), 'utf8'), /\/docs\/history\//);
    writeFileSync(join(path, '.oep/HANDOFF.md'), 'malformed');
    assert.throws(() => validateDocument('HANDOFF', 'malformed', redact));
    mkdirSync(join(path, 'docs'));
    writeFileSync(join(path, 'docs/HANDOFF.md'), '太'.repeat(projectMemoryLimits.file));
    assert.equal((await memory.read('one')).partial, true);
  });

test('verified turns archive every summary, cap Handoff and the diff ring, and let internal users search history',
  { skip: process.platform !== 'win32', timeout: 120_000 }, async t => {
    const { memory, path } = fixture(t);
    const runs: { session: string; record: RunRecord; revision?: string }[] = [];
    for (let index = 0; index <= projectMemoryLimits.sessions; index++) {
      const session = randomUUID();
      const record = await verified(memory, { time: time + index, evidence: { applied: index + 1, staged: 0, commands: 0 } });
      const result = await memory.record('one', session, record, blankSignal);
      runs.push({ session, record, revision: result?.revision });
    }
    assert.equal((await memory.read('one')).sessions.length, projectMemoryLimits.sessions);
    assert.equal((await memory.read('one')).sessions.some(row => row.session === runs[0].session), false);
    assert.equal((await memory.diff('one', runs[0].revision!)), null);
    assert.equal((await memory.diff('one', runs.at(-1)!.revision!))?.files[0].name, 'HANDOFF');
    const archive = readFileSync(join(path, '.oep/history/2026-01.md'), 'utf8');
    for (const { record } of runs) assert.ok(archive.includes(record.id));
    const found = (await memory.readReference('one', '.oep/history', runs[0].session));
    assert.match(JSON.stringify(found), /Applied 1 project changes/);
    assert.ok(Buffer.byteLength((await memory.capture('one', true))!.projection) <= projectMemoryLimits.projection);
    assert.ok(Buffer.byteLength(readFileSync(join(path, '.oep/diffs.json'))) <= projectMemoryLimits.diffBytes);
    const original = decisionBlock({ id: 'first', title: '初次決策', date, decision: 'Write', reason: 'Keep a record', alternatives: 'Wait' });
    const snapshot = (await memory.read('one', 'DECISIONS'));
    await memory.save('one', 'DECISIONS', snapshot.revision, markdownDocument('DECISIONS', original), blankSignal);
    const current = (await memory.read('one', 'DECISIONS'));
    await assert.rejects(memory.save('one', 'DECISIONS', current.revision, '# Decisions\n', blankSignal));
    assert.equal(decisions((await memory.read('one', 'DECISIONS')).markdown)[0].id, 'first');
  });

test('settled project-memory transactions let the adapter event loop keep ticking',
  { skip: process.platform !== 'win32' }, async t => {
    const { memory } = fixture(t);
    const interval = 20;
    const delay = monitorEventLoopDelay({ resolution: interval });
    let prior = performance.now(), maximumDrift = 0, ticks = 0;
    const timer = setInterval(() => {
      const now = performance.now();
      maximumDrift = Math.max(maximumDrift, now - prior - interval);
      prior = now;
      ticks++;
    }, interval);
    delay.enable();
    try {
      for (let index = 0; index < 10; index++) {
        const run = await verified(memory, { time: time + index });
        const update = await memory.record('one', randomUUID(), run, blankSignal);
        assert.equal(update?.changes.handoff, true);
      }
      assert.ok(ticks > 0, 'The timer must run before the transaction settles');
      assert.ok(maximumDrift < 350, 'Maximum timer drift was ' + maximumDrift + ' ms');
    } finally {
      delay.disable();
      clearInterval(timer);
      t.diagnostic(`10 settlements, event-loop delay p99 ${(delay.percentile(99) / 1e6).toFixed(1)} ms, ` +
        `max ${(delay.max / 1e6).toFixed(1)} ms, maximum timer drift ${maximumDrift.toFixed(1)} ms`);
    }
  });

test('automatic and owner edits preserve existing CRLF, NFD, and credential-related task wording',
  { skip: process.platform !== 'win32' }, async t => {
    const { memory, path } = fixture(t);
    await memory.configure('one', (await memory.read('one')).revision, 'docs', blankSignal);
    mkdirSync(join(path, 'docs'));
    const file = join(path, 'docs/TASKS.md');
    const owner = '# Existing tracker\r\n\r\n- [ ] WORK-1: Rotate the secret: see vault runbook\r\n' +
      '- [ ] WORK-2: Document Bearer tokens flow\r\n- [ ] WORK-3: Cafe\u0301\r\n- [ ] WORK-4: Verify the public notes\r\n';
    writeFileSync(file, owner);
    git(path, 'add', '--', 'docs/TASKS.md');
    const run = await verified(memory);
    await memory.record('one', randomUUID(), run, blankSignal);
    const updated = readFileSync(file, 'utf8');
    assert.equal(updated.slice(0, owner.length), owner);
    assert.doesNotMatch(updated, /(?<!\r)\n/);
    const before = await memory.read('one', 'TASKS');
    await memory.save('one', 'TASKS', before.revision, updated.replaceAll('\r\n', '\n') + '\nOwner notes\n', blankSignal);
    assert.equal(readFileSync(file, 'utf8').slice(0, owner.length), owner);
    const operation = await memory.operation('one', run.projectMemory!, { action: 'task', revision: (await memory.read('one', 'TASKS')).revision,
      id: 'work-1', status: 'doing', text: 'Updated by assistant' });
    const allowed = { ...operation, id: 'work-4', text: 'Verified by assistant' };
    const stale = await verified(memory, { operations: [operation, allowed], time: time + 2 });
    const session = randomUUID();
    const settled = await memory.record('one', session, stale, blankSignal);
    assert.deepEqual(settled?.changes, { skipped: 1, limited: true, tasks: 2, handoff: true });
    assert.deepEqual(await memory.record('one', session, stale, blankSignal), settled);
    assert.match(readFileSync(file, 'utf8'), /\[work-4\] \[doing\].*Verified by assistant/);
    assert.match(readFileSync(file, 'utf8'), /- \[ \] WORK-1: Rotate the secret: see vault runbook\r\n/);
    assert.match(readFileSync(file, 'utf8'), /- \[ \] WORK-3: Cafe\u0301\r\n/);

    await memory.configure('one', (await memory.read('one')).revision, '.oep', blankSignal);
    const own = join(path, '.oep/TASKS.md');
    const text = '# Tasks\r\n\r\n' + taskLine({ id: 'owned', status: 'todo', owner: 'one', date, text: 'Cafe\u0301' }) + '\r\n';
    writeFileSync(own, text);
    await memory.record('one', randomUUID(), await verified(memory, { time: time + 3 }), blankSignal);
    assert.equal(readFileSync(own, 'utf8').slice(0, text.length), text);
  });

test('large docs prioritize open tasks and newest decisions and append updates without replacing owner bytes',
  { skip: process.platform !== 'win32' }, async t => {
    const { memory, path, roots } = fixture(t);
    rmSync(join(path, '.git/info'), { recursive: true });
    await memory.configure('one', (await memory.read('one')).revision, 'docs', blankSignal);
    assert.equal(existsSync(join(path, '.git/info/exclude')), true);
    assert.throws(() => git(path, 'check-ignore', 'docs/HANDOFF.md', 'docs/PLAN.md', 'docs/TASKS.md', 'docs/DECISIONS.md'));
    assert.match(git(path, 'check-ignore', 'docs/history/2026-01.md', '.oep/documents.json', 'docs/staging-0.tmp'), /docs\/history/);
    mkdirSync(join(path, 'docs'));
    const filler = 'Closed background detail\n'.repeat(15_000);
    const bodies = {
      TASKS: '# Owner tasks\n- [ ] WORK-8: Open work before the backlog\n- [ ] Review the synthetic draft\n' + filler +
        '- [x] Review the synthetic draft\n- [ ] WORK-9: Open work after the completed backlog\n',
      DECISIONS: '# Owner decisions\n\n## Old decision\n' + filler + '\n## Newest owner decision\nConfirmed\n',
      HANDOFF: '# Owner handoff\n\nStart with this handoff.\n' + filler,
    };
    for (const [name, text] of Object.entries(bodies)) writeFileSync(join(path, 'docs', name + '.md'), text);
    const first = await memory.capture('one', true);
    assert.match(first!.projection, /Open work after the completed backlog/);
    assert.match(first!.projection, /Start with this handoff/);
    assert.match(first!.projection, /Newest owner decision/);
    assert.doesNotMatch(first!.projection, /Old decision/);
    const { items } = await memory.read('one', 'TASKS');
    assert.deepEqual(items.map(row => row.id).sort(), ['work-8', 'work-9']);
    const decision = await memory.read('one', 'DECISIONS');
    const append = await memory.operation('one', first!.capture, { action: 'decision', title: 'New synthetic decision',
      id: 'new', decision: 'Proceed', reason: 'Check append', alternatives: 'Wait', revision: decision.revision });
    const run = await verified(memory, { operations: [append] });
    const result = await memory.record('one', randomUUID(), run, blankSignal);
    assert.equal(result?.changes.limited, true);
    assert.equal(result?.changes.handoff, true);
    assert.equal(result?.changes.decisions, 1);
    for (const [name, text] of Object.entries(bodies)) {
      const final = readFileSync(join(path, 'docs', name + '.md'), 'utf8');
      assert.equal(final.slice(0, text.length), text);
      assert.ok(final.length > text.length);
    }
    assert.equal((await memory.read('one')).warning, 'project-memory-appended');
    const tasksFile = join(path, 'docs/TASKS.md');
    const handoffFile = join(path, 'docs/HANDOFF.md');
    const initialHandoff = readFileSync(handoffFile, 'utf8');
    const sameSession = randomUUID();
    const close = async (at: number) => {
      const { revision } = await memory.read('one', 'TASKS');
      const operations = [9, 8].map(id => ({ action: 'task', revision, id: `work-${id}`, status: 'done', text: `Finished work ${id}` }));
      const turn = await verified(memory, { time: at, operations, evidence: { applied: 0, staged: 0, commands: 0, tests: 1 } });
      return memory.record('one', sameSession, turn, blankSignal);
    };
    assert.equal((await close(time + 100))?.changes.tasks, 2);
    assert.ok((await memory.read('one', 'TASKS')).items.every(row => row.id !== 'work-8' && row.id !== 'work-9'));
    const closed = readFileSync(tasksFile, 'utf8');
    assert.match(closed, /^# Owner tasks\n- \[work-8\] \[done\]/);
    assert.match(closed.slice(-projectMemoryLimits.file), /- \[ \] WORK-9: Open work after the completed backlog\n[\s\S]*\[work-9\] \[done\]/);
    for (let index = 1; index <= 3; index++) assert.equal((await close(time + 100 + index))?.changes.tasks, undefined);
    assert.equal(readFileSync(tasksFile, 'utf8'), closed);
    const tail = readFileSync(handoffFile, 'utf8').slice(initialHandoff.length);
    assert.equal(tail.split('\n').filter(Boolean).length, 4);
    assert.doesNotMatch(tail, /^## /m);
    const current = (await memory.capture('one', true))!.projection;
    assert.match(current, /Latest verification\n.*Passed 1 project test commands/);
    assert.match(current, /Recent sessions\n.*Staged 1 change proposals/);
    assert.match(current, new RegExp(sameSession));
    writeFileSync(join(path, '.oep', 'owner-note.md'), 'Owner-tracked file');
    git(path, 'add', '.oep/owner-note.md');
    assert.equal((await memory.read('one')).issue, undefined);
    await memory.configure('one', (await memory.read('one')).revision, '.oep', blankSignal);
    assert.equal(reservedDocumentPath('docs/history/2026-01.md', roots), true);
    assert.match(git(path, 'check-ignore', 'docs/history/2026-01.md'), /docs\/history/);
    assert.equal(walkProjectFolder(path, projectMemoryLimits.docsScan, () => {}, roots).files.some(([name]) => name.startsWith('docs/history/')), false);
    assert.deepEqual(await memory.readReference('one', 'docs/history'), { files: ['docs/history/2026-01.md'] });
  });

test('task changes at the 1 MiB in-place limit append even when the original row is near the top',
  { skip: process.platform !== 'win32' }, async t => {
    const { memory, path } = fixture(t);
    await memory.configure('one', (await memory.read('one')).revision, 'docs', blankSignal);
    mkdirSync(join(path, 'docs'));
    const file = join(path, 'docs/TASKS.md');
    const heading = '# Owner tasks\n- [ ] WORK-1: Open work\n';
    const padding = 'Owner background detail\n';
    const remaining = 1024 * 1024 - Buffer.byteLength(heading);
    const original = heading + padding.repeat(Math.floor(remaining / padding.length)) + padding.slice(0, remaining % padding.length);
    writeFileSync(file, original);
    const { revision } = await memory.read('one', 'TASKS');
    const run = await verified(memory, { operations: [{ action: 'task', revision, id: 'work-1', status: 'doing', text: 'Work started' }] });
    const update = await memory.record('one', randomUUID(), run, blankSignal);
    assert.equal(update?.changes.tasks, 2);
    assert.equal(update?.changes.limited, true);
    const updated = readFileSync(file, 'utf8');
    assert.equal(updated.slice(0, original.length), original);
    assert.match(updated.slice(original.length), /\[work-1\] \[doing\].*Work started/);
    const task = (await memory.read('one', 'TASKS')).items.find(row => row.id === 'work-1');
    assert.equal(task?.status, 'doing');
  });

test('decision text corrections append dated notes and queued operations rebase or report a skip',
  { skip: process.platform !== 'win32' }, async t => {
    const { memory } = fixture(t);
    const original = decisionBlock({ id: 'first', title: 'First decision', date, decision: 'Write', reason: 'Initial reason', alternatives: 'Wait' });
    const start = await memory.read('one', 'DECISIONS');
    const snapshot = await memory.save('one', 'DECISIONS', start.revision, markdownDocument('DECISIONS', original), blankSignal);
    const { capture } = (await memory.capture('one', false))!;
    const typed = { action: 'decision', revision: snapshot.revision, id: 'second', title: 'Second decision',
      decision: 'Proceed', reason: 'New work', alternatives: 'Wait' };
    const queued = await memory.operation('one', capture, typed);
    const duplicate = await memory.operation('one', capture, { ...typed, id: 'first' });
    const corrected = await memory.save('one', 'DECISIONS', snapshot.revision, snapshot.markdown.replace('Initial reason', 'Corrected reason'), blankSignal);
    assert.match(corrected.markdown, /Reason: Initial reason[\s\S]+### \d{4}-\d{2}-\d{2} · 修正 \/ Correction[\s\S]+> Reason: Corrected reason/);
    const run = await verified(memory, { evidence: { applied: 0, staged: 0, commands: 0 }, operations: [queued, duplicate] });
    const update = await memory.record('one', randomUUID(), run, blankSignal);
    assert.equal(update?.changes.decisions, 1);
    assert.equal(update?.changes.skipped, 1);
    assert.match((await memory.read('one', 'DECISIONS')).markdown, /Corrected reason[\s\S]+Second decision/);
    const projection = (await memory.capture('one', true))!.projection;
    assert.match(projection, /First decision/);
    assert.doesNotMatch(projection, /Correction/);
  });

test('corrupt document state is quarantined and rebuilt once from surviving Markdown',
  { skip: process.platform !== 'win32' }, async t => {
    const { memory, path } = fixture(t);
    const session = randomUUID();
    await memory.record('one', session, await verified(memory), blankSignal);
    writeFileSync(join(path, '.oep/documents.json'), '{bad json');
    writeFileSync(join(path, '.oep/transaction.json'), JSON.stringify([
      { path: '.oep/PLAN.md', maximum: projectMemoryLimits.file, before: null, text: redactMarker },
    ]));
    const recovered = await memory.read('one');
    assert.equal(recovered.warning, 'project-memory-recovered');
    assert.equal(recovered.sessions[0].session, session);
    assert.equal((await memory.read('one')).warning, undefined);
    const state = readdirSync(join(path, '.oep'));
    assert.ok(state.some(name => name.startsWith('documents.corrupt-')));
    assert.ok(state.some(name => name.startsWith('transaction.corrupt-')));
    assert.equal(existsSync(join(path, '.oep/PLAN.md')), false);
  });


test('task size pressure writes fitting operations and still updates HANDOFF',
  { skip: process.platform !== 'win32' }, async t => {
    const { memory, path } = fixture(t);
    const rows = Array.from({ length: 130 }, (_, index) => taskLine({ id: 'open-' + index, status: 'doing',
      owner: 'one', date, text: 'R'.repeat(320) }));
    const file = join(path, '.oep/TASKS.md');
    mkdirSync(join(path, '.oep'));
    const current = markdownDocument('TASKS', rows.join('\n'));
    const limit = projectMemoryLimits.file;
    assert.ok(Buffer.byteLength(current) < limit);
    const markdown = current + ' '.repeat(limit - Buffer.byteLength(current) - 110) + '\n';
    writeFileSync(file, markdown);
    const { revision } = await memory.read('one', 'TASKS');
    const { capture } = (await memory.capture('one', false))!;
    const queued = await memory.operation('one', capture, { action: 'task', revision, id: 'fits',
      status: 'todo', text: 'Small' });
    const huge = await memory.operation('one', capture, { action: 'task', revision, id: 'does-not-fit',
      status: 'todo', text: 'S'.repeat(440) });
    const run = await verified(memory, { evidence: { applied: 0, staged: 0, commands: 1 }, operations: [huge, queued] });
    const result = await memory.record('one', randomUUID(), run, blankSignal);
    assert.equal(result?.changes.tasks, 1);
    assert.equal(result?.changes.skipped, 1);
    assert.equal(result?.changes.limited, true);
    assert.match((await memory.read('one')).markdown, /Verified file changes/);
    const saved = readFileSync(file, 'utf8');
    assert.ok(saved.startsWith(markdown));
    assert.match(saved, /\[fits\]/);
    assert.doesNotMatch(saved, /\[does-not-fit\]/);
  });
