import { randomUUID } from 'node:crypto';
import { lstatSync, mkdirSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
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

/**
 * The Share Platform state files of each data folder, as this process holds them (`undefined`: no such file). Only the
 * launcher that holds the data folder's lock (`acquireBrowserLauncher`) runs OEP on it, and only `ShareStorage` writes
 * these files, so after one load through the full Windows file check this copy is the state: reads answer from it and
 * never read the disk again, and every write still goes through the folder check before it changes the copy. Reading
 * the disk on every call started the file probe (a separate process, blocking) for each list, tick and upload chunk.
 * All `ShareStorage` objects of one folder share the copy, so an upload worker that finishes after an adapter restart
 * stays in step with the new adapter.
 */
const states = new Map<string, Map<StateFile, string | undefined>>();

export class ShareStorage {
  private readonly directory: string;
  private readonly credentials: ReturnType<typeof dpapiStorage>;
  private readonly state: Map<StateFile, string | undefined>;
  /** Files this object loaded through the full check or wrote: a new object (a new adapter) loads each file once. */
  private readonly loaded = new Set<StateFile>();

  constructor(root: string, credentials = dpapiStorage(join(root, sharePlatformFolder), 'credentials')) {
    this.directory = join(root, sharePlatformFolder);
    this.credentials = credentials;
    const key = process.platform === 'win32' ? resolve(this.directory).toLowerCase() : resolve(this.directory);
    this.state = states.get(key) ?? new Map();
    states.set(key, this.state);
  }

  readSettings(): Settings {
    return this.read<Settings>('settings.json', 8192) ?? { profile: randomUUID() };
  }

  saveSettings(settings: Settings) {
    this.write('settings.json', settings);
  }

  read<T>(file: StateFile, limit: number): T | undefined {
    try {
      if (!this.loaded.has(file) || !this.state.has(file)) this.load(file, limit);
      const text = this.state.get(file);
      if (text === undefined) return;
      if (Buffer.byteLength(text) > limit) throw new RangeError('share state file too large');
      // Each read parses its own copy: callers change what they get before they write it back.
      return JSON.parse(text) as T;
    } catch { throw new HttpError(500, 'share-storage'); }
  }

  /** Reads a state file from disk through the full Windows file check. A failed check forgets this process's copy. */
  private load(file: StateFile, limit: number) {
    this.state.delete(file);
    let text: string | undefined;
    try {
      if (lstatSync(join(this.directory, file), { throwIfNoEntry: false })) {
        text = openWorkspaceFile(this.directory, file, limit).data.toString('utf8');
      }
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
    }
    this.state.set(file, text);
    this.loaded.add(file);
  }

  write(file: StateFile, value?: object) {
    const target = join(this.directory, file);
    const temporary = target + '.' + randomUUID() + '.tmp';
    // Until the write is done the file is unknown: a failed write leaves the next read a full load.
    this.state.delete(file);
    try {
      mkdirSync(this.directory, { recursive: true });
      checkDirectory(this.directory);
      const text = value === undefined ? undefined : JSON.stringify(value);
      if (text === undefined) rmSync(target, { force: true });
      else {
        writeFileSync(temporary, text, { flag: 'wx' });
        renameSync(temporary, target);
      }
      this.state.set(file, text);
      this.loaded.add(file);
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
