// Tier 1 sandbox Python for the built-in agent (design OEP_AGENT_CAPABILITY_BUILDER 3.3 (1) and A.4).
// Code runs in the existing plugin AppContainer (no network capability, low-privilege stage) inside a Windows Job with one
// process, a memory cap, a CPU time cap and a CPU rate cap. Inputs are staged copies. Outputs are collected from the
// host side after the Job is verified empty, and land in the project's managed workspace.
import { createHash, randomUUID } from 'node:crypto';
import { copyFileSync, existsSync, lstatSync, mkdirSync, readdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { join, relative } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { atRepo } from '../../../launcher/src/paths.ts';
import { ocrFrameLimit, ocrMethods, type DocumentOcr } from '../bi/document-ocr.ts';
import { HttpError } from '../http/errors.ts';
import { objectRecord } from '../opencode/tool-transport.ts';
import { terminalMaxFiles, terminalPath, type TerminalCommand } from '../opencode/terminal-tools.ts';
import { PluginError } from '../plugins/zip.ts';
import { runPythonJob, terminalCaptureLimit } from '../plugins/python.ts';
import type { ChangeFile } from './assistant-project-folders.ts';
import { blockedExternalText } from './external-sources.ts';
import type { PythonEnvironments } from './python-env.ts';
import { TerminalFailure } from './terminal-folder.ts';
import { batchWorkspaceChecks, checkDirectory } from './workspace.ts';

export type SandboxLimits = { timeoutSeconds: number; memoryMiB: number; cpuRatePercent: number; outputMiB: number; outputFiles: number };
export const defaultSandboxLimits: SandboxLimits = { timeoutSeconds: 600, memoryMiB: 1024, cpuRatePercent: 50, outputMiB: 50, outputFiles: 200 };
export const sandboxInputLimit = 256 * 1024 * 1024;
const maxInputs = 500;
const segment = /^[A-Za-z0-9][A-Za-z0-9 ._()+-]{0,119}$/;
const reserved = /^(?:con|prn|aux|nul|com\d|lpt\d)(?:\.|$)/i;
const logkitFiles = ['__init__.py', 'text.py', 'tables.py', 'outputs.py'];
const runPattern = /^[a-f\d]{32}$/;
const dataPackPattern = /\b(?:pandas|numpy|openpyxl|dateutil|tzdata|et_xmlfile|write_xlsx|to_dataframe)\b/;
// The runner's temporary folder inside output/; it is removed before collection and never reported.
const scratchFolder = '.oep-tmp';
export const terminalOutputLimit = 8_000;
const terminalChangeLimit = 512 * 1024;

export function sandboxPath(value: unknown, depth = 4): value is string {
  if (typeof value !== 'string' || value.length > 400) return false;
  const parts = value.split('/');
  return parts.length <= depth && parts.every(part => segment.test(part) && !reserved.test(part) && !/[. ]$/.test(part));
}

export function validateLimits(value: unknown): SandboxLimits {
  const input = objectRecord(value) ?? {};
  const bounds: Record<keyof SandboxLimits, [number, number]> = {
    timeoutSeconds: [5, 1800], memoryMiB: [128, 4096], cpuRatePercent: [10, 100], outputMiB: [1, 200], outputFiles: [1, 500] };
  const limits = { ...defaultSandboxLimits };
  for (const [key, [min, max]] of Object.entries(bounds) as [keyof SandboxLimits, [number, number]][]) {
    if (input[key] === undefined) continue;
    const number = input[key];
    if (typeof number !== 'number' || !Number.isSafeInteger(number) || number < min || number > max) {
      throw new HttpError(400, 'python-limits-invalid');
    }
    limits[key] = number;
  }
  return limits;
}

export type SandboxFile = { path: string; bytes: number; sha256: string };
export type SandboxResult = { run: string; status: 'succeeded' | 'failed'; output: string; truncated: boolean; error?: string;
  files: SandboxFile[]; dataPack: boolean; elapsedMs: number };

function collectOutputs(source: string, target: string, limits: SandboxLimits) {
  const files: SandboxFile[] = [];
  let total = 0;
  const visit = (relativeDirectory: string, depth: number) => {
    const directory = join(source, relativeDirectory);
    checkDirectory(directory);
    for (const entry of readdirSync(directory, { withFileTypes: true })) {
      if (!relativeDirectory && entry.name === scratchFolder) continue;
      const path = relativeDirectory ? `${relativeDirectory}/${entry.name}` : entry.name;
      const stat = lstatSync(join(source, path));
      if (stat.isSymbolicLink() || !sandboxPath(path) || depth > 3) throw new HttpError(422, 'python-output-invalid');
      if (stat.isDirectory()) { visit(path, depth + 1); continue; }
      if (!stat.isFile() || stat.nlink !== 1) throw new HttpError(422, 'python-output-invalid');
      total += stat.size;
      if (files.length >= limits.outputFiles || total > limits.outputMiB * 1024 * 1024) throw new HttpError(413, 'python-output-limit');
      const data = readFileSync(join(source, path));
      if (data.length !== stat.size) throw new HttpError(422, 'python-output-invalid');
      const destination = join(target, ...path.split('/'));
      mkdirSync(join(destination, '..'), { recursive: true });
      copyFileSync(join(source, path), destination);
      files.push({ path, bytes: data.length, sha256: createHash('sha256').update(data).digest('hex') });
    }
  };
  visit('', 0);
  return files;
}

function collectTerminalChanges(project: string, inputs: ReadonlyMap<string, Uint8Array>) {
  const paths: string[] = [];
  const visit = (prefix: string, depth: number) => {
    const directory = join(project, prefix);
    checkDirectory(directory);
    for (const entry of readdirSync(directory, { withFileTypes: true })) {
      if (!prefix && entry.name === 'output') continue;
      const path = prefix ? `${prefix}/${entry.name}` : entry.name;
      if (!terminalPath(path) || depth >= 16) throw new HttpError(422, 'terminal-change-invalid');
      if (entry.isDirectory()) visit(path, depth + 1);
      else {
        if (!entry.isFile() || paths.length >= terminalMaxFiles * 2) throw new HttpError(422, 'terminal-change-invalid');
        paths.push(path);
      }
    }
  };
  visit('', 0);
  const checked = batchWorkspaceChecks(paths.map(path => join(project, path)));
  const remaining = new Map(inputs);
  const changes: ChangeFile[] = [];
  const hash = (data: Uint8Array) => createHash('sha256').update(data).digest('hex');
  for (const path of paths.sort()) {
    const after = checked.file(project, path, terminalChangeLimit).data;
    const previous = remaining.get(path);
    remaining.delete(path);
    if (previous && after.equals(previous)) continue;
    if (blockedExternalText.test(after.toString('utf8'))) throw new HttpError(422, 'terminal-change-invalid');
    changes.push({ path, before: previous ? hash(previous) : null, after });
  }
  for (const [path, previous] of remaining) changes.push({ path, before: hash(previous), after: null });
  return changes;
}

export class PythonSandbox {
  private readonly root: string;
  private readonly environments: PythonEnvironments;
  private active = 0;

  constructor(root: string, environments: PythonEnvironments) {
    this.root = root;
    this.environments = environments;
  }

  limits() {
    try {
      const value = JSON.parse(readFileSync(join(this.root, 'python-envs', 'limits.json'), 'utf8'));
      return validateLimits(value);
    } catch { return { ...defaultSandboxLimits }; }
  }

  saveLimits(value: unknown) {
    const limits = validateLimits(value);
    mkdirSync(join(this.root, 'python-envs'), { recursive: true });
    const file = join(this.root, 'python-envs', 'limits.json');
    const temporary = file + '.tmp';
    rmSync(temporary, { force: true });
    writeFileSync(temporary, JSON.stringify(limits, null, 2) + '\n');
    renameSync(temporary, file);
    return limits;
  }

  /** Reads a file produced by an earlier run in the same environment. */
  readOutput(env: string, run: string, path: string) {
    if (!runPattern.test(run) || !sandboxPath(path)) throw new HttpError(404, 'python-output-missing');
    const directory = join(this.environments.ensureExisting(env).workspace, 'runs', run);
    const file = join(directory, ...path.split('/'));
    if (relative(directory, file).startsWith('..') || !existsSync(file) || lstatSync(file).isSymbolicLink() || !lstatSync(file).isFile()) {
      throw new HttpError(404, 'python-output-missing');
    }
    return readFileSync(file);
  }

  /** Owner download of a run output, addressed by its SHA-256. */
  outputByDigest(env: string, run: string, sha256: string): { name: string; data: Buffer; sha256: string } {
    if (!runPattern.test(run) || !/^[a-f\d]{64}$/.test(sha256)) throw new HttpError(404, 'python-output-missing');
    const directory = join(this.environments.ensureExisting(env).workspace, 'runs', run);
    if (!existsSync(directory)) throw new HttpError(404, 'python-output-missing');
    const visit = (prefix: string, depth: number): { name: string; data: Buffer; sha256: string } | undefined => {
      checkDirectory(join(directory, prefix));
      for (const entry of readdirSync(join(directory, prefix), { withFileTypes: true })) {
        const path = prefix ? `${prefix}/${entry.name}` : entry.name;
        const stat = lstatSync(join(directory, path));
        if (stat.isSymbolicLink()) continue;
        if (stat.isDirectory() && depth < 4) { const found = visit(path, depth + 1); if (found) return found; }
        if (stat.isFile()) {
          const data = readFileSync(join(directory, path));
          if (createHash('sha256').update(data).digest('hex') === sha256) return { name: entry.name, data, sha256 };
        }
      }
    };
    const found = visit('', 0);
    if (!found) throw new HttpError(404, 'python-output-missing');
    return found;
  }

  /**
   * `ocr` enables the `documents.ocr` host call (oep_ocr in Python): Windows OCR on the host, and the Gateway image model only
   * when the caller built it for a Gateway assistant. Without it the sandbox has no host calls.
   */
  async run(env: string, code: string, inputs: ReadonlyMap<string, Uint8Array>, signal: AbortSignal, current: () => void,
    requestedTimeout?: number, ocr?: DocumentOcr) {
    const limits = this.limits();
    if (typeof code !== 'string' || !code.trim() || !code.isWellFormed() || Buffer.byteLength(code) > 256 * 1024) {
      throw new HttpError(400, 'python-code-invalid');
    }
    let total = 0;
    for (const [name, data] of inputs) {
      total += data.length;
      if (!sandboxPath(name) || total > sandboxInputLimit || inputs.size > maxInputs) throw new HttpError(413, 'python-input-invalid');
    }
    if (this.active >= 2) throw new HttpError(409, 'python-busy');
    const timeoutSeconds = Math.min(limits.timeoutSeconds, requestedTimeout ?? limits.timeoutSeconds);
    const { workspace } = this.environments.ensureExisting(env);
    const run = randomUUID().replaceAll('-', '');
    const target = join(workspace, 'runs', run);
    const staging = join(workspace, 'runs', '.staging-' + run);
    // Copying the data pack into the stage takes several seconds, so it is staged only when the code uses it.
    const libraries = this.environments.libraries(env, dataPackPattern.test(code));
    const payload = new Map<string, Uint8Array>([
      ['payload/sandbox_runner.py', readFileSync(atRepo('workers/python/sandbox_runner.py'))],
      ...logkitFiles.map(file => ['payload/oep_logkit/' + file, readFileSync(atRepo('workers/python/oep_logkit/' + file))] as const),
      ['payload/oep_ocr/__init__.py', readFileSync(atRepo('workers/python/oep_ocr/__init__.py'))],
    ]);
    const deadline = AbortSignal.timeout(timeoutSeconds * 1000);
    const active = AbortSignal.any([signal, deadline]);
    const started = performance.now();
    let files: SandboxFile[] = [];
    this.active++;
    try {
      mkdirSync(staging, { recursive: true });
      let result: unknown;
      try {
        result = await runPythonJob(this.root, payload,
          { entry: 'sandbox_runner.py', timeoutMs: timeoutSeconds * 1000, dependencies: [] }, { code }, active, current,
          async (method, params) => {
            if (!ocr || !ocrMethods.has(method)) throw new Error('No such host call in the sandbox');
            return ocr(params, active);
          },
          256 * 1024, ocr ? ocrFrameLimit : undefined, inputs, undefined, {
            libraries,
            limits: { memoryBytes: limits.memoryMiB * 1024 * 1024, cpuMs: timeoutSeconds * 2000, cpuRate: limits.cpuRatePercent },
            collect: workspaceRoot => { files = collectOutputs(join(workspaceRoot, 'output'), staging, limits); },
          });
      } catch (error) {
        if (deadline.aborted && !signal.aborted) throw new HttpError(408, 'python-timeout');
        signal.throwIfAborted();
        if (error instanceof HttpError) throw error;
        if (error instanceof PluginError && error.code === 'isolation-unavailable') throw new HttpError(503, 'python-isolation-unavailable');
        // The Job ended the worker: CPU time, memory exhaustion outside Python, or a crash.
        throw new HttpError(422, 'python-sandbox-stopped');
      }
      current();
      const receipt = objectRecord(result);
      if (typeof receipt?.output !== 'string' || typeof receipt.truncated !== 'boolean' ||
          receipt.error !== null && typeof receipt.error !== 'string') throw new HttpError(422, 'python-sandbox-stopped');
      renameSync(staging, target);
      return { run, status: receipt.error ? 'failed' : 'succeeded', output: receipt.output, truncated: receipt.truncated,
        ...(receipt.error ? { error: receipt.error } : {}), files, dataPack: libraries.some(path => existsSync(join(path, 'oep-data-pack.json'))),
        elapsedMs: Math.round(performance.now() - started) } satisfies SandboxResult;
    } finally {
      this.active--;
      rmSync(staging, { recursive: true, force: true });
    }
  }

  async runTerminal(env: string, command: TerminalCommand, inputs: ReadonlyMap<string, Uint8Array>, signal: AbortSignal,
    current: () => void, redact: (text: string) => string, options: { git?: { executable: string; args: readonly string[] };
      propose?: (id: string, changes: ChangeFile[], active: AbortSignal) => Promise<void> } = {}) {
    if (this.active >= 2) throw new HttpError(409, 'python-busy');
    const limits = this.limits();
    const timeoutSeconds = Math.min(limits.timeoutSeconds, command.timeoutSeconds ?? 75);
    const { workspace } = this.environments.ensureExisting(env);
    const id = randomUUID();
    const run = id.replaceAll('-', '');
    const staging = join(workspace, 'runs', '.staging-' + run);
    const target = join(workspace, 'runs', run);
    const deadline = AbortSignal.timeout(timeoutSeconds * 1000);
    const active = AbortSignal.any([signal, deadline]);
    const writable = command.highRisk && Boolean(options.propose);
    let files: SandboxFile[] = [];
    let changes: ChangeFile[] = [];
    this.active++;
    try {
      mkdirSync(staging, { recursive: true });
      const payload = new Map<string, Uint8Array>();
      if (!options.git) for (const name of ['sandbox_runner.py', 'terminal_runner.py']) {
        payload.set('payload/' + name, readFileSync(atRepo('workers/python/' + name)));
      }
      const receipt = objectRecord(await runPythonJob(this.root, payload,
        { entry: 'terminal_runner.py', timeoutMs: timeoutSeconds * 1000, dependencies: [] },
        { args: command.args, captureLimit: terminalCaptureLimit }, active, current,
        async () => { throw new Error('No host calls are available in the terminal'); }, undefined, undefined, inputs, undefined, {
          terminal: { writable, git: options.git },
          limits: { memoryBytes: limits.memoryMiB * 1024 * 1024, cpuMs: timeoutSeconds * 2000, cpuRate: limits.cpuRatePercent },
          collect: directory => {
            const project = join(directory, 'project');
            if (writable) changes = collectTerminalChanges(project, inputs);
            files = collectOutputs(join(project, 'output'), staging, limits);
          },
        }));
      current();
      active.throwIfAborted();
      if (typeof receipt?.stdout !== 'string' || typeof receipt.stderr !== 'string' ||
          typeof receipt.truncated !== 'boolean' || typeof receipt.exitCode !== 'number') throw new HttpError(422, 'terminal-stopped');
      // The worker has additional capture space so the host can redact a marker that straddles the display cap.
      const clean = (value: string) => redact(value.length > terminalCaptureLimit ? value.slice(0, terminalCaptureLimit) : value);
      const stdout = clean(receipt.stdout);
      const stderr = clean(receipt.stderr);
      const proposal = receipt.exitCode === 0 && changes.length ? id : undefined;
      if (proposal) await options.propose!(proposal, changes, active);
      // The run's output files move to their place. Another program (antivirus, an indexer) can hold a new file for a
      // moment, so the move is tried again. Once the command's project changes are made, a move that still fails only
      // loses the downloadable files: the command is never reported as failed after its changes were written.
      let kept = true;
      for (let attempt = 0; ; attempt++) {
        try { renameSync(staging, target); break; }
        catch (error) {
          const code = (error as NodeJS.ErrnoException).code;
          if (attempt < 4 && (code === 'EPERM' || code === 'EBUSY' || code === 'EACCES')) { await delay(150); continue; }
          if (!proposal) throw error;
          console.error('OEP terminal command kept no output files: ' + String(code ?? 'unknown').slice(0, 40));
          kept = false;
          break;
        }
      }
      return { run, stdout: stdout.slice(0, terminalOutputLimit).toWellFormed(), stderr: stderr.slice(0, terminalOutputLimit).toWellFormed(),
        exitCode: receipt.exitCode, truncated: receipt.truncated || Math.max(stdout.length, stderr.length) > terminalOutputLimit,
        ...(receipt.denied === true && { error: 'terminal-command-refused' }), ...(proposal && { proposal }),
        files: kept ? files.map(file => ({ ...file, ref: `${run}/${file.path}` })) : [], ...(!kept && { outputFilesUnavailable: true }),
        ...(receipt.exitCode !== 0 && { isError: true }) };
    } catch (error) {
      if (deadline.aborted && !signal.aborted) throw new HttpError(408, 'terminal-timeout');
      signal.throwIfAborted();
      if (error instanceof HttpError) throw error;
      if (error instanceof PluginError && error.code === 'isolation-unavailable') {
        throw new HttpError(503, options.git ? 'terminal-git-unavailable' : 'python-isolation-unavailable');
      }
      // The Job ended the worker (CPU time, memory, a crash): the command stopped. Anything else failed inside OEP and
      // is reported as that, with its cause for the log (see terminalFailure).
      if (error instanceof PluginError) throw new TerminalFailure('terminal-stopped', 'worker:' + error.code);
      throw new TerminalFailure('terminal-failed', error instanceof Error
        ? error.name + ((error as NodeJS.ErrnoException).code ? ':' + (error as NodeJS.ErrnoException).code : '') : typeof error);
    } finally {
      this.active--;
      rmSync(staging, { recursive: true, force: true });
    }
  }
}
