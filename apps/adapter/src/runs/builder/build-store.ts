// Build workspaces for capabilities the built-in agent drafts (design OEP_AGENT_CAPABILITY_BUILDER 3.1 and A.2).
// File-based under <data>/builds/<id>/ so no web database migration is needed. A build belongs to one assistant and
// project. Any file change resets checks, trials and submission, like workflowRevisionChanged for Workflows.
import { createHash, randomUUID } from 'node:crypto';
import { existsSync, lstatSync, mkdirSync, readdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { payloadPath } from '../../plugins/zip.ts';
import { checkDirectory } from '../workspace.ts';

export type BuildKind = 'workflow' | 'skill' | 'application';
/** Build kinds by their name before the Applications rename. Stored builds and older model calls may still use them. */
export const legacyBuildKinds: Readonly<Record<string, BuildKind>> = { plugin: 'application' };
export const buildKind = (kind: unknown): BuildKind | undefined =>
  kind === 'workflow' || kind === 'skill' || kind === 'application' ? kind :
    typeof kind === 'string' && Object.hasOwn(legacyBuildKinds, kind) ? legacyBuildKinds[kind] : undefined;
export type BuildState = 'draft' | 'checked' | 'trialed' | 'submitted' | 'approved' | 'declined';
export type BuildOwner = { agent: string; project: string; session: string };
export type Finding = { id: string; severity: 'error' | 'warning'; file?: string; line?: number; message: string; step?: number };
export type CheckRecord = { digest: string; result: 'pass' | 'fail'; findings: Finding[]; at: number };
export type TrialRecord = { case: string; digest: string; result: 'pass' | 'fail'; at: number; kind: 'workflow-preview' | 'python-test' | 'static-only';
  inputs: { name: string; sha256: string }[]; run?: string; status?: string;
  log?: { step: number; target: string; state: string; reason?: string; action?: number;
    detail?: { do: string; target?: string; page?: string; timeoutSeconds?: number }; limit?: unknown }[];
  outputs?: { name: string; sha256: string; bytes: number }[]; output?: string; error?: string; expected?: string;
  /** Conversation attachments a Workflow trial used for its upload parameters; the owner's run form uses them by default. */
  files?: { parameter: string; attachment: string; name: string }[] };
export type Submission = { digest: string; proofDigest: string; requestId: string; at: number;
  target: { kind: 'workflow'; id: string } | { kind: 'skill-revision'; name: string; revision: number } |
    { kind: 'skill-install'; name: string } | { kind: 'application-install'; id: string; packageDigest: string } };
/** One step of a build plan: what it does in the owner's words and the OEP capability that does it. */
export type PlanStep = { text: string; capability: string; templateStep?: number };
/** A value the Workflow needs: known (with where it came from) or missing (the owner must give it). */
export type PlanParameter = { name: string; label?: string; value?: string | number | boolean;
  source?: 'sop' | 'attachment' | 'owner' | 'template'; missing: boolean };
/**
 * The structured build plan for an SOP (proposal SOP plan-then-build): the model reads the SOP and attachments and states
 * the steps, parameters and open questions; OEP assembles the Workflow from it. `operations` are the SOP-specific edits
 * (oep_build_patch operations) applied after the template. `assembled` is the plan revision the current draft came from.
 */
export type BuildPlan = { revision: number; at: number; title: string; template?: 'sales-orders'; steps: PlanStep[];
  parameters: PlanParameter[]; questions: string[]; folder?: string; buildDirectly: boolean; operations: unknown[];
  assembled?: number;
  /** The capability of each Workflow step of the template; each plan step's templateStep points into it. */
  workflowSteps?: string[];
  /** The chat turn that wrote this revision and the turn of the first revision: a plan waits for the owner in its own turn. */
  turn?: string; firstTurn?: string };
export type BuildRecord = { format: 1; id: string; kind: BuildKind; name: string; owner: BuildOwner; base?: string;
  state: BuildState; createdAt: number; updatedAt: number; digest: string; workflowId?: string; check?: CheckRecord;
  trials: TrialRecord[]; submission?: Submission; summary?: string; notCovered?: string[]; plan?: BuildPlan };

export const buildFileLimit = 2 * 1024 * 1024;
export const buildTotalLimit = 16 * 1024 * 1024;
const maxFiles = 200;
const idPattern = /^[a-f\d]{8}-[a-f\d]{4}-4[a-f\d]{3}-[89ab][a-f\d]{3}-[a-f\d]{12}$/;
export const buildName = /^[a-z][a-z\d-]{1,49}$/;

export class BuildError extends Error {
  readonly code: string;
  /** What exactly is wrong, for the model (for example which patch operation failed). */
  readonly detail?: string;
  constructor(code: string, detail?: string) {
    super(code);
    this.code = code;
    this.detail = detail;
  }
}

export function filesDigest(files: ReadonlyMap<string, Uint8Array>) {
  const hash = createHash('sha256');
  for (const path of [...files.keys()].sort()) {
    hash.update(path).update('\0').update(createHash('sha256').update(files.get(path)!).digest('hex')).update('\n');
  }
  return hash.digest('hex');
}

export class BuildStore {
  private readonly root: string;
  private readonly now: () => number;

  constructor(dataRoot: string, now = Date.now) {
    this.root = join(dataRoot, 'builds');
    this.now = now;
  }

  private directory(id: string) {
    if (!idPattern.test(id)) throw new BuildError('build-missing');
    return join(this.root, id);
  }

  private save(record: BuildRecord) {
    const file = join(this.directory(record.id), 'build.json');
    writeFileSync(file + '.tmp', JSON.stringify(record, null, 2) + '\n');
    renameSync(file + '.tmp', file);
    return record;
  }

  create(kind: BuildKind, name: string, owner: BuildOwner, base?: string) {
    if (!buildName.test(name)) throw new BuildError('build-name-invalid');
    mkdirSync(this.root, { recursive: true });
    checkDirectory(this.root);
    if (this.list(owner).length >= 50) throw new BuildError('build-limit');
    const id = randomUUID();
    mkdirSync(join(this.directory(id), 'files'), { recursive: true });
    const at = this.now();
    return this.save({ format: 1, id, kind, name, owner, ...(base && { base }), state: 'draft', createdAt: at, updatedAt: at,
      digest: filesDigest(new Map()), trials: [] });
  }

  /** A build visible to this assistant and project. Other assistants' builds read as missing. */
  get(id: unknown, owner?: Pick<BuildOwner, 'agent' | 'project'>) {
    if (typeof id !== 'string') throw new BuildError('build-missing');
    let record: BuildRecord;
    try { record = JSON.parse(readFileSync(join(this.directory(id), 'build.json'), 'utf8')) as BuildRecord; }
    catch { throw new BuildError('build-missing'); }
    if (record.format !== 1 || record.id !== id ||
        owner && (record.owner.agent !== owner.agent || record.owner.project !== owner.project)) throw new BuildError('build-missing');
    // A build written before the Applications rename reads as an Application build. It is rewritten on its next change.
    const kind = buildKind(record.kind);
    if (!kind) throw new BuildError('build-missing');
    const target = record.submission?.target as { kind: string } | undefined;
    if (kind !== record.kind || target?.kind === 'plugin-install') {
      record = { ...record, kind, ...(record.submission && { submission: { ...record.submission,
        target: target?.kind === 'plugin-install' ? { ...record.submission.target, kind: 'application-install' } as Submission['target']
          : record.submission.target } }) };
    }
    return record;
  }

  list(owner?: Pick<BuildOwner, 'agent' | 'project'>) {
    if (!existsSync(this.root)) return [];
    return readdirSync(this.root, { withFileTypes: true }).filter(entry => entry.isDirectory() && idPattern.test(entry.name))
      .flatMap(entry => { try { return [this.get(entry.name, owner)]; } catch { return []; } })
      .sort((a, b) => b.updatedAt - a.updatedAt);
  }

  files(id: string) {
    const root = join(this.directory(id), 'files');
    const files = new Map<string, Uint8Array>();
    const visit = (prefix: string) => {
      checkDirectory(join(root, prefix));
      for (const entry of readdirSync(join(root, prefix), { withFileTypes: true })) {
        const path = prefix + entry.name;
        if (lstatSync(join(root, path)).isSymbolicLink()) throw new BuildError('build-file-invalid');
        if (entry.isDirectory()) visit(path + '/');
        else if (entry.isFile()) files.set(path, readFileSync(join(root, path)));
      }
    };
    visit('');
    return files;
  }

  folder(id: string) {
    return join(this.directory(id), 'files');
  }

  /** Writes or deletes one file. Any change resets the build to a draft. */
  write(id: string, owner: Pick<BuildOwner, 'agent' | 'project'>, path: string, content: Uint8Array | null) {
    const record = this.get(id, owner);
    if (!payloadPath(path) || path.length > 200 || path.split('/').length > 6) throw new BuildError('build-file-invalid');
    if (record.base && path !== 'SKILL.md') throw new BuildError('build-revision-skill-md-only');
    const files = this.files(id);
    const target = join(this.folder(id), ...path.split('/'));
    if (content === null) {
      if (!files.has(path)) throw new BuildError('build-file-missing');
      rmSync(target, { force: true });
      files.delete(path);
    } else {
      if (content.length > buildFileLimit) throw new BuildError('build-file-too-large');
      const total = [...files].reduce((sum, [name, data]) => sum + (name === path ? 0 : data.length), 0) + content.length;
      if (total > buildTotalLimit || !files.has(path) && files.size >= maxFiles) throw new BuildError('build-too-large');
      mkdirSync(join(target, '..'), { recursive: true });
      writeFileSync(target + '.tmp', content);
      renameSync(target + '.tmp', target);
      files.set(path, content);
    }
    const digest = filesDigest(files);
    const changed = digest !== record.digest;
    return this.save({ ...record, digest, updatedAt: this.now(),
      ...(changed && { state: 'draft' as const, check: undefined, trials: [], submission: undefined }) });
  }

  update(id: string, owner: Pick<BuildOwner, 'agent' | 'project'>, change: (record: BuildRecord) => BuildRecord) {
    const record = this.get(id, owner);
    const next = change(record);
    if (next.id !== record.id || next.digest !== record.digest) throw new BuildError('build-changed');
    return this.save({ ...next, updatedAt: this.now() });
  }

  /** Owner-side outcome sync (approval happens in the existing owner screens). */
  settle(id: string, state: 'approved' | 'declined') {
    const record = this.get(id);
    if (record.state !== 'submitted') return record;
    return this.save({ ...record, state, updatedAt: this.now() });
  }
}
