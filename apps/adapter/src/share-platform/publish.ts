import { createHash } from 'node:crypto';
import { detect } from '../../../../scripts/phase0/secret-scan.mjs';
import { HttpError } from '../http/errors.ts';
import type { CapabilityLibrary } from '../runs/capability-library.ts';
import { array, assetKey, identity, identityFromKey, record, text, version } from './catalog.ts';
import type { Identity } from './catalog.ts';
import type { ShareConnection } from './connection.ts';
import { invalidReply, portalRoutes } from './transport.ts';

type Kind = 'skill' | 'workflow';
type Change = 'patch' | 'minor' | 'major';
type ReviewState = 'pending' | 'approved' | 'rejected' | 'withdrawn';
type Submission = { id: string; kind: Kind | 'bi_dataset'; asset: Identity; status: ReviewState; submittedAt: string };
type Attempt = { binding: string; family: string; digest: string; kind: Kind; baseline: string[];
  status: 'unknown' | 'received'; receipt?: Submission };
const invalid = () => new HttpError(400, 'share-invalid-input');
const uncertain = () => new HttpError(409, 'share-submission-unknown');
const unsupported = () => new HttpError(422, 'share-format-unsupported');
const sha256 = (value: string) => createHash('sha256').update(value).digest('hex');
const familyOf = ({ namespace, name }: Identity) => namespace + '/' + name;
const maxJournalBytes = 512 * 1024;
const slug = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;
const symbol = /^[a-zA-Z_][a-zA-Z0-9_.-]{0,127}$/;

function submission(value: unknown, actor: string): Submission {
  const reply = record(value);
  const { submission_id: id, kind, status, submitted_at: submittedAt } = reply;
  if (typeof id !== 'string' || !symbol.test(id) || reply.submitter !== actor ||
      kind !== 'skill' && kind !== 'workflow' && kind !== 'bi_dataset' ||
      status !== 'pending' && status !== 'approved' && status !== 'rejected' && status !== 'withdrawn' ||
      typeof submittedAt !== 'string' || !Number.isFinite(Date.parse(submittedAt))) throw invalidReply();
  return { id, kind, status, asset: identity(reply.identity), submittedAt: new Date(submittedAt).toISOString() };
}

export class SharePublishing {
  private readonly connection: ShareConnection;
  private readonly library: CapabilityLibrary;

  constructor(connection: ShareConnection, library: CapabilityLibrary) {
    this.connection = connection;
    this.library = library;
  }

  private account() {
    const { portal, member } = this.connection.status();
    if (!portal || !member || member.needsSignIn) throw new HttpError(401, 'share-sign-in-required');
    return { origin: portal.origin, actor: member.actor, key: sha256(JSON.stringify([portal.origin, member.actor])) };
  }

  private journal() {
    return this.connection.storage.read<Attempt[]>('submissions.json', maxJournalBytes) ?? [];
  }

  private save(journal: Attempt[]) {
    if (Buffer.byteLength(JSON.stringify(journal)) > maxJournalBytes) throw new HttpError(409, 'share-journal-full');
    this.connection.storage.write('submissions.json', journal);
  }

  localState() {
    const { member } = this.connection.status();
    const ready = Boolean(member && !member.needsSignIn);
    if (!ready) return { ready, sources: [], unresolved: [] };
    const { key } = this.account();
    const unresolved = this.journal().filter((attempt) => attempt.binding === key && attempt.status === 'unknown').map(({ family }) => family);
    return { ready, sources: this.library.sharePublicationSources(), unresolved };
  }

  async list() {
    const { actor } = this.account();
    return { ...this.localState(), submissions: await this.remoteSubmissions(actor) };
  }

  private async remoteSubmissions(actor: string) {
    const response = await this.connection.memberRequest(portalRoutes.submissions);
    return array(response.submissions, 5000).map((item) => submission(item, actor));
  }

  private draft(input: Record<string, unknown>) {
    const { origin, actor, key } = this.account();
    const { kind, id, change } = input;
    if (kind !== 'workflow' && kind !== 'skill' || typeof id !== 'string' || !id || id.length > 385 ||
        change !== 'patch' && change !== 'minor' && change !== 'major' ||
        input.note !== undefined && (typeof input.note !== 'string' || input.note.length > 1024)) throw invalid();
    const source = this.library.sharePublicationSource(kind, id);
    if (!source) throw new HttpError(404, 'share-source-missing');
    let asset: Identity;
    let manifest: Record<string, unknown>;
    if (source.kind === 'skill') {
      const namespace = input.namespace;
      if (typeof namespace !== 'string' || namespace.length > 128 || !slug.test(namespace) || !slug.test(source.name)) throw invalid();
      if (!source.instructions || [...source.description].length > 240) throw unsupported();
      asset = { namespace, name: source.name, version: '1.0.0' };
      manifest = { alias: source.name.replaceAll('-', '_').replace(/^([0-9])/, '_$1'), instructions: source.instructions,
        selector_hint: source.description, metadata: {} };
    } else {
      try {
        manifest = record(source.manifest);
        const metadata = record(manifest.metadata);
        asset = identity(metadata.identity);
        if (assetKey(asset) !== assetKey(identityFromKey(id)) || manifest.kind !== 'workflow' ||
            !record(manifest.execution).mode || typeof record(manifest.dependencies).central_required !== 'boolean' ||
            typeof manifest.input_contract !== 'string' || typeof manifest.output_contract !== 'string') throw unsupported();
      } catch { throw unsupported(); }
    }
    const previous = record(manifest.metadata);
    const { package: _package, replacement: _replacement, deprecation_reason: _deprecation, ...metadata } = previous;
    const visibility = 'private';
    manifest = { ...manifest, metadata: { ...metadata, identity: asset, owner: { type: 'user', id: actor }, lifecycle: 'draft', visibility } };
    const note = typeof input.note === 'string' ? input.note.trim() : '';
    const payload = { kind: kind as Kind, change: change as Change, visibility, ...(note ? { note } : {}), manifest };
    const content = JSON.stringify(payload);
    if (Buffer.byteLength(content) > 180 * 1024) throw unsupported();
    if (detect(content).length || /(?:[a-z]:\\\\|\\\\\\\\)[^"\s]/i.test(content) ||
        this.connection.hasCredentialText(content)) throw new HttpError(422, 'share-publication-sensitive');
    return { key, actor, origin, asset, payload, digest: sha256(JSON.stringify([origin, content])) };
  }

  async preview(input: Record<string, unknown>) {
    const { key: _key, actor: _actor, origin, asset, payload, digest } = this.draft(input);
    const { namespace, name } = asset;
    const guessed = await this.connection.memberRequest(portalRoutes.nextVersion, { namespace, name, change: payload.change });
    if (guessed.namespace !== namespace || guessed.name !== name) throw invalidReply();
    return { origin, asset, payload, digest, nextVersion: version(guessed.version) };
  }

  async submit(input: Record<string, unknown>) {
    if (input.confirmed !== true || input.authorized !== true) throw invalid();
    const { key, actor, asset, payload, digest } = this.draft(input);
    if (input.digest !== digest) throw new HttpError(409, 'share-draft-changed');
    const journal = this.journal();
    const family = familyOf(asset);
    if (journal.some((attempt) => attempt.binding === key && attempt.family === family && attempt.status === 'unknown')) throw uncertain();
    const prior = journal.find((attempt) => attempt.binding === key && attempt.digest === digest);
    if (prior?.receipt) return prior.receipt;
    const baseline = (await this.remoteSubmissions(actor)).filter((item) => familyOf(item.asset) === family).map(({ id }) => id);
    const attempt: Attempt = { binding: key, family, digest, kind: payload.kind, baseline, status: 'unknown' };
    journal.push(attempt);
    this.save(journal);
    try {
      const result = await this.connection.memberRequest(portalRoutes.submit, payload);
      const receipt = submission(result.submission, actor);
      if (receipt.kind !== payload.kind || receipt.asset.namespace !== asset.namespace || receipt.asset.name !== asset.name ||
          receipt.status !== 'pending' ||
          !/^[a-f0-9]{64}$/.test(text(record(result.submission).sha256, 64))) throw invalidReply();
      this.save([...journal.slice(0, -1), { ...attempt, status: 'received', receipt }]);
      return receipt;
    } catch (error) {
      if (error instanceof HttpError && (error.status < 500 ||
          error.detail.code === 'share-certificate-changed' || error.detail.code === 'share-certificate-untrusted')) {
        this.save(journal.slice(0, -1));
        throw error;
      }
      throw uncertain();
    }
  }

  async reconcile(input: Record<string, unknown>) {
    if (input.confirmed !== true || typeof input.family !== 'string' ||
        typeof input.id !== 'string' || input.id && !symbol.test(input.id)) throw invalid();
    const { actor, key } = this.account();
    const journal = this.journal();
    const attempt = journal.find((item) => item.binding === key && item.family === input.family && item.status === 'unknown');
    if (!attempt) throw new HttpError(404, 'share-platform-refused');
    const submissions = await this.remoteSubmissions(actor);
    const candidates = submissions.filter((item) => item.kind === attempt.kind && familyOf(item.asset) === attempt.family &&
      !attempt.baseline.includes(item.id));
    const receipt = candidates.find((item) => item.id === input.id);
    if (input.id ? !receipt : candidates.length > 0) throw uncertain();
    this.save(journal.flatMap((item) => item !== attempt ? [item] : receipt ? [{ ...item, status: 'received', receipt }] : []));
    return { ...this.localState(), submissions };
  }

  async withdraw(id: unknown) {
    const { actor } = this.account();
    if (typeof id !== 'string' || !symbol.test(id)) throw invalid();
    const reply = await this.connection.memberRequest(portalRoutes.withdraw, { submission_id: id });
    const receipt = submission(reply.submission, actor);
    if (receipt.id !== id || receipt.status !== 'withdrawn') throw invalidReply();
    return receipt;
  }
}
