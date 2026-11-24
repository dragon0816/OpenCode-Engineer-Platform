import { createHash } from 'node:crypto';
import { convertWiki } from '../../../../packages/knowledge/src/convert-aep.ts';
import { sha256, validateSnapshot } from '../../../../packages/knowledge/src/snapshot.ts';
import type { KnowledgeStore } from '../../../../packages/knowledge/src/store.ts';
import { HttpError } from '../http/errors.ts';
import { payloadPath } from '../plugins/zip.ts';
import type { WebStore } from '../runs/web-store.ts';
import { array, assetKey, familyKey, identity, identityFromKey, record } from './catalog.ts';
import type { CatalogItem, Identity } from './catalog.ts';
import { portableFromDataset, portableDatasetItem } from './portable-dataset.ts';

const prefix = (binding: string) => 'marketplace:' + binding + ':';
const vaultId = (binding: string, name: string) => 'share/' + createHash('sha256').update(binding + '/' + name).digest('hex');
const unsupported = () => new HttpError(422, 'share-format-unsupported');
const mismatch = () => new HttpError(409, 'share-hash-mismatch');
const rootFiles = new Set(['index.md', 'log.md', 'decisions.md']);

// AEP PortableKnowledgePackage contract at 861d0c0, src/knowledge/package.py.
function wikiSnapshot(envelope: Record<string, unknown>, item: CatalogItem, binding: string) {
  const expected = assetKey(item.asset);
  try {
    const manifest = record(envelope.manifest);
    const metadata = record(manifest.metadata);
    if (envelope.schema_version !== '1' || metadata.lifecycle !== 'published' || manifest.vault_ref !== 'package://vault' ||
        assetKey(identity(envelope.identity)) !== expected || assetKey(identity(metadata.identity)) !== expected) throw unsupported();
    const files = new Map<string, Buffer>();
    const names = new Set<string>();
    let total = 0;
    for (const value of array(envelope.files, 5000)) {
      const { path, sha256: hash, content } = record(value);
      if (typeof path !== 'string' || !payloadPath(path) || names.has(path.toLowerCase()) ||
          !rootFiles.has(path) && !path.startsWith('raw/') && !(path.startsWith('wiki/') && path.endsWith('.md')) ||
          typeof content !== 'string') throw unsupported();
      const bytes = Buffer.from(content, 'base64');
      total += bytes.length;
      if (total > 12 * 1024 * 1024 || bytes.toString('base64') !== content) throw unsupported();
      if (sha256(bytes) !== hash) throw mismatch();
      names.add(path.toLowerCase());
      files.set(path, bytes);
    }
    if ([...rootFiles].some((name) => !files.has(name)) || ![...files.keys()].some((name) => name.startsWith('raw/')) ||
        ![...files.keys()].some((name) => name.startsWith('wiki/'))) throw unsupported();
    for (const path of names) {
      const parts = path.split('/');
      for (let depth = 1; depth < parts.length; depth++) if (names.has(parts.slice(0, depth).join('/'))) throw unsupported();
    }
    const snapshot = convertWiki(manifest, files);
    snapshot.vault.id = vaultId(binding, familyKey(item));
    // The source package is retained as the original import, while evidence is indexed by its source digest.
    return validateSnapshot(snapshot);
  } catch (error) {
    if (error instanceof HttpError && error.detail.code === 'share-hash-mismatch') throw error;
    throw unsupported();
  }
}

export class ShareKnowledge {
  private readonly knowledge: KnowledgeStore;
  private readonly store: WebStore;

  constructor(knowledge: KnowledgeStore, store: WebStore) {
    this.knowledge = knowledge;
    this.store = store;
  }

  receipts(binding: string) {
    const scope = prefix(binding);
    return this.knowledge.shareImports(scope).map(({ id, revision, sha256, source, modelEnabled }) => {
      const asset = identityFromKey(source.slice(scope.length));
      return { asset, sha256, kind: portableDatasetItem({ asset, kind: 'bi_dataset' }) ? 'bi_dataset' : 'knowledge',
        localId: id, revision, modelEnabled: modelEnabled === 1 };
    });
  }

  seen(item: CatalogItem, binding: string) {
    return this.knowledge.shareImportDigest(prefix(binding) + assetKey(item.asset));
  }

  install(item: CatalogItem, binding: string, bytes: Buffer, envelope: Record<string, unknown>, allowModel: boolean) {
    const snapshot = wikiSnapshot(envelope, item, binding);
    const scope = prefix(binding);
    const source = scope + assetKey(item.asset);
    try { this.knowledge.importShare(snapshot, bytes, scope, source); }
    catch { throw new HttpError(409, 'share-install-conflict'); }
    this.store.removeKnowledgeRead(snapshot.vault.id);
    if (allowModel) this.allowModel(binding, item.asset);
  }

  installDataset(item: CatalogItem, binding: string, artifact: Buffer) {
    const bytes = portableFromDataset(artifact, item.asset);
    const source = prefix(binding) + assetKey(item.asset);
    try {
      const result = this.knowledge.importPortable(bytes, item.asset.name, { binding, namespace: item.asset.namespace, source, artifact });
      if (result.changed) this.store.removeKnowledgeRead(result.id);
    } catch { throw new HttpError(409, 'share-install-conflict'); }
  }

  allowModel(binding: string, asset: Identity) {
    const installed = this.receipts(binding).find((item) => assetKey(item.asset) === assetKey(asset));
    if (!installed || !this.knowledge.allowShareModel(installed.localId, asset.version, prefix(binding) + assetKey(asset))) {
      throw new HttpError(409, 'share-install-conflict');
    }
  }

  remove(binding: string, asset: Identity) {
    const installed = this.receipts(binding).find((item) => assetKey(item.asset) === assetKey(asset));
    if (!installed || !this.knowledge.removePublishedImport(installed.localId, installed.revision)) throw new HttpError(404, 'share-platform-refused');
    this.store.removeKnowledgeRead(installed.localId);
  }
}
