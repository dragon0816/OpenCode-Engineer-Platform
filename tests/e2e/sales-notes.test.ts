import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { once } from 'node:events';
import { mkdirSync, mkdtempSync, readFileSync } from 'node:fs';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { join } from 'node:path';
import { test } from 'node:test';
import { unzipSync } from 'fflate';
import { startAdapter } from '../../apps/adapter/src/main.ts';
import { ModelSeat } from '../../apps/adapter/src/opencode/model-seat.ts';
import { salesNotesVault, salesNotesWorkflowId } from '../../apps/adapter/src/runs/sales-notes-workflow.ts';
import type { Update } from '../../apps/adapter/src/telegram/inbox.ts';
import { TelegramApi } from '../../apps/adapter/src/telegram/poller.ts';
import { startKnowledgeRuntime } from '../../apps/launcher/src/knowledge.ts';
import type { Runtime } from '../../apps/launcher/src/runtime.ts';
import { sha256 } from '../../packages/knowledge/src/snapshot.ts';
import { until } from '../../scripts/phase0/probe-http.ts';
import { chromium } from './chromium.ts';
import { inLocales } from './gui-locales.ts';
import { dataDirectory } from './test-data.ts';
import { webAPI } from './web-api.ts';

const alias = 'gpt-5.4-synthetic';
const base = '/api/capabilities/workflows/';
const vault = salesNotesVault.id;
const caption = 'Customer: Sable Fern Optics / Date: 2026-03-17';
const page1 = readFileSync('tests/fixtures/sales-notes/meeting-page-1.png');
const page2 = readFileSync('tests/fixtures/sales-notes/meeting-page-2.png');
const transcript = 'Lens alignment station.\nBudget is 480,000 TWD.\nContact is Lina Vale.\nRival: 〔?〕.';
const continued = ['應用：Lens alignment station', 'Budget: 480,000 TWD', '競爭對手：Rival Bench', '決策者：實驗室主管簽核',
  'Time：October pilot', '會議日期：2026-03-17', 'Contact: 〔?〕'].join('\n');
const field = (value: string, evidence: string, confidence = 0.94) => ({ value, evidence, confidence });
type WirePart = { type: 'text'; text: string } | { type: 'image_url'; image_url: { url: string } };

test('installs Sales notes and processes photos, split albums and scoped corrections through Telegram', { timeout: 115_000 }, async t => {
  const root = mkdtempSync(join(dataDirectory(), 'sales-notes-'));
  for (const directory of ['profile', 'audit', 'web']) mkdirSync(join(root, directory));
  const calls: { photos: string[]; input: string; ocr: (string | null)[] }[] = [];
  const model: typeof fetch = async (_url, init) => {
    const { messages, model } = JSON.parse(String(init?.body)) as { model: string;
      messages: [{ content: string }, { content: WirePart[] }] };
    assert.equal(model, alias);
    assert.match(messages[0].content, /Use 〔\?〕/);
    assert.match(messages[0].content, /Extract fields from prose too/);
    assert.match(messages[0].content, /Budget: 3〔\?〕0 萬/);
    const [hint, ...photos] = messages[1].content;
    assert.equal(hint.type, 'text');
    assert.ok(photos.every(item => item.type === 'image_url'));
    const { input, ocr } = JSON.parse(hint.text);
    assert.equal(ocr.length, photos.length);
    const images = photos.map(item => item.image_url.url);
    assert.deepEqual(images, [page1, ...(photos.length === 2 ? [page2] : [])].map(image => 'data:image/png;base64,' + image.toString('base64')));
    calls.push({ photos: images, input, ocr });
    const content = JSON.stringify({ text: photos.length === 2 ? continued : transcript, fields: {
      Application: field('Lens alignment station', 'Lens alignment station.'), Budget: field('480,000 TWD', 'Budget is 480,000 TWD.'),
      Contact: field('Lina Vale', 'Contact is Lina Vale.'), Competitor: field('Imagined Optics', 'Imagined Optics'),
      ...(input === caption && { 'Customer/company': field('Sable Fern Optics', 'Customer: Sable Fern Optics'),
        Date: field('2026-03-17', 'Date: 2026-03-17') }),
      ...(photos.length === 2 && { Time: field('October pilot', 'Time：October pilot') }),
    } });
    return Response.json({ choices: [{ message: { content }, finish_reason: 'stop' }] });
  };
  const queue: Update[] = [];
  const replies: { id: number; text: string; target: number; topic: number }[] = [];
  const downloaded: string[] = [];
  let pollsWithFirstAlbumPart = 0;
  let nextMessage = 1000;
  const provider = createServer(async (request, response) => {
    const path = request.url!;
    if (path.startsWith('/file/')) {
      const id = path.split('/').at(-1)!;
      downloaded.push(id);
      return response.end(id === 'page2.png' ? page2 : page1);
    }
    let raw = '';
    for await (const chunk of request) raw += chunk;
    const input = JSON.parse(raw);
    const send = (result: unknown) => response.end(JSON.stringify({ ok: true, result }));
    switch (path.split('/').at(-1)) {
      case 'getMe': return send({ id: 71, username: 'synthetic_sales_bot', is_bot: true });
      case 'getUpdates': {
        const batch = queue.filter(update => update.update_id >= input.offset);
        if (batch.some(update => update.update_id === 3)) pollsWithFirstAlbumPart++;
        return send(batch);
      }
      case 'getFile': return send({ file_path: `photos/${input.file_id}.png` });
      case 'sendChatAction': return send(true);
      case 'editMessageText': return send({ message_id: input.message_id });
      case 'sendMessage': {
        const id = nextMessage++;
        if (input.reply_parameters) replies.push({ id, text: input.text, target: input.reply_parameters.message_id, topic: input.message_thread_id });
        return send({ message_id: id });
      }
      default: return response.writeHead(404).end();
    }
  });
  provider.listen(0, '127.0.0.1');
  await once(provider, 'listening');
  t.after(() => { provider.closeAllConnections(); return new Promise<void>(done => provider.close(() => done())); });
  const knowledge = await startKnowledgeRuntime(join(root, 'profile'), join(root, 'audit'),
    { url: 'http://example.invalid/v1', key: randomUUID(), alias, aliases: [alias], fetch: model }, () => alias, new ModelSeat());
  const webRoot = join(root, 'web');
  const runtime = { root, version: '0.0.0-test', alias, aliases: [alias], builtInAliases: [alias], aliasHealth: () => [],
    redact: (value: string) => value, knowledge, endpoint: { request: async () => new Response(null, { status: 503 }) } } as unknown as Runtime;
  const adapter = await startAdapter(webRoot, runtime, () => {}, true, undefined, {
    readCredentials: () => ({ OEP_TELEGRAM_ALLOWED_USER_ID: '42', OEP_TELEGRAM_MAIN_BOT_TOKEN: '71:fixture-sales' }),
    createApi: token => new TelegramApi(token, 'http://127.0.0.1:' + (provider.address() as AddressInfo).port),
  });
  t.after(async () => { await adapter.close(); await knowledge.close(); });
  const api = await webAPI(adapter.pairURL());
  const json = async (response: Response) => {
    const text = await response.text();
    assert.equal(response.status, 200, text);
    return JSON.parse(text);
  };
  const post = (action: string, values = {}) => api.post(base + action, { id: salesNotesWorkflowId, ...values }).then(json);
  const page = await chromium(join(root, 'chromium'));
  try {
    await page.command('Page.navigate', { url: adapter.pairURL() });
    await page.ready("location.hash === '' && document.querySelector('#open-review')?.checkVisibility() && !document.querySelector('#open-capabilities').disabled");
    await page.evaluate("document.querySelector('#open-capabilities').click()");
    await page.ready("document.querySelector('#capability-workflows')?.checkVisibility()");
    await page.evaluate("document.querySelector('#capability-workflows').click()");
    await page.ready("document.querySelector('#workflow-add summary')?.checkVisibility()");
    await page.evaluate("document.querySelector('#workflow-add summary').click()");
    await page.ready('document.querySelector("#import-sales-notes").checkVisibility()');
    await inLocales(page, async locale => {
      assert.equal(await page.evaluate('document.querySelector("#import-sales-notes").textContent'),
        locale === 'en' ? 'Sales meeting notes' : 'Sales 筆記');
    });
    await page.evaluate('document.querySelector("#import-sales-notes").click()');
    await page.ready(`document.querySelector(${JSON.stringify(`[data-feature-focus="workflow-${salesNotesWorkflowId}"]`)})`);
  } finally { await page.close(); }
  const image = await json(await api.bytes(base + 'upload', 'test-note.png', page1));
  const preview = await post('preview', { parameters: { photos: [image.id], caption } });
  const trial = await until(async () => {
    const run = await post('status', { run: preview.id });
    if (run.status !== 'running') return run;
  }, 25_000);
  assert.equal(trial.status, 'succeeded', JSON.stringify(trial));
  assert.equal(trial.log.at(-1).state, 'planned');
  assert.equal(knowledge.reviewStore.snapshot(vault), undefined);
  await post('approve', { preview: preview.id });
  await post('enable', { assistant: 'main', enabled: true });

  const message = (id: number, input: Partial<NonNullable<Update['message']>>): Update => ({ update_id: id,
    message: { message_id: id, date: 1773763200, chat: { type: 'private', id: 42 }, from: { id: 42 }, message_thread_id: 7, ...input } });
  const photo = (id: number, fileId: string, input = {}) => message(id, { photo: [{ file_id: 'thumbnail' }, { file_id: fileId }], ...input });
  const replyFor = (id: number) => until(() => Promise.resolve(replies.find(reply => reply.target === id)), 25_000);
  queue.push(photo(1, 'unauthorized', { from: { id: 99 } }), photo(2, 'page1', { caption }));
  const firstReply = await replyFor(2);
  assert.equal(firstReply.topic, 7);
  assert.match(firstReply.text, /已儲存至 Sales 筆記/);
  assert.match(firstReply.text, /Rival: 〔\?〕/);
  assert.match(firstReply.text, /預算：480,000 TWD/);
  assert.match(firstReply.text, /競爭對手：—/);
  const before = knowledge.reviewStore.snapshot(vault)!;
  assert.equal(before.cards.length, 1);
  assert.equal(knowledge.reviewStore.reviews().length, 0);
  const first = before.cards[0];
  assert.deepEqual(first.fields, { Application: 'Lens alignment station', Budget: '480,000 TWD', Competitor: null, Decision: null,
    Time: null, 'Customer/company': 'Sable Fern Optics', Contact: 'Lina Vale', Date: '2026-03-17', 'Source note': before.sources[0].ref });
  assert.deepEqual(first.fieldStates?.Budget, { confidence: 0.94 });
  assert.deepEqual(first.fieldStates?.Competitor, { confidence: null });
  assert.equal((first.fieldProvenance?.Date as { basis: string }).basis, 'caption');
  const listing = await json(await api.get('/api/knowledge/vaults'));
  assert.ok(listing.vaults.some((entry: { id: string; title: string; localEdition?: boolean }) =>
    entry.id === vault && entry.title === 'Sales 筆記' && entry.localEdition));
  const path = String(first.fields['Source note']);
  assert.equal((await fetch(api.origin + path)).status, 401);
  const download = await api.get(path);
  assert.equal(download.headers.get('cache-control'), 'no-store');
  const archive = Buffer.from(await download.arrayBuffer());
  const entries = unzipSync(archive);
  const raw = JSON.parse(Buffer.from(entries['note.json']).toString());
  assert.equal(raw.text, transcript);
  assert.equal(raw.metadata.senderId, 42);
  assert.equal(raw.metadata.sentAt, new Date(1773763200 * 1000).toISOString());
  assert.ok(Number.isFinite(Date.parse(raw.metadata.receivedAt)));
  assert.equal(raw.metadata.caption, caption);
  assert.equal(raw.photos[0].caption, caption);
  assert.equal(raw.photos[0].ocr?.slice(0, 1600) ?? null, calls[1].ocr[0]);
  assert.equal(raw.photos[0].sha256, sha256(page1));
  assert.deepEqual(Buffer.from(entries['photo-1.png']), page1);

  queue.push(photo(3, 'page1', { media_group_id: '7001' }));
  // The second page arrives in a different getUpdates result, with the album caption on that page.
  await until(() => Promise.resolve(pollsWithFirstAlbumPart > 0 ? true : undefined), 5_000);
  queue.push(photo(4, 'page2', { media_group_id: '7001', caption }));
  const secondReply = await replyFor(3);
  assert.match(secondReply.text, /時程：October/);
  const albumSnapshot = knowledge.reviewStore.snapshot(vault)!;
  assert.equal(albumSnapshot.cards.length, 2);
  const second = albumSnapshot.cards.find(card => card.id !== first.id)!;
  assert.deepEqual(second.fields, { Application: 'Lens alignment station', Budget: '480,000 TWD',
    Competitor: 'Rival Bench', Decision: '實驗室主管簽核', Time: 'October pilot', 'Customer/company': 'Sable Fern Optics',
    Contact: null, Date: '2026-03-17', 'Source note': second.fields['Source note'] });
  const albumEntries = unzipSync(new Uint8Array(await (await api.get(String(second.fields['Source note']))).arrayBuffer()));
  assert.deepEqual(Buffer.from(albumEntries['photo-2.png']), page2);
  const albumNote = JSON.parse(Buffer.from(albumEntries['note.json']).toString());
  assert.deepEqual(albumNote.metadata.messageIds, [3, 4]);
  assert.match(albumNote.text, /Contact: 〔\?〕/);
  assert.equal(calls[2].input, caption);
  assert.equal(calls[2].photos.length, 2);

  queue.push(message(5, { text: 'Budget 改成 50 萬', reply_to_message: { message_id: firstReply.id } }));
  const update = await replyFor(5);
  assert.match(update.text, /已將預算改成 50 萬/);
  const after = knowledge.reviewStore.snapshot(vault)!;
  const revised = after.cards.find(card => card.id === first.id)!;
  assert.equal(revised.fields.Budget, '50 萬');
  assert.equal(revised.fields.Competitor, null);
  assert.deepEqual(revised.fieldStates?.Budget, { confidence: 1 });
  assert.equal(after.cards.find(card => card.id === second.id)?.fields.Budget, '480,000 TWD');
  assert.deepEqual(Buffer.from(await (await api.get(path)).arrayBuffer()), archive);
  queue.push(message(6, { text: '公司：Copper Finch Optics', reply_to_message: { message_id: update.id } }));
  assert.match((await replyFor(6)).text, /已將客戶／公司改成 Copper Finch Optics/);
  assert.equal(knowledge.reviewStore.snapshot(vault)?.cards.find(card => card.id === first.id)?.title, 'Copper Finch Optics');
  assert.deepEqual(downloaded, ['page1.png', 'page1.png', 'page2.png']);
  assert.equal(calls.length, 3);
  assert.deepEqual(replies.map(reply => reply.target), [2, 3, 5, 6]);
});
