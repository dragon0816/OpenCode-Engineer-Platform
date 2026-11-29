import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test, type TestContext } from 'node:test';
import { Attention, attentionItems, attentionScope, type AttentionSources } from '../../apps/adapter/src/runs/attention.ts';
import { WebStore } from '../../apps/adapter/src/runs/web-store.ts';
import type { PluginEvent } from '../../apps/adapter/src/plugins/package.ts';
import { sampleID, samplePlugin } from '../fixtures/plugins/package.ts';

const session = '0f8e7d6c-5b4a-4392-8170-6f5e4d3c2b1a';

function fixture(t: TestContext) {
  const root = mkdtempSync(join(process.env.OEP_DATA_DIR ?? tmpdir(), 'attention-'));
  const store = new WebStore(join(root, 'web.sqlite'));
  t.after(() => { store.close(); rmSync(root, { recursive: true, force: true }); });
  let now = 1_000;
  const state = {
    reviews: [{ id: 'r1', title: 'Synthetic BI' }],
    cards: [] as { id: string; createdAt: number }[],
    scheduled: [{ id: 's1', name: 'Synthetic weekly', state: 'awaiting_approval', at: 500, workflowRunId: null as string | null }],
    checkpoints: [{ id: 'run-1', workflowId: 'synthetic/flow@1.0.0', title: 'Synthetic flow', startedAt: 600 }],
    drafts: [{ id: 'synthetic/draft@1.0.0', title: 'Synthetic draft' }],
    submits: [{ session, assistant: 'main', workspace: 'default', at: 700 }],
    events: [
      { id: 'e1', plugin: sampleID, importance: 'important' as const, state: 'pending', createdAt: 800,
        description: { en: 'Failure', 'zh-TW': '失敗' } },
      { id: 'e2', plugin: sampleID, importance: 'normal' as const, state: 'pending', createdAt: 900,
        description: { en: 'Ready', 'zh-TW': '就緒' } },
    ],
  };
  const sources: AttentionSources = {
    knowledgeReviews: () => state.reviews,
    businessCards: () => state.cards,
    scheduled: () => state.scheduled,
    workflows: () => ({ checkpoints: state.checkpoints, drafts: state.drafts }),
    submitApprovals: () => state.submits,
    pluginEvents: () => state.events,
    plugins: () => [{ id: sampleID, name: { en: 'Synthetic plugin', 'zh-TW': '合成外掛' } }],
  };
  const attention = new Attention(store.attention(), sources, () => now);
  return { root, store, state, attention, tick: (ms = 1) => { now += ms; return now; } };
}

test('one summary counts reviews, approvals and plugin mailbox events by group, scope and plugin', (t) => {
  const { attention } = fixture(t);
  const summary = attention.summary();
  assert.deepEqual(summary.settings, { badges: true, desktop: true });
  assert.equal(summary.count, 7);
  assert.equal(summary.total, 7);
  assert.equal(summary.important, 4);
  assert.deepEqual(summary.groups.review, { count: 2, unseen: 2, important: 0, latestAt: 1_000 });
  assert.deepEqual(summary.groups.approvals, { count: 3, unseen: 3, important: 3, latestAt: 700 });
  assert.deepEqual(summary.groups.plugins, { count: 2, unseen: 2, important: 1, latestAt: 900 });
  assert.deepEqual(Object.keys(summary.scopes).sort(), ['capabilities', 'plugin:' + sampleID, 'review', 'session:' + session]);
  assert.deepEqual(summary.scopes.review, { count: 2, unseen: 2, important: 1, latestAt: 1_000 });
  assert.deepEqual(summary.plugins[sampleID], { count: 2, unseen: 2, important: 1, latestAt: 900, failed: 0,
    name: { en: 'Synthetic plugin', 'zh-TW': '合成外掛' } });
  assert.equal(summary.items.length, 7);
  // Items carry names and targets only, never codes, payloads or document text.
  assert.ok(!JSON.stringify(summary).includes('payload'));
  assert.deepEqual(summary.items.find(item => item.kind === 'browser-submit')?.target,
    { view: 'session', session, assistant: 'main', workspace: 'default' });
});

test('opening a page clears its badge while the items remain until they are resolved', (t) => {
  const { attention, state, tick } = fixture(t);
  attention.summary();
  tick();
  let summary = attention.markSeen('plugin:' + sampleID);
  assert.equal(summary.plugins[sampleID].unseen, 0);
  assert.equal(summary.plugins[sampleID].count, 2);
  assert.equal(summary.total, 5);
  // A new event after the owner looked is new again; so is an old event that fails later.
  tick();
  state.events.push({ id: 'e3', plugin: sampleID, importance: 'normal', state: 'pending', createdAt: 1_002,
    description: { en: 'Ready', 'zh-TW': '就緒' } });
  state.events[0] = { ...state.events[0], state: 'failed' };
  summary = attention.summary();
  assert.deepEqual(summary.plugins[sampleID], { count: 3, unseen: 2, important: 1, latestAt: 1_002, failed: 1,
    name: { en: 'Synthetic plugin', 'zh-TW': '合成外掛' } });
  // Opening the review page clears scheduled approvals and drafts listed there.
  tick();
  summary = attention.markSeen('review');
  assert.equal(summary.scopes.review.unseen, 0);
  assert.equal(summary.groups.approvals.unseen, 2);
  // Resolving an item removes it, and its first-noticed time is forgotten.
  state.reviews = [];
  summary = attention.summary();
  assert.equal(summary.scopes.review.count, 1);
  // Markers never move back.
  const before = attention.summary().total;
  assert.equal(attention.markSeen('review').total, before);
});

test('the list puts unseen items first and is limited to the latest twenty', (t) => {
  const { attention, state, tick } = fixture(t);
  state.reviews = Array.from({ length: 30 }, (_, index) => ({ id: 'bulk-' + index, title: 'Bulk ' + index }));
  attention.markSeen('review');
  tick();
  const summary = attention.summary();
  assert.equal(summary.items.length, 20);
  // Drafts, a checkpoint, a submit code and two plugin events stay new; the 審核 page was opened.
  assert.deepEqual(summary.items.map(item => item.unseen).slice(0, 6), [true, true, true, true, true, false]);
  assert.equal(summary.scopes.review.count, 31);
});

test('one failing source does not hide the others', (t) => {
  const { state } = fixture(t);
  const items = attentionItems({
    knowledgeReviews: () => { throw new Error('knowledge unavailable'); },
    scheduled: () => state.scheduled,
    workflows: () => { throw new Error('workflow store unavailable'); },
    submitApprovals: () => [],
    pluginEvents: () => state.events,
    plugins: () => [],
  });
  assert.deepEqual(items.map(item => item.kind), ['scheduled-approval']);
});

test('a scheduled Workflow checkpoint is listed once, under its scheduled task', (t) => {
  const { state } = fixture(t);
  state.scheduled[0] = { ...state.scheduled[0], state: 'awaiting_input', workflowRunId: 'run-1' };
  const items = attentionItems({ scheduled: () => state.scheduled, workflows: () => ({ checkpoints: state.checkpoints, drafts: [] }),
    submitApprovals: () => [], pluginEvents: () => [], plugins: () => [] });
  assert.deepEqual(items.map(item => item.kind), ['scheduled-approval']);
});

test('desktop updates start quietly, then alert once per new important item, grouped by plugin', (t) => {
  const { attention, state, tick, store } = fixture(t);
  assert.deepEqual(attention.desktop(), { badges: true, total: 7, important: 4, alerts: [] });
  tick();
  state.events.push({ id: 'e4', plugin: sampleID, importance: 'important', state: 'pending', createdAt: 1_001,
    description: { en: 'Failure', 'zh-TW': '失敗' } });
  state.submits.push({ session, assistant: 'main', workspace: 'default', at: 1_001 });
  const update = attention.desktop();
  assert.equal(update.total, 9);
  assert.deepEqual(update.alerts, [
    { kind: 'plugin', plugin: sampleID, name: { en: 'Synthetic plugin', 'zh-TW': '合成外掛' }, important: 1, failed: 0,
      target: { view: 'plugin', plugin: sampleID } },
    { kind: 'approval', count: 1, target: { view: 'session', session, assistant: 'main', workspace: 'default' } },
  ]);
  tick();
  assert.deepEqual(attention.desktop().alerts, []);
  // Normal events and items the owner already opened do not notify.
  tick();
  state.events.push({ id: 'e5', plugin: sampleID, importance: 'normal', state: 'pending', createdAt: 1_004,
    description: { en: 'Ready', 'zh-TW': '就緒' } });
  assert.deepEqual(attention.desktop().alerts, []);
  // With desktop notifications off, new items still advance the starting point silently.
  store.attention().savePreferences({ badges: false, desktop: false });
  tick();
  state.events[0] = { ...state.events[0], state: 'failed' };
  const quiet = attention.desktop();
  assert.equal(quiet.badges, false);
  assert.deepEqual(quiet.alerts, []);
  store.attention().savePreferences({ badges: true, desktop: true });
  tick();
  assert.deepEqual(attention.desktop().alerts, []);
});

test('preferences save and scopes are validated', (t) => {
  const { attention } = fixture(t);
  assert.deepEqual(attention.savePreferences({ badges: false, desktop: true }).settings, { badges: false, desktop: true });
  for (const scope of ['review', 'capabilities', 'plugin:' + sampleID, 'session:' + session]) assert.equal(attentionScope(scope), scope);
  for (const scope of ['', 'reviews', 'plugin:', 'plugin:Bad', 'session:1', 'review:extra', 'plugin:a.b:c', 7, null]) {
    assert.equal(attentionScope(scope), undefined, String(scope));
  }
});

test('the plugin mailbox lists events that wait for the owner', (t) => {
  const { root, store } = fixture(t);
  const normal: PluginEvent = { type: sampleID + '.ready', description: { en: 'Ready', 'zh-TW': '就緒' },
    importance: 'normal', handler: { kind: 'owner' } };
  const automatic: PluginEvent = { ...normal, type: sampleID + '.auto', handler: { kind: 'assistant', assistantId: 'main' } };
  const important: PluginEvent = { ...normal, type: sampleID + '.failure', importance: 'important',
    handler: { kind: 'assistant', assistantId: 'main' } };
  const registry = store.pluginRegistry(root, '0.8.0');
  const preview = registry.preview(samplePlugin({ events: [normal, automatic, important] }), 'owner');
  registry.install(preview.token, true, false, 'owner');
  const mailbox = store.pluginEvents();
  const owner = mailbox.post(sampleID, normal, '{"secret":"document text"}', 100);
  mailbox.post(sampleID, automatic, '{}', 200);
  const alert = mailbox.post(sampleID, important, '{}', 300);
  const rows = mailbox.attention();
  assert.deepEqual(rows.map(row => row.id).sort(), [owner.id, alert.id].sort());
  assert.ok(!JSON.stringify(rows).includes('document text'));
  mailbox.act(sampleID, owner.id, 'acknowledge');
  assert.deepEqual(mailbox.attention().map(row => row.id), [alert.id]);
});
