import { createHash } from 'node:crypto';
import { createReadStream, existsSync, mkdirSync, mkdtempSync, readFileSync } from 'node:fs';
import { basename, dirname, isAbsolute, join, resolve } from 'node:path';

export const repo = resolve(process.env.OEP_REPO_ROOT ?? process.cwd());
export const atRepo = (...parts: string[]) => join(repo, ...parts);

/**
 * The Python that OEP carries: the bundled one in a release, the configured one or the first on PATH in a checkout.
 * It is signed by its publisher, which is why OEP's Windows helpers run on it (see scripts/windows/oep_job.py).
 */
export function oepPython(env: NodeJS.ProcessEnv = process.env) {
  const bundled = join(repo, 'vendor', 'python', 'python.exe');
  return existsSync(bundled) ? bundled : env.OEP_PYTHON || 'python';
}

const interpreters = new Map<string, string>();

/**
 * The interpreter behind a virtual environment's python.exe. That file only starts the real Python as a child process,
 * so the process OEP started would not be the one that holds a Job, and its PID not the one a launch permit names. The
 * helpers need no installed packages, so they run on the real one. A release's bundled Python is returned as it is.
 */
function interpreter(python: string) {
  let found = interpreters.get(python);
  if (found) return found;
  found = python;
  try {
    const home = isAbsolute(python) && /^home\s*=\s*(.+?)\s*$/m.exec(readFileSync(join(dirname(dirname(python)), 'pyvenv.cfg'), 'utf8'))?.[1];
    if (home && existsSync(join(home, basename(python)))) found = join(home, basename(python));
  } catch { /* No virtual environment. */ }
  interpreters.set(python, found);
  return found;
}

/**
 * How OEP starts one of its Windows helper scripts: isolated from the user's Python settings (-I), without site
 * packages (-S) and without writing cache files next to the script (-B).
 */
export const pythonHelper = (script: string) => ({ file: interpreter(oepPython()), args: ['-I', '-S', '-B', atRepo('scripts', 'windows', script)] });

export function dataDirectory() {
  const root = process.env.OEP_DATA_DIR || (process.env.LOCALAPPDATA && join(process.env.LOCALAPPDATA, 'OEP'));
  if (!root || !isAbsolute(root)) throw new Error('OEP data directory must be absolute');
  mkdirSync(root, { recursive: true });
  return mkdtempSync(join(root, 'phase1-'));
}

export async function sha256(path: string) {
  const hash = createHash('sha256');
  for await (const chunk of createReadStream(path)) hash.update(chunk);
  return hash.digest('hex');
}
