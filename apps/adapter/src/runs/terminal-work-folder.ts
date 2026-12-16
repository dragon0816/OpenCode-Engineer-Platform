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
import { programBase } from '../opencode/terminal-shell.ts';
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

/** The helper's parameters that take a value; `-List` and `-LoadOnly` are its switches. `-OutDir` (a folder anywhere) is not here. */
const helperValues = new Set(['-keyword', '-to', '-cc', '-subject', '-body', '-folders', '-days', '-maxthreads']);
const helperStart = ['-noprofile', '-executionpolicy', 'bypass', '-file'];

/** The helper as OEP ships it, in the installed release, outside every folder the assistant's commands run in. */
export const shippedOutlookHelper = () => atRepo('scripts', 'windows', outlookDraftHelper);

/**
 * Whether a folder command is the Outlook Skill's own helper, the one direct PowerShell call that runs without a card
 * (owner decision 2026-12-17: 「PowerShell 一律跳卡片，Outlook 技能例外」). It must be exactly what the Skill writes:
 * `powershell -NoProfile -ExecutionPolicy Bypass -File oep-outlook-draft.ps1` and then only the helper's own parameters,
 * each once, a value never starting with `-`; and run in Main's work folder (no subfolder, checked by the caller).
 * Any other `-File` or script goes to the card. What runs is the shipped helper (`outlookHelperLaunch`), never the
 * copy in the work folder: another command of the turn could change that copy between a check and the start
 * (review fix 2026-12-17).
 */
export function outlookHelperCommand(command: { program: string; args: readonly string[]; subfolder?: string },
  helper = shippedOutlookHelper()) {
  if (programBase(command.program) !== 'powershell' || command.subfolder !== undefined) return false;
  const { args } = command;
  if (args.length < 5 || helperStart.some((word, index) => args[index].toLowerCase() !== word) ||
      args[4].toLowerCase() !== outlookDraftHelper) return false;
  const seen = new Set<string>();
  for (let index = 5; index < args.length; index++) {
    const name = args[index].toLowerCase();
    if (seen.has(name)) return false;
    seen.add(name);
    if (name === '-list' || name === '-loadonly') continue;
    const value = args[++index];
    if (!helperValues.has(name) || value === undefined || value.startsWith('-')) return false;
  }
  try { return lstatSync(helper).isFile(); } catch { return false; }
}

/**
 * The helper command as it starts: `-File` names the shipped helper by its real path. The command still runs in Main's
 * work folder, where the helper saves its .msg files (it uses the current folder).
 */
export function outlookHelperLaunch<T extends { args: readonly string[] }>(command: T, helper = shippedOutlookHelper()): T & { args: string[] } {
  return { ...command, args: [...command.args.slice(0, 4), realpathSync.native(helper), ...command.args.slice(5)] };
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
