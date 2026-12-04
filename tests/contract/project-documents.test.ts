import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { existsSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { test, type TestContext } from 'node:test';
import { ProjectMemory } from '../../apps/adapter/src/runs/project-memory.ts';
import { walkProjectFolder } from '../../apps/adapter/src/runs/assistant-project-folders.ts';
import { fileReadArgs } from '../../apps/adapter/src/runs/controlled-files.ts';
import { checkedCopyPath } from '../../apps/adapter/src/runs/external-copy.ts';
import { defaultDocumentRoot, reservedDocumentPath } from '../../apps/adapter/src/runs/project-document-paths.ts';
import { decisionBlock, decisions, emptyDocument, markdownDocument, parseDocsOperation, projectMemoryLimits,
  taskLine, validateDocument } from '../../apps/adapter/src/runs/project-memory-format.ts';
import { ProjectLocks } from '../../apps/adapter/src/runs/turn-routing.ts';
import type { RunRecord } from '../../packages/contracts/src/run.ts';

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
    setDocumentRoot: (_, root) => { roots.unshift(root); } }, redact);
  return { memory, path, binding, writers, container };
}

function verified(memory: ProjectMemory, options: { evidence?: NonNullable<RunRecord['projectMemory']>['evidence'];
  operations?: Record<string, string>[]; time?: number } = {}): RunRecord {
  const { capture } = memory.capture('one', false)!;
  return { id: randomUUID(), state: 'verified', createdAt: options.time ?? time, finishedAt: options.time ?? time,
    workspace: '', mode: 'web-chat', errors: [], retries: 0, projectMemory: { ...capture,
      evidence: options.evidence ?? { applied: 0, staged: 1, commands: 0 }, operations: options.operations } };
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
  assert.throws(() => checkedCopyPath('x', '.oep/history/2026-01.md'));
});

test('project documents share physical binding identity, exclude Git paths, reject tracked files and leave interrupted staging alone',
  { skip: process.platform !== 'win32' }, async t => {
    const { memory, path, binding, container } = fixture(t);
    const before = memory.read('one');
    assert.equal(existsSync(join(path, '.oep')), false);
    await memory.save('one', 'HANDOFF', before.revision, '# Handoff\n\n## Goal and scope\n\nSynthetic objective\n', blankSignal);
    assert.match(memory.read('successor').markdown, /Synthetic objective/);
    assert.match(readFileSync(join(path, '.git/info/exclude'), 'utf8'), /\/\.oep\/HANDOFF\.md/);
    assert.equal(git(path, 'check-ignore', '.oep/HANDOFF.md', '.oep/history/2026-01.md').split(/\r?\n/).filter(Boolean).length, 2);
    const staging = join(path, '.oep/staging-a1.tmp');
    writeFileSync(staging, 'interrupted fixture');
    assert.match(memory.read('one').markdown, /Synthetic objective/);
    const plan = memory.read('one', 'PLAN');
    const recovered = '# Plan\n\nRecover the interrupted transaction.\n';
    writeFileSync(join(path, '.oep/transaction.json'), JSON.stringify([
      { path: '.oep/PLAN.md', maximum: projectMemoryLimits.file, before: null, text: recovered },
    ]));
    await assert.rejects(memory.save('one', 'PLAN', plan.revision, '# Plan\n\nStale plan', blankSignal), code('project-memory-conflict'));
    assert.equal(readFileSync(join(path, '.oep/PLAN.md'), 'utf8'), recovered);
    assert.equal(readFileSync(join(path, '.oep/transaction.json'), 'utf8'), '');
    await assert.rejects(memory.save('one', 'HANDOFF', before.revision, '# Handoff\n\nStale text', blankSignal), code('project-memory-conflict'));
    const run = verified(memory);
    binding.access = 'read';
    await assert.rejects(memory.record('one', randomUUID(), run, blankSignal), code('project-memory-read-only'));
    binding.access = 'write';
    git(path, 'add', '-f', '.oep/HANDOFF.md');
    assert.equal(memory.read('one').issue, 'project-memory-tracked');
    await assert.rejects(memory.record('one', randomUUID(), run, blankSignal), code('project-memory-tracked'));
    const next = join(container, 'other');
    mkdirSync(next);
    git(next, 'init', '-q');
    binding.path = next;
    binding.identity = identity(next);
    binding.revision++;
    assert.equal(memory.read('one').markdown, emptyDocument('HANDOFF'));
    await assert.rejects(memory.record('one', randomUUID(), run, blankSignal));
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
    await memory.configure('one', memory.read('one').revision, 'docs', blankSignal);
    assert.equal(memory.read('one').hasRequirements, true);
    assert.match(memory.read('one', 'TASKS').items[0].text, /Existing work/);
    assert.match(memory.capture('one', true)!.projection, /Keep decisions in docs\/DECISIONS\.md/);
    assert.match(JSON.stringify(memory.readReference('one', 'CLAUDE.md')), /after verification/);
    const run = verified(memory, { evidence: { applied: 1, staged: 0, commands: 0 } });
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
    const stopped = verified(memory, { time: time + 1, evidence: { applied: 1, staged: 0, commands: 0 } });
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
    const before = memory.read('one', 'TASKS');
    const after = await memory.save('one', 'TASKS', before.revision, markdownDocument('TASKS', rows.join('\n')), blankSignal);
    assert.match(after.markdown, /等待查核結果/);
    const taskArchive = readFileSync(join(path, '.oep/history/2026-01.md'), 'utf8');
    for (let index = 0; index < rows.length - 1; index++) assert.ok((after.markdown + taskArchive).includes(`[done-${index}]`));
    assert.ok(Buffer.byteLength(after.markdown) <= projectMemoryLimits.file);
    const decisionsDraft = Array.from({ length: 54 }, (_, index) => decisionBlock({ id: `decision-${index}`, date, title: `決策 ${index}`,
      decision: '採用'.repeat(75), reason: '理由'.repeat(75), alternatives: '其他'.repeat(75) }));
    const prior = memory.read('one', 'DECISIONS');
    const saved = await memory.save('one', 'DECISIONS', prior.revision, markdownDocument('DECISIONS', decisionsDraft.join('\n\n')), blankSignal);
    assert.ok(Buffer.byteLength(saved.markdown) <= projectMemoryLimits.file);
    const archived = readFileSync(join(path, '.oep/history/DECISIONS-2026.md'), 'utf8');
    for (const decision of decisionsDraft) assert.ok((saved.markdown + archived).includes(decision));
    assert.match(JSON.stringify(memory.readReference('one', '.oep/history', 'decision-0')), /decision-0/);
  });

test('project document writes rebase independent changes, preserve the owner draft, and replay once',
  { skip: process.platform !== 'win32' }, async t => {
    const { memory, path, binding, writers } = fixture(t);
    const revision = memory.read('one', 'TASKS').revision;
    const sessionOne = randomUUID(), sessionTwo = randomUUID();
    const one = verified(memory), two = verified(memory, { time: time + 1 });
    const manual = markdownDocument('TASKS', taskLine({ id: 'owner-item', status: 'blocked', owner: 'one', date, text: '保留原本的任務' }));
    writers.tryAcquire(binding.identity, 'fixture');
    const saving = memory.save('one', 'TASKS', revision, manual, blankSignal);
    const writing = Promise.all([memory.record('one', sessionOne, one, blankSignal), memory.record('one', sessionTwo, two, blankSignal)]);
    writers.release('fixture');
    await saving;
    const [first] = await writing;
    assert.equal(memory.read('one', 'TASKS').items.length, 3);
    assert.deepEqual(await memory.record('one', sessionOne, one, blankSignal), first);
    assert.equal(memory.read('one', 'TASKS').items[0].session, sessionTwo);
    assert.match(memory.capture('one', true)!.projection, /保留原本的任務/);
    assert.equal(memory.capture('one', false)!.projection, '');
    assert.equal((await memory.record('one', sessionTwo, { ...two, state: 'cancelled' }, blankSignal)), undefined);
    assert.equal((await memory.record('one', sessionTwo, { ...two, unsubmitted: true }, blankSignal)), undefined);
    const handoff = memory.read('one');
    await memory.save('one', 'HANDOFF', handoff.revision, `${handoff.markdown}\n${redactMarker}\n`, blankSignal);
    assert.doesNotMatch(readFileSync(join(path, '.oep/HANDOFF.md'), 'utf8'), new RegExp(redactMarker));
    assert.doesNotMatch(JSON.stringify(memory.diff('one', first!.revision)), new RegExp(redactMarker));
    await memory.configure('one', memory.read('one').revision, 'docs', blankSignal);
    assert.equal(memory.read('one').root, 'docs');
    assert.match(readFileSync(join(path, '.git/info/exclude'), 'utf8'), /\/docs\/history\//);
    writeFileSync(join(path, '.oep/HANDOFF.md'), 'malformed');
    assert.throws(() => validateDocument('HANDOFF', 'malformed', redact));
    mkdirSync(join(path, 'docs'));
    writeFileSync(join(path, 'docs/HANDOFF.md'), '太'.repeat(projectMemoryLimits.file));
    assert.throws(() => memory.read('one'), code('project-memory-size'));
  });

test('verified turns archive every summary, cap Handoff and the diff ring, and let internal users search history',
  { skip: process.platform !== 'win32', timeout: 120_000 }, async t => {
    const { memory, path } = fixture(t);
    const runs: { session: string; record: RunRecord; revision?: string }[] = [];
    for (let index = 0; index <= projectMemoryLimits.sessions; index++) {
      const session = randomUUID();
      const record = verified(memory, { time: time + index, evidence: { applied: index + 1, staged: 0, commands: 0 } });
      const result = await memory.record('one', session, record, blankSignal);
      runs.push({ session, record, revision: result?.revision });
    }
    assert.equal(memory.read('one').sessions.length, projectMemoryLimits.sessions);
    assert.equal(memory.read('one').sessions.some(row => row.session === runs[0].session), false);
    assert.equal(memory.diff('one', runs[0].revision!), null);
    assert.equal(memory.diff('one', runs.at(-1)!.revision!)?.files[0].name, 'HANDOFF');
    const archive = readFileSync(join(path, '.oep/history/2026-01.md'), 'utf8');
    for (const { record } of runs) assert.ok(archive.includes(record.id));
    const found = memory.readReference('one', '.oep/history', runs[0].session);
    assert.match(JSON.stringify(found), /Applied 1 project changes/);
    assert.ok(Buffer.byteLength(memory.capture('one', true)!.projection) <= projectMemoryLimits.projection);
    assert.ok(Buffer.byteLength(readFileSync(join(path, '.oep/diffs.json'))) <= projectMemoryLimits.diffBytes);
    const original = decisionBlock({ id: 'first', title: '初次決策', date, decision: 'Write', reason: 'Keep a record', alternatives: 'Wait' });
    const snapshot = memory.read('one', 'DECISIONS');
    await memory.save('one', 'DECISIONS', snapshot.revision, markdownDocument('DECISIONS', original), blankSignal);
    const current = memory.read('one', 'DECISIONS');
    await assert.rejects(memory.save('one', 'DECISIONS', current.revision, '# Decisions\n', blankSignal));
    assert.equal(decisions(memory.read('one', 'DECISIONS').markdown)[0].id, 'first');
  });
