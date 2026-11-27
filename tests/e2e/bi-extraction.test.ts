import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createServer, request } from 'node:https';
import type { AddressInfo } from 'node:net';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { checkServerIdentity } from 'node:tls';
import { test } from 'node:test';
import { startAdapter } from '../../apps/adapter/src/main.ts';
import { DocumentExtraction } from '../../apps/adapter/src/bi/document-extraction.ts';
import { verifyCandidate } from '../../apps/adapter/src/bi/document-validation.ts';
import type { ExtractionStatus } from '../../apps/adapter/src/bi/document-extraction.ts';
import { documentWorker, type Plan, type Projection, type SchemaStructure } from '../../apps/adapter/src/bi/document-worker.ts';
import { readExternalPreview } from '../../apps/adapter/src/http/document-preview.ts';
import { startRuntime } from '../../apps/launcher/src/runtime.ts';
import { readApprovedPage } from '../../packages/knowledge/src/bi/link-intake.ts';
import { until } from '../../scripts/phase0/probe-http.ts';
import { pdf, stream } from '../fixtures/knowledge/pdf.ts';
import { syntheticMcpCertificate } from '../fixtures/mcp/tls.ts';
import { chromium } from './chromium.ts';
import { selectLocale } from './gui-locales.ts';
import { completion, toolCall } from './synthetic-completion.ts';
import type { WireRequest } from './synthetic-completion.ts';
import { dataDirectory } from './test-data.ts';
import { webAPI } from './web-api.ts';

const endpoint = '/api/knowledge/bi-documents';
const reviewPath = '/api/knowledge/reviews';
const finished = (status: ExtractionStatus) => ['awaiting-review', 'needs-attention', 'failed'].includes(status.state);
const pdfQuote = 'ALPHA setting is 13 mm.';

test('reads approved HTTPS news through the bounded reader and reports safe failure reasons', async () => {
  const root = mkdtempSync(join(dataDirectory(), 'reader-'));
  const tls = syntheticMcpCertificate(root);
  const news = readFileSync('tests/fixtures/knowledge/news-article.html', 'utf8');
  const heavy = '<!--' + 'markup '.repeat(90_000) + '-->' + news;
  const server = createServer(tls, (req, res) => {
    const send = (html: string) => res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' }).end(html);
    if (req.url === '/heavy') send(heavy);
    else if (req.url === '/long') send('<main><h1>Long report</h1><p>' + 'synthetic results '.repeat(12_000) + '</p></main>');
    else if (req.url === '/empty') send('<main><script>placeholder</script></main>');
    else if (req.url === '/limit') send(heavy.repeat(4));
    else res.writeHead(503).end('Private upstream detail');
  });
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
  try {
    const transport = {
      async pin(host: string, allowLocal: boolean) {
        assert.equal(host, 'synthetic-reader.invalid');
        assert.equal(allowLocal, false);
        return '127.0.0.1';
      },
      request: ((target: URL, options: Parameters<typeof request>[1], callback: Parameters<typeof request>[2]) =>
        request(target, { ...options, ca: tls.cert, port: (server.address() as AddressInfo).port,
          checkServerIdentity: (_hostname, certificate) => checkServerIdentity('127.0.0.1', certificate) }, callback)) as typeof request,
    };
    const origin = 'https://synthetic-reader.invalid';
    const read = (path: string, approved = new Set([origin])) => readExternalPreview(new URL(path, origin),
      approved, new AbortController().signal, (url, origins, signal) => readApprovedPage(url, origins, signal, transport));
    assert.match((await read('/heavy')).markdown ?? '', /SYN-BETA Wireless calibration limit is 19 mm/);
    assert.equal((await read('/long')).markdown?.length, 48_000);
    assert.deepEqual(await read('/heavy', new Set()), { issue: 'unapproved' });
    assert.deepEqual(await read('/empty'), { issue: 'empty' });
    assert.deepEqual(await read('/limit'), { issue: 'limit' });
    assert.deepEqual(await read('/unavailable'), { issue: 'upstream' });
  } finally {
    server.closeAllConnections();
    await new Promise<void>(resolve => server.close(() => resolve()));
    rmSync(root, { recursive: true, force: true });
  }
});

test('extracts verbatim evidence from a synthetic Chinese article when the model adds quotation marks', async () => {
  const quote = '預計於 ２０３１ 年第三至第四季展開合成驗證';
  const name = '合成光學陣列';
  const html = '<article><h1>合成技術報告</h1>' + Array.from({ length: 16 }, (_, index) =>
    `<p id="part-${index + 2}">${index === 9 ? `${name}預計於&nbsp;２０３１ 年第三至<span>第四季</span>展開合成驗證。` : `合成段落 ${index + 2}：測試資料。`}</p>`).join('') + '</article>';
  const signal = AbortSignal.timeout(10_000);
  const { segments } = await documentWorker<Projection>(['convert', 'html', ''], Buffer.from(html), signal);
  assert.equal(segments.length, 17);
  assert.equal(segments[10].locator, '#part-11');
  const { chunks } = await documentWorker<Plan>(['plan'], Buffer.from(JSON.stringify(segments)), signal);
  const chunk = chunks.find(parts => parts.some(({ id }) => id === '11.1'))!;
  const fields = ['stage', 'time_to_demand', 'our_fit', 'confidence', 'review_due'];
  const definitions = new Map(fields.map(field => [field, { kind: 'str', class: 'judgement' }]));
  const verify = (quoted: string, segment: string | number = '11.1', title = name) => verifyCandidate({ name: title,
    fields: Object.fromEntries(fields.map(field => [field, { value: '合成評估', quote: quoted, segment }])) },
  chunk, segments, fields, definitions);
  assert.equal(verify(quote).fields.size, 5);
  assert.equal(verify(quote.replace(' ２０３１ ', '\n２０３１\u00a0')).fields.size, 5);
  assert.equal(verify(quote, '10.1').failures.get('stage'), 'invalid-quote');
  assert.equal(verify(quote, 11).failures.get('stage'), 'invalid-quote');
  assert.equal(verify(quote.replace('２０３１', '2031')).failures.get('stage'), 'invalid-quote');
  assert.equal(verify(`${quote}。合成段落 12`).failures.get('stage'), 'invalid-quote');
  assert.equal(verify('「不存在的合成引文」').failures.get('stage'), 'invalid-quote');
  assert.equal(verify(`「${quote}」`, '10.1').failures.get('stage'), 'invalid-quote');
  const wrapped = verify(`「${quote}」`, '11.1', `「${name}」`);
  assert.deepEqual([...wrapped.fields.values()].map(({ quote: text, locator, start }) => [text, locator, start]),
    fields.map(() => [quote, '#part-11', name.length]));
  assert.equal(wrapped.name, name);
});

test('converts synthetic news HTML to titled Markdown with article citation anchors', async () => {
  const html = readFileSync('tests/fixtures/knowledge/news-article.html');
  const projection = await documentWorker<Projection>(['convert', 'html', ''], html, AbortSignal.timeout(10_000));
  assert.equal(projection.title, 'Synthetic calibration');
  assert.deepEqual(projection.segments.map(({ locator, title }) => [locator, title]), [
    ['paragraph:1', 'Synthetic calibration'], ['#limit', 'Synthetic calibration'], ['#measurements', 'Measurements'],
  ]);
  const text = projection.segments.map(segment => segment.text).join('\n\n');
  assert.match(text, /^# Synthetic calibration\n/);
  assert.match(text, /SYN-BETA Wireless calibration limit is 19 mm\./);
  assert.match(text, /## Measurements\n\nThe test bench samples each reading twice/);
  assert.match(text, /Measurements are recorded after each check\./);
  assert.doesNotMatch(text, /post-1654446|edlink|translate-btn|News home|Topics|Related posts|Share|Promoted|Terms|widget placeholder/);
});

test('converts HTML tables and explicitly supplied chart data without executing HTML', async () => {
  const fixture = readFileSync('tests/fixtures/knowledge/owner-trend.html');
  const { segments, images, htmlVersion } = await documentWorker<Projection>(['convert', 'html', ''], fixture, AbortSignal.timeout(10_000));
  assert.equal(htmlVersion, 'v6');
  const table = segments.find(({ locator }) => locator === '#trial-table')!.text;
  assert.match(table, /\| Site \| Optics \/ Units \| Optics \/ Photo \|/);
  assert.match(table, /\| North \\\| West \| 7 \| !\[Embedded \\\[photo\\\] \\\| thumbnail\]\(bi-asset:image:5\) \|/);
  assert.match(table, /\| Shared laboratory \|  \| Available \|/);
  assert.match(table, /!\[Vector deployments\]\(bi-asset:image:6\)\n\n\| Label \| Value \|\n\| --- \| --- \|\n\| Pilot \| 42 \|/);
  assert.match(table, /!\[Calibration fallback\]\(bi-asset:image:7\)\n\n\| Label \| Readings \|\n\| --- \| --- \|\n\| Initial \| 8 \|\n\| Follow-up \| 13 \|/);
  const svg = images?.find(({ asset }) => asset === 'image:6')?.embedded;
  assert.equal(svg?.mime, 'image/svg+xml');
  const decoded = Buffer.from(svg!.base64, 'base64').toString('utf8');
  assert.match(decoded, /<rect .*height="42"/);
  assert.doesNotMatch(decoded, /onload|script|https:|ignored\(/);
  assert.equal(images?.filter(({ embedded }) => embedded?.mime === 'image/png').length, 2);
});

test('removes marked news clutter, preserves article evidence and honors the conversion setting', async () => {
  const fixture = readFileSync('tests/fixtures/knowledge/news-clutter.html');
  const ads = /Page navigation|Outside sidebar|Cookie notice|Widget links|Share icon|Promotional insert|Ad slot text|Ad script|Ad frame|Newsletter signup|Related story list|Secondary news results|Page footer/;
  const quote = 'The synthetic sensor measured 21 units.';
  const signal = new AbortController().signal;
  const clean = await documentWorker<Projection>(['convert', 'html', ''], fixture, signal);
  const full = await documentWorker<Projection>(['convert', 'html', '', 'keep-clutter'], fixture, signal);
  const text = clean.segments.map(segment => segment.text).join('\n\n');
  assert.equal(clean.removedBlocks, 13);
  assert.equal(full.removedBlocks, 0);
  assert.match(full.segments.map(segment => segment.text).join('\n\n'), /Cookie notice.*Ad slot text.*Newsletter signup/s);
  assert.doesNotMatch(text, ads);
  assert.match(text, /measured 17 units.*editorial correction.*Calibration methodology/s);
  assert.match(text, /\| Group \| Reading \|.*\| Control \| 17 \|/s);
  assert.match(text, /Observed readings over time.*\| Series \| Reading \|.*\| Pilot \| 21 \|.*Article source note/s);
  assert.equal(clean.images?.find(({ asset }) => asset === 'image:1')?.embedded?.mime, 'image/png');
  assert.equal(clean.images?.length, 2);
  const { chunks } = await documentWorker<Plan>(['plan'], Buffer.from(JSON.stringify(clean.segments)), signal);
  const chunk = chunks.find(segments => segments.some(segment => segment.text.includes(quote)))!;
  const segment = chunk.find(segment => segment.text.includes(quote))!;
  const result = verifyCandidate({ name: 'Synthetic sensor', fields: { reading: { value: '21 units', quote, segment: segment.id } } },
    chunk, clean.segments, ['reading'], new Map([['reading', { kind: 'str', class: 'sourced' }]]));
  assert.deepEqual([...result.fields.values()].map(({ quote, locator, start }) => [quote, locator, start]), [[quote, '#shadow', 0]]);
});

test('projects AEP export schemas and uses their labels and aliases in a text recipe', async () => {
  const schema = { schema_id: 'synthetic/measurement', version: '1.0.0', domains: ['Bench'], types: [
    { name: 'Measurement', label: 'Synthetic measurement', fields: [
      { name: 'reading', label: 'Bench reading', kind: 'str', class: 'sourced', required: true, aliases: ['Reading'] },
      { name: 'status', label: 'Test status', kind: 'enum', enum: ['Complete', 'Pending'] },
      { name: 'derived_value', label: 'Computed', kind: 'str', class: 'derived' },
    ] },
  ] };
  const signal = AbortSignal.timeout(10_000);
  const paths = ['synthetic/measurement@1.0.0.json', 'synthetic__measurement@1.0.0.json'];
  const schemas = await documentWorker<SchemaStructure[]>(['schema'], Buffer.from(JSON.stringify(paths.map(path => [path, schema]))), signal);
  assert.equal(schemas.length, 2);
  for (const [index, structure] of schemas.entries()) {
    assert.deepEqual(structure.fields, ['reading', 'status']);
    assert.deepEqual(structure.domains, ['Bench']);
    assert.deepEqual(structure.template, { file: 'schemas/' + paths[index], reference: 'synthetic/measurement@1.0.0',
      version: '1.0.0', cardType: 'Measurement', label: 'Synthetic measurement',
      required: ['reading'], rules: { reading: 'Bench reading, str; aliases: Reading', status: 'Test status, enum; allowed: Complete, Pending' },
      definitions: { reading: { kind: 'str', class: 'sourced' }, status: { kind: 'enum', class: 'sourced', options: ['Complete', 'Pending'] } } });
  }
  const input = { fields: schemas[0].fields, labels: schemas[0].template!.rules, chunk: [
    { id: '1.1', text: 'Name: SYNTHETIC-1\nReading: 12 mm' },
  ] };
  const result = await documentWorker(['rules'], Buffer.from(JSON.stringify(input)), signal);
  assert.deepEqual(result, [{ name: 'SYNTHETIC-1', fields: { reading: { value: '12 mm', quote: 'Reading: 12 mm', segment: '1.1' } } }]);
});

test('runs imported analysis SQL against the bounded card projection with read-only access', async () => {
  const analysis = (id: string, code: string) => ({ id, code, params: {} });
  const input = { cards: [['flight', 'Trend', 'flight', 'Synthetic flight', '1', { domain: 'aerospace' }]], domain: 'aerospace',
    queries: [analysis('write', 'UPDATE cards SET name = :domain'), analysis('read',
      "SELECT name FROM cards c JOIN fields f ON f.card_id=c.id WHERE json_extract(f.value, '$')=:domain")] };
  assert.deepEqual(await documentWorker(['dashboard'], Buffer.from(JSON.stringify(input)), AbortSignal.timeout(10_000)),
    { write: {}, read: { columns: ['name'], rows: [['Synthetic flight']] } });
});

test('extracts, verifies, reviews, publishes and cites synthetic documents', { timeout: 150_000 }, async () => {
  const root = dataDirectory();
  const profile = join(root, 'profile');
  mkdirSync(profile);
  const audit = mkdtempSync(join(root, 'audit-'));
  const pdfPath = join(root, 'alpha.pdf');
  writeFileSync(pdfPath, pdf([stream('Synthetic front page.'), stream(pdfQuote + ' ALPHA summary is precise.')]));
  const repository = join(root, 'repository');
  mkdirSync(join(repository, 'schemas', 'synthetic'), { recursive: true });
  writeFileSync(join(repository, 'schemas', 'synthetic', 'spec@1.0.0.json'), JSON.stringify({
    schema_id: 'synthetic/spec', version: '1.0.0', title: 'Synthetic schema',
    types: [{ name: 'Measurement', fields: [{ name: 'setting' }, { name: 'summary' }] }],
  }));
  writeFileSync(join(repository, 'repo.json'), 'Deliberately not read by the schema importer.');
  mkdirSync(join(repository, 'cards'));
  writeFileSync(join(repository, 'cards', 'ignored.json'), 'Deliberately not read by the schema importer.');
  let modelCalls = 0;
  let retried = false;
  let toolResults = 0;
  let vault: string;
  const synthetic: typeof fetch = async (_target, init) => {
    const wire = JSON.parse(String(init?.body)) as WireRequest & { stream: boolean; max_tokens: number };
    const { model, messages, stream } = wire;
    const user = String(messages.find(message => message.role === 'user')?.content);
    if (!stream) {
      const input = JSON.parse(user);
      if (input.segments) {
        modelCalls++;
        assert.equal(wire.max_tokens, 4096);
        const segments = input.segments as { id: string; text: string }[];
        assert.ok(segments.reduce((n, segment) => n + Buffer.byteLength(segment.text), 0) <= 6000);
        assert.match(String(messages[0].content), /No source, no value/);
        const candidates = [];
        for (const { id, text } of segments) {
          if (text.includes(pdfQuote) && !retried) {
            retried = true;
            return new Response(null, { status: 503 });
          }
          const field = (value: string, quote: string, segment = id) => ({ value, quote, segment });
          if (text.includes(pdfQuote)) candidates.push({ name: 'ALPHA', fields: {
            setting: field('13 mm', pdfQuote), summary: field('precise', 'ALPHA summary is precise.'),
          } });
          if (text.includes('BETA')) candidates.push({ name: 'BETA', fields: {
            setting: field('14 mm', 'BETA setting is 14 mm.'), summary: field('altered', 'BETA summary is altered.'),
          } });
          if (text.includes('GAMMA')) candidates.push({ name: 'GAMMA', fields: {
            setting: field('15 mm', 'GAMMA setting is 15 mm.'),
          } });
          if (text.includes('DELTA')) candidates.push({ name: 'DELTA', fields: {
            setting: field('hallucinated', 'DELTA setting is 16 mm.'), summary: field('context', 'DELTA summary is context.', '1.1'),
          } });
          if (text.includes('OMEGA setting')) candidates.push({ name: 'OMEGA', fields: { setting: field('4 dB', 'OMEGA setting is 4 dB.') } });
          if (text.includes('OMEGA summary')) candidates.push({ name: 'OMEGA', fields: { summary: field('stable', 'OMEGA summary is stable.') } });
        }
        return Response.json({ choices: [{ message: { content: JSON.stringify({ candidates }) } }] });
      }
      const passage = input.evidence.find(({ text }: { text: string }) => text === pdfQuote);
      assert.ok(passage);
      return Response.json({ choices: [{ message: { content: JSON.stringify({
        state: 'answer', citations: [{ passageID: passage.id, quote: '13 mm' }],
      }) } }] });
    }
    const result = messages.find(message => message.role === 'tool');
    if (result) {
      assert.match(JSON.stringify(result.content), /alpha\.pdf/);
      assert.match(JSON.stringify(result.content), /page:2/);
      assert.match(JSON.stringify(result.content), /13 mm/);
      toolResults++;
      return completion(model, [{ role: 'assistant', content: 'Verified ALPHA setting 13 mm (alpha.pdf, page:2)' }], 'stop');
    }
    return completion(model, toolCall(0, 'extraction_citation', 'oep_knowledge_ask',
      { vault, question: 'ALPHA setting' }), 'tool_calls');
  };
  const runtime = await startRuntime(audit, { url: 'http://example.invalid/v1', key: randomUUID(), alias: 'synthetic-bi-docs',
    fetch: synthetic, isolatedJob: true }, profile);
  try {
    const adapter = await startAdapter(root, runtime, () => {});
    try {
      const api = await webAPI(adapter.pairURL());
      assert.equal((await fetch(api.origin + endpoint + '/runs')).status, 401);
      const imported = await api.post(endpoint + '/schemas', { folder: repository });
      assert.equal(imported.status, 200);
      const { choices, count } = await imported.json();
      assert.equal(count, 1);
      const choice = choices.find(({ schema }: { schema: string }) => schema === 'synthetic/spec/Measurement');
      assert.deepEqual(choice.fields, ['setting', 'summary']);
      const direct = await api.post(endpoint + '/schemas', { folder: join(repository, 'schemas') });
      assert.equal(direct.status, 200);
      const directResult = await direct.json();
      assert.equal(directResult.count, 1);
      assert.ok(directResult.choices.some(({ id }: { id: string }) => id === choice.id));
      const empty = join(root, 'empty-export', 'schemas');
      mkdirSync(empty, { recursive: true });
      assert.equal((await api.post(endpoint + '/schemas', { folder: empty })).status, 422);
      assert.equal((await api.post(endpoint + '/schemas', { folder: profile })).status, 422);
      vault = choice.vault;
      const wait = async () => until(async () => {
        const { runs } = await (await api.get(endpoint + '/runs')).json();
        if (runs[0] && finished(runs[0])) return runs[0] as ExtractionStatus;
      }, 30_000);

      const browser = await chromium(join(root, 'chromium'));
      try {
        await browser.command('Page.navigate', { url: adapter.pairURL() });
        await browser.ready("document.querySelector('#new-agent')?.disabled === false");
        for (const [locale, label, success] of [
          ['zh-TW', '從文件建立卡片', '通過驗證的卡片已送審。'],
          ['en', 'Build cards from a document', 'Validated cards are ready for review.'],
        ] as const) {
          if (locale === 'en') await selectLocale(browser, locale, '#menu-locale');
          await browser.evaluate(`(() => {
            document.querySelector('#open-capabilities').click(); document.querySelector('#capability-knowledge').click();
            document.querySelector('#knowledge-tab-build').click();
            document.querySelector('#bi-document-panel').open = true;
          })()`);
          await browser.ready("document.querySelector('#bi-document-run').disabled === false");
          assert.equal(await browser.evaluate("document.querySelector('#bi-document-panel > summary').textContent"), label);
          await browser.evaluate(`(() => {
            const original = window.fetch;
            window.testBiDocumentUpload = undefined;
            window.fetch = async function (url, options) {
              const response = await original.call(this, url, options);
              if (String(url).startsWith('/api/knowledge/bi-documents/file/')) {
                window.testBiDocumentUpload = { method: options.method, status: response.status,
                  protected: Boolean(options.headers['X-OEP-CSRF']), bytes: options.body?.byteLength };
              }
              return response;
            };
          })()`);
          const { root: { nodeId: documentId } } = await browser.command<{ root: { nodeId: number } }>('DOM.getDocument');
          const { nodeId } = await browser.command<{ nodeId: number }>('DOM.querySelector', { nodeId: documentId, selector: '#bi-document-file' });
          await browser.command('DOM.setFileInputFiles', { nodeId, files: [pdfPath] });
          await browser.evaluate(`(() => {
            document.querySelector('#bi-document-schema').value = ${JSON.stringify(choice.id)};
            document.querySelector('#bi-document-consent').checked = true;
            document.querySelector('#bi-document-run').click();
          })()`);
          await browser.ready('Boolean(window.testBiDocumentUpload)');
          assert.deepEqual(await browser.evaluate('window.testBiDocumentUpload'), {
            method: 'POST', status: 202, protected: true, bytes: pdf([stream('Synthetic front page.'),
              stream(pdfQuote + ' ALPHA summary is precise.')]).length,
          });
          await browser.ready(`document.querySelector('#bi-document-status').textContent.includes(${JSON.stringify(success)}) &&
            !document.querySelector('#bi-document-review').hidden`, 30_000);
          await browser.evaluate("document.querySelector('#bi-document-review').click()");
          const formMode = '#chat-files .feature-preview:not([hidden]) [data-bi-markdown="toggle-form"]';
          await browser.ready(`document.querySelector(${JSON.stringify(formMode)})?.checkVisibility()`);
          await browser.evaluate(`document.querySelector(${JSON.stringify(formMode)}).click()`);
          await browser.ready(`!document.querySelector('#review-view').hidden &&
            document.body.innerText.includes(${JSON.stringify(pdfQuote)})`);
        }
      } finally { await browser.close(); }

      const run = await wait();
      assert.equal(run.reused, true);
      assert.equal(run.candidates.length, 1);
      assert.equal(run.candidates[0].evidence.setting.locator, 'page:2');
      assert.equal(run.candidates[0].evidence.setting.quote, pdfQuote);
      assert.equal(run.candidates[0].state, 'awaiting-review');
      assert.equal(modelCalls, 2, 'one successful request and one retry, with no repeated extraction');
      using documents = new DatabaseSync(join(root, 'bi-documents.sqlite'), { readOnly: true });
      assert.equal(documents.prepare('SELECT count(*) AS n FROM documents').get()?.n, 1);
      const { reviews } = await (await api.get(reviewPath)).json();
      assert.equal(reviews.filter(({ id }: { id: string }) => id === run.reviewId).length, 1);
      assert.equal((await api.post(reviewPath, { action: 'approve', id: run.reviewId, edit: 0 })).status, 200);
      const published = await api.post(reviewPath, { action: 'publish', id: run.reviewId });
      assert.equal(published.status, 200);
      const compare = await (await api.post(reviewPath, { action: 'compare', id: run.reviewId })).json();
      assert.ok(compare.candidate.passages.some(({ locator, text }: { locator: string; text: string }) =>
        locator === 'page:2' && text === pdfQuote));

      using db = new DatabaseSync(join(root, 'web.sqlite'));
      db.prepare("INSERT INTO agent_knowledge_reads VALUES ('main',?)").run(vault);
      const created = await api.post('/api/sessions', { agent: 'inspector' });
      assert.equal(created.status, 201);
      const session = await created.json();
      const accepted = await api.post('/api/sessions/' + session.id + '/turns', {
        id: randomUUID(), text: 'Use the knowledge tool to find the ALPHA setting.', attachments: [], workbook: false,
      });
      assert.equal(accepted.status, 202);
      const turn = await until(async () => {
        const value = await (await api.get('/api/sessions/' + session.id + '/state')).json();
        if (['verified', 'failed'].includes(value.runs.at(-1)?.state)) return value;
      }, 35_000);
      assert.equal(turn.runs.at(-1).state, 'verified');
      assert.equal(toolResults, 1);
      assert.ok(turn.messages.some(({ text }: { text: string }) => text.includes('13 mm (alpha.pdf, page:2)')));

      const secondText = [pdfQuote + ' ALPHA summary is precise.', 'BETA setting is 14 mm. BETA summary is genuine.',
        'GAMMA setting is 15 mm.', 'DELTA setting is 16 mm. DELTA summary is context.'].join('\n\n');
      const path = endpoint + '/file/' + choice.id + '/0';
      assert.equal((await api.upload(path, 'validation.md', secondText)).status, 202);
      const validation = await wait();
      assert.equal(validation.state, 'needs-attention');
      assert.equal(validation.reviewId, undefined);
      const byName = new Map(validation.candidates.map(candidate => [candidate.name, candidate]));
      assert.deepEqual(byName.get('ALPHA')?.issues, [{ code: 'duplicate' }]);
      assert.deepEqual(byName.get('BETA')?.issues, [{ code: 'invalid-quote', field: 'summary' }]);
      // A synthesis requires a verified supporting passage even when it paraphrases the source.
      assert.deepEqual(byName.get('GAMMA')?.issues, [{ code: 'missing-inference-evidence', field: 'summary' }]);
      assert.deepEqual(byName.get('DELTA')?.issues, [
        { code: 'unsupported-value', field: 'setting' }, { code: 'invalid-quote', field: 'summary' },
      ]);
      for (const name of ['BETA', 'GAMMA', 'DELTA']) assert.equal(byName.get(name)?.fields.summary, '');
      assert.equal(byName.get('DELTA')?.fields.setting, '');

      const long = ['OMEGA setting is 4 dB.', 'plain filler '.repeat(800), 'OMEGA summary is stable.'].join('\n\n');
      assert.equal((await api.upload(path, 'long.txt', long)).status, 202);
      const chunked = await wait();
      assert.ok(chunked.totalChunks > 1);
      assert.equal(chunked.completedChunks, chunked.totalChunks);
      assert.equal(chunked.state, 'awaiting-review');
      assert.deepEqual(chunked.candidates[0].fields, { setting: '4 dB', summary: 'stable' });
      assert.equal(chunked.candidates[0].evidence.summary.locator, 'paragraph:3');

      const local = join(root, 'html');
      mkdirSync(local);
      const tls = syntheticMcpCertificate(local);
      const page = '<title>Fixture page</title><nav>ignore this</nav><main><p id="spec">OMEGA setting is 4 dB.</p>' +
        '<p id="detail">OMEGA summary is stable.</p><div hidden>ignore this</div></main>';
      const server = createServer(tls, (_req, res) => res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' }).end(page));
      await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
      const url = 'https://synthetic-bi.invalid/fixture';
      const origin = new URL(url).origin;
      const localTransport = {
        async pin(host: string, allowLocal: boolean) {
          assert.equal(host, 'synthetic-bi.invalid');
          assert.equal(allowLocal, false);
          return '127.0.0.1';
        },
        request: ((target: URL, options: Parameters<typeof request>[1], callback: Parameters<typeof request>[2]) =>
          request(target, { ...options, ca: tls.cert, port: (server.address() as AddressInfo).port,
            checkServerIdentity: (_hostname, certificate) => checkServerIdentity('127.0.0.1', certificate) }, callback)) as typeof request,
      };
      const httpsExtraction = new DocumentExtraction(join(root, 'https-extraction.sqlite'), runtime.knowledge!, () => new Set([origin]),
        (link, origins, signal) => readApprovedPage(link, origins, signal, localTransport));
      try {
        await assert.rejects(readApprovedPage('https://localhost', new Set(['https://localhost']), new AbortController().signal), /受阻/);
        await assert.rejects(readApprovedPage(url, new Set(), new AbortController().signal, localTransport), /未核准/);
        const webChoice = httpsExtraction.choices().find(({ id }) => id === choice.id)!;
        const started = httpsExtraction.start({ url }, webChoice.id, true);
        const fromWeb = await until(async () => {
          const state = httpsExtraction.status(started.id)!;
          return finished(state) ? state : undefined;
        }, 30_000);
        assert.equal(fromWeb.state, 'awaiting-review');
        assert.equal(fromWeb.source.title, 'Fixture page');
        assert.equal(fromWeb.source.url, url);
        assert.ok(Date.parse(fromWeb.source.fetchedAt!));
        assert.equal(fromWeb.candidates[0].evidence.setting.locator, '#spec');
        assert.equal(fromWeb.candidates[0].evidence.summary.locator, '#detail');
        using htmlStore = new DatabaseSync(join(root, 'https-extraction.sqlite'), { readOnly: true });
        assert.doesNotMatch(String(htmlStore.prepare('SELECT projection FROM documents').get()?.projection), /ignore this/);

        const htmlResult = httpsExtraction.start({ ref: 'page.html', bytes: Buffer.from(page) }, webChoice.id, true);
        const localHtml = await until(async () => {
          const state = httpsExtraction.status(htmlResult.id)!;
          return finished(state) ? state : undefined;
        }, 30_000);
        assert.equal(localHtml.state, 'awaiting-review');
        assert.equal(localHtml.candidates[0].evidence.setting.locator, '#spec');
        assert.throws(() => httpsExtraction.originalHTML(localHtml.id), /Original HTML is unavailable/);

        const convertForPreview = async (ref: string, bytes: Buffer) => {
          const run = httpsExtraction.start({ ref, bytes }, webChoice.id, true,
            { mode: 'step', worker: documentWorker, signal: new AbortController().signal });
          const converted = await until(async () => {
            const status = httpsExtraction.status(run.id)!;
            return ['converted', 'failed'].includes(status.state) ? status : undefined;
          });
          assert.equal(converted.state, 'converted');
          return converted;
        };
        const upload = Buffer.from(page);
        const previewable = await convertForPreview('preview.htm', upload);
        assert.equal(previewable.source.originalHTML, true);
        assert.deepEqual(Buffer.from(httpsExtraction.originalHTML(previewable.id).base64, 'base64'), upload);
        const oversized = await convertForPreview('large.html', Buffer.from(page + '<!--' + ' '.repeat(2 * 1024 * 1024) + '-->'));
        assert.equal(oversized.source.originalHTML, undefined);
        assert.equal(oversized.conversion?.extractor, 'html-v6');
        assert.throws(() => httpsExtraction.originalHTML(oversized.id), /Original HTML is unavailable/);
        const withAds = readFileSync('tests/fixtures/knowledge/news-clutter.html');
        const cleaned = await convertForPreview('news.html', withAds);
        assert.equal(cleaned.conversion?.removedBlocks, 13);
        httpsExtraction.configure(webChoice.id, 'convert', { reader: 'auto', removeClutter: false }, []);
        const unfiltered = await convertForPreview('news.html', withAds);
        assert.equal(unfiltered.conversion?.removedBlocks, 0);
        assert.notEqual(unfiltered.source.documentId, cleaned.source.documentId);
        assert.match(httpsExtraction.conversionMarkdown(unfiltered.id).markdown, /Newsletter signup/);
        httpsExtraction.configure(webChoice.id, 'convert', { reader: 'auto' }, []);

        const scanned = httpsExtraction.start({ ref: 'scan.pdf', bytes: pdf(['q BI /W 1 /H 1 /BPC 8 /CS /G /F /AHx ID 00> EI Q']) },
          webChoice.id, true);
        const unreadable = await until(async () => {
          const state = httpsExtraction.status(scanned.id)!;
          return finished(state) ? state : undefined;
        }, 30_000);
        assert.equal(unreadable.state, 'failed');
        assert.equal(unreadable.issue, 'ocr');
      } finally {
        await httpsExtraction.close();
        server.closeAllConnections();
        await new Promise<void>(resolve => server.close(() => resolve()));
      }
    } finally { await adapter.close(); }
  } finally { await runtime.stop(); }
});
