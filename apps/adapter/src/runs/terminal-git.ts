import { createHash } from 'node:crypto';
import { lstatSync, readFileSync, readdirSync, realpathSync } from 'node:fs';
import { isAbsolute, join } from 'node:path';
import { HttpError } from '../http/errors.ts';
import { blockedExternalName, blockedExternalText } from './external-sources.ts';
import { batchWorkspaceChecks, scopedPath } from './workspace.ts';

type GitPin = { path: string; sha256: string };
const digest = (data: Uint8Array) => createHash('sha256').update(data).digest('hex');
const unavailable = () => new HttpError(503, 'terminal-git-unavailable');
let pin: GitPin | undefined;

export function terminalGitExecutable() {
  // The Git for Windows cmd shim starts a second process. Use the installed native binary under Program Files.
  if (process.platform !== 'win32') throw unavailable();
  if (!pin) {
    for (const base of [process.env.ProgramW6432, process.env.ProgramFiles, process.env['ProgramFiles(x86)']]) {
      if (!base || !isAbsolute(base)) continue;
      const path = join(base, 'Git', 'mingw64', 'bin', 'git.exe');
      try {
        if (realpathSync.native(path).toLowerCase() !== path.toLowerCase() || !lstatSync(path).isFile()) continue;
        pin = { path, sha256: digest(readFileSync(path)) };
        break;
      } catch { /* Try the next supported installation directory. */ }
    }
  }
  try {
    if (pin && realpathSync.native(pin.path).toLowerCase() === pin.path.toLowerCase() &&
        digest(readFileSync(pin.path)) === pin.sha256) return pin.path;
  } catch { /* The pinned installation is no longer available. */ }
  throw unavailable();
}

const maxFiles = 4_000;
const maxBytes = 128 * 1024 * 1024;
const excluded = /(?:^|\/)(?:node_modules|__pycache__|\.pytest_cache|\.git)(?:\/|$)/i;
const metadata = /^(?:HEAD|index|packed-refs|shallow|refs\/(?:heads|remotes|tags)(?:\/[\w.-]+)+|objects\/(?:[a-f\d]{2}\/[a-f\d]{38}|pack\/pack-[a-f\d]{40}\.(?:idx|pack)))$/;
const metadataDirectory = /^(?:refs(?:\/(?:heads|remotes|tags)(?:\/[\w.-]+)*)?|objects(?:\/(?:pack|[a-f\d]{2}))?)$/;

export function terminalGitSnapshot(root: string, workingTree: boolean, check: () => void) {
  const dotGit = join(root, '.git');
  let files: string[] = [];
  let visited = 0;
  const visit = (prefix: string, git: boolean, depth = 0) => {
    const here = prefix ? scopedPath(root, prefix, 'project-preview') : root;
    if (depth > 16 || !lstatSync(here).isDirectory() || realpathSync.native(here).toLowerCase() !== here.toLowerCase()) throw unavailable();
    for (const entry of readdirSync(here, { withFileTypes: true })) {
      check();
      if (++visited > maxFiles * 2) throw unavailable();
      const name = prefix ? `${prefix}/${entry.name}` : entry.name;
      if (git) {
        const rel = name.slice('.git/'.length);
        if (entry.isDirectory() ? !metadataDirectory.test(rel) : !metadata.test(rel)) continue;
      } else if (excluded.test(name) || blockedExternalName.test(name) || /^output(?:\/|$)/i.test(name)) continue;
      if (entry.isDirectory()) visit(name, git, depth + 1);
      else {
        if (!entry.isFile() || files.length >= maxFiles) throw unavailable();
        files.push(name);
      }
    }
  };
  try {
    if (!lstatSync(dotGit).isDirectory()) throw unavailable();
    visit('.git', true);
    if (!files.includes('.git/HEAD')) throw unavailable();
    if (workingTree) visit('', false);
    const paths = files.map(name => scopedPath(root, name, 'project-preview'));
    const verified = batchWorkspaceChecks(paths);
    const result = new Map<string, Buffer>([['.git/config', Buffer.from('[core]\nrepositoryformatversion = 0\nfilemode = false\n')]]);
    let total = 0;
    for (const name of files.sort()) {
      check();
      const data = verified.file(root, name, maxBytes - total, 'project-preview').data;
      total += data.length;
      if (!name.startsWith('.git/') && blockedExternalText.test(data.toString('utf8'))) throw unavailable();
      result.set(name, data);
    }
    return [...result];
  } catch { check(); throw unavailable(); }
}
