import { randomUUID } from 'node:crypto';
import { lstatSync, mkdirSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import type { BigIntStats } from 'node:fs';
import { join } from 'node:path';
import { HttpError } from '../http/errors.ts';
import { dpapiStorage } from '../opencode/mcp-oauth-storage.ts';
import { checkDirectory, openWorkspaceFile } from '../runs/workspace.ts';
import type { Endpoint } from './transport.ts';

export const sharePlatformFolder = 'share-platform';
export type EndpointName = 'portal' | 'bridge';
type StateFile = 'settings.json' | 'catalog.json' | 'submissions.json' | 'items.json' | 'uploads.json';
export type Binding = { ref: string; expiresAt?: string };
export type Settings = {
  profile: string;
  portal?: Endpoint;
  bridge?: Endpoint;
  member?: Binding & { actor: string };
  device?: Binding & { id: string };
};

/** The identity of one version of a state file: every write renames a new file into place, so a new write changes it. */
const version = (file: Pick<BigIntStats, 'dev' | 'ino' | 'size' | 'birthtimeNs' | 'mtimeNs' | 'ctimeNs'>) =>
  [file.dev, file.ino, file.size, file.birthtimeNs, file.mtimeNs, file.ctimeNs].join(':');

export class ShareStorage {
  private readonly directory: string;
  private readonly credentials: ReturnType<typeof dpapiStorage>;
  /**
   * The text of each state file as this process last wrote or read it through the full check, by file version. The
   * Windows check of a read starts a separate process; the upload journal is read on every list and every chunk, so an
   * unchanged file is answered from here and only a file that changed since (another OEP process) is read again.
   */
  private readonly known = new Map<StateFile, { version: string; text: string }>();

  constructor(root: string, credentials = dpapiStorage(join(root, sharePlatformFolder), 'credentials')) {
    this.directory = join(root, sharePlatformFolder);
    this.credentials = credentials;
  }

  readSettings(): Settings {
    return this.read<Settings>('settings.json', 8192) ?? { profile: randomUUID() };
  }

  saveSettings(settings: Settings) {
    this.write('settings.json', settings);
  }

  read<T>(file: StateFile, limit: number): T | undefined {
    const path = join(this.directory, file);
    try {
      const before = lstatSync(path, { bigint: true, throwIfNoEntry: false });
      if (!before) { this.known.delete(file); return; }
      const known = this.known.get(file);
      if (before.isFile() && known?.version === version(before) && Buffer.byteLength(known.text) <= limit) {
        return JSON.parse(known.text) as T;
      }
      this.known.delete(file);
      const text = openWorkspaceFile(this.directory, file, limit).data.toString('utf8');
      const value = JSON.parse(text) as T;
      const after = lstatSync(path, { bigint: true, throwIfNoEntry: false });
      if (after && version(after) === version(before)) this.known.set(file, { version: version(after), text });
      return value;
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') return;
      throw new HttpError(500, 'share-storage');
    }
  }

  write(file: StateFile, value?: object) {
    const target = join(this.directory, file);
    const temporary = target + '.' + randomUUID() + '.tmp';
    try {
      mkdirSync(this.directory, { recursive: true });
      checkDirectory(this.directory);
      this.known.delete(file);
      if (value === undefined) { rmSync(target, { force: true }); return; }
      const text = JSON.stringify(value);
      writeFileSync(temporary, text, { flag: 'wx' });
      const written = lstatSync(temporary, { bigint: true });
      renameSync(temporary, target);
      // A rename keeps the file (only its change time moves); anything else that replaced it in between is another file.
      const placed = lstatSync(target, { bigint: true, throwIfNoEntry: false });
      if (placed && version({ ...placed, ctimeNs: 0n }) === version({ ...written, ctimeNs: 0n })) {
        this.known.set(file, { version: version(placed), text });
      }
    } catch { throw new HttpError(500, 'share-storage'); }
    finally { rmSync(temporary, { force: true }); }
  }

  /**
   * A folder of the Share Platform state for package files: `outbox` holds packages waiting to finish uploading (so an
   * upload resumes after a restart), `downloads` holds `<sha256>.part` files of streamed downloads (contract v2 §5.4).
   */
  folder(name: 'outbox' | 'downloads') {
    const folder = join(this.directory, name);
    try {
      mkdirSync(folder, { recursive: true });
      checkDirectory(this.directory);
      checkDirectory(folder);
    } catch { throw new HttpError(500, 'share-storage'); }
    return folder;
  }

  credential(ref: string): unknown {
    try { return this.credentials.read(ref); }
    catch { throw new HttpError(500, 'share-storage'); }
  }

  saveCredential(ref: string, value?: object) {
    try { this.credentials.write(ref, value); }
    catch { throw new HttpError(500, 'share-storage'); }
  }
}
