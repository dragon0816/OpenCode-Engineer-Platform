// Job staging and job outputs (docs/design/KNOWLEDGE_PIPELINE_APP.md §6.2 `jobs.start`, `files.pick`). Files reach a
// worker job by copying them into its read-only `in/` folder before the worker starts, never through JSON-RPC frames.
// A finished job's `out/files/` becomes an output handle later jobs may stage. Nothing here names an Application.
import { randomUUID } from 'node:crypto';
import { existsSync, lstatSync, mkdirSync, readdirSync, rmSync, statSync } from 'node:fs';
import { copyFile, mkdir, writeFile } from 'node:fs/promises';
import { basename, dirname, join } from 'node:path';
import { checkDirectory } from '../runs/workspace.ts';
import type { AppRepositories } from './repositories.ts';
import { walkPlain } from './repositories.ts';
import { requirePlugin } from './zip.ts';

export const handlePattern = /^[a-f\d]{8}-(?:[a-f\d]{4}-){3}[a-f\d]{12}$/;
export type FilePick = { kind: 'file' | 'folder'; paths: string[] };
export type JobStaging = { picks: { handle: string; pick: FilePick }[]; outputs: string[];
  repo?: { id: string; stage: string[] };
  /** Tool jobs over every granted repository (§5): each one's named paths under `in/repos/<id>/`. */
  repos?: { id: string; stage: string[] }[] };
/** What staging found, written to `in/staging.json` for the worker. */
export type StagingReport = { picks: Record<string, { kind: FilePick['kind']; files: number; skipped: string[] }>;
  outputs: string[]; repo?: { id: string; head: string | null; skipped: string[] };
  repos?: { id: string; head: string | null; skipped: string[] }[] };

async function copyPlain(from: string, to: string, signal: AbortSignal) {
  const { files, skipped } = walkPlain(from, signal);
  for (const name of files) {
    signal.throwIfAborted();
    const target = join(to, ...name.split('/'));
    await mkdir(dirname(target), { recursive: true });
    await copyFile(join(from, ...name.split('/')), target);
  }
  return { files: files.length, skipped };
}

/**
 * Job output folders kept by core between the jobs of one run (§3.3): <data>/plugin-outputs/<app>/<handle>/. Core B's
 * `helpers.run` registers its helper output the same way, so a later job stages either kind with `outputs`.
 */
export class JobOutputs {
  private readonly root: string;
  constructor(root: string) { this.root = join(root, 'plugin-outputs'); }

  private folder(plugin: string) {
    for (const path of [this.root, join(this.root, plugin)]) {
      if (!existsSync(path)) mkdirSync(path);
      checkDirectory(path);
    }
    return join(this.root, plugin);
  }

  /** Copies the plain files of `from` into a new output folder and returns its handle; links are left behind. */
  async register(plugin: string, from: string, signal: AbortSignal) {
    const handle = randomUUID();
    const target = join(this.folder(plugin), handle);
    mkdirSync(target);
    try { await copyPlain(from, target, signal); }
    catch (error) { rmSync(target, { recursive: true, force: true }); throw error; }
    return handle;
  }

  path(plugin: string, handle: unknown) {
    requirePlugin(typeof handle === 'string' && handlePattern.test(handle), 'runtime-input');
    const path = join(this.folder(plugin), handle);
    requirePlugin(existsSync(path), 'runtime-forbidden');
    checkDirectory(path);
    return path;
  }

  release(plugin: string, handles: readonly string[]) {
    for (const handle of handles) {
      try { rmSync(this.path(plugin, handle), { recursive: true, force: true }); } catch { /* Already gone. */ }
    }
  }

  /** On uninstall: the Application's outputs go with it. */
  clear(plugin: string) {
    const path = join(this.root, plugin);
    if (existsSync(path)) rmSync(path, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  }

  /**
   * Housekeeping at start: outputs of runs that never finished are removed after a week. A run's own outputs are
   * released when its committing job succeeds (§3.3).
   */
  prune(now = Date.now(), age = 7 * 24 * 60 * 60_000) {
    if (!existsSync(this.root)) return;
    for (const plugin of readdirSync(this.root)) {
      const folder = join(this.root, plugin);
      try {
        for (const handle of readdirSync(folder)) {
          const path = join(folder, handle);
          if (now - statSync(path).mtimeMs > age) rmSync(path, { recursive: true, force: true });
        }
      } catch { /* Try again at the next start. */ }
    }
  }
}

/** Copies a job's picks, earlier outputs and named repository paths into its `in/` folder and writes `staging.json`. */
export async function stageJob(plugin: string, staging: JobStaging, input: string, signal: AbortSignal,
  outputs: JobOutputs, repositories?: AppRepositories) {
  const report: StagingReport = { picks: {}, outputs: [] };
  for (const { handle, pick } of staging.picks) {
    const target = join(input, 'picks', handle);
    await mkdir(target, { recursive: true });
    const skipped: string[] = [];
    let files = 0;
    for (const path of pick.paths) {
      signal.throwIfAborted();
      const info = lstatSync(path, { throwIfNoEntry: false });
      if (!info) continue;
      if (info.isSymbolicLink()) { skipped.push(basename(path)); continue; }
      if (pick.kind === 'file') {
        if (!info.isFile()) { skipped.push(basename(path)); continue; }
        await copyFile(path, join(target, basename(path)));
        files++;
      } else {
        const copied = await copyPlain(path, target, signal);
        files += copied.files;
        skipped.push(...copied.skipped);
      }
    }
    report.picks[handle] = { kind: pick.kind, files, skipped };
  }
  for (const handle of staging.outputs) {
    signal.throwIfAborted();
    await copyPlain(outputs.path(plugin, handle), join(input, 'outputs', handle), signal);
    report.outputs.push(handle);
  }
  if (staging.repo) {
    requirePlugin(repositories, 'runtime-forbidden');
    const { id, stage } = staging.repo;
    const directory = repositories.directory(plugin, id);
    const head = await repositories.head(directory);
    const target = join(input, 'repo');
    await mkdir(target, { recursive: true });
    report.repo = { id, head, skipped: repositories.stage(plugin, id, stage, target, signal) };
  }
  for (const { id, stage } of staging.repos ?? []) {
    requirePlugin(repositories, 'runtime-forbidden');
    const head = await repositories.head(repositories.directory(plugin, id));
    const target = join(input, 'repos', id);
    await mkdir(target, { recursive: true });
    (report.repos ??= []).push({ id, head, skipped: repositories.stage(plugin, id, stage, target, signal) });
  }
  await writeFile(join(input, 'staging.json'), JSON.stringify(report), { flag: 'wx' });
  return report;
}
