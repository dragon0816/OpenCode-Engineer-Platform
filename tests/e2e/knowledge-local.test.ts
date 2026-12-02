// 「在這台 OEP 使用」 and 「匯出離線檔」 (DECISIONS 2026-12-01): private knowledge bases without Git or the marketplace.
// Synthetic data only. The model is a fake chat-completions endpoint behind the real knowledge relay, so no tokens are used.
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { mkdirSync, readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { test } from 'node:test';
import { startAdapter } from '../../apps/adapter/src/main.ts';
import { knowledgeLocalFile } from '../../apps/adapter/src/knowledge-local.ts';
import { ModelSeat } from '../../apps/adapter/src/opencode/model-seat.ts';
import { WebStore } from '../../apps/adapter/src/runs/web-store.ts';
import { startKnowledgeRuntime } from '../../apps/launcher/src/knowledge.ts';
import type { Runtime } from '../../apps/launcher/src/runtime.ts';
import type { Candidate } from '../../packages/knowledge/src/ingest.ts';
import { readPortable } from '../../packages/knowledge/src/portable.ts';
import { sha256 } from '../../packages/knowledge/src/snapshot.ts';
import { until } from '../../scripts/phase0/probe-http.ts';
import { chromium } from './chromium.ts';
import { assertUiTextInThemes } from './forbidden-shell-text.ts';
import { inLocales } from './gui-locales.ts';
import { dataDirectory } from './test-data.ts';
import { webAPI } from './web-api.ts';

const alias = 'synthetic-knowledge';
const reviews = '/api/knowledge/reviews';
const biVault = 'synthetic-local-bi';
const wikiVault = 'synthetic-local-wiki';
const biQuote = 'SYN-LOCAL-7 tuner setting Amber 7.2 mm';
const biUpdate = 'SYN-LOCAL-7 tuner setting Amber 7.4 mm';
const wikiQuote = 'SYN-DOC-3 warm-up takes 12 minutes';
const quotes = [biQuote, biUpdate, wikiQuote];

// Answers with a citation of the passage that holds a known synthetic quote, like a well-behaved model would.
let modelCalls = 0;
const model: typeof fetch = async (_target, init) => {
  modelCalls++;
  const { messages } = JSON.parse(String(init?.body)) as { messages: { role: string; content: string }[] };
  const user = JSON.parse(String(messages.find(message => message.role === 'user')?.content)) as { evidence: { id: string; text: string }[] };
  for (const passage of user.evidence) {
    const quote = quotes.find(item => passage.text.includes(item));
    if (quote) {
      return Response.json({ choices: [{ message: { content: JSON.stringify({ state: 'answer', citations: [{ passageID: passage.id, quote }] }) },
        finish_reason: 'stop' }] });
    }
  }
  return Response.json({ choices: [{ message: { content: JSON.stringify({ state: 'abstain' }) }, finish_reason: 'stop' }] });
};

async function startOep(root: string) {
  const profile = join(root, 'profile');
  const audit = join(root, 'audit');
  mkdirSync(profile, { recursive: true });
  mkdirSync(audit, { recursive: true });
  const knowledge = await startKnowledgeRuntime(profile, audit,
    { url: 'http://example.invalid/v1', key: randomUUID(), alias, aliases: [alias], fetch: model }, () => alias, new ModelSeat());
  const runtime = { root, version: '0.0.0-test', alias, aliases: [alias], builtInAliases: [alias], aliasHealth: () => [],
    redact: (value: string) => value, knowledge, endpoint: { request: async () => new Response(null, { status: 503 }) } } as unknown as Runtime;
  const server = await startAdapter(root, runtime, () => {});
  const api = await webAPI(server.pairURL());
  const web = new WebStore(join(root, 'web.sqlite'));
  const workspace = (() => {
    using db = new DatabaseSync(join(root, 'web.sqlite'), { readOnly: true });
    return String(db.prepare("SELECT id FROM agent_workspaces WHERE agent_id='main' ORDER BY id LIMIT 1").get()?.id);
  })();
  const json = async (response: Response, status = 200) => {
    const text = await response.text();
    assert.equal(response.status, status, text);
    return text ? JSON.parse(text) : undefined;
  };
  // The assistant's own knowledge tool: the same scoped ask OpenCode chat uses, limited to the assistant's granted vaults.
  const assistantAsk = (vault: string, question: string) => knowledge.scopedAsk({ vault, question }, AbortSignal.timeout(15_000),
    () => ({ model: alias, vaults: web.executionKnowledgeReads('main', workspace) }), true);
  const grant = async (vaults: string[]) => {
    const { agent } = await json(await api.get('/api/agents/main'));
    return api.post('/api/agents/main', { action: 'edit', revision: agent.revision, knowledgeReads: vaults });
  };
  const choices = async () => (await json(await api.get('/api/agents'))).vaults as { id: string; localEdition?: true }[];
  const vaults = async () => (await json(await api.get('/api/knowledge/vaults'))).vaults as
    { id: string; revision: string; localEdition?: true; importedEdition?: true }[];
  const close = async () => {
    await server.close();
    web.close();
    await knowledge.close();
  };
  return { api, json, store: knowledge.reviewStore, assistantAsk, grant, choices, vaults, close, pairURL: () => server.pairURL() };
}

function biCandidate(schema: string, quote: string): Candidate {
  return { vault: { id: biVault, kind: 'bi', title: 'Synthetic private tuner notes' }, schema,
    sources: [{ id: 'tuner', ref: 'synthetic-tuner.md', original: quote + '.', markdown: quote + '.' }],
    cards: [{ id: 'tuner-card', key: 'tuner-card', type: 'record', title: 'SYN-LOCAL-7 tuner', version: '1', fields: { setting: quote } }],
    relationships: [], evidence: [{ sourceId: 'tuner', cardId: 'tuner-card', field: 'setting', start: 0, end: quote.length }] };
}

test('uses BI and document knowledge locally, exports offline files and installs them in another OEP', { timeout: 120_000 }, async () => {
  const root = dataDirectory();
  const sender = await startOep(join(root, 'sender'));
  const recipientRoot = join(root, 'recipient');
  const recipient = await startOep(recipientRoot);
  try {
    const { api, json, store } = sender;
    const question = 'What is the SYN-LOCAL-7 tuner setting?';

    // A small BI knowledge base, reviewed and approved in the builder.
    const biSchema = store.installReviewSchema(biVault, biVault, '1', ['setting']).sha256;
    store.stage('local-bi-1', biCandidate(biSchema, biQuote));
    await json(await api.post(reviews, { action: 'approve', id: 'local-bi-1', edit: 0 }));
    assert.deepEqual(await sender.choices(), []);
    assert.equal((await sender.grant([biVault])).status, 400);

    // 「在這台 OEP 使用」: no Git remote, no marketplace, no signing.
    const used = await json(await api.post(reviews, { action: 'use-locally', id: 'local-bi-1' }));
    assert.equal(used.localEdition, true);
    assert.equal(used.revision, 'review-' + sha256('local-bi-1'));
    // Using it locally lets Main choose it at once; the answer names who can (field report on 1.0.35).
    assert.deepEqual(used.assistants.map(({ id }: { id: string }) => id), ['main']);
    assert.deepEqual((await sender.vaults()).map(({ id, localEdition }) => [id, localEdition]), [[biVault, true]]);
    assert.deepEqual(await sender.choices(), [{ id: biVault, title: 'Synthetic private tuner notes', revision: used.revision, localEdition: true }]);
    const row = (await json(await api.get(reviews))).reviews.find(({ id }: { id: string }) => id === 'local-bi-1');
    assert.equal(row.localEdition, true);
    assert.deepEqual(row.assistants.map(({ id }: { id: string }) => id), ['main']);
    const progress = await json(await api.post(reviews, { action: 'progress', id: 'local-bi-1' }));
    assert.equal(progress.localEdition, true);
    assert.deepEqual(progress.assistants.map(({ id }: { id: string }) => id), ['main']);
    // Pressing it again for the same review is a replay, not a second edition.
    assert.equal((await json(await api.post(reviews, { action: 'use-locally', id: 'local-bi-1' }))).revision, used.revision);

    // Already granted: the assistant's tool reads it without a trip to the assistant settings.
    const answer = await sender.assistantAsk(biVault, question);
    assert.equal(answer.state, 'verified', JSON.stringify(answer));
    assert.equal(answer.state === 'verified' && answer.revision, used.revision);
    assert.equal(answer.state === 'verified' && answer.citations[0].quote, biQuote);
    assert.equal(answer.state === 'verified' && answer.citations[0].source, 'synthetic-tuner.md');
    // The Knowledge page answer labels the local edition 「本機・未發布」 for its citations.
    const labelled = await json(await api.post('/api/knowledge/ask', { vault: biVault, question }));
    assert.deepEqual([labelled.state, labelled.edition?.kind, labelled.edition?.label], ['verified', 'local', '本機・未發布']);
    // 「在這台 OEP 使用」 on the Knowledge page for an installed edition only grants Main again; it makes no second edition.
    const here = await json(await api.post('/api/knowledge/use-here', { vault: biVault }));
    assert.deepEqual(here.assistants.map(({ id }: { id: string }) => id), ['main']);
    assert.equal((await sender.vaults()).find(({ id }) => id === biVault)?.revision, used.revision);
    assert.equal((await api.post('/api/knowledge/use-here', { vault: 'synthetic-missing' })).status, 404);

    // Git publishing configured for this vault never commits a local edition.
    const git = await json(await api.post('/api/capabilities/knowledge/git/configure', { vault: biVault, remoteUrl: '' }));
    assert.equal(git.localEdition, true);
    assert.deepEqual(git.editions, []);

    // A small document (article) knowledge base: export the approved review before using it anywhere.
    const wikiSchema = store.installReviewSchema(wikiVault, wikiVault, '1', ['body']).sha256;
    const article = wikiQuote + ' before the first calibration run.';
    await json(await api.post(reviews, { action: 'stage', id: 'local-wiki-1', draft: {
      vault: { id: wikiVault, kind: 'wiki', title: 'Synthetic private setup guide' }, schema: wikiSchema,
      sources: [{ id: 'guide', ref: 'synthetic-guide.md', original: article, markdown: article }], cards: [], relationships: [],
      evidence: [{ sourceId: 'guide', start: 0, end: article.length }] } }));
    assert.equal((await api.post(reviews + '/export', { id: 'local-wiki-1' })).status, 409);
    await json(await api.post(reviews, { action: 'approve', id: 'local-wiki-1', edit: 0 }));
    const preview = await json(await api.post(reviews + '/export-preview', { id: 'local-wiki-1' }));
    assert.deepEqual(preview, { title: 'Synthetic private setup guide', revision: 'review-' + sha256('local-wiki-1'), published: false, originalCount: 0 });
    const offline = await api.post(reviews + '/export', { id: 'local-wiki-1' });
    assert.equal(offline.status, 200);
    const wikiFile = Buffer.from(await offline.arrayBuffer());
    const wikiPackage = readPortable(wikiFile);
    assert.equal(wikiPackage.snapshot.vault.kind, 'wiki');
    assert.equal(wikiPackage.manifest.revision, preview.revision);
    // Exporting does not publish: nothing new for assistants, and no review publication.
    assert.deepEqual((await sender.vaults()).map(({ id }) => id), [biVault]);
    // Using it later produces exactly the exported edition.
    await json(await api.post(reviews, { action: 'use-locally', id: 'local-wiki-1' }));
    const again = await api.post('/api/capabilities/knowledge/export', { vault: wikiVault, revision: preview.revision });
    assert.equal(readPortable(Buffer.from(await again.arrayBuffer())).editionHash, wikiPackage.editionHash);
    const state = JSON.parse(readFileSync(join(root, 'sender', knowledgeLocalFile), 'utf8'));
    assert.deepEqual(Object.keys(state.localRevisions).sort(), [biVault, wikiVault]);

    // The BI knowledge base as an offline file too, then a second, isolated OEP installs both files with no network.
    const biFile = Buffer.from(await (await api.post(reviews + '/export', { id: 'local-bi-1' })).arrayBuffer());
    const install = (bytes: Buffer, name: string) => recipient.api.bytes('/api/capabilities/knowledge/portable', name, Uint8Array.from(bytes));
    // A changed byte anywhere in the file is rejected before anything is installed.
    const tampered = Buffer.from(biFile);
    const at = tampered.indexOf(Buffer.from('Amber 7.2'));
    assert.ok(at > 0);
    tampered[at] ^= 1;
    const rejected = await install(tampered, 'tampered.oepkb');
    assert.equal(rejected.status, 422);
    assert.equal((await rejected.json()).errorDetail.code, 'knowledge-package-invalid');
    assert.deepEqual(await recipient.vaults(), []);
    await recipient.json(await install(biFile, 'synthetic-bi.oepkb'));
    const imports = await recipient.json(await install(wikiFile, 'synthetic-guide.oepkb'));
    const installed = await recipient.vaults();
    assert.equal(installed.length, 2);
    assert.ok(installed.every(({ id, localEdition, importedEdition }) => id.startsWith('oepkb/') && localEdition === undefined &&
      importedEdition === true));
    const importedBi = installed.find(({ revision }) => revision === used.revision)!.id;
    const importedWiki = installed.find(({ revision }) => revision === preview.revision)!.id;
    // Imported files are granted to Main at once; each imported row names who can choose it.
    assert.deepEqual(imports.map(({ id, assistants }: { id: string; assistants: { id: string }[] }) => [id, assistants.map(({ id }) => id)])
      .sort(), [[importedBi, ['main']], [importedWiki, ['main']]].sort());
    const there = await recipient.assistantAsk(importedBi, question);
    assert.equal(there.state === 'verified' && there.citations[0].quote, biQuote);
    const guide = await recipient.assistantAsk(importedWiki, 'How long does SYN-DOC-3 warm-up take?');
    assert.equal(guide.state === 'verified' && guide.citations[0].quote, wikiQuote, JSON.stringify(guide));
    const importedAnswer = await recipient.json(await recipient.api.post('/api/knowledge/ask', { vault: importedBi, question }));
    assert.deepEqual([importedAnswer.edition?.kind, importedAnswer.edition?.label], ['imported', '本機・未發布']);

    // More builder work, then 「在這台 OEP 使用」 again: the new local edition replaces the previous one.
    store.stage('local-bi-2', biCandidate(biSchema, biUpdate));
    await json(await api.post(reviews, { action: 'approve', id: 'local-bi-2', edit: 0 }));
    const updated = await json(await api.post(reviews, { action: 'use-locally', id: 'local-bi-2' }));
    assert.notEqual(updated.revision, used.revision);
    assert.deepEqual((await sender.vaults()).find(({ id }) => id === biVault), { ...(await sender.vaults()).find(({ id }) => id === biVault),
      revision: updated.revision, localEdition: true });
    const fresh = await sender.assistantAsk(biVault, question);
    assert.equal(fresh.state === 'verified' && fresh.revision, updated.revision);
    assert.equal(fresh.state === 'verified' && fresh.citations[0].quote, biUpdate);
    // The grant follows the vault, and Git still has nothing to commit.
    assert.deepEqual((await json(await api.post('/api/capabilities/knowledge/git/publisher', { vault: biVault }))).editions, []);
    // The updated offline file updates the other OEP as well.
    const updateFile = Buffer.from(await (await api.post(reviews + '/export', { id: 'local-bi-2' })).arrayBuffer());
    await recipient.json(await install(updateFile, 'synthetic-bi-2.oepkb'));
    const followed = await recipient.assistantAsk(importedBi, question);
    assert.equal(followed.state === 'verified' && followed.citations[0].quote, biUpdate);

    // Publishing stays as before: Publish on the same review turns the local edition into a published one.
    const published = await json(await api.post(reviews, { action: 'publish', id: 'local-bi-2' }));
    assert.equal(published.revision, updated.revision);
    assert.equal(published.localEdition, false);
    assert.equal((await sender.vaults()).find(({ id }) => id === biVault)?.localEdition, undefined);
    assert.equal((await json(await api.post('/api/knowledge/ask', { vault: biVault, question }))).edition, undefined);
    // Publish commits in the background; the publishing view shows the commit once it is saved.
    const committed = await until(async () => {
      const view = await json(await api.post('/api/capabilities/knowledge/git/publisher', { vault: biVault }));
      return view.editions.length ? view : undefined;
    }, 15_000);
    assert.equal(committed.localEdition, false);
    assert.deepEqual(committed.editions.map(({ revision, state }: { revision: string; state: string }) => [revision, state]),
      [[updated.revision, 'committed']]);
    assert.ok(modelCalls >= 5);
  } finally {
    await sender.close();
    await recipient.close();
  }
});

test('shows the three ways out on the review page and labels the local edition in both Chromium locales', { timeout: 120_000 }, async () => {
  const root = dataDirectory();
  const oep = await startOep(join(root, 'browser-oep'));
  const browser = await chromium(join(root, 'browser-profile'));
  try {
    const { api, json, store } = oep;
    const schema = store.installReviewSchema(wikiVault, wikiVault, '1', ['body']).sha256;
    const article = wikiQuote + ' on the bench.';
    await json(await api.post(reviews, { action: 'stage', id: 'browser-wiki', draft: {
      vault: { id: wikiVault, kind: 'wiki', title: 'Synthetic bench guide' }, schema,
      sources: [{ id: 'guide', ref: 'synthetic-bench.md', original: article, markdown: article }], cards: [], relationships: [],
      evidence: [{ sourceId: 'guide', start: 0, end: article.length }] } }));
    await json(await api.post(reviews, { action: 'approve', id: 'browser-wiki', edit: 0 }));
    await browser.command('Page.navigate', { url: oep.pairURL() });
    await browser.ready('document.querySelector("#open-review")?.checkVisibility()');
    const preview = '#file-preview .feature-preview:not([hidden])';
    const buttons = () => browser.evaluate<string[]>(`[...document.querySelectorAll('${preview} .review-actions button')]
      .filter(control => control.checkVisibility()).map(control => control.textContent)`);
    await browser.evaluate("document.querySelector('#open-review').click()");
    await browser.ready("document.querySelector('#review-wiki-pending button')?.checkVisibility()");
    await browser.evaluate("document.querySelector('#review-wiki-pending button').click()");
    await browser.ready(`document.querySelector('${preview} [data-review-use-locally]')?.checkVisibility()`);
    await inLocales(browser, async locale => {
      await browser.ready(`document.querySelector('${preview} [data-review-use-locally]')?.textContent === ${
        JSON.stringify(locale === 'en' ? 'Use in this OEP' : '在這台 OEP 使用')}`);
      const visible = await buttons();
      for (const label of locale === 'en' ? ['Use in this OEP', 'Export offline file', 'Publish'] : ['在這台 OEP 使用', '匯出離線檔', '發布']) {
        assert.ok(visible.includes(label), label + ' in ' + visible.join(', '));
      }
      await assertUiTextInThemes(browser, preview);
    });
    // One click on 「匯出離線檔」 downloads the file; the panel then names the unpublished review and offers it again.
    await browser.evaluate(`document.querySelector('${preview} [data-review-export-offline]').click()`);
    const downloads = join(root, 'browser-profile', 'downloads');
    const file = await until(async () => readdirSync(downloads).find(name => name.endsWith('.oepkb')), 15_000);
    assert.equal(readPortable(readFileSync(join(downloads, file))).manifest.revision, 'review-' + sha256('browser-wiki'));
    await browser.ready('document.querySelector("#knowledge-export-download")?.checkVisibility()');
    assert.match(await browser.evaluate<string>('document.querySelector("#knowledge-export-download").textContent'), /^(再下載一次|Download again)$/);
    assert.match(await browser.evaluate<string>('document.querySelector("#file-preview .feature-preview:not([hidden])").innerText'),
      /尚未發布|not published/);
    assert.ok(await browser.evaluate<string>('document.querySelector("[data-export-downloaded]").dataset.exportDownloaded') === file);
    await browser.evaluate("document.querySelector('#close-files').click()");
    await browser.evaluate("document.querySelector('#open-review').click()");
    await browser.ready("document.querySelector('#review-wiki-pending button')?.checkVisibility()");
    await browser.evaluate("document.querySelector('#review-wiki-pending button').click()");
    await browser.ready(`document.querySelector('${preview} [data-review-use-locally]')?.checkVisibility()`);
    await browser.evaluate(`document.querySelector('${preview} [data-review-use-locally]').click()`);
    // The review now shows the local state and keeps Publish available.
    await browser.ready(`!document.querySelector('${preview} [data-review-use-locally]') && ` +
      `/本機使用中（未發布）|Used locally \(not published\)/.test(document.querySelector('${preview}').innerText)`);
    assert.ok((await buttons()).some(label => label === '發布' || label === 'Publish'));
    assert.equal((await oep.vaults()).find(({ id }) => id === wikiVault)?.localEdition, true);
    // The note names the assistants that got it (Main) and 「變更」 opens 管理存取 with Main ticked.
    await browser.ready(`document.querySelector('${preview} [data-knowledge-assistants]')?.dataset.knowledgeAssistants === 'main'`);
    await inLocales(browser, async locale => {
      await browser.ready(`document.querySelector('${preview} [data-knowledge-assistants]').innerText.startsWith(${
        JSON.stringify(locale === 'en' ? 'Assistants that can choose it: ' : '可以選用的助理：')})`);
    });
    await browser.evaluate(`document.querySelector('${preview} [data-knowledge-assistants-change]').click()`);
    await browser.ready("[...document.querySelectorAll('#file-preview .feature-preview:not([hidden]) input[type=checkbox]')].some(box => box.checked)");
    await browser.evaluate("document.querySelector('#close-files').click()");
    await browser.evaluate('document.querySelector("#open-capabilities").click(); document.querySelector("#capability-knowledge").click()');
    await inLocales(browser, async locale => {
      await browser.ready(`document.querySelector('#vault')?.selectedOptions[0]?.label.includes(${
        JSON.stringify(locale === 'en' ? 'Synthetic bench guide (local, not published)' : 'Synthetic bench guide（本機・未發布）')})`);
      assert.equal(await browser.evaluate('document.querySelector("#import-published-knowledge").textContent'),
        locale === 'en' ? 'Import knowledge file' : '匯入知識庫檔案');
      assert.equal(await browser.evaluate('document.querySelector("#knowledge-export").textContent'),
        locale === 'en' ? 'Export offline file' : '匯出離線檔');
      assert.equal(await browser.evaluate('document.querySelector("#knowledge-use-here").textContent'),
        locale === 'en' ? 'Use in this OEP' : '在這台 OEP 使用');
    });
    // 「在這台 OEP 使用」 on an installed knowledge base names who can choose it.
    await browser.evaluate('document.querySelector("#knowledge-use-here").click()');
    await browser.ready("document.querySelector('#knowledge-use-here-status [data-knowledge-assistants]')?.dataset.knowledgeAssistants === 'main'");
    // Un-ticking Main in 「變更」 (管理存取) updates the note at once instead of leaving 「可以選用的助理：主智能體」 (1.0.38 report).
    const note = "document.querySelector('#knowledge-use-here-status [data-knowledge-assistants]')";
    const access = "[...document.querySelectorAll('#file-preview .feature-preview:not([hidden]) input[type=checkbox]')]";
    await browser.evaluate(`${note}.querySelector('[data-knowledge-assistants-change]').click()`);
    await browser.ready(`${access}.some(box => box.checked && !box.disabled)`);
    const main = await browser.evaluate<number>(`${access}.findIndex(box => box.checked)`);
    await browser.evaluate(`${access}[${main}].click()`);
    await browser.ready(`${note}?.dataset.knowledgeAssistants === ''`);
    await inLocales(browser, async locale => {
      await browser.ready(`${note}.innerText.startsWith(${JSON.stringify(locale === 'en' ? 'No assistant can choose it yet.' : '目前沒有助理可以選用。')})`);
    });
    // Ticking it again names Main again.
    await browser.ready(`!${access}[${main}].disabled`);
    await browser.evaluate(`${access}[${main}].click()`);
    await browser.ready(`${note}?.dataset.knowledgeAssistants === 'main'`);
  } finally {
    await browser.close();
    await oep.close();
  }
});
