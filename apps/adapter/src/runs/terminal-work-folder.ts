// The main assistant's own work folder for one conversation (owner decision 2026-12-10). Main has no project folder, so
// its agent terminal's folder commands (`cwd: "folder"`) run here, as the owner, like a project assistant's commands run
// in its project folder. The folder lives in the conversation's workspace under OEP's data folder, next to its
// attachments, and is made on first use. It is removed at startup once its conversation was deleted, the way startup
// cleans a conversation's unreferenced attachment files.
//
// The agent's commands can change anything in this folder, including the folder itself, so OEP's own writes and deletes
// here never follow a link: the workspace and its ancestors are checked first, a link or junction in place of the
// folder or the helper is removed as a link, and the helper is written to a new file and renamed into place (review
// fixes 2026-12-11).
import { randomUUID } from 'node:crypto';
import { lstatSync, mkdirSync, readFileSync, realpathSync, renameSync, rmdirSync, rmSync, unlinkSync, writeFileSync } from 'node:fs';
import type { Stats } from 'node:fs';
import { dirname, join } from 'node:path';
import { atRepo } from '../../../launcher/src/paths.ts';
import { checkDirectory, scopedPath } from './workspace.ts';

/** The no-send Outlook helper of the oep-office-automation Skill, copied into every work folder. */
export const outlookDraftHelper = 'oep-outlook-draft.ps1';
const workFolderName = 'terminal';

const entry = (path: string) => {
  try { return lstatSync(path); }
  catch (error) { if ((error as NodeJS.ErrnoException).code === 'ENOENT') return undefined; throw error; }
};

/** Removes a symbolic link or junction itself; its target is never touched. */
function removeLink(path: string, stats: Stats) {
  if (!stats.isSymbolicLink()) throw new Error('not a link');
  // Windows keeps directory links and junctions as directories, which unlink may refuse.
  try { unlinkSync(path); } catch { rmdirSync(path); }
}

/** A plain file with one name, reached by its own path: not a link, a junction, another reparse point or a hard link. */
function plainFile(path: string, stats: Stats) {
  if (!stats.isFile() || stats.isSymbolicLink() || stats.nlink !== 1) return false;
  try { return realpathSync.native(path).toLowerCase() === path.toLowerCase(); } catch { return false; }
}

function writeHelper(folder: string, bytes: Buffer) {
  const target = join(folder, outlookDraftHelper);
  const existing = entry(target);
  if (existing && plainFile(target, existing) && readFileSync(target).equals(bytes)) return;
  // A plain but outdated or changed helper is unlinked first: rename cannot replace a read-only file on Windows.
  if (existing && plainFile(target, existing)) unlinkSync(target);
  else if (existing) {
    // A link, junction or second name of another file: drop this name only, never write through it.
    if (existing.isSymbolicLink()) removeLink(target, existing);
    else if (existing.isDirectory()) throw new Error('helper name is a folder');
    else unlinkSync(target);
  }
  // A new file renamed into place replaces the name, never the contents of whatever the name pointed to.
  const staging = join(folder, `.${outlookDraftHelper}.${randomUUID()}.tmp`);
  writeFileSync(staging, bytes, { flag: 'wx' });
  try { renameSync(staging, target); }
  catch (error) { rmSync(staging, { force: true }); throw error; }
}

/**
 * Makes the conversation workspace one folder at a time below its deepest existing ancestor, which is checked first, so a
 * junction further up (the sessions folder) never gets a folder made through it. Every ancestor ends up checked.
 */
function makeWorkspace(workspace: string) {
  const missing: string[] = [];
  let at = workspace;
  while (!entry(at)) {
    missing.unshift(at);
    const up = dirname(at);
    if (up === at) throw new Error('no existing ancestor');
    at = up;
  }
  checkDirectory(at);
  for (const part of missing) { mkdirSync(part); checkDirectory(part); }
  if (!missing.length) checkDirectory(workspace);
}

/** Makes the work folder of a conversation workspace if needed, refreshes the helper in it, and returns its path. */
export function prepareTerminalWorkFolder(workspace: string, helper = atRepo('scripts', 'windows', outlookDraftHelper)) {
  makeWorkspace(workspace);
  const folder = scopedPath(workspace, workFolderName);
  const current = entry(folder);
  if (current?.isSymbolicLink()) removeLink(folder, current);
  if (!current || current.isSymbolicLink()) mkdirSync(folder);
  checkDirectory(folder);
  try { writeHelper(folder, readFileSync(helper)); }
  catch { /* The folder works without the helper; the Skill then writes its own script. */ }
  return folder;
}

/**
 * Removes the work folder of a deleted conversation. The workspace and its ancestors must be plain folders, or nothing
 * is removed; a link or junction in place of the work folder is removed as a link, and links inside it are removed,
 * never followed.
 */
export function removeTerminalWorkFolder(workspace: string) {
  if (!entry(workspace)) return;
  checkDirectory(workspace);
  const folder = scopedPath(workspace, workFolderName);
  const current = entry(folder);
  if (!current) return;
  if (current.isSymbolicLink()) return removeLink(folder, current);
  if (!current.isDirectory()) return unlinkSync(folder);
  checkDirectory(folder);
  rmSync(folder, { recursive: true, force: true });
}
