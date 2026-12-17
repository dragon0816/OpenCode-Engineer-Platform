import { parentPort, workerData } from 'node:worker_threads';
import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { HttpError } from '../http/errors.ts';
import { checkProjectPreview, exploreProjectFolder, readHelperDrafts, readProjectGit, readProjectInputs,
  verifyProjectProposal, prepareProjectEdit, writeProjectEdit } from './assistant-project-folders.ts';
import { DelegationError } from './delegation-ledger.ts';
import { createExternalCopy, ExternalCopy, type StagedHelperFile } from './external-copy.ts';
import { collectHelperTurn, stageHelperTurn } from './external-turn-copy.ts';
import type { Snapshot } from './external-ledger.ts';
import type { OutputDirectory } from './workspace-write.ts';
import { UnverifiedWorkspaceCleanup } from './workspace-task.ts';
import { projectSkills } from './capability-library.ts';
import { checkDirectory, inspectWorkerDirectory, scopedPath } from './workspace.ts';
import { projectMemoryFile, projectMemoryGit } from './project-memory-worker.ts';
import { fileWorkerPool } from './project-file-worker.ts';

type Staged = ReturnType<ExternalCopy['stage']>;
type WithoutCheck<T extends unknown[]> = T extends [...infer Args, unknown] ? Args : never;
type WithoutContext<T extends unknown[]> = WithoutCheck<WithoutCheck<T>>;
let cancellation: Int32Array;
const check = () => {
  if (Atomics.load(cancellation, 0)) throw new Error('Workspace operation cancelled');
};

async function checkSessionDirectory(directory: string) {
  check();
  if (process.platform !== 'win32') { checkDirectory(directory); return; }
  await inspectWorkerDirectory(directory, 'attributes', cancellation);
  check();
}

const tasks = {
  async prepareSession(root: string, directory: string, id: string, legacy: boolean, skills: Parameters<typeof projectSkills>[1]) {
    if (!legacy) {
      for (const path of [scopedPath(root, 'agents'), directory,
        ...['sessions', 'model-work', 'artifacts'].map(name => scopedPath(directory, name))]) {
        check();
        mkdirSync(path, { recursive: true });
        await checkSessionDirectory(path);
      }
    }
    const workspace = scopedPath(join(directory, 'sessions'), id);
    const modelWorkspace = scopedPath(join(directory, 'model-work'), id);
    await checkSessionDirectory(join(directory, 'sessions'));
    await checkSessionDirectory(join(directory, 'model-work'));
    check();
    mkdirSync(workspace);
    mkdirSync(join(workspace, 'attachments'));
    mkdirSync(modelWorkspace);
    mkdirSync(join(modelWorkspace, 'generated'));
    const { rejected } = projectSkills(modelWorkspace, skills, check);
    return { modelWorkspace, rejected };
  },
  projectSkills: (workspace: string, skills: Parameters<typeof projectSkills>[1]) => projectSkills(workspace, skills, check),
  checkDirectory: (directory: string) => { checkDirectory(directory); },
  // One worker per turn: the model workspace check and the Skill projection share a Windows attribute probe.
  prepareTurn: (workspace: string, skills: Parameters<typeof projectSkills>[1]) => projectSkills(workspace, skills, check, [workspace]),
  projectInputs: (...args: WithoutCheck<Parameters<typeof readProjectInputs>>) => readProjectInputs(...args, check),
  projectGit: (...args: WithoutCheck<Parameters<typeof readProjectGit>>) => readProjectGit(...args, check),
  helperDrafts: (...args: WithoutCheck<Parameters<typeof readHelperDrafts>>) => readHelperDrafts(...args, check),
  stageHelperTurn: (...args: WithoutCheck<Parameters<typeof stageHelperTurn>>) => stageHelperTurn(...args, check),
  collectHelperTurn: (...args: WithoutCheck<Parameters<typeof collectHelperTurn>>) => collectHelperTurn(...args, check),
  exploreProjectFolder: (...args: WithoutContext<Parameters<typeof exploreProjectFolder>>) => exploreProjectFolder(...args, cancellation, check),
  checkProjectPreview: (...args: WithoutContext<Parameters<typeof checkProjectPreview>>) => checkProjectPreview(...args, cancellation, check),
  projectProposal: (...args: WithoutCheck<Parameters<typeof verifyProjectProposal>>) => verifyProjectProposal(...args, check),
  projectMemoryFile: (...args: WithoutCheck<Parameters<typeof projectMemoryFile>>) => projectMemoryFile(...args, cancellation),
  projectMemoryGit: (...args: WithoutCheck<Parameters<typeof projectMemoryGit>>) => projectMemoryGit(...args, cancellation),
  prepareProjectEdit: (...args: WithoutCheck<Parameters<typeof prepareProjectEdit>>) => prepareProjectEdit(...args, check),
  writeProjectEdit: (...args: WithoutCheck<Parameters<typeof writeProjectEdit>>) => writeProjectEdit(...args, check),
  stageCopy(root: string, runId: string, snapshot: Snapshot, dedicatedRoot: boolean, staged?: StagedHelperFile[]) {
    const copy = createExternalCopy(root, runId, snapshot.provider, dedicatedRoot);
    try { return { run: copy.run, staged: copy.stage(snapshot, check, staged) }; }
    catch (error) {
      try { copy.discard(() => {}); }
      catch { throw new UnverifiedWorkspaceCleanup(); }
      throw error;
    }
  },
  collectCopy(run: OutputDirectory, staged: Staged, provider: Snapshot['provider']) {
    const copy = new ExternalCopy(run, provider);
    copy.clearScratch(staged.scratch, check);
    return copy.collect(staged, check);
  },
  discardCopy(run: OutputDirectory) { new ExternalCopy(run).discard(check); },
};
export type WorkspaceTask = { [K in keyof typeof tasks]: { args: Parameters<(typeof tasks)[K]>; result: Awaited<ReturnType<(typeof tasks)[K]>> } };
export type WorkspaceRequest = { operation: keyof WorkspaceTask; args: unknown[]; cancellation: Int32Array };
export type WorkspaceTaskReply = { result: unknown } | { status: number; code: HttpError['detail']['code']; params: HttpError['detail']['params'] } |
  { code: DelegationError['code']; item: DelegationError['item'] } | { failed: true } | { unverifiedCleanup: true };

async function execute(request: WorkspaceRequest): Promise<WorkspaceTaskReply> {
  try {
    const { operation, args } = request;
    cancellation = request.cancellation;
    check();
    const task = tasks[operation as keyof WorkspaceTask] as (...values: typeof args) => unknown;
    return { result: await task(...args) };
  } catch (error) {
    if (error instanceof UnverifiedWorkspaceCleanup) return { unverifiedCleanup: true };
    if (error instanceof HttpError) return { status: error.status, code: error.detail.code, params: error.detail.params };
    if (error instanceof DelegationError) return { code: error.code, item: error.item };
    return { failed: true };
  }
}

const reply = async (request: WorkspaceRequest) => parentPort!.postMessage(await execute(request));
if (workerData) void reply(workerData);
else parentPort!.on('message', (message: WorkspaceRequest | { close: true }) => {
  if (!('close' in message)) { void reply(message); return; }
  // The service is stopping: end this thread's file worker processes, then confirm.
  fileWorkerPool.close();
  parentPort!.postMessage({ closed: true });
});
