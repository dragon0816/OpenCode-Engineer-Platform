// The main assistant's own work folder for one conversation (owner decision 2026-12-10). Main has no project folder, so
// its agent terminal's folder commands (`cwd: "folder"`) run here, as the owner, like a project assistant's commands run
// in its project folder. The folder lives in the conversation's workspace under OEP's data folder, next to its
// attachments, and is made on first use. It is removed at startup once its conversation was deleted, the way startup
// cleans a conversation's unreferenced attachment files.
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { atRepo } from '../../../launcher/src/paths.ts';
import { checkDirectory, scopedPath } from './workspace.ts';

/** The no-send Outlook helper of the oep-office-automation Skill, copied into every work folder. */
export const outlookDraftHelper = 'oep-outlook-draft.ps1';
const workFolderName = 'terminal';

/** Makes the work folder of a conversation workspace if needed, refreshes the helper in it, and returns its path. */
export function prepareTerminalWorkFolder(workspace: string, helper = atRepo('scripts', 'windows', outlookDraftHelper)) {
  const folder = scopedPath(workspace, workFolderName);
  mkdirSync(folder, { recursive: true });
  checkDirectory(folder);
  try {
    const bytes = readFileSync(helper);
    const target = join(folder, outlookDraftHelper);
    if (!existsSync(target) || !readFileSync(target).equals(bytes)) writeFileSync(target, bytes);
  } catch { /* The folder works without the helper; the Skill then writes its own script. */ }
  return folder;
}

/** Removes the work folder of a deleted conversation. Links inside it are removed, never followed. */
export function removeTerminalWorkFolder(workspace: string) {
  rmSync(scopedPath(workspace, workFolderName), { recursive: true, force: true });
}
