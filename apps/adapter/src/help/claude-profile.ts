import { linkSync, lstatSync, mkdirSync, symlinkSync } from 'node:fs';
import { join } from 'node:path';

/** Share only the native credential file and conversation store with the isolated Claude config. */
export function stageClaudeHelpProfile(profile: string, ownerConfig: string, resumable: boolean) {
  const credentials = join(ownerConfig, '.credentials.json');
  const file = lstatSync(credentials, { throwIfNoEntry: false });
  if (file) {
    if (!file.isFile()) throw new Error('Claude credential storage is not a regular file');
    const target = join(profile, '.credentials.json');
    try { linkSync(credentials, target); }
    catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'EXDEV') throw error;
      symlinkSync(credentials, target, 'file');
    }
  }
  if (resumable) {
    const projects = join(ownerConfig, 'projects');
    mkdirSync(projects, { recursive: true });
    if (!lstatSync(projects).isDirectory()) throw new Error('Claude conversation storage is not a regular directory');
    symlinkSync(projects, join(profile, 'projects'), 'junction');
  }
}
