import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { existsSync, mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { before, test } from 'node:test';
import { startAdapter } from '../../apps/adapter/src/main.ts';
import { verifyPackage } from '../../apps/adapter/src/plugins/package.ts';
import { TelegramApi } from '../../apps/adapter/src/telegram/poller.ts';
import { startRuntime } from '../../apps/launcher/src/runtime.ts';
import { frozenBiPlugin, packKbSourcesPlugin } from '../../scripts/plugins/bi.mjs';
import { until } from '../../scripts/phase0/probe-http.ts';
import { pdf, stream } from '../fixtures/knowledge/pdf.ts';
import { dataDirectory } from './test-data.ts';
import { webAPI } from './web-api.ts';
import { requireWorkerIsolation } from './worker-isolation.ts';

// The knowledge inbox (Telegram 「BI」 bot, its schedule and delegation) runs in Knowledge-Base from 1.2.9, with BI
// Knowledge frozen at 1.9.8 (DECISIONS 2026-12-16). Synthetic bot, synthetic Gateway, synthetic facts only.
type API = Awaited<ReturnType<typeof webAPI>>;

// Both tests wait for a Knowledge-Base conversion, which needs an isolated worker: say so up front if it cannot start.
before(async () => { await requireWorkerIsolation(dataDirectory()); }, { timeout: 90_000 });
type WireRequest = { messages: { role: string; content: string }[] };
const textFact = 'SYN-KAPPA calibration limit is 41 mm.';
const pdfFact = 'SYN-LAMBDA calibration limit is 43 mm.';
const facts = [textFact, pdfFact];

const reply = (value: unknown) => Response.json({ choices: [{ message: { content: JSON.stringify(value) } }] });
const syntheticGateway: typeof fetch = async (_target, init) => {
  const wire = JSON.parse(String(init?.body)) as WireRequest;
  const input = JSON.parse(String(wire.messages.find(({ role }) => role === 'user')?.content));
  if (!input.segments) return reply({ state: 'abstain' });
  const candidates = (input.segments as { id: string; text: string }[]).flatMap(segment => {
    const quote = facts.find(fact => segment.text.includes(fact));
    return quote ? [{ name: quote.split(' ')[0], fields: { [input.fields[0]]: { value: quote.match(/\d+ mm/)![0], quote, segment: segment.id } } }] : [];
  });
  return reply({ candidates });
};

async function installed(api: API, name: string, bytes: Buffer) {
  const preview = await api.bytes('/api/plugins/preview', name, Uint8Array.from(bytes));
  assert.equal(preview.status, 200, await preview.clone().text());
  const { token } = await preview.json();
  const install = await api.post('/api/plugins/install', { token, consent: true });
  assert.equal(install.status, 200, await install.clone().text());
  const id = verifyPackage(bytes).manifest.id;
  const page = await api.get(`/api/plugins/${id}/pages/${id}.build/${verifyPackage(bytes).digest}`);
  assert.equal(page.status, 200, await page.clone().text());
  const grant = (await page.json()).token as string;
  const call = (method: string, params: Record<string, unknown> = {}) =>
    api.post(`/api/plugins/${id}/runtime`, { method, params }, undefined, { 'x-oep-plugin': grant });
  return { id, call, async json<T>(method: string, params: Record<string, unknown> = {}) {
    const response = await call(method, params);
    assert.equal(response.status, 200, method + ' ' + await response.clone().text());
    return await response.json() as T;
  } };
}

type Choice = { id: string; vault: string; title: string; builtin: boolean; working: boolean };
type Inbox = { schedule: { target: string; state: string; time: string } | null; owner?: string };

test('Knowledge-Base runs the Telegram inbox schedule without BI Knowledge and shares it by owner when both are installed',
  { timeout: 300_000 }, async () => {
    const root = dataDirectory();
    const profile = join(root, 'profile');
    const audit = join(root, 'audit');
    const local = join(root, 'kb-folder');
    for (const path of [profile, audit, local]) mkdirSync(path, { recursive: true });
    const file = pdf([stream('Synthetic calibration index.'), stream(pdfFact)]);
    const chat = { type: 'private', id: 42 };
    const from = { id: 42 };
    const updates: { update_id: number; message: Record<string, unknown> }[] = [];
    let now = Date.UTC(2026, 0, 6, 0, 58);
    const replies: string[] = [];
    class SyntheticBot extends TelegramApi {
      override async call<T>(method: string, body: { offset?: number; text?: string }, signal: AbortSignal): Promise<T> {
        signal.throwIfAborted();
        if (method === 'getMe') return { id: 72, is_bot: true, username: 'synthetic_kb_inbox' } as T;
        if (method === 'getUpdates') return updates.filter(({ update_id }) => update_id >= (body.offset ?? 0)) as T;
        if (method === 'sendChatAction') return true as T;
        if (method === 'editMessageText') { replies.push(body.text!); return true as T; }
        assert.equal(method, 'sendMessage');
        replies.push(body.text!);
        return { message_id: replies.length } as T;
      }
      override async file(id: string, limit: number, signal: AbortSignal) {
        signal.throwIfAborted();
        assert.equal(id, 'fixture-pdf');
        assert.ok(limit >= file.length);
        return file;
      }
    }
    const runtime = await startRuntime(audit, { url: 'http://example.invalid/v1', key: randomUUID(), alias: 'synthetic-kb-inbox',
      fetch: syntheticGateway, isolatedJob: true }, profile);
    try {
      const adapter = await startAdapter(root, runtime, () => {}, true, undefined, {
        readCredentials: names => Object.fromEntries(names.flatMap(name => name === 'OEP_TELEGRAM_ALLOWED_USER_ID' ? [[name, '42']] :
          name === 'OEP_TELEGRAM_BI_BOT_TOKEN' ? [[name, '72:fixture-kb-inbox']] : [])),
        createApi: value => new SyntheticBot(value),
      }, undefined, undefined, async () => [local], { biScheduleClock: () => now });
      try {
        const api = await webAPI(adapter.pairURL());
        const jobs = async () => await (await api.get('/api/jobs')).json() as {
          sources: { id: number; state: string; target: string }[]; occurrences: { schedule: string; state: string; wall: string }[];
          pausedBiInbox: unknown };

        // 1. Only Knowledge-Base is installed (BI Knowledge is not offered to new installs).
        const kb = await installed(api, 'Knowledge-Base.oepapp', (await packKbSourcesPlugin()).bytes);
        const catalog = await kb.json<{ choices: Choice[] }>('bi.catalog');
        const builtin = catalog.choices.find(choice => choice.builtin)!;
        const picked = await kb.json<{ path: string }>('bi.sourcepick', { kind: 'folder', locale: 'en' });
        const created = await kb.json<{ choices: Choice[] }>('bi.create', { title: 'Synthetic KB inbox', schema: builtin.id, allowModel: true,
          source: { kind: 'local', path: picked.path } });
        const kbVault = created.choices.find(choice => choice.working && choice.title === 'Synthetic KB inbox')!.vault;
        const scheduled = await kb.json<Inbox>('bi.inboxschedule', { vault: kbVault, zone: 'UTC', time: '01:00' });
        assert.equal(scheduled.schedule?.target, kbVault);
        assert.equal(scheduled.owner, 'oep.kb-sources');

        updates.push({ update_id: 901, message: { chat, from, text: textFact } },
          { update_id: 902, message: { chat, from, document: { file_id: 'fixture-pdf', file_size: file.length, file_name: 'kb-inbox.pdf' } } });
        await until(async () => {
          const { sources } = await jobs();
          return sources.length === 2 && sources.every(({ state, target }) => state === 'scheduled' && target === kbVault) || undefined;
        }, 25_000);
        // Telegram no longer says that BI Knowledge is missing: Knowledge-Base runs the inbox.
        await until(async () => replies.length >= 2 || undefined, 25_000);
        assert.ok(replies.every(text => !/未安裝|not installed/.test(text)), JSON.stringify(replies));
        assert.equal((await jobs()).pausedBiInbox, null);

        now = Date.UTC(2026, 0, 6, 1);
        const occurrence = await until(async () => (await jobs()).occurrences.find(row =>
          row.schedule === 'bi-inbox-pipeline' && row.state === 'awaiting_review'), 120_000);
        assert.equal(occurrence.wall, '2026-01-06T01:00');
        const { reviews } = await (await api.get('/api/knowledge/reviews')).json() as { reviews: { vault: string; status: string }[] };
        assert.equal(reviews.length, 2);
        assert.ok(reviews.every(row => row.vault === kbVault && row.status === 'pending'), JSON.stringify(reviews));
        assert.ok((await jobs()).sources.every(({ state }) => state === 'awaiting_review'));

        // 2. BI Knowledge (frozen 1.9.8) installed as well: the schedule stays with Knowledge-Base, which owns its target.
        const bi = await installed(api, 'BI-Knowledge.oepapp', frozenBiPlugin().bytes);
        const biBuiltin = (await bi.json<{ choices: Choice[] }>('bi.catalog')).choices.find(choice => choice.builtin)!;
        const biCreated = await bi.json<{ choices: Choice[] }>('bi.create', { title: 'Synthetic BI inbox', schema: biBuiltin.id, allowModel: true });
        const biVault = biCreated.choices.find(choice => choice.working && choice.title === 'Synthetic BI inbox')!.vault;
        assert.notEqual(biVault, kbVault);
        assert.equal((await bi.json<Inbox>('bi.inbox')).owner, 'oep.kb-sources');
        // The frozen BI page shows the host's localized refusal, so it names why it cannot set the schedule.
        for (const refused of [await bi.call('bi.inboxschedule', { vault: biVault, zone: 'UTC', time: '02:00' }),
          await bi.call('bi.inboxstate', { state: 'paused' })]) {
          assert.equal(refused.status, 403);
          assert.match(await refused.text(), /plugin-inbox-owned/);
        }
        // Knowledge-Base cannot schedule a BI knowledge base, which is not one of its own.
        assert.equal((await kb.call('bi.inboxschedule', { vault: biVault, zone: 'UTC', time: '02:00' })).status, 400);
        assert.equal((await kb.json<Inbox>('bi.inboxstate', { state: 'paused' })).schedule?.state, 'paused');
        assert.equal((await kb.json<Inbox>('bi.inboxstate', { state: 'active' })).schedule?.state, 'active');

        // 3. With Knowledge-Base disabled BI Knowledge may take the schedule over; after that it is BI's while BI runs.
        assert.equal((await api.post('/api/plugins/oep.kb-sources/disable', {})).status, 200);
        const takenOver = await bi.json<Inbox>('bi.inboxschedule', { vault: biVault, zone: 'UTC', time: '02:00' });
        assert.equal(takenOver.schedule?.target, biVault);
        assert.equal(takenOver.owner, 'oep.bi-knowledge');
        assert.equal((await api.post('/api/plugins/oep.kb-sources/enable', {})).status, 200);
        const kbAgain = await installedGrant(api, 'oep.kb-sources');
        assert.equal((await kbAgain('bi.inboxschedule', { vault: kbVault, zone: 'UTC', time: '01:00' })).status, 403);
        // 4. A BI-owned target waits for BI Knowledge even though Knowledge-Base is enabled: replies and the Jobs notice
        // name BI Knowledge, and sources saved while it is unavailable count as paused too.
        updates.push({ update_id: 903, message: { chat, from, text: textFact + ' (BI)' } });
        await until(async () => (await jobs()).sources.some(({ state, target }) => state === 'scheduled' && target === biVault) || undefined, 25_000);
        assert.equal((await jobs()).pausedBiInbox, null);
        assert.equal((await api.post('/api/plugins/oep.bi-knowledge/disable', {})).status, 200);
        assert.deepEqual((await jobs()).pausedBiInbox, { plugin: 'disabled', count: 1, application: 'oep.bi-knowledge' });
        const before = replies.length;
        updates.push({ update_id: 904, message: { chat, from, text: textFact + ' (BI, later)' } });
        const disabledReply = await until(async () => replies.slice(before).find(text =>
          /(BI 知識庫已停用|BI Knowledge is disabled).*(已保存|was saved)/s.test(text)), 25_000);
        assert.doesNotMatch(disabledReply, /可在|Continue processing/);
        assert.deepEqual((await jobs()).pausedBiInbox, { plugin: 'disabled', count: 2, application: 'oep.bi-knowledge' });
        assert.equal((await api.post('/api/plugins/oep.bi-knowledge/uninstall', {})).status, 200);
        assert.deepEqual((await jobs()).pausedBiInbox, { plugin: 'missing', count: 2, application: 'oep.bi-knowledge' });
        assert.equal((await jobs()).sources.length, 4);
        // Nothing was lost or duplicated along the way.
        const after = await jobs();
        assert.equal(after.sources.length, 4);
        assert.equal(after.occurrences.filter(row => row.schedule === 'bi-inbox-pipeline').length, 1);
        assert.equal((await (await api.get('/api/knowledge/reviews')).json()).reviews.length, 2);
      } finally { await adapter.close(); }
    } finally { await runtime.stop(); }
  });

test('an untargeted Telegram link runs through the Knowledge-Base scheduled pipeline without BI Knowledge',
  { timeout: 180_000 }, async () => {
    const root = dataDirectory();
    const profile = join(root, 'profile');
    const audit = join(root, 'audit');
    for (const path of [profile, audit]) mkdirSync(path, { recursive: true });
    const link = 'https://synthetic-kb.invalid/calibration';
    const html = '<!doctype html><html><head><title>Synthetic calibration</title></head><body><article><h1>Synthetic calibration</h1>' +
      '<p>SYN-MU calibration limit is 47 mm.</p></article></body></html>';
    const fetched: string[] = [];
    const chat = { type: 'private', id: 42 };
    const from = { id: 42 };
    const updates: { update_id: number; message: Record<string, unknown> }[] = [];
    const replies: string[] = [];
    class SyntheticBot extends TelegramApi {
      override async call<T>(method: string, body: { offset?: number; text?: string }, signal: AbortSignal): Promise<T> {
        signal.throwIfAborted();
        if (method === 'getMe') return { id: 72, is_bot: true, username: 'synthetic_kb_inbox' } as T;
        if (method === 'getUpdates') return updates.filter(({ update_id }) => update_id >= (body.offset ?? 0)) as T;
        if (method === 'sendChatAction') return true as T;
        if (method === 'editMessageText') { replies.push(body.text!); return true as T; }
        assert.equal(method, 'sendMessage');
        replies.push(body.text!);
        return { message_id: replies.length } as T;
      }
    }
    const runtime = await startRuntime(audit, { url: 'http://example.invalid/v1', key: randomUUID(), alias: 'synthetic-kb-link',
      fetch: async () => { assert.fail('Untargeted intake must stage locally'); }, isolatedJob: true }, profile);
    try {
      const adapter = await startAdapter(root, runtime, () => {}, true, undefined, {
        readCredentials: names => Object.fromEntries(names.flatMap(name => name === 'OEP_TELEGRAM_ALLOWED_USER_ID' ? [[name, '42']] :
          name === 'OEP_TELEGRAM_BI_BOT_TOKEN' ? [[name, '72:fixture-kb-link']] : [])),
        createApi: value => new SyntheticBot(value),
      }, undefined, undefined, undefined, { fetchBiPage: async (value: string, _origins: ReadonlySet<string>, signal: AbortSignal) => {
        signal.throwIfAborted();
        fetched.push(value);
        return { bytes: Buffer.from(html), url: value, type: 'text/html', charset: 'utf-8', fetchedAt: new Date(0).toISOString() };
      } });
      try {
        const api = await webAPI(adapter.pairURL());
        await installed(api, 'Knowledge-Base.oepapp', (await packKbSourcesPlugin()).bytes);
        // No inbox schedule and no configured target: the owner's link is untargeted.
        updates.push({ update_id: 911, message: { chat, from, text: link } });
        await until(async () => replies.some(text => /911/.test(text) && /已送審|submitted for review/.test(text)) || undefined, 60_000);
        assert.deepEqual(fetched, [link]);
        const { sources } = await (await api.get('/api/jobs')).json() as { sources: { id: number; state: string; target: string }[] };
        assert.deepEqual(sources.map(({ state, target }) => ({ state, target })), [{ state: 'awaiting_review', target: '' }]);
        const { reviews } = await (await api.get('/api/knowledge/reviews')).json() as { reviews: { id: string; status: string }[] };
        assert.deepEqual(reviews.map(({ id, status }) => ({ id, status })), [{ id: 'telegram-bi-911', status: 'pending' }]);
        // Knowledge-Base's own extraction store kept the original; BI Knowledge's store has none.
        using documents = new DatabaseSync(join(root, 'kb-sources-documents.sqlite'), { readOnly: true });
        assert.equal(Buffer.from(documents.prepare('SELECT bytes FROM html_originals').get()!.bytes as Uint8Array).toString('utf8'), html);
        const biStore = join(root, 'bi-documents.sqlite');
        if (existsSync(biStore)) {
          using bi = new DatabaseSync(biStore, { readOnly: true });
          const table = bi.prepare("SELECT 1 FROM sqlite_master WHERE name='html_originals'").get();
          assert.equal(table ? Number(bi.prepare('SELECT count(*) AS count FROM html_originals').get()!.count) : 0, 0);
        }
      } finally { await adapter.close(); }
    } finally { await runtime.stop(); }
  });

async function installedGrant(api: API, id: string) {
  const list = await (await api.get('/api/plugins')).json() as { plugins?: { id: string; digest: string }[] } | { id: string; digest: string }[];
  const plugins = Array.isArray(list) ? list : list.plugins ?? [];
  const digest = plugins.find(plugin => plugin.id === id)!.digest;
  const page = await api.get(`/api/plugins/${id}/pages/${id}.build/${digest}`);
  assert.equal(page.status, 200, await page.clone().text());
  const grant = (await page.json()).token as string;
  return (method: string, params: Record<string, unknown> = {}) =>
    api.post(`/api/plugins/${id}/runtime`, { method, params }, undefined, { 'x-oep-plugin': grant });
}
