import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { strToU8, unzipSync, zipSync } from 'fflate';
import { frozenBiPlugin, packKbSourcesPlugin } from '../../scripts/plugins/bi.mjs';
import { BiService, type ScheduledPipeline } from '../../apps/adapter/src/bi/service.ts';
import { IntakeDispatcher } from '../../apps/adapter/src/plugins/intake.ts';
import { TelegramInbox } from '../../apps/adapter/src/telegram/inbox.ts';
import type { IntakeStore } from '../../apps/adapter/src/plugins/intake-store.ts';
import { verifyPackage } from '../../apps/adapter/src/plugins/package.ts';
import type { PluginRegistry } from '../../apps/adapter/src/plugins/registry.ts';
import { knowledgeInboxStatus } from '../../apps/adapter/src/plugins/runtime.ts';

// The knowledge inbox (Telegram `bi` assistant, its schedule and delegation) runs in BI Knowledge or Knowledge-Base
// (DECISIONS 2026-12-16). These checks cover the package rules and the shared intake decision without a worker.
type Listed = ReturnType<PluginRegistry['list']>[number];
const destination = { accountId: 'telegram-bi', agentId: 'bi', bindingRevision: 1, conversationKey: 'topic:0' };
const mainDestination = { ...destination, accountId: 'telegram-main', agentId: 'main' };
const text = { text: 'SYN-KAPPA calibration limit is 41 mm.' };

async function manifests() {
  const kb = (await packKbSourcesPlugin()).manifest;
  const bi = frozenBiPlugin().manifest;
  // Knowledge-Base 1.2.8 and earlier declared no intake.
  const oldKb = { ...kb, version: '1.2.8', components: { ...kb.components, intake: [] } };
  return { kb, bi, oldKb };
}

function listed(manifest: Awaited<ReturnType<typeof manifests>>['kb'], status = 'enabled') {
  return { id: manifest.id, version: manifest.version, status, intake: manifest.components.intake } as unknown as Listed;
}

function dispatcher(plugins: Listed[]) {
  const ledger = { recover() {} } as unknown as IntakeStore;
  return new IntakeDispatcher(ledger, { list: () => plugins }, async () => {}, { binding: () => true, origins: () => [] });
}

test('Knowledge-Base declares the knowledge inbox and only the two first-party builders may', async () => {
  const kb = await packKbSourcesPlugin();
  const [rule] = kb.manifest.components.intake;
  assert.equal(rule.handler.pipeline, 'bi');
  assert.equal(rule.handler.worker, 'oep.kb-sources.document');
  assert.deepEqual(rule.sources, [{ type: 'telegram', assistant: 'bi', account: 'telegram-bi' },
    { type: 'web', page: 'oep.kb-sources.build' }, { type: 'schedule' }, { type: 'delegation', assistant: 'bi' }]);
  assert.deepEqual(kb.manifest.permissions.intakeSources, ['telegram', 'web', 'schedule', 'delegation']);
  // Another Application cannot claim the inbox: the same rule under another id is refused.
  const entries = unzipSync(kb.bytes);
  const manifest = JSON.parse(Buffer.from(entries['manifest.json']).toString('utf8'));
  const renamed = JSON.stringify(manifest).replaceAll('oep.kb-sources', 'example.inbox');
  assert.throws(() => verifyPackage(Buffer.from(zipSync({ ...entries, 'manifest.json': strToU8(renamed) }, { level: 0 }))));
  // Without the inbox fields the renamed package is valid, so the refusal is about the inbox.
  const plain = JSON.parse(renamed);
  plain.components.intake = [];
  delete plain.permissions.intakeSources;
  assert.equal(verifyPackage(Buffer.from(zipSync({ ...entries, 'manifest.json': strToU8(JSON.stringify(plain)) }, { level: 0 })))
    .manifest.id, 'example.inbox');
});

test('Telegram and delegation intake reach the inbox through either builder, and each page or schedule uses its own rules', async () => {
  const { kb, bi, oldKb } = await manifests();
  const telegram = { type: 'telegram' as const, destination };
  const delegation = { type: 'delegation' as const, assistant: 'bi' };
  // No inbox Application, or only one that declares no intake: the legacy inbox keeps working.
  for (const plugins of [[], [listed(oldKb)]]) {
    assert.equal(dispatcher(plugins).bi(telegram, text), true);
    assert.equal(dispatcher(plugins).bi(delegation, text), true);
  }
  // BI Knowledge removed, Knowledge-Base 1.2.9 installed: Knowledge-Base accepts the Telegram and delegation intake.
  const kbOnly = dispatcher([listed(kb)]);
  assert.equal(kbOnly.bi(telegram, text), true);
  assert.equal(kbOnly.bi(telegram, { file: { name: 'synthetic.pdf', size: 1024 } }), true);
  assert.equal(kbOnly.bi(delegation, text), true);
  assert.equal(kbOnly.bi({ type: 'telegram', destination: mainDestination }, text), false);
  assert.equal(kbOnly.bi({ type: 'schedule', plugin: 'oep.kb-sources' }, text), true);
  assert.equal(kbOnly.bi({ type: 'web', plugin: 'oep.kb-sources', page: 'oep.kb-sources.build' }, text), true);
  assert.equal(kbOnly.bi({ type: 'web', plugin: 'oep.kb-sources', page: 'oep.kb-sources.other' }, text), false);
  // Both installed: either rule accepts shared intake; a schedule is checked against its owner's rule only.
  const both = dispatcher([listed(bi), listed(kb)]);
  assert.equal(both.bi(telegram, text), true);
  assert.equal(both.bi({ type: 'schedule', plugin: 'oep.bi-knowledge' }, text), true);
  assert.equal(both.bi({ type: 'schedule', plugin: 'oep.kb-sources' }, text), true);
  // A BI schedule whose Application declares no intake keeps the legacy behaviour even when Knowledge-Base declares one.
  assert.equal(dispatcher([listed(kb)]).bi({ type: 'schedule', plugin: 'oep.bi-knowledge' }, text), true);
});

test('the inbox is enabled while any inbox Application is enabled, and a target follows its owner', async () => {
  const { kb, bi, oldKb } = await manifests();
  assert.equal(knowledgeInboxStatus([]), 'missing');
  assert.equal(knowledgeInboxStatus([listed(oldKb)]), 'missing');
  assert.equal(knowledgeInboxStatus([listed(kb)]), 'enabled');
  assert.equal(knowledgeInboxStatus([listed(kb, 'disabled')]), 'disabled');
  assert.equal(knowledgeInboxStatus([listed(bi, 'disabled'), listed(kb)]), 'enabled');
  // A BI-owned target with BI removed is missing even while Knowledge-Base is enabled; its sources stay saved.
  assert.equal(knowledgeInboxStatus([listed(kb)], ['oep.bi-knowledge']), 'missing');
  assert.equal(knowledgeInboxStatus([listed(bi, 'disabled'), listed(kb)], ['oep.bi-knowledge']), 'disabled');
  assert.equal(knowledgeInboxStatus([listed(bi), listed(kb, 'disabled')], ['oep.kb-sources']), 'disabled');
});

test('a delegation to the BI assistant runs in Knowledge-Base when BI Knowledge is absent', async context => {
  const { kb } = await manifests();
  const folder = mkdtempSync(join(tmpdir(), 'oep-kb-inbox-'));
  const inbox = new TelegramInbox(join(folder, 'telegram.sqlite'));
  context.after(() => { inbox.db.close(); rmSync(folder, { recursive: true, force: true }); });
  const target = 'bi-work-synthetic-kb';
  const reviews = new Set<string>();
  const runs: { url?: string; target: string; review: string; origin: string }[] = [];
  const statuses: (string | undefined)[] = [];
  const store = {
    reviewBase: () => ({ vault: { kind: 'bi' } }),
    hasReview: (review: string, vault: string) => reviews.has(review + ' ' + vault),
  };
  const proposal = { store, complete: async () => { throw new Error('No direct model call is expected'); } } as unknown as
    ConstructorParameters<typeof BiService>[1];
  const pipeline: ScheduledPipeline = {
    status: vault => { statuses.push(vault); return 'enabled'; },
    available: () => true,
    owner: vault => vault === target ? 'oep.kb-sources' : 'oep.bi-knowledge',
    async run(input, vault, review, provenance) {
      runs.push({ url: 'url' in input ? input.url : undefined, target: vault, review, origin: provenance.origin });
      reviews.add(review + ' ' + vault);
      return review;
    },
  };
  const bi = new BiService(inbox, proposal, dispatcher([listed(kb)]));
  bi.pipeline = pipeline;
  bi.pluginStatus = pipeline.status;
  bi.configure('synthetic', ['https://synthetic-kb.invalid'], target);
  const receipt = await bi.delegate({ id: 'delegation-kb-1', runId: 'run-kb-1', workId: 'work-kb-1', model: 'synthetic-model',
    task: 'https://synthetic-kb.invalid/calibration', files: [] }, AbortSignal.timeout(10_000), () => {});
  assert.deepEqual(runs, [{ url: 'https://synthetic-kb.invalid/calibration', target, review: 'delegation-run-kb-1', origin: 'owner' }]);
  assert.deepEqual(receipt, { reviewId: 'delegation-run-kb-1', sourceId: -1 });
  // The link was not read by the host: Knowledge-Base's builder reads it through its pipeline for the target it owns.
  assert.ok(statuses.includes(target));
  assert.equal(bi.delegationSource('delegation-kb-1', 'run-kb-1')?.state, 'awaiting_review');
});

test('waiting Telegram sources count by their own target, and messages name the Application that owns it', async context => {
  const folder = mkdtempSync(join(tmpdir(), 'oep-kb-inbox-'));
  const inbox = new TelegramInbox(join(folder, 'telegram.sqlite'));
  context.after(() => { inbox.db.close(); rmSync(folder, { recursive: true, force: true }); });
  const biVault = 'bi-work-synthetic-bi';
  const kbVault = 'kb-src-synthetic-kb';
  // Knowledge-Base is enabled; BI Knowledge, which owns biVault, is disabled (or later removed).
  let biState: 'enabled' | 'disabled' | 'missing' = 'disabled';
  let schedule: string | undefined = biVault;
  const owner = (vault?: string) => vault === biVault ? 'oep.bi-knowledge' : 'oep.kb-sources';
  const pipeline: ScheduledPipeline = {
    status: vault => owner(vault) === 'oep.bi-knowledge' ? biState : 'enabled',
    available: () => true,
    owner,
    named: vault => vault ? owner(vault) : undefined,
    async run() { throw new Error('No run is expected'); },
  };
  const bi = new BiService(inbox, undefined, undefined);
  bi.pipeline = pipeline;
  bi.pluginStatus = pipeline.status;
  bi.scheduledTarget = () => schedule;
  const add = (id: number, state: string, target: string) => {
    inbox.db.prepare('INSERT INTO bi_sources(id,ref,state,reason,bytes,domain,target) VALUES (?,?,?,?,?,?,?)')
      .run(id, 'synthetic-' + id + '.txt', state, '', Buffer.from(text.text), 'telegram', target);
    inbox.db.prepare(`INSERT INTO bi_source_ownership VALUES (?,?,?,'telegram',?,?,?,NULL,NULL,NULL)`)
      .run(id, 'telegram-bi-' + id, 'bi', 'telegram-bi', 'topic:0', 1);
  };
  add(1, 'scheduled', biVault);
  add(2, 'pending_plugin', biVault);
  add(3, 'scheduled', kbVault);
  // A reply for a BI-owned source says BI Knowledge, even though Knowledge-Base (the untargeted owner) is enabled.
  assert.deepEqual(bi.inboxAvailability(1), { plugin: 'disabled', application: 'oep.bi-knowledge' });
  assert.deepEqual(bi.inboxAvailability(3), { plugin: 'enabled', application: 'oep.kb-sources' });
  // Saved and scheduled BI sources both count; Knowledge-Base's own source is not paused.
  assert.deepEqual(bi.pausedInbox(), { plugin: 'disabled', count: 2, application: 'oep.bi-knowledge' });
  // Knowledge-Base took the schedule over (or it was removed): the BI sources still wait and are still reported.
  for (const next of [kbVault, undefined]) {
    schedule = next;
    assert.deepEqual(bi.pausedInbox(), { plugin: 'disabled', count: 2, application: 'oep.bi-knowledge' });
  }
  biState = 'missing';
  assert.deepEqual(bi.pausedInbox(), { plugin: 'missing', count: 2, application: 'oep.bi-knowledge' });
  // A source without its own target follows the configured target, then the schedule's.
  add(4, 'pending_plugin', '');
  schedule = biVault;
  assert.deepEqual(bi.inboxAvailability(4), { plugin: 'missing', application: 'oep.bi-knowledge' });
  assert.equal(bi.pausedInbox()?.count, 3);
  biState = 'enabled';
  assert.equal(bi.pausedInbox(), null);
});
