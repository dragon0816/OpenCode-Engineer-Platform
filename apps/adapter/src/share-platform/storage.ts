import { randomUUID } from 'node:crypto';
import { lstatSync, mkdirSync, renameSync, rmSync, writeFileSync } from 'node:fs';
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

export class ShareStorage {
  private readonly directory: string;
  private readonly credentials: ReturnType<typeof dpapiStorage>;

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
    try {
      if (!lstatSync(join(this.directory, file), { throwIfNoEntry: false })) return;
      return JSON.parse(openWorkspaceFile(this.directory, file, limit).data.toString('utf8')) as T;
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
      if (value === undefined) { rmSync(target, { force: true }); return; }
      writeFileSync(temporary, JSON.stringify(value), { flag: 'wx' });
      renameSync(temporary, target);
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
