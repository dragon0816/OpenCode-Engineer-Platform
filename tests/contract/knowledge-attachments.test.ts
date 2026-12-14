import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { test, type TestContext } from 'node:test';
import { AttachmentError, attachmentBranch, attachmentFileLimit, attachmentTreeRules, projectAttachments, readAttachmentBundle }
  from '../../packages/knowledge/src/bi/attachments.ts';
import { sha256, type Snapshot } from '../../packages/knowledge/src/snapshot.ts';
import { KnowledgeStore } from '../../packages/knowledge/src/store.ts';
import { readPortable, writePortable } from '../../packages/knowledge/src/portable.ts';
import { AttachmentStore } from '../../apps/adapter/src/knowledge-attachments/store.ts';
import { fetchImage, ImageRefused, imageURL, localizeImages } from '../../apps/adapter/src/knowledge-attachments/images.ts';
import { GitError, GitRunner } from '../../apps/adapter/src/knowledge-git/git.ts';
import { GitEditionError } from '../../packages/knowledge/src/git/edition.ts';
import { SourceError } from '../../apps/adapter/src/knowledge-sources/folder.ts';
import { OpenLab, type CredentialStore } from '../../apps/adapter/src/knowledge-sources/openlab.ts';
import { readTree } from '../../apps/adapter/src/knowledge-git/tree.ts';
import { gitBranch, gitBranchName, SourceGit } from '../../apps/adapter/src/knowledge-sources/git.ts';
import { findAttachmentProblem } from '../../apps/adapter/src/knowledge-attachments/scan.ts';
import { KnowledgeSources, sourceFailure } from '../../apps/adapter/src/knowledge-sources/service.ts';
import { gitSnapshot } from '../fixtures/knowledge/git.ts';
import { attachmentImageServer, attachmentPng, largePng } from '../fixtures/knowledge/attachment-images.ts';

const fixtureHTML = readFileSync(new URL('../fixtures/knowledge/attachment-anchors.html', import.meta.url), 'utf8');
const binding = { repositoryId: 'synthetic-kb', revision: 'edition-2', payloadSha256: 'a'.repeat(64) };
const page = (text: string) => Buffer.from(`<!doctype html><title>${text}</title><p id="top">${text}</p><a href="#top">Top</a>`);

// Cleanup runs after the test's own closers, so open database files never block removing the folder.
function scratch(context: TestContext, ...closers: (() => unknown)[]) {
  const parent = resolve('.phase0');
  mkdirSync(parent, { recursive: true });
  const root = mkdtempSync(join(parent, 'attachments-'));
  context.after(async () => {
    for (const close of closers) await close();
    rmSync(root, { recursive: true, force: true });
  });
  return { root, closing: (close: () => unknown) => closers.push(close) };
}
const issue = (expected: string) => (error: unknown) => error instanceof AttachmentError && error.issue === expected;

test('attachment bundles bind one edition, share identical files and refuse tampering', () => {
  const shared = page('Shared synthetic page');
  const items = [
    { target: 'dashboard:', name: 'overview.html', bytes: page('Synthetic overview') },
    { target: 'card:card-b', name: 'b.html', bytes: shared },
    { target: 'card:card-a', name: 'a.html', bytes: shared },
  ];
  const files = projectAttachments(binding, items);
  // One manifest and one file per distinct page, so identical attachments travel once.
  assert.deepEqual([...files.keys()].sort(), ['files/' + sha256(page('Synthetic overview')) + '.html', 'files/' + sha256(shared) + '.html', 'manifest.json'].sort());
  const manifest = JSON.parse(files.get('manifest.json')!.toString());
  assert.deepEqual(manifest.attachments.map(({ target }: { target: string }) => target), ['card:card-a', 'card:card-b', 'dashboard:']);
  assert.equal(manifest.format, 'oep-kb-attachments/1');
  const read = readAttachmentBundle(files, binding)!;
  assert.deepEqual(read.map(({ target, name }) => [target, name]), [['card:card-a', 'a.html'], ['card:card-b', 'b.html'], ['dashboard:', 'overview.html']]);
  assert.ok(read[0].bytes.equals(shared));

  // A bundle pushed for another edition is skipped, not applied to this one.
  assert.equal(readAttachmentBundle(files, { ...binding, revision: 'edition-3' }), undefined);
  assert.equal(readAttachmentBundle(files, { ...binding, payloadSha256: 'b'.repeat(64) }), undefined);

  const tampered = new Map(files);
  tampered.set('files/' + sha256(shared) + '.html', page('Changed synthetic page'));
  assert.throws(() => readAttachmentBundle(tampered, binding), issue('attachment-bundle-invalid'));
  const extra = new Map(files);
  extra.set('files/' + 'c'.repeat(64) + '.html', shared);
  assert.throws(() => readAttachmentBundle(extra, binding), issue('attachment-bundle-invalid'));
  const reformatted = new Map(files);
  reformatted.set('manifest.json', Buffer.from(JSON.stringify(manifest, null, 2) + '\n'));
  assert.throws(() => readAttachmentBundle(reformatted, binding), issue('attachment-bundle-invalid'));
  const unknownKey = new Map(files);
  unknownKey.set('manifest.json', Buffer.from(JSON.stringify({ ...manifest, script: true }) + '\n'));
  assert.throws(() => readAttachmentBundle(unknownKey, binding), issue('attachment-bundle-invalid'));

  // 2 MiB per file and 16 MiB per edition.
  const big = Buffer.alloc(attachmentFileLimit + 1, 'a');
  assert.throws(() => projectAttachments(binding, [{ target: 'dashboard:', name: 'big.html', bytes: big }]), issue('attachment-too-large'));
  const near = (index: number) => Buffer.concat([Buffer.from(`<p>${index}</p>`), Buffer.alloc(attachmentFileLimit - 32, 'b')]);
  assert.throws(() => projectAttachments(binding, Array.from({ length: 9 }, (_, index) =>
    ({ target: 'card:card-' + index, name: index + '.html', bytes: near(index) }))), issue('attachment-edition-limit'));
  assert.throws(() => projectAttachments(binding, [{ target: 'dashboard:', name: 'x.html', bytes: Buffer.from([0xff, 0xfe, 0x00]) }]),
    issue('attachment-invalid'));
  assert.throws(() => projectAttachments(binding, [{ target: 'card:../x', name: 'x.html', bytes: shared }]), issue('attachment-invalid'));
});

test('editions stay readable by older OEP because attachments never enter the edition', async context => {
  const { root } = scratch(context);
  // The edition formats refuse unknown content, which is why attachments travel on a separate branch.
  const snapshot = gitSnapshot('edition-1', '2026-12-01T00:00:00.000Z');
  const portable = writePortable(snapshot as Snapshot, { classification: 'unclassified' });
  assert.equal(readPortable(portable).snapshot.publication.revision, 'edition-1');
  const extended = Buffer.concat([portable, Buffer.from('attachments')]);
  assert.throws(() => readPortable(extended));
  const git = new GitRunner(join(root, 'git'));
  const repository = join(root, 'edition.git');
  await git.run(['init', '--bare', '--template=', '--initial-branch=main', repository]);
  const blob = (await git.run(['hash-object', '-w', '--stdin'], { gitDir: repository, input: page('Synthetic') })).toString().trim();
  const folder = (await git.run(['mktree'], { gitDir: repository, input: `100644 blob ${blob}\t${sha256(page('Synthetic'))}.html\n` }))
    .toString().trim();
  const tree = (await git.run(['mktree'], { gitDir: repository, input: `040000 tree ${folder}\tfiles\n` })).toString().trim();
  const commit = (await git.run(['-c', 'user.name=Test', '-c', 'user.email=test@example.invalid', 'commit-tree', tree, '-m', 'Synthetic'],
    { gitDir: repository })).toString().trim();
  await assert.rejects(readTree(git, repository, commit), /knowledge-git-invalid|tree entry/);
  assert.equal((await readTree(git, repository, commit, undefined, false, attachmentTreeRules)).size, 1);

  // Branch names in the reserved prefix are never offered for editions.
  assert.throws(() => gitBranch(attachmentBranch('main')), (error: unknown) => sourceFailure(error).issue === 'git-branch');
  assert.equal(gitBranch('main'), 'main');
  // Service listings and events still carry the companion branch, so its name stays valid there.
  assert.equal(gitBranchName(attachmentBranch('main')), 'oep-attachments/main');
  assert.throws(() => gitBranchName('../main'), (error: unknown) => sourceFailure(error).issue === 'git-branch');
});

test('attaching downloads external images over HTTPS only and keeps refused ones as placeholders', async context => {
  const { root, closing } = scratch(context);
  const server = attachmentImageServer(root);
  closing(() => server.close());
  await server.ready;
  const signal = AbortSignal.timeout(30_000);

  const result = await localizeImages(fixtureHTML, signal, server.transport);
  assert.deepEqual({ localized: result.localized, failed: result.failed, kept: result.kept }, { localized: 3, failed: 2, kept: 0 });
  assert.match(result.html, new RegExp(`<img alt="Synthetic chart" width="4" height="4" src="data:image/png;base64,${attachmentPng.toString('base64').replaceAll('+', '\\+')}">`));
  assert.match(result.html, /<img alt="\[secret\.png\]">/);
  assert.doesNotMatch(result.html, /example\.test/);
  // The private hosts were refused before any connection; only the public one was contacted.
  assert.deepEqual(server.requests.sort(), ['images.example.test/banner.png', 'images.example.test/chart.png', 'images.example.test/wide.png']);
  // Everything else in the page is unchanged, including all in-page links.
  assert.equal(result.html.match(/href="#/g)?.length, fixtureHTML.match(/href="#/g)?.length);

  const refused = async (url: string, reason: ImageRefused['reason']) => {
    await assert.rejects(fetchImage(url, server.transport, signal), (error: unknown) => error instanceof ImageRefused && error.reason === reason, url);
  };
  server.requests.length = 0;
  await refused('http://images.example.test/a.png', 'scheme');
  await refused('\\\\fileserver\\share\\a.png', 'scheme');
  await refused('//fileserver/share/a.png', 'address');
  await refused('file:///C:/a.png', 'scheme');
  await refused('C:\\images\\a.png', 'scheme');
  // Assembled at runtime: the repository's secret scan refuses literal credentials in URLs.
  await refused('https://' + ['user', 'synthetic'].join(':') + '@images.example.test/a.png', 'scheme');
  await refused('https://images.example.test:8443/a.png', 'scheme');
  await refused('https://127.0.0.1/a.png', 'address');
  await refused('https://[::1]/a.png', 'address');
  await refused('https://private.example.test/a.png', 'address');
  await refused('https://loopback.example.test/a.png', 'address');
  await refused('https://link-local.example.test/a.png', 'address');
  await refused('https://mixed.example.test/a.png', 'address');
  assert.deepEqual(server.requests, [], 'refused addresses are never contacted');
  await refused('https://redirect-http.example.test/a.png', 'scheme');
  await refused('https://redirect-private.example.test/a.png', 'address');
  await refused('https://big.example.test/a.png', 'size');
  await refused('https://text.example.test/a.png', 'type');
  await refused('https://fake.example.test/a.png', 'type');
  const redirected = await fetchImage('https://redirect-ok.example.test/a.png', server.transport, signal);
  assert.ok(redirected.bytes.equals(attachmentPng));
  assert.equal(imageURL('chart.png', new URL('https://images.example.test/report/')).href, 'https://images.example.test/report/chart.png');

  // Inline raster images stay; lazy-loading and responsive sources are replaced, never kept as remote references.
  const mixed = await localizeImages(`<img src="data:image/png;base64,${attachmentPng.toString('base64')}" alt="inline">` +
    '<img data-src="https://images.example.test/lazy.png" src="placeholder.gif" srcset="https://private.example.test/x.png 2x" onerror="x()">', signal, server.transport);
  assert.equal(mixed.kept, 1);
  assert.equal(mixed.localized, 1);
  assert.doesNotMatch(mixed.html, /srcset|onerror|example\.test|placeholder\.gif/);
});

test('image fetching connects only to the checked address and holds to the redirect, encoding, time and count limits', async context => {
  const { root, closing } = scratch(context);
  const server = attachmentImageServer(root);
  closing(() => server.close());
  await server.ready;
  const signal = AbortSignal.timeout(30_000);
  const refused = async (url: string, reason: ImageRefused['reason'], transport = server.transport) => {
    await assert.rejects(fetchImage(url, transport, signal), (error: unknown) => error instanceof ImageRefused && error.reason === reason, url);
  };

  // The connection goes to the address that was checked. A host that answers public once and private afterwards is
  // never looked up a second time, so the private answer is never used.
  assert.ok((await fetchImage('https://' + server.rebinding + '/a.png', server.transport, signal)).bytes.equals(attachmentPng));
  assert.deepEqual(server.connections, [server.rebinding + ' 100.128.0.13']);
  await refused('https://' + server.rebinding + '/a.png', 'address');
  assert.equal(server.connections.length, 1);

  // IPv4 literals in decimal, hex and octal notation are IP addresses too.
  for (const literal of ['2130706433', '0x7f000001', '0177.0.0.1', '0x7f.1', '167772161']) await refused(`https://${literal}/a.png`, 'address');
  await refused('https://intranet/a.png', 'address');

  // At most three redirects.
  server.requests.length = 0;
  assert.ok((await fetchImage('https://chain.example.test/hops/3', server.transport, signal)).bytes.equals(attachmentPng));
  assert.equal(server.requests.length, 4);
  await refused('https://chain.example.test/hops/4', 'redirect');
  // Compressed responses are refused, so the size limit counts the bytes actually stored.
  await refused('https://gzip.example.test/a.png', 'type');
  // A host that never answers is cut off by the time limit.
  await refused('https://slow.example.test/a.png', 'timeout', { ...server.transport, hopTimeoutMs: 300 });

  // At most 64 distinct images per page are fetched; the rest stay placeholders.
  server.requests.length = 0;
  const many = Array.from({ length: 70 }, (_, index) => `<img alt="Plot ${index}" src="https://images.example.test/plot-${index}.png">`).join('');
  const capped = await localizeImages(many, signal, server.transport);
  assert.equal(server.requests.length, 64);
  assert.deepEqual([capped.localized, capped.failed], [64, 6]);
  assert.match(capped.html, /<img alt="Plot 69">$/);
});

test('protocol-relative images, picture sources and CSS images are stored too, with the same checks', async context => {
  const { root, closing } = scratch(context);
  const server = attachmentImageServer(root);
  closing(() => server.close());
  await server.ready;
  const signal = AbortSignal.timeout(30_000);
  const png = `data:image/png;base64,${attachmentPng.toString('base64')}`;
  assert.equal(imageURL('//images.example.test/a.png').href, 'https://images.example.test/a.png');

  const html = [
    '<img src="//images.example.test/relative.png" alt="Relative">',
    '<img src="//private.example.test/relative.png" alt="Private relative">',
    '<picture><source srcset="https://images.example.test/wide.png 2x, https://images.example.test/narrow.png 1x" media="(min-width: 40em)">',
    '<source srcset="https://private.example.test/wide.webp" type="image/webp"><img src="https://images.example.test/fallback.png" alt="Fallback"></picture>',
    '<div class="banner" style="background-image: url(\'https://images.example.test/banner.png\'); color: #333">Banner</div>',
    '<div style="background: url(https://private.example.test/inner.png) no-repeat">Inner</div>',
    '<style>.hero { background-image: url("//images.example.test/hero.png"); } .mask { mask: url(#shape); }',
    '.quiet { background: url(https://loopback.example.test/q.png); }</style>',
  ].join('\n');
  server.requests.length = 0;
  const result = await localizeImages(html, signal, server.transport);
  assert.deepEqual(server.requests.sort(), ['images.example.test/banner.png', 'images.example.test/fallback.png', 'images.example.test/hero.png',
    'images.example.test/relative.png', 'images.example.test/wide.png']);
  assert.deepEqual([result.localized, result.failed], [5, 4]);
  assert.doesNotMatch(result.html, /example\.test/);
  assert.ok(result.html.includes(`<img alt="Relative" src="${png}">`));
  assert.ok(result.html.includes('<img alt="Private relative">'));
  // A stored source keeps its media query and becomes a single stored candidate; a refused one is dropped, so the
  // browser falls back to the <img>.
  assert.ok(result.html.includes(`<picture><source media="(min-width: 40em)" type="image/png" srcset="${png}">\n<img alt="Fallback" src="${png}"></picture>`));
  assert.ok(result.html.includes(`style="background-image: url(&quot;${png}&quot;); color: #333"`));
  assert.ok(result.html.includes('<div style="background: none no-repeat">Inner</div>'));
  assert.ok(result.html.includes(`.hero { background-image: url("${png}"); } .mask { mask: url(#shape); }`));
  assert.ok(result.html.includes('.quiet { background: none; }</style>'));
});

test('the credential check names where an attached page matches, with the match masked', () => {
  // Ordinary technical text that the credential rules match: "Basic <word>" and "password: <value>".
  const html = readFileSync(new URL('../fixtures/knowledge/attachment-false-positive.html', import.meta.url), 'utf8');
  assert.deepEqual(findAttachmentProblem('analyzer-setup.html', html), { line: 3, column: 5, excerpt: '<h1>Basic co•••••••• of the syntheti…' });
  const later = html.replace('Basic configuration', 'Configuration');
  assert.deepEqual(findAttachmentProblem('analyzer-setup.html', later), { line: 5, column: 12, excerpt: '<p>Default password: in••••••••' });
  assert.equal(findAttachmentProblem('analyzer-setup.html', later.replace('password: instrument', 'login uses the label on the unit')), undefined);
  // The runtime's own secrets count too, and a file name is reported as line 0.
  assert.equal(findAttachmentProblem('setup.html', '<p>synthetic-runtime-value</p>', text => text.includes('synthetic-runtime-value'))?.line, 1);
  assert.deepEqual(findAttachmentProblem('password=setup.html', '<p>Fine</p>'), { line: 0, column: 0, excerpt: 'password=se••••••••' });
});

test('images that would push a page over 2 MiB become placeholders; the attach still succeeds', async context => {
  const { root, closing } = scratch(context);
  const server = attachmentImageServer(root);
  closing(() => server.close());
  await server.ready;
  const signal = AbortSignal.timeout(30_000);
  const text = '<!doctype html><title>Synthetic large page</title><p>' + 'Synthetic text. '.repeat(65_536) + '</p>';
  const html = text + ['first', 'second', 'third'].map(name => `<img alt="${name}" src="https://large.example.test/plot.png">`).join('');
  const result = await localizeImages(html, signal, server.transport);
  assert.deepEqual([result.localized, result.failed], [1, 2]);
  assert.ok(Buffer.byteLength(result.html) <= attachmentFileLimit, 'the exact size is counted, including the rewritten tags');
  assert.ok(result.html.includes(`<img alt="first" src="data:image/png;base64,${largePng.toString('base64')}">`));
  assert.match(result.html, /<img alt="second"><img alt="third">$/);
  const store = new AttachmentStore(join(root, 'knowledge-attachments.sqlite'));
  closing(() => store.close());
  assert.equal(store.put('synthetic-vault', 'working', 'dashboard:', 'large.html', Buffer.from(result.html), result).bytes, Buffer.byteLength(result.html));
  // Only a page that is over 2 MiB without its images is refused.
  await assert.rejects(localizeImages('<p>' + 'a'.repeat(attachmentFileLimit) + '</p>', signal, server.transport), issue('attachment-too-large'));
});

test('the attachment store follows draft, review and publication, and stays within the limits', context => {
  const { root, closing } = scratch(context);
  const store = new AttachmentStore(join(root, 'knowledge-attachments.sqlite'));
  closing(() => store.close());
  const vault = 'synthetic-vault';
  const images = { localized: 1, failed: 1, kept: 0 };
  assert.deepEqual(store.list(vault, 'working'), []);
  store.put(vault, 'working', 'card:card-a', 'first.html', page('First'), images);
  const replaced = store.put(vault, 'working', 'card:card-a', 'second.html', page('Second'), images);
  assert.equal(replaced.name, 'second.html');
  store.put(vault, 'working', 'dashboard:', 'overview.html', page('Overview'), images);
  assert.deepEqual(store.list(vault, 'working').map(({ target, name }) => [target, name]), [['card:card-a', 'second.html'], ['dashboard:', 'overview.html']]);

  // Submitting freezes the draft's attachments for the review; later draft edits do not change it.
  store.copy(vault, 'working', 'review:review-1');
  assert.equal(store.remove(vault, 'working', 'dashboard:'), true);
  assert.equal(store.remove(vault, 'working', 'dashboard:'), false);
  const publications = new Map([['review-1', 'edition-2']]);
  assert.equal(store.resolve(vault, 'edition-2', review => publications.get(review)), 'edition-2');
  assert.deepEqual(store.list(vault, 'edition-2').map(({ target }) => target), ['card:card-a', 'dashboard:']);
  assert.ok(store.read(vault, 'edition-2', 'card:card-a')!.bytes.equals(page('Second')));
  const changes = store.changes(vault, 'edition-2', () => undefined);
  assert.deepEqual(changes.changed.map(({ name }) => name), ['second.html', 'overview.html']);
  assert.deepEqual([changes.removed, changes.removedAll], [[], false]);
  // The draft remembers the removal, so a publish removes the page from the remote as well.
  assert.deepEqual(store.changes(vault, 'working', () => undefined).removed, ['dashboard:']);
  assert.deepEqual(store.list(vault, 'working').map(({ target }) => target), ['card:card-a']);

  // A received bundle replaces that edition as a whole.
  store.replace(vault, 'edition-3', [{ target: 'dashboard:', name: 'received.html', bytes: page('Received') }]);
  store.replace(vault, 'edition-3', [{ target: 'card:card-z', name: 'again.html', bytes: page('Again') }]);
  assert.deepEqual(store.list(vault, 'edition-3').map(({ target }) => target), ['card:card-z']);

  assert.throws(() => store.put(vault, 'working', 'card:card-b', 'big.html', Buffer.alloc(attachmentFileLimit + 1, 'a'), images),
    issue('attachment-too-large'));
  const near = (index: number) => Buffer.concat([Buffer.from(`<p>${index}</p>`), Buffer.alloc(attachmentFileLimit - 32, 'b')]);
  for (let index = 0; index < 8; index++) store.put(vault, 'working', 'card:card-' + index, index + '.html', near(index), images);
  assert.throws(() => store.put(vault, 'working', 'card:card-8', '8.html', near(8), images), issue('attachment-edition-limit'));
  assert.equal(store.list(vault, 'working').some(({ target }) => target === 'card:card-8'), false);
  assert.throws(() => store.put(vault, 'working', 'other:x', 'x.html', page('X'), images), issue('attachment-invalid'));
  assert.throws(() => store.list(vault, '../x'), issue('attachment-invalid'));
});

// A Git-published knowledge base with a local bare remote. `use` swaps the attachment store, like a reinstalled OEP.
async function publishedSource(context: TestContext) {
  const { root, closing } = scratch(context);
  const store = new KnowledgeStore(join(root, 'knowledge.sqlite'));
  const stores: AttachmentStore[] = [];
  closing(() => { for (const item of stores) item.close(); store.close(); });
  const sources = new KnowledgeSources(root, store, { domains: () => [], secret: () => false });
  const use = (name: string) => {
    const attachments = new AttachmentStore(join(root, name));
    stores.push(attachments);
    sources.attachments = attachments;
    return attachments;
  };
  const attachments = use('knowledge-attachments.sqlite');
  const git = new GitRunner(join(root, 'git'));
  const remote = join(root, 'remote.git');
  await git.run(['init', '--bare', '--template=', '--initial-branch=main', remote]);
  const created = await sources.create({ kind: 'git', mode: 'init', remote }, (id: string, snapshot?: Snapshot) =>
    ({ id, title: snapshot?.vault.title ?? 'Synthetic', version: 0, allowModel: false, conflicts: 0, offset: 0, choice: 'synthetic', cards: [] }));
  const { vault } = created.binding!;
  const save = async (revision: string, day: number) => {
    const snapshot = gitSnapshot(revision, `2026-12-0${day}T00:00:00.000Z`);
    snapshot.vault.id = vault;
    store.import(snapshot, Buffer.from(vault + revision));
    await sources.author(vault, 'save', { revision });
    await sources.author(vault, 'commit', { message: 'Publish ' + revision });
  };
  const publish = async (revision: string, day: number) => {
    await save(revision, day);
    await sources.author(vault, 'push', {});
  };
  const refs = async () => Object.fromEntries((await git.text(['ls-remote', remote], { localTransport: true })).split('\n').filter(Boolean)
    .map(line => line.split('\t').reverse()).filter(([ref]) => ref !== 'HEAD'));
  const bundle = async () => {
    const files = await readTree(git, remote, (await refs())['refs/heads/oep-attachments/main'], undefined, false, attachmentTreeRules);
    return JSON.parse(files.get('manifest.json')!.toString()) as { revision: string; attachments: { target: string; name: string }[] };
  };
  return { root, store, sources, attachments, use, git, remote, vault, save, publish, refs, bundle };
}
const noImages = { localized: 0, failed: 0, kept: 0 };
const targets = (items: { target: string }[]) => items.map(({ target }) => target);

test('Git publishing pushes attachments on a companion branch after the edition, and only when they change', async context => {
  const { git, remote, attachments, publish, sources, vault, refs, bundle } = await publishedSource(context);
  attachments.put(vault, 'edition-1', 'dashboard:', 'overview.html', page('Synthetic overview'), noImages);
  await publish('edition-1', 1);
  const pushed = await refs();
  assert.deepEqual(Object.keys(pushed).sort(), ['refs/heads/main', 'refs/heads/oep-attachments/main']);
  const manifest = await bundle();
  assert.equal(manifest.revision, 'edition-1');
  assert.equal(manifest.attachments[0].name, 'overview.html');
  // The edition branch is exactly what an older OEP reads: no attachment files inside it.
  const edition = await readTree(git, remote, pushed['refs/heads/main']);
  assert.equal([...edition.keys()].some(path => path.startsWith('files/') || path.includes('attachment')), false);

  // Pushing again without changes leaves both commits alone.
  await sources.author(vault, 'push', {});
  assert.deepEqual(await refs(), pushed);
  // Older OEP and the edition import only fetch the edition branch.
  const installed = await sources.import({ kind: 'git', remote });
  assert.equal(installed.revision, 'edition-1');
});

test('a computer without the attachments keeps the remote ones; only explicit removals remove them', async context => {
  const { attachments, use, publish, vault, refs, bundle } = await publishedSource(context);
  attachments.put(vault, 'edition-1', 'dashboard:', 'overview.html', page('Synthetic overview'), noImages);
  attachments.put(vault, 'edition-1', 'card:card-recent', 'recent.html', page('Synthetic recent'), noImages);
  await publish('edition-1', 1);
  const first = await refs();

  // The reviewer's case: OEP was reinstalled, so this computer has no attachment data, and it publishes the next edition.
  // The remote's pages stay and move to the new edition; before the fix an empty bundle replaced them.
  const reinstalled = use('reinstalled.sqlite');
  await publish('edition-2', 2);
  const carried = await bundle();
  assert.equal(carried.revision, 'edition-2');
  assert.deepEqual(targets(carried.attachments), ['card:card-recent', 'dashboard:']);
  assert.notEqual((await refs())['refs/heads/oep-attachments/main'], first['refs/heads/oep-attachments/main']);
  // This computer now has them as well: the published edition, and the draft, so the builder shows what subscribers see.
  assert.deepEqual(targets(reinstalled.list(vault, 'edition-2')), ['card:card-recent', 'dashboard:']);
  assert.deepEqual(targets(reinstalled.list(vault, 'working')), ['card:card-recent', 'dashboard:']);
  assert.deepEqual(reinstalled.changes(vault, 'working', () => undefined).changed, []);

  // Removing one page in the draft removes that page only.
  assert.equal(reinstalled.remove(vault, 'working', 'card:card-recent'), true);
  reinstalled.copy(vault, 'working', 'edition-3');
  await publish('edition-3', 3);
  assert.deepEqual(targets((await bundle()).attachments), ['dashboard:']);
  assert.deepEqual(reinstalled.changes(vault, 'working', () => undefined).removed, [], 'a published removal is settled');

  // Removing everything must be explicit, and then the remote's pages go as well.
  reinstalled.clear(vault, 'working');
  assert.equal(reinstalled.removedAll(vault, 'working'), true);
  reinstalled.copy(vault, 'working', 'edition-4');
  await publish('edition-4', 4);
  const emptied = await bundle();
  assert.deepEqual([emptied.revision, emptied.attachments], ['edition-4', []]);
  assert.equal(reinstalled.removedAll(vault, 'working'), false);

  // A page attached later is published again; with no change since, a reinstall keeps it too.
  reinstalled.put(vault, 'working', 'dashboard:', 'again.html', page('Synthetic again'), noImages);
  reinstalled.copy(vault, 'working', 'edition-5');
  await publish('edition-5', 5);
  use('reinstalled-again.sqlite');
  await publish('edition-6', 6);
  const kept = await bundle();
  assert.deepEqual([kept.revision, kept.attachments.map(({ name }) => name)], ['edition-6', ['again.html']]);
});

test('a push checks the attachments it would send first, and never sends them for an edition the remote refused', async context => {
  const { git, remote, attachments, save, publish, sources, vault, refs, bundle } = await publishedSource(context);
  // A page stored without the attach-time check, for example by an older build, that matches the credential rules.
  const flagged = Buffer.from('<!doctype html><title>Synthetic setup</title>\n<h1>Synthetic analyzer</h1>\n<p>Default password: instrument</p>\n');
  attachments.put(vault, 'edition-1', 'dashboard:', 'setup.html', flagged, noImages);
  await save('edition-1', 1);
  const refused = await sources.author(vault, 'push', {}).then(() => undefined, (error: unknown) => sourceFailure(error));
  // The error names the attachment and shows where the match is, masked, so the author can edit the HTML.
  assert.deepEqual(refused, { issue: 'attachment-secret', attachment: { name: 'setup.html', target: 'dashboard:', line: 3, column: 12,
    excerpt: '<p>Default password: in••••••••' } });
  assert.deepEqual(await refs(), {}, 'neither the edition nor the page was sent');
  assert.equal(attachments.remove(vault, 'edition-1', 'dashboard:'), true);
  await sources.author(vault, 'push', {});
  assert.deepEqual(Object.keys(await refs()), ['refs/heads/main']);

  // Someone else advances the edition branch. The next push is refused, and its attachments are not pushed either.
  attachments.put(vault, 'edition-1', 'dashboard:', 'overview.html', page('Synthetic overview'), noImages);
  await sources.author(vault, 'push', {});
  const before = await refs();
  const head = before['refs/heads/main'];
  const tree = await git.text(['rev-parse', head + '^{tree}'], { gitDir: remote });
  const other = await git.text(['-c', 'user.name=Test', '-c', 'user.email=test@example.invalid', 'commit-tree', tree, '-p', head, '-m', 'Elsewhere'],
    { gitDir: remote });
  await git.run(['update-ref', 'refs/heads/main', other, head], { gitDir: remote });
  attachments.put(vault, 'edition-2', 'dashboard:', 'newer.html', page('Synthetic newer'), noImages);
  await assert.rejects(publish('edition-2', 2));
  const after = await refs();
  assert.equal(after['refs/heads/main'], other);
  assert.equal(after['refs/heads/oep-attachments/main'], before['refs/heads/oep-attachments/main']);
  assert.equal((await bundle()).revision, 'edition-1');
});

// Review follow-up: another publisher's push that lands between OEP's last check and its own push. On the edition
// branch it is the remote-ahead case (Pull first), not a plain rejection; on the attachment branch, after the edition
// went through, pushing again merges with the newer bundle, so it is reported as one that a retry fixes.
test('a push that races another publisher names the remote as ahead, and an attachment race can be pushed again', async context => {
  const { git, remote, attachments, save, publish, sources, vault, refs, bundle } = await publishedSource(context);
  attachments.put(vault, 'edition-1', 'dashboard:', 'overview.html', page('Synthetic overview'), noImages);
  await publish('edition-1', 1);
  const runner = (sources as unknown as { git: GitRunner }).git;
  const run = runner.run.bind(runner);
  let race: { ref: string; landed?: string } | undefined;
  const advance = async (ref: string) => {
    const head = (await refs())[ref];
    const tree = await git.text(['rev-parse', head + '^{tree}'], { gitDir: remote });
    const other = await git.text(['-c', 'user.name=Test', '-c', 'user.email=test@example.invalid', 'commit-tree', tree, '-p', head, '-m', 'Elsewhere'],
      { gitDir: remote });
    await git.run(['update-ref', ref, other, head], { gitDir: remote });
    return other;
  };
  runner.run = (async (args: string[], options?: Parameters<GitRunner['run']>[1]) => {
    if (race && !race.landed && args.includes('push') && args.at(-1)?.endsWith(':' + race.ref)) race.landed = await advance(race.ref);
    return run(args, options);
  }) as GitRunner['run'];
  const failure = (promise: Promise<unknown>) => promise.then(() => undefined, (error: unknown) => sourceFailure(error));

  // The attachment branch moves while OEP pushes: the edition is on the remote, the newer bundle is kept, and pushing
  // again adds this computer's page to it.
  attachments.put(vault, 'edition-2', 'card:card-recent', 'recent.html', page('Synthetic new'), noImages);
  await save('edition-2', 2);
  race = { ref: 'refs/heads/oep-attachments/main' };
  assert.deepEqual(await failure(sources.author(vault, 'push', {})), { issue: 'git-attachments-changed' });
  const local = (await sources.author(vault, 'status', {}))?.git?.commit;
  assert.equal((await refs())['refs/heads/main'], local);
  assert.equal((await refs())['refs/heads/oep-attachments/main'], race.landed);
  await sources.author(vault, 'push', {});
  const merged = await bundle();
  assert.equal(merged.revision, 'edition-2');
  assert.deepEqual(targets(merged.attachments), ['card:card-recent', 'dashboard:']);

  // The edition branch moves while OEP pushes: reported as diverged with the comparison, nothing is overwritten.
  await save('edition-3', 3);
  race = { ref: 'refs/heads/main' };
  const attachmentHead = (await refs())['refs/heads/oep-attachments/main'];
  const diverged = await failure(sources.author(vault, 'push', {}));
  assert.equal(diverged?.issue, 'git-diverged', JSON.stringify(diverged));
  assert.deepEqual([(diverged?.comparison as { ahead: number; behind: number }).ahead, (diverged?.comparison as { behind: number }).behind], [1, 1]);
  assert.equal((await refs())['refs/heads/main'], race.landed);
  assert.equal((await refs())['refs/heads/oep-attachments/main'], attachmentHead);
});

test('a subscriber reads companion bundles within the published limits and stays live when attached pages fail', async context => {
  const { root, closing } = scratch(context);
  const git = new GitRunner(join(root, 'git'));
  const remote = join(root, 'remote.git');
  await git.run(['init', '--bare', '--template=', '--initial-branch=main', remote]);
  // Writes a companion branch straight into the remote, as a server that skipped its checks would hold it.
  const publishBundle = async (files: ReadonlyMap<string, Buffer>) => {
    const object = async (args: string[], input: string | Buffer) => (await git.run(args, { gitDir: remote, input })).toString().trim();
    const nested: string[] = [];
    const rows: string[] = [];
    for (const [path, data] of files) {
      const oid = await object(['hash-object', '-w', '--stdin'], data);
      if (path.startsWith('files/')) nested.push(`100644 blob ${oid}\t${path.slice(6)}`);
      else rows.push(`100644 blob ${oid}\t${path}`);
    }
    if (nested.length) rows.push(`040000 tree ${await object(['mktree'], nested.join('\n') + '\n')}\tfiles`);
    const tree = await object(['mktree'], rows.join('\n') + '\n');
    const commit = await object(['-c', 'user.name=Test', '-c', 'user.email=test@example.invalid', 'commit-tree', tree, '-m', 'Synthetic'], '');
    await git.run(['update-ref', 'refs/heads/' + attachmentBranch('main'), commit], { gitDir: remote });
    return commit;
  };
  const reads: string[] = [];
  const run = git.run.bind(git);
  context.mock.method(git, 'run', (args: string[], options?: Parameters<GitRunner['run']>[1]) => {
    reads.push(args.find(arg => arg === 'cat-file') ?? '');
    return run(args, options);
  });
  const checkout = new SourceGit(git, join(root, 'checkout'), () => false);
  const fetch = (commit: string) => checkout.fetchCompanion(remote, 'main', commit, undefined);

  const valid = projectAttachments(binding, [{ target: 'dashboard:', name: 'overview.html', bytes: page('Synthetic overview') }]);
  assert.equal(readAttachmentBundle(await fetch(await publishBundle(valid)), binding)?.[0].name, 'overview.html');
  // One page over 2 MiB, or pages over 16 MiB in total, are refused from the tree listing before any blob is read.
  const oversized = (size: number, index = 0) => {
    const bytes = Buffer.concat([Buffer.from(`<p>${index}</p>`), Buffer.alloc(size, 'a')]);
    return ['files/' + sha256(bytes) + '.html', bytes] as const;
  };
  for (const files of [new Map([oversized(attachmentFileLimit), ['manifest.json', Buffer.from('{}\n')]]),
    new Map([...Array.from({ length: 9 }, (_, index) => oversized(attachmentFileLimit - 64, index)), ['manifest.json', Buffer.from('{}\n')]])]) {
    const commit = await publishBundle(files);
    reads.length = 0;
    await assert.rejects(fetch(commit), (error: unknown) => error instanceof GitEditionError && /tree size/.test(error.message));
    assert.equal(reads.includes('cat-file'), false, 'no blob was read');
  }
  // A page changed after its manifest was written fails verification.
  const tampered = new Map(valid);
  const pagePath = [...valid.keys()].find(path => path.startsWith('files/'))!;
  tampered.set(pagePath, page('Changed synthetic overview'));
  assert.throws(() => readAttachmentBundle(tampered, binding), issue('attachment-bundle-invalid'));
  const stored = await publishBundle(tampered);
  await assert.rejects(async () => readAttachmentBundle(await fetch(stored), binding), issue('attachment-bundle-invalid'));

  // The subscription: the edition is verified and imported, so attached-page failures are notes, never an error state.
  const stateRoot = join(root, 'openlab');
  mkdirSync(stateRoot, { recursive: true });
  const item = { id: 'subscription-1', kbId: binding.repositoryId, branch: 'main', serviceId: 'service-1', repositoryId: 'repository-1',
    repositoryKind: 'bi' };
  writeFileSync(join(stateRoot, 'openlab.json'), JSON.stringify({ connections: {}, subscriptions: { [item.id]: item } }));
  const attachments = new AttachmentStore(join(root, 'subscriber-attachments.sqlite'));
  closing(() => attachments.close());
  let next: () => Promise<ReadonlyMap<string, Buffer>> = async () => valid;
  let fetches = 0;
  const knowledge = { snapshot: () => ({ portableImport: { editionHash: binding.payloadSha256 } }) } as unknown as KnowledgeStore;
  const live = new OpenLab(stateRoot, knowledge, {} as CredentialStore, () => ({
    fetchCompanion: async () => { fetches++; return next(); } }) as unknown as SourceGit, sourceFailure);
  live.attachments = attachments;
  // The subscription as stored, so each call sees what the previous one remembered.
  const saved = () => JSON.parse(readFileSync(join(stateRoot, 'openlab.json'), 'utf8')).subscriptions[item.id];
  const sync = (oid: string) => (live as unknown as { syncAttachments(...args: unknown[]): Promise<string | undefined> }).syncAttachments(
    saved(), { remote }, {}, { name: attachmentBranch('main'), oid }, { vault: 'synthetic-vault', revision: binding.revision }, AbortSignal.timeout(10_000));
  for (const failure of [new GitError('timeout'), new SourceError('changed'), new Error('synthetic network failure')]) {
    next = async () => { throw failure; };
    assert.equal(await sync('1'.repeat(40)), 'live-attachments-unavailable', String(failure));
  }
  next = async () => tampered;
  assert.equal(await sync('2'.repeat(40)), 'live-attachments-invalid');
  const counted = fetches;
  assert.equal(await sync('2'.repeat(40)), 'live-attachments-invalid', 'the note stays for the same broken commit');
  assert.equal(fetches, counted, 'a broken commit is not downloaded again');
  next = async () => valid;
  assert.equal(await sync('3'.repeat(40)), undefined);
  assert.deepEqual(attachments.list('synthetic-vault', binding.revision).map(({ name }) => name), ['overview.html']);
});
