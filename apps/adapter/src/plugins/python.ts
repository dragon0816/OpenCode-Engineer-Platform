import { execFileSync, spawn } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { existsSync, lstatSync, mkdirSync, writeFileSync } from 'node:fs';
import { copyFile, cp, mkdir, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import { createServer } from 'node:net';
import type { AddressInfo } from 'node:net';
import { basename, isAbsolute, join, relative } from 'node:path';
import { atRepo, pythonHelper } from '../../../launcher/src/paths.ts';
import { ocrMethods } from '../bi/document-ocr.ts';
import { convertAssetMethod } from '../bi/document-worker.ts';
import { checkDirectory, openWorkspaceFile, scopedPath } from '../runs/workspace.ts';
import { networkFrameLimit } from './network.ts';
import type { PluginManifest, VerifiedPlugin } from './package.ts';
import { PluginError, requirePlugin } from './zip.ts';

type Worker = PluginManifest['components']['pythonWorkers'][number];
type PythonFiles = { base: string; dependencies: { path: string; from: string }[] };
const environment = () => {
  const { SystemRoot, WINDIR, PATH, TEMP, TMP } = process.env;
  return { SystemRoot, WINDIR, PATH, TEMP, TMP };
};
const inspect = String.raw`
import importlib.metadata as metadata
import importlib.util as util
import json, pathlib, sys
assert sys.version_info[:2] == (3, 12)
base = pathlib.Path(sys.base_prefix).resolve(strict=True)
dependencies = {}
for dependency in json.loads(sys.argv[1]):
    dist = metadata.distribution(dependency["distribution"])
    root = pathlib.Path(dist.locate_file("")).resolve(strict=True)
    spec = util.find_spec(dependency["module"])
    assert spec is not None and dist.files
    files = []
    for entry in dist.files:
        if ".." in entry.parts or entry.is_absolute() or entry.suffix.lower() in (".pyc", ".pth"):
            continue
        path = pathlib.Path(dist.locate_file(entry))
        if not path.is_file():
            continue
        resolved = path.resolve(strict=True)
        assert resolved.is_relative_to(root) and not path.is_symlink()
        dependencies[str(entry)] = str(resolved)
        files.append(resolved)
    assert spec.origin and pathlib.Path(spec.origin).resolve() in files
print(json.dumps({"base": str(base), "dependencies": [
    {"path": path, "from": source} for path, source in dependencies.items()
]}))
`;

function pythonFiles(dependencies: Worker['dependencies']): PythonFiles {
  try {
    const result = execFileSync(process.env.OEP_PYTHON || 'python.exe', ['-I', '-B', '-c', inspect, JSON.stringify(dependencies)], {
      env: environment(), encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'], windowsHide: true, timeout: 12_000,
    });
    const files = JSON.parse(result) as PythonFiles;
    requirePlugin(isAbsolute(files.base) && files.dependencies.length <= 16_000 && files.dependencies.every(({ path, from }) =>
      isAbsolute(from) && !isAbsolute(path) && !path.split(/[\\/]/).some((part) => !part || part === '.' || part === '..' || part.includes(':'))));
    return files;
  } catch { throw new PluginError('python-dependencies'); }
}

export function validatePythonDependencies(plugin: VerifiedPlugin) {
  for (const worker of plugin.manifest.components.pythonWorkers) {
    if (worker.dependencies.length) pythonFiles(worker.dependencies);
  }
}

async function stagePython(stage: string, files: PythonFiles, signal: AbortSignal) {
  const options = { recursive: true, filter: (path: string) => {
    signal.throwIfAborted();
    return !['site-packages', '__pycache__', 'test', 'tests', 'ensurepip', 'idlelib', 'tkinter'].includes(basename(path).toLowerCase());
  } };
  const libraries = (await readdir(files.base, { withFileTypes: true })).filter((file) =>
    file.isFile() && /^(?:python\.exe|[\w.-]+\.(?:dll|pyd)|python312\.zip)$/i.test(file.name));
  await Promise.all(libraries.map(({ name }) => copyFile(join(files.base, name), join(stage, name))));
  for (const name of ['DLLs', 'Lib']) {
    const from = join(files.base, name);
    if (existsSync(from)) await cp(from, join(stage, name), options);
  }
  // The embeddable distribution keeps native stdlib extensions next to python.exe.
  const stdlib = libraries.some(({ name }) => name === 'python312.zip') ? ['python312.zip', '.'] : ['Lib', 'DLLs'];
  await writeFile(join(stage, 'python312._pth'), stdlib.join('\n') + '\n', { flag: 'wx' });
  for (const { path, from } of files.dependencies) {
    signal.throwIfAborted();
    const target = join(stage, 'dependencies', path);
    requirePlugin(!relative(join(stage, 'dependencies'), target).startsWith('..'), 'python-dependencies');
    await mkdir(join(target, '..'), { recursive: true });
    await copyFile(from, target);
  }
}

async function stagePackage(stage: string, payload: ReadonlyMap<string, Uint8Array>, signal: AbortSignal) {
  for (const [name, bytes] of payload) {
    signal.throwIfAborted();
    const target = join(stage, 'package', name.slice('payload/'.length));
    await mkdir(join(target, '..'), { recursive: true });
    await writeFile(target, bytes, { flag: 'wx' });
  }
  await copyFile(atRepo('workers/plugins/bootstrap.py'), join(stage, 'bootstrap.py'));
}

type RPC = (method: string, params: Record<string, unknown>) => Promise<unknown>;
const frameLimit = 256 * 1024;
const maxCalls = 512;
// The wrapper that isolates a worker runs on the Python OEP carries and calls Windows directly
// (scripts/windows/plugin-job.py). It used to be Windows PowerShell with OEP's own compiled Job code.
const jobWrapper = () => pythonHelper('plugin-job.py');
const jobEnvironment = (scratch: string, instance: string) => ({
  SystemRoot: process.env.SystemRoot, WINDIR: process.env.SystemRoot,
  USERPROFILE: process.env.USERPROFILE, LOCALAPPDATA: process.env.LOCALAPPDATA,
  PATH: join(process.env.SystemRoot!, 'System32'), PATHEXT: '.EXE', TEMP: scratch, TMP: scratch, OEP_PLUGIN_INSTANCE: instance,
});

function removeProfile(scratch: string, instance: string) {
  if (existsSync(join(scratch, 'clean'))) return;
  const record = join(scratch, 'project-profile');
  const profile = existsSync(record) ? openWorkspaceFile(scratch, 'project-profile', 32).data.toString() : undefined;
  if (profile && !/^[a-f\d]{32}$/.test(profile)) throw new PluginError('isolation-unavailable');
  const wrapper = jobWrapper();
  execFileSync(wrapper.file, wrapper.args, { cwd: scratch, windowsHide: true, stdio: 'ignore',
    env: { ...jobEnvironment(scratch, instance), OEP_PLUGIN_RECOVER: '1', ...(profile && { OEP_PLUGIN_PROJECT: profile }) }, timeout: 10_000 });
}

export async function recoverPythonJobs(root: string) {
  const parent = join(root, 'plugin-workers');
  if (process.platform !== 'win32' || !process.env.SystemRoot || !existsSync(parent)) return;
  checkDirectory(parent);
  for (const entry of await readdir(parent, { withFileTypes: true })) {
    if (!entry.isDirectory() || !/^[a-f\d]{32}$/.test(entry.name)) continue;
    const scratch = join(parent, entry.name);
    try {
      const owner = Number(openWorkspaceFile(scratch, 'owner', 20).data.toString());
      if (!Number.isSafeInteger(owner) || owner < 1) continue;
      try { process.kill(owner, 0); continue; }
      catch (error) { if ((error as NodeJS.ErrnoException).code !== 'ESRCH') continue; }
      // An old supervisor watches the owner handle. Let it close the Job before retiring its profile.
      await new Promise((resolve) => setTimeout(resolve, 350));
      removeProfile(scratch, entry.name);
      await rm(scratch, { recursive: true, force: true, maxRetries: 5, retryDelay: 150 });
    } catch { /* Leave an unverifiable or locked directory for the next startup. */ }
  }
}

export function runPython(root: string, plugin: VerifiedPlugin, worker: Worker, input: unknown, signal: AbortSignal,
  ready: () => void, rpc: RPC, resultLimit = frameLimit, ocrFrameLimit = frameLimit, workerEnvironment?: Readonly<Record<string, string>>,
  convertFiles?: ReadonlyMap<string, Uint8Array>, files?: Pick<PythonJobOptions, 'stage' | 'collect'>) {
  const payload = new Map<string, Uint8Array>(plugin.manifest.files.map(({ path }) => ['payload/' + path, plugin.payload.get('payload/' + path)!]));
  for (const [name, bytes] of convertFiles ?? []) payload.set('payload/owner-convert/' + name, bytes);
  return runPythonJob(root, payload, worker, input, signal, ready, rpc, resultLimit, ocrFrameLimit, undefined, undefined,
    { workerEnvironment, outbound: Boolean(plugin.manifest.permissions.outboundHosts), ...files });
}

/**
 * Extra options for builder sandbox runs. `libraries` are host-managed site-packages folders copied read-only into the
 * stage (searched in order, before declared dependencies). `limits` tighten the Job. `collect` reads the workspace
 * folder from the host side after the worker has exited and its Job is verified empty, before the stage is removed.
 */
export type PythonJobOptions = {
  libraries?: readonly string[];
  libraryEntries?: readonly string[];
  limits?: { memoryBytes: number; cpuMs: number; cpuRate: number };
  collect?: (workspace: string) => Promise<void> | void;
  terminal?: { writable: boolean; git?: { executable: string; args: readonly string[] } };
  workerEnvironment?: Readonly<Record<string, string>>;
  outbound?: boolean;
  /**
   * Copies files from disk into the job's read-only input folder (`workspace/input`, the worker's `in/`) after the
   * Python stage is ready and before the worker starts; `workspace/output` (`out/`) is the worker's writable folder.
   * Gets both folder paths; the output path stays valid while the worker runs.
   */
  stage?: (input: string, output: string) => Promise<void>;
};

export const terminalCaptureLimit = 10_000;

async function captureTerminal(stream: AsyncIterable<Buffer>) {
  const chunks: Buffer[] = [];
  let bytes = 0;
  for await (const chunk of stream) {
    if (bytes < terminalCaptureLimit) chunks.push(chunk.subarray(0, terminalCaptureLimit - bytes));
    bytes += chunk.length;
  }
  return { text: Buffer.concat(chunks).toString('utf8'), truncated: bytes > terminalCaptureLimit };
}

async function stageLibraries(stage: string, libraries: readonly string[], signal: AbortSignal, entries?: readonly string[]) {
  for (const [index, from] of libraries.entries()) {
    checkDirectory(from);
    await cp(from, join(stage, 'libraries', String(index).padStart(2, '0')), { recursive: true, verbatimSymlinks: true,
      filter: (path: string) => {
        signal.throwIfAborted();
        const top = relative(from, path).split(/[\\/]/)[0];
        if (entries && top && !entries.includes(top)) return false;
        if (lstatSync(path).isSymbolicLink()) throw new PluginError('python-dependencies');
        return basename(path).toLowerCase() !== '__pycache__' && !/\.pth$/i.test(path);
      } });
  }
}

// Payloads come from the verified plugin archive or the host's built-in workers.
export async function runPythonJob(root: string, payload: ReadonlyMap<string, Uint8Array>, worker: Pick<Worker, 'entry' | 'timeoutMs' | 'dependencies'>,
  input: unknown, signal: AbortSignal, ready: () => void, rpc: RPC, resultLimit = frameLimit, ocrFrameLimit = frameLimit,
  workspace?: ReadonlyMap<string, Uint8Array>, projectProfile?: string, options: PythonJobOptions = {}) {
  requirePlugin(process.platform === 'win32' && process.env.SystemRoot, 'isolation-unavailable');
  if (projectProfile && !/^[a-f\d]{32}$/.test(projectProfile)) throw new PluginError('isolation-unavailable');
  const { limits, terminal } = options;
  const git = terminal?.git;
  if (limits && (![limits.memoryBytes, limits.cpuMs, limits.cpuRate].every(Number.isSafeInteger) ||
      limits.memoryBytes < 64 * 1024 * 1024 || limits.memoryBytes > 8 * 1024 ** 3 || limits.cpuMs < 100 || limits.cpuMs > 3_600_000 ||
      limits.cpuRate < 1 || limits.cpuRate > 100)) throw new PluginError('isolation-unavailable');
  const parent = join(root, 'plugin-workers');
  mkdirSync(parent, { recursive: true });
  checkDirectory(parent);
  const instance = randomUUID().replaceAll('-', '');
  const scratch = join(parent, instance);
  const stage = join(scratch, 'runtime');
  const stop = join(scratch, 'stop');
  const clean = join(scratch, 'clean');
  const sentinel = join(scratch, 'private');
  const probe = createServer((socket) => socket.destroy());
  await mkdir(scratch);
  let launched = false;
  try {
    await writeFile(join(scratch, 'owner'), String(process.pid), { flag: 'wx' });
    if (projectProfile) await writeFile(join(scratch, 'project-profile'), projectProfile, { flag: 'wx' });
    await mkdir(stage);
    await writeFile(sentinel, 'private', { flag: 'wx' });
    if (git) await writeFile(join(stage, 'git-args.json'), JSON.stringify(git.args), { flag: 'wx' });
    else {
      const files = pythonFiles(worker.dependencies);
      await stagePython(stage, files, signal);
      await stagePackage(stage, payload, signal);
        if (options.libraries?.length) await stageLibraries(stage, options.libraries, signal, options.libraryEntries);
    }
    if (options.stage && !workspace && !terminal) {
      const inputRoot = join(stage, 'workspace', 'input');
      const outputRoot = join(stage, 'workspace', 'output');
      await mkdir(inputRoot, { recursive: true });
      await mkdir(outputRoot);
      await options.stage(inputRoot, outputRoot);
    }
    if (workspace) {
      const inputRoot = join(stage, 'workspace', terminal ? 'project' : 'input');
      await mkdir(inputRoot, { recursive: true });
      await mkdir(terminal ? join(inputRoot, 'output') : join(stage, 'workspace', 'output'));
      if (git) for (const directory of ['objects', 'refs']) await mkdir(join(inputRoot, '.git', directory), { recursive: true });
      for (const [name, data] of workspace) {
        signal.throwIfAborted();
        const dest = scopedPath(inputRoot, name, terminal ? 'project-preview' : 'python-payload');
        await mkdir(join(dest, '..'), { recursive: true });
        await writeFile(dest, data, { flag: 'wx' });
      }
    }
    signal.throwIfAborted();
    if (!git) await new Promise<void>((resolve, reject) => {
      probe.once('error', reject);
      probe.listen(0, '127.0.0.1', () => { probe.off('error', reject); resolve(); });
    });
    signal.throwIfAborted();
    if (git) ready();
    const wrapper = jobWrapper();
    const child = spawn(wrapper.file, wrapper.args, {
        cwd: scratch, windowsHide: true, stdio: ['pipe', 'pipe', git ? 'pipe' : 'ignore'],
        env: { ...jobEnvironment(scratch, instance), OEP_PLUGIN_STAGE: stage, OEP_PLUGIN_STOP: stop, OEP_PLUGIN_CLEAN: clean,
          OEP_PLUGIN_TIMEOUT: String(worker.timeoutMs + 5_000), OEP_PLUGIN_OWNER: String(process.pid),
          ...((workspace || options.stage) && { OEP_PLUGIN_WORKSPACE: '1' }), ...(projectProfile && { OEP_PLUGIN_PROJECT: projectProfile }),
          ...(terminal && { OEP_PLUGIN_TERMINAL: terminal.writable ? 'write' : 'read' }),
          ...(git && { OEP_PLUGIN_GIT: git.executable }),
          ...(limits && { OEP_PLUGIN_SANDBOX: `${limits.memoryBytes},${limits.cpuMs},${limits.cpuRate}` }) },
      });
    launched = true;
    const finished = new Promise<number | null>((resolve) => {
      child.on('error', () => {});
      child.once('close', resolve);
    });
    const stdin = child.stdin!;
    const stdoutPipe = child.stdout!;
    stdin.on('error', () => {});
    let killTimer: NodeJS.Timeout | undefined;
    const end = () => {
      try { writeFileSync(stop, '', { flag: 'wx' }); } catch { /* Stop requests are idempotent. */ }
      stdin.end();
      killTimer ??= setTimeout(() => child.kill(), 5_000).unref();
    };
    signal.addEventListener('abort', end, { once: true });
    if (signal.aborted) end();
    const send = (value: unknown) => stdin.write(JSON.stringify(value) + '\n');
    const chunks: Buffer[] = [];
    let buffered = 0;
    let started = false;
    let sequence = 0;
    let result: unknown;
    let returned = false;
    const outboundLimit = options.outbound ? networkFrameLimit : frameLimit;
    const bufferLimit = Math.max(resultLimit, ocrFrameLimit, outboundLimit);
    try {
      if (git) {
        stdin.end();
        const [stdout, stderr, code] = await Promise.all([captureTerminal(stdoutPipe), captureTerminal(child.stderr!), finished]);
        signal.throwIfAborted();
        requirePlugin(code === 0, 'isolation-unavailable');
        const exitCode = Number(await readFile(join(scratch, 'exit-code'), 'utf8'));
        requirePlugin(Number.isSafeInteger(exitCode) && exitCode >= 0, 'worker-failed');
        return { stdout: stdout.text, stderr: stderr.text, truncated: stdout.truncated || stderr.truncated, exitCode };
      }
      send({ port: (probe.address() as AddressInfo).port, sentinel });
      for await (const piece of stdoutPipe as AsyncIterable<Buffer>) {
        signal.throwIfAborted();
        let offset = 0;
        let newline: number;
        while ((newline = piece.indexOf(10, offset)) !== -1) {
          const tail = piece.subarray(offset, newline);
          const size = buffered + tail.length;
          requirePlugin(size <= bufferLimit && !returned, 'worker-protocol');
          const bytes = buffered ? Buffer.concat([...chunks, tail], size) : tail;
          const frame = JSON.parse(bytes.toString('utf8')) as Record<string, unknown>;
          chunks.length = 0;
          buffered = 0;
          offset = newline + 1;
          if (!started) {
            requirePlugin(frame?.ready === true && Object.keys(frame).length === 1, 'isolation-unavailable');
            started = true;
            ready();
            send({ entry: worker.entry, input, environment: options.workerEnvironment });
          } else if (frame && Object.hasOwn(frame, 'result') && Object.keys(frame).length === 1) {
            requirePlugin(size <= resultLimit, 'worker-protocol');
            result = frame.result;
            returned = true;
            stdin.end();
          } else {
            const limit = frame?.method === 'network.request' ? outboundLimit :
              ocrMethods.has(frame?.method) || frame?.method === convertAssetMethod ? ocrFrameLimit : frameLimit;
            requirePlugin(size <= limit && ++sequence <= maxCalls && frame?.jsonrpc === '2.0' && frame.id === sequence &&
              typeof frame.method === 'string' && frame.params && typeof frame.params === 'object' &&
              !Array.isArray(frame.params) && Object.keys(frame).length === 4, 'worker-protocol');
            const envelope = { jsonrpc: '2.0', id: sequence };
            try { send({ ...envelope, result: await rpc(frame.method, frame.params as Record<string, unknown>) }); }
            catch (error) {
              signal.throwIfAborted();
              send({ ...envelope, error: { code: -32000, message: error instanceof PluginError ? error.code : 'operation-failed' } });
            }
          }
        }
        if (offset < piece.length) {
          buffered += piece.length - offset;
          requirePlugin(buffered <= bufferLimit, 'worker-protocol');
          chunks.push(piece.subarray(offset));
        }
      }
      const code = await finished;
      signal.throwIfAborted();
      requirePlugin(started && code !== 2, 'isolation-unavailable');
      requirePlugin(code === 0 && returned && !buffered, 'worker-failed');
      if ((workspace || options.stage) && options.collect) await options.collect(join(stage, 'workspace'));
      return result;
    } finally {
      signal.removeEventListener('abort', end);
      if (child.exitCode === null && child.signalCode === null) end();
      await finished;
      clearTimeout(killTimer);
    }
  } finally {
    probe.close();
    if (launched) removeProfile(scratch, instance);
    await rm(scratch, { recursive: true, force: true, maxRetries: 5, retryDelay: 150 });
  }
}
