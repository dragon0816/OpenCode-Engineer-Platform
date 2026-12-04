import { lstatSync, mkdtempSync, readdirSync, rmSync } from 'node:fs';
import { join } from 'node:path';

export function createHelperHelpDirectory(root: string) {
  return mkdtempSync(join(root, 'helper-help-' + process.pid + '-'));
}

export function cleanHelperHelpDirectories(root: string) {
  for (const entry of readdirSync(root, { withFileTypes: true })) {
    const match = /^helper-help-(?:(\d{1,10})-)?[a-z0-9]{6}$/i.exec(entry.name);
    if (!match || !entry.isDirectory()) continue;
    if (match[1]) {
      try { process.kill(Number(match[1]), 0); continue; }
      catch (error) { if ((error as NodeJS.ErrnoException).code !== 'ESRCH') continue; }
    }
    const folder = join(root, entry.name);
    // Do not act on a reparse point or a folder from another active adapter.
    try {
      if (lstatSync(folder).isDirectory()) rmSync(folder, { recursive: true, force: true });
    } catch { /* A later startup can retry an inaccessible folder. */ }
  }
}
