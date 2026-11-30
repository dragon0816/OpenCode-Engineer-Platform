import { randomUUID } from 'node:crypto';
import { dirname, isAbsolute, join, parse, relative, resolve, sep } from 'node:path';
import type { DatabaseSync } from 'node:sqlite';
import { repo } from '../../../launcher/src/paths.ts';
import { HttpError } from '../http/errors.ts';
import { uuid } from './attachments.ts';
import { checkDirectory, inspectWorkspaceDirectory, scopedPath } from './workspace.ts';

export type HostGrantNeed = { id: string } & (
  { kind: 'folder'; mode: 'read' | 'read-write' } | { kind: 'outlook'; mode: 'drafts-only' });
export type HostGrant = HostGrantNeed & { resource: string; createdAt: number; expiresAt: number | null; revokedAt: number | null };
type StoredGrant = HostGrant & { fingerprint: string | null };
const denied = () => new HttpError(403, 'host-grant-required');
const invalid = () => new HttpError(422, 'host-grant-invalid');
const select = 'SELECT id, kind, mode, resource, fingerprint, created_at AS createdAt, expires_at AS expiresAt, revoked_at AS revokedAt FROM host_grants';

function contains(parent: string, child: string) {
  const tail = relative(parent, child);
  return !isAbsolute(tail) && tail !== '..' && !tail.startsWith('..' + sep);
}

function fingerprint(path: string) {
  const info = checkDirectory(path, 'local');
  return [info.dev, info.ino, info.birthtimeNs].join(':');
}

function folderName(value: unknown) {
  if (typeof value !== 'string' || !value.isWellFormed() || value.length > 2048 || !isAbsolute(value) ||
      process.platform === 'win32' && !/^[a-z]:[\\/]/i.test(value)) throw invalid();
  const tail = value.slice(parse(value).root.length).replaceAll('\\', '/').replace(/\/$/, '');
  if (!tail) throw invalid();
  try { scopedPath(parse(value).root, tail, 'project-preview'); }
  catch { throw invalid(); }
  return resolve(value);
}

export class HostGrants {
  private readonly protectedRoots: string[];
  private readonly db: DatabaseSync;
  private readonly transaction: <T>(work: () => T) => T;
  private readonly now: () => number;
  constructor(db: DatabaseSync, roots: readonly string[], transaction: <T>(work: () => T) => T, now = Date.now) {
    this.db = db;
    this.transaction = transaction;
    this.now = now;
    const local = process.env.LOCALAPPDATA;
    this.protectedRoots = [...roots, repo, process.env.OEP_DATA_DIR, process.env.SystemRoot, process.env.ProgramFiles,
      process.env['ProgramFiles(x86)'], process.env.APPDATA,
      ...(local ? ['OEP', 'Programs/OEP', 'Programs/OEP-Python'].map(path => join(local, path)) : [])]
      .filter((path): path is string => Boolean(path)).map(path => resolve(path));
  }

  static verify(db: DatabaseSync) {
    db.prepare(select + ' LIMIT 0');
    db.prepare('SELECT grant_id, at, run_id, operation, result, duration_ms FROM host_grant_uses LIMIT 0');
  }

  list() {
    return (this.db.prepare(select + ' WHERE revoked_at IS NULL ORDER BY created_at,id').all() as unknown as StoredGrant[])
      .map(({ fingerprint: _fingerprint, ...grant }) => grant);
  }

  approve(input: Record<string, unknown>) {
    const { kind, mode, expiresAt = null } = input;
    const now = this.now();
    if (Object.keys(input).some(key => !['kind', 'mode', 'resource', 'expiresAt'].includes(key)) ||
        expiresAt !== null && (typeof expiresAt !== 'number' || !Number.isSafeInteger(expiresAt) || expiresAt <= now ||
          !Number.isFinite(new Date(expiresAt).getTime()))) throw invalid();
    let resource: string;
    let identity: string | null = null;
    if (kind === 'folder' && (mode === 'read' || mode === 'read-write')) {
      try {
        resource = inspectWorkspaceDirectory(folderName(input.resource)).path;
        this.assertUnprotected(resource);
        identity = fingerprint(resource);
      } catch { throw invalid(); }
    } else if (kind === 'outlook' && mode === 'drafts-only' && input.resource === undefined) {
      resource = 'Outlook';
    } else throw invalid();
    const id = randomUUID();
    return this.transaction(() => {
      if (kind === 'outlook') this.db.prepare("UPDATE host_grants SET revoked_at=? WHERE kind='outlook' AND revoked_at IS NULL").run(now);
      this.db.prepare('INSERT INTO host_grants VALUES(?,?,?,?,?,?,?,NULL)').run(id, kind, resource, mode, identity, expiresAt, now);
      return this.list().find(grant => grant.id === id)!;
    });
  }

  revoke(id: unknown) {
    if (typeof id !== 'string' || !uuid.test(id)) throw invalid();
    this.db.prepare('UPDATE host_grants SET revoked_at=? WHERE id=? AND revoked_at IS NULL').run(this.now(), id);
  }

  private assertUnprotected(path: string) {
    if (this.protectedRoots.some(root => contains(root, path) || contains(path, root))) throw invalid();
  }

  private resolveGrant(need: HostGrantNeed) {
    const grant = this.db.prepare(select + ' WHERE id=?').get(need.id) as StoredGrant | undefined;
    if (!grant || grant.kind !== need.kind || grant.revokedAt !== null ||
        grant.expiresAt !== null && grant.expiresAt <= this.now() ||
        grant.mode !== need.mode && !(need.mode === 'read' && grant.mode === 'read-write')) throw denied();
    if (grant.kind === 'folder') {
      try {
        this.assertUnprotected(grant.resource);
        if (fingerprint(grant.resource) !== grant.fingerprint) throw denied();
      } catch { throw denied(); }
    }
    return grant;
  }

  require(need: HostGrantNeed) {
    const { fingerprint: _fingerprint, ...record } = this.resolveGrant(need);
    return record;
  }

  outputFolder(need: HostGrantNeed & { kind: 'folder'; mode: 'read-write' }) {
    const grant = this.resolveGrant(need);
    const inode = grant.fingerprint?.split(':')[1];
    if (!inode) throw denied();
    return { root: grant.resource, inode };
  }

  folderPath(need: HostGrantNeed & { kind: 'folder' }, name: string) {
    try {
      const { resource } = this.require(need);
      const file = scopedPath(resource, name, 'project-preview');
      this.assertUnprotected(file);
      checkDirectory(dirname(file), true);
      return { resource, file };
    } catch { throw denied(); }
  }

  record(needs: readonly HostGrantNeed[], at: number, run: string | undefined, operation: string, result: string) {
    for (const { id } of needs) {
      this.db.prepare('INSERT INTO host_grant_uses SELECT id,?,?,?,?,? FROM host_grants WHERE id=?')
        .run(at, run ?? null, operation, result, Math.max(0, this.now() - at), id);
    }
  }
}
