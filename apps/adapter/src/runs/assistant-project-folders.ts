import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { lstatSync } from 'node:fs';
import { homedir } from 'node:os';
import { dirname, isAbsolute, join, parse, resolve, sep } from 'node:path';
import type { DatabaseSync } from 'node:sqlite';
import { atRepo } from '../../../launcher/src/paths.ts';
import { HttpError } from '../http/errors.ts';
import type { Classification } from './delegation-ledger.ts';
import { checkDirectory, inspectWorkspaceDirectory, openWorkspaceFile, scopedPath } from './workspace.ts';
import { workspaceTask } from './workspace-task.ts';

type ProjectMode = 'review' | 'direct';
type Binding = { path: string; path_key: string; identity: string; mode: ProjectMode; classification: Classification;
  access: 'read' | 'write'; revision: number };
export type ProjectSelection = Pick<Binding, 'path' | 'mode' | 'classification'> & { confirm: true; confirmDirect?: true };
type Grant = { profile: string; runtime_sid: string; helper_sid: string | null; helper_access: 'read' | 'deny' | null };
type State = 'pending' | 'applying' | 'applied' | 'reverting' | 'reverted' | 'interrupted';
type Source = 'workflow' | 'helper';
type Origin = 'local' | 'remote';
type ChangeFile = { path: string; before: string | null; after: Uint8Array | null };
type Image = { sha256: string; content: string };
type ProjectFile = { path: string; before: Image | null; after: Image | null };
type Proposal = { id: string; agent_id: string; binding_revision: number; binding_identity: string;
  source: Source; origin: Origin; state: State; files: string; created_at: number };

const fileLimit = 512 * 1024;
const changeLimit = 2 * 1024 * 1024;
const digest = (bytes: Uint8Array) => createHash('sha256').update(bytes).digest('hex');
const invalid = () => new HttpError(400, 'project-folder-invalid');
const conflict = () => new HttpError(409, 'project-folder-conflict');
const missing = () => new HttpError(404, 'project-change-not-found');
const pathKey = (path: string) => path.normalize('NFC').toLowerCase();
const contains = (parent: string, child: string) => child === parent || child.startsWith(parent + sep);
const overlaps = (a: string, b: string) => contains(a, b) || contains(b, a);

export function parseProjectFolder(value: unknown): ProjectSelection | null {
  if (value === null) return null;
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw invalid();
  const { path, mode = 'review', classification = 'unclassified', confirm, confirmDirect, ...unknown } = value as Record<string, unknown>;
  if (Object.keys(unknown).length || typeof path !== 'string' || !path.trim() || path.length > 1024 ||
      !path.isWellFormed() || /[\x00-\x1f]/.test(path) || !isAbsolute(path) ||
      mode !== 'review' && mode !== 'direct' ||
      classification !== 'unclassified' && classification !== 'public' && classification !== 'confidential') throw invalid();
  if (confirm !== true || mode === 'direct' && confirmDirect !== true) throw new HttpError(400, 'project-folder-confirm');
  return { path, mode, classification, confirm, ...(mode === 'direct' && { confirmDirect: true }) };
}

function env() {
  return Object.fromEntries(['SystemRoot', 'WINDIR', 'PATH', 'TEMP', 'TMP', 'USERPROFILE', 'LOCALAPPDATA', 'ProgramData', 'APPDATA']
    .flatMap((key) => process.env[key] ? [[key, process.env[key]]] : []));
}

function worker(args: string[], input?: string) {
  const result = spawnSync(process.env.OEP_PYTHON || 'python',
    ['-I', '-B', atRepo('workers/files/windows_project.py'), ...args], {
      env: env(), windowsHide: true, encoding: 'utf8', timeout: 10_000, maxBuffer: 2 * changeLimit,
      input, stdio: ['pipe', 'pipe', 'ignore'],
    });
  if (result.status !== 0) throw conflict();
  return result.stdout.trim();
}

function acl(path: string, identity: string, operation: 'plan' | 'change' | 'verify', old?: Grant, next?: Grant): Grant {
  const result = worker([operation, path, identity], JSON.stringify({ old, next }));
  return JSON.parse(result) as Grant;
}

function gitRoot(path: string) {
  const result = spawnSync('git', ['--no-optional-locks', '-C', path, 'rev-parse', '--show-toplevel'], {
    env: { ...env(), GIT_CONFIG_NOSYSTEM: '1', GIT_CONFIG_GLOBAL: 'NUL' },
    encoding: 'utf8', windowsHide: true, timeout: 5000, stdio: ['ignore', 'pipe', 'ignore'],
  });
  return result.status === 0 && pathKey(resolve(result.stdout.trim())) === pathKey(path);
}

function inspectProjectDirectory(input: string, dataRoot: string) {
  if (process.platform !== 'win32' || !/^[a-z]:\\/i.test(input)) throw invalid();
  let directory: ReturnType<typeof inspectWorkspaceDirectory>;
  try { directory = inspectWorkspaceDirectory(input); }
  catch { throw invalid(); }
  const { path, info: { dev, ino, birthtimeNs } } = directory;
  const key = pathKey(path);
  const drive = parse(path).root;
  const localApp = process.env.LOCALAPPDATA || join(homedir(), 'AppData', 'Local');
  const forbidden = [dataRoot, atRepo(), process.env.SystemRoot, process.env.WINDIR, process.env.ProgramFiles,
    process.env['ProgramFiles(x86)'], process.env.ProgramData, process.env.APPDATA, join(localApp, 'OEP'),
    join(localApp, 'Programs', 'OEP'), join(localApp, 'Packages'), join(drive, '$Recycle.Bin'),
    join(drive, 'System Volume Information')].filter((item): item is string => Boolean(item));
  if (path === drive ||
      contains(key, pathKey(homedir())) || forbidden.some((item) => overlaps(key, pathKey(resolve(item))))) throw invalid();
  return { path, key, identity: [dev, ino, birthtimeNs].join(':') };
}

function validateProjectDirectory(input: string, dataRoot: string) {
  const directory = inspectProjectDirectory(input, dataRoot);
  try { worker(['validate', directory.path, directory.identity]); }
  catch { throw invalid(); }
  return directory;
}

export const projectDirectory = (input: string, dataRoot: string) => validateProjectDirectory(input, dataRoot).path;

function projectPath(root: string, name: string) {
  if (name.length > 240 || name.split('/').length > 16 ||
      name.split('/').some((part) => /^(?:\.git(?:$|\.)|staging-)/i.test(part))) throw invalid();
  try { return scopedPath(root, name); }
  catch { throw invalid(); }
}

function image(bytes: Uint8Array): Image {
  return { sha256: digest(bytes), content: Buffer.from(bytes).toString('base64') };
}

function readImage(root: string, name: string): Image | null {
  const path = projectPath(root, name);
  try {
    try { lstatSync(path); }
    catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') {
        checkDirectory(dirname(path));
        return null;
      }
      throw error;
    }
    return image(openWorkspaceFile(root, name, fileLimit, undefined, true).data);
  } catch { throw conflict(); }
}

function checkedProject(binding: Binding, dataRoot: string, grant: Grant, check: () => void) {
  check();
  const { path, identity } = inspectProjectDirectory(binding.path, dataRoot);
  if (path !== binding.path || identity !== binding.identity) throw conflict();
  check();
  // The ACL worker also verifies fixed NTFS and pins the directory by inode.
  acl(path, identity, 'verify', grant);
  check();
  return path;
}

export function readProjectInputs(binding: Binding, dataRoot: string, grant: Grant, names: readonly string[], check: () => void) {
  const root = checkedProject(binding, dataRoot, grant, check);
  return names.map(name => {
    check();
    projectPath(root, name);
    return [name, openWorkspaceFile(root, name, fileLimit, undefined, true).data] as const;
  });
}

export function verifyProjectProposal(binding: Binding, dataRoot: string, grant: Grant, proposed: readonly ChangeFile[], check: () => void) {
  const root = checkedProject(binding, dataRoot, grant, check);
  const seen = new Set<string>();
  let size = 0;
  return proposed.map(({ path, before, after }) => {
    check();
    if (seen.has(pathKey(path)) || after && after.byteLength > fileLimit) throw invalid();
    seen.add(pathKey(path));
    const previous = readImage(root, path);
    if ((previous?.sha256 ?? null) !== before) throw conflict();
    size += (previous?.content.length ?? 0) + (after?.byteLength ?? 0) * 4 / 3;
    if (size > changeLimit) throw invalid();
    return { path, before: previous, after: after === null ? null : image(after) };
  });
}

export function prepareProjectEdit(binding: Binding, dataRoot: string, grant: Grant, files: ProjectFile[],
  action: 'apply' | 'revert', interrupted: boolean, check: () => void) {
  const root = checkedProject(binding, dataRoot, grant, check);
  if (binding.mode === 'direct' && !gitRoot(root)) throw new HttpError(400, 'project-folder-git-required');
  const before = action === 'apply' ? 'before' : 'after';
  const after = action === 'apply' ? 'after' : 'before';
  return files.filter((file) => {
    check();
    const current = readImage(root, file.path)?.sha256 ?? null;
    if (interrupted && current === (file[after]?.sha256 ?? null)) return false;
    if (current !== (file[before]?.sha256 ?? null)) throw new HttpError(409, 'project-file-conflict', { path: file.path });
    return true;
  });
}

export function writeProjectEdit(binding: Binding, files: ProjectFile[], action: 'apply' | 'revert', check: () => void) {
  const before = action === 'apply' ? 'before' : 'after';
  const after = action === 'apply' ? 'after' : 'before';
  const done: ProjectFile[] = [];
  const write = (file: ProjectFile, from: Image | null, to: Image | null) => {
    if ((from?.sha256 ?? null) === (to?.sha256 ?? null)) return;
    worker(['write', binding.path, binding.identity, file.path], JSON.stringify({ before: from?.sha256 ?? null, after: to?.content ?? null }));
  };
  try {
    for (const file of files) {
      check();
      write(file, file[before], file[after]);
      done.push(file);
    }
    check();
    return 'written' as const;
  } catch {
    let restored = true;
    for (const file of done.reverse()) {
      try { write(file, file[after], file[before]); } catch { restored = false; }
    }
    // A partially written file needs owner recovery.
    try {
      restored &&= files.every(file => (readImage(binding.path, file.path)?.sha256 ?? null) === (file[before]?.sha256 ?? null));
    } catch { restored = false; }
    return restored ? 'restored' as const : 'interrupted' as const;
  }
}

export class ProjectFolders {
  private readonly db: DatabaseSync;
  private readonly root: string;
  private readonly transaction: <T>(operation: () => T) => T;
  private readonly audit: (event: string) => void;

  constructor(db: DatabaseSync, root: string, transaction: <T>(operation: () => T) => T, audit: (event: string) => void) {
    this.db = db;
    this.root = root;
    this.transaction = transaction;
    this.audit = audit;
  }

  get(agent: string) {
    return this.db.prepare('SELECT * FROM assistant_project_folders WHERE agent_id=?').get(agent) as Binding | undefined;
  }

  view(agent: string) {
    const binding = this.get(agent);
    if (!binding) return null;
    const { path, classification, mode, access, revision } = binding;
    return { path, classification, mode, access, revision,
      ...(this.grant(binding.path_key)?.helper_access === 'read' && { helperAccessReview: true }) };
  }

  hasLegacyHelperReads() {
    return Boolean(this.db.prepare("SELECT 1 FROM assistant_project_grants WHERE helper_access='read' LIMIT 1").get());
  }

  // SQL changes are sealed by the caller's agent settings transaction. A failed
  // transaction compensates for only the ACL entries changed by that request.
  configure(agent: string, selection: ProjectSelection | null, undo: (() => void)[]) {
    const current = this.get(agent);
    if (current && this.busy(current.identity)) throw conflict();
    if (!selection && !current) return;
    if (!selection) {
      this.detach(agent, current!, undo);
      return;
    }
    const { path, key, identity } = validateProjectDirectory(selection.path, this.root);
    if (this.busy(identity)) throw conflict();
    const others = this.db.prepare('SELECT * FROM assistant_project_folders WHERE agent_id<>?').all(agent) as Binding[];
    if (others.some((folder) => overlaps(folder.path_key, key) &&
        (folder.path_key !== key || folder.identity !== identity || folder.classification !== selection.classification))) {
      throw conflict();
    }
    const access = others.some((folder) => folder.path_key === key && folder.access === 'write') ? 'read' : 'write';
    const mode = access === 'read' ? 'review' : selection.mode;
    if (selection.mode === 'direct' && !gitRoot(path)) throw new HttpError(400, 'project-folder-git-required');
    const existing = this.grant(key);
    if (existing?.helper_access === 'read') {
      const restricted: Grant = { ...existing, helper_access: 'deny' };
      acl(path, identity, 'change', existing, restricted);
      undo.push(() => { acl(path, identity, 'change', restricted, existing); });
      this.db.prepare("UPDATE assistant_project_grants SET helper_access='deny' WHERE path_key=?").run(key);
    }
    if (current?.path_key === key && current.identity === identity && current.mode === mode &&
        current.classification === selection.classification && current.access === access) return;
    if (current && (current.path_key !== key || current.identity !== identity || current.classification !== selection.classification)) {
      this.detach(agent, current, undo);
    } else if (current) this.db.prepare('DELETE FROM assistant_project_folders WHERE agent_id=?').run(agent);
    if (!this.grant(key)) {
      const plan = acl(path, identity, 'plan');
      const next: Grant = { ...plan, helper_access: plan.helper_sid ? 'deny' : null };
      acl(path, identity, 'change', undefined, next);
      undo.push(() => { acl(path, identity, 'change', next); });
      this.db.prepare('INSERT INTO assistant_project_grants VALUES (?,?,?,?,?)')
        .run(key, next.profile, next.runtime_sid, next.helper_sid || null, next.helper_access);
    }
    const revision = Number(this.db.prepare('SELECT config_revision FROM agents WHERE id=?').get(agent)?.config_revision);
    this.db.prepare('INSERT INTO assistant_project_folders VALUES (?,?,?,?,?,?,?,?)')
      .run(agent, path, key, identity, selection.classification, mode, access, revision);
    this.audit('project-folder-configured:' + agent);

  }

  remove(agent: string, undo: (() => void)[]) {
    const current = this.get(agent);
    if (current) {
      if (this.busy(current.identity)) throw conflict();
      this.detach(agent, current, undo);
    }
  }

  private busy(identity: string) {
    return Boolean(this.db.prepare("SELECT 1 FROM assistant_project_changes WHERE binding_identity=? AND state IN ('applying','reverting') LIMIT 1").get(identity));
  }

  private grant(key: string) {
    return this.db.prepare('SELECT profile,runtime_sid,helper_sid,helper_access FROM assistant_project_grants WHERE path_key=?')
      .get(key) as Grant | undefined;
  }

  private detach(agent: string, binding: Binding, undo: (() => void)[]) {
    this.db.prepare('DELETE FROM assistant_project_folders WHERE agent_id=?').run(agent);
    this.audit('project-folder-detached:' + agent);
    if (this.db.prepare('SELECT 1 FROM assistant_project_folders WHERE path_key=?').get(binding.path_key)) return;
    const grant = this.grant(binding.path_key);
    if (!grant) throw conflict();
    acl(binding.path, binding.identity, 'change', grant);
    undo.push(() => { acl(binding.path, binding.identity, 'change', undefined, grant); });
    this.db.prepare('DELETE FROM assistant_project_grants WHERE path_key=?').run(binding.path_key);
  }

  recover() {
    const running = this.db.prepare("SELECT * FROM assistant_project_changes WHERE state IN ('applying','reverting')").all() as Proposal[];
    for (const row of running) {
      const binding = this.get(row.agent_id);
      const files = JSON.parse(row.files) as ProjectFile[];
      let status: State = 'interrupted';
      if (binding?.identity === row.binding_identity && binding.revision === row.binding_revision) {
        try {
          const root = this.checked(binding);
          const current = files.map(({ path }) => readImage(root, path)?.sha256 ?? null);
          if (files.every((file, index) => (file.before?.sha256 ?? null) === current[index])) {
            status = row.state === 'applying' ? 'pending' : 'reverted';
          } else if (files.every((file, index) => (file.after?.sha256 ?? null) === current[index])) {
            status = 'applied';
          }
        } catch { /* Keep the journal available for owner recovery. */ }
      }
      this.db.prepare('UPDATE assistant_project_changes SET state=? WHERE id=? AND state=?').run(status, row.id, row.state);
      this.audit('project-change-recovered:' + row.agent_id + ':' + row.id);
    }
  }

  private checked(binding: Binding) {
    return checkedProject(binding, this.root, this.requireGrant(binding), () => {});
  }

  private requireGrant(binding: Binding) {
    const grant = this.grant(binding.path_key);
    if (!grant) throw conflict();
    return grant;
  }

  private requireBinding(agent: string, expected: Binding) {
    const current = this.get(agent);
    if (!current || current.revision !== expected.revision || current.identity !== expected.identity ||
        current.path !== expected.path || current.access !== expected.access || current.mode !== expected.mode ||
        current.classification !== expected.classification) throw conflict();
  }

  classificationForPath(path: string): Classification | undefined {
    const key = pathKey(resolve(path));
    const labels = this.db.prepare('SELECT path_key, classification FROM assistant_project_folders')
      .all().filter((row) => overlaps(String(row.path_key), key)).map(({ classification }) => classification);
    if (labels.includes('confidential')) return 'confidential';
    if (labels.includes('unclassified')) return 'unclassified';
    if (labels.includes('public')) return 'public';
  }

  runtimeProfile(agent: string) {
    const binding = this.get(agent);
    const profile = binding && this.grant(binding.path_key)?.profile;
    if (!profile) throw conflict();
    return profile;
  }

  async input(agent: string, names: readonly string[], signal: AbortSignal) {
    const binding = this.get(agent);
    if (!binding) throw invalid();
    const files = await workspaceTask('projectInputs', [binding, this.root, this.requireGrant(binding), names], signal);
    signal.throwIfAborted();
    this.requireBinding(agent, binding);
    return new Map(files.map(([name, data]) => [name, Buffer.from(data)]));
  }

  list(agent: string) {
    return (this.db.prepare('SELECT * FROM assistant_project_changes WHERE agent_id=? ORDER BY created_at DESC LIMIT 50')
      .all(agent) as Proposal[]).map(({ id, state, source, origin, created_at: createdAt, files }) =>
        ({ id, state, source, origin, createdAt, paths: (JSON.parse(files) as ProjectFile[]).map(({ path }) => path) }));
  }

  private find(agent: string, id: string) {
    const row = this.db.prepare('SELECT * FROM assistant_project_changes WHERE agent_id=? AND id=?').get(agent, id) as Proposal | undefined;
    if (!row) throw missing();
    return row;
  }

  detail(agent: string, id: string) {
    const row = this.find(agent, id);
    const files = (JSON.parse(row.files) as ProjectFile[]).map(({ path, before, after }) => {
      const decode = (item: Image | null) => {
        if (!item) return null;
        const bytes = Buffer.from(item.content, 'base64');
        try { return new TextDecoder('utf-8', { fatal: true }).decode(bytes); }
        catch { return { bytes: bytes.length, sha256: item.sha256 }; }
      };
      return { path, before: decode(before), after: decode(after) };
    });
    const binding = this.get(agent);
    const writable = binding?.access === 'write' && binding.revision === row.binding_revision && binding.identity === row.binding_identity;
    return { id, state: row.state, source: row.source, origin: row.origin, writable, files };
  }

  async stage(agent: string, id: string, source: Source, origin: Origin, proposed: readonly ChangeFile[], bindingRevision?: number,
    signal = AbortSignal.timeout(30_000)) {
    const binding = this.get(agent);
    if (!binding || bindingRevision !== undefined && binding.revision !== bindingRevision || source === 'helper' && binding.classification === 'confidential') {
      throw conflict();
    }
    if (!proposed.length || proposed.length > 48) throw invalid();
    const prior = this.db.prepare('SELECT * FROM assistant_project_changes WHERE agent_id=? AND id=?').get(agent, id) as Proposal | undefined;
    if (prior) {
      const files = JSON.parse(prior.files) as ProjectFile[];
      if (prior.source !== source || prior.origin !== origin || prior.binding_revision !== binding.revision ||
          prior.binding_identity !== binding.identity || files.length !== proposed.length ||
          proposed.some(({ path, before, after }, index) => path !== files[index].path ||
            before !== (files[index].before?.sha256 ?? null) || (after === null ? null : digest(after)) !== (files[index].after?.sha256 ?? null))) {
        throw conflict();
      }
      return this.detail(agent, id);
    }
    const files = await workspaceTask('projectProposal', [binding, this.root, this.requireGrant(binding), proposed], signal);
    signal.throwIfAborted();
    this.transaction(() => {
      this.requireBinding(agent, binding);
      this.db.prepare('INSERT OR IGNORE INTO assistant_project_changes VALUES (?,?,?,?,?,?,?, ?,?)')
        .run(id, agent, binding.revision, binding.identity, source, origin, 'pending', JSON.stringify(files), Date.now());
      const row = this.find(agent, id);
      if (row.files !== JSON.stringify(files) || row.source !== source || row.origin !== origin ||
          row.binding_revision !== binding.revision || row.binding_identity !== binding.identity) throw conflict();
      this.audit('project-change-staged:' + agent + ':' + id);
    });
    if (binding.access === 'write' && binding.mode === 'direct' && origin === 'local') await this.apply(agent, id, 'apply', signal);
    return this.detail(agent, id);
  }

  async apply(agent: string, id: string, action: 'apply' | 'revert', signal = AbortSignal.timeout(60_000)) {
    const row = this.find(agent, id);
    const binding = this.get(agent);
    const expected = action === 'apply' ? 'pending' : row.state === 'interrupted' ? 'interrupted' : 'applied';
    const finished = action === 'apply' ? 'applied' : 'reverted';
    if (row.state === finished) return this.detail(agent, id);
    if (!binding || binding.access !== 'write' || binding.revision !== row.binding_revision ||
        binding.identity !== row.binding_identity || row.state !== expected) throw conflict();
    const files = JSON.parse(row.files) as ProjectFile[];
    const remaining = await workspaceTask('prepareProjectEdit',
      [binding, this.root, this.requireGrant(binding), files, action, expected === 'interrupted'], signal);
    signal.throwIfAborted();
    const running = action === 'apply' ? 'applying' : 'reverting';
    this.transaction(() => {
      this.requireBinding(agent, binding);
      if (this.busy(binding.identity) ||
          !this.db.prepare('UPDATE assistant_project_changes SET state=? WHERE id=? AND state=?').run(running, id, expected).changes) {
        throw conflict();
      }
      this.audit('project-change-' + running + ':' + agent + ':' + id);
    });
    let next: State = 'interrupted';
    try {
      const state = await workspaceTask('writeProjectEdit', [binding, remaining, action], signal);
      next = state === 'written' ? finished : state === 'restored' ? expected : 'interrupted';
      if (next !== finished) { signal.throwIfAborted(); throw conflict(); }
    } finally {
      this.transaction(() => {
        this.db.prepare('UPDATE assistant_project_changes SET state=? WHERE id=? AND state=?').run(next, id, running);
        if (next === finished) this.audit('project-change-' + finished + ':' + agent + ':' + id);
      });
    }
    return this.detail(agent, id);
  }
}
