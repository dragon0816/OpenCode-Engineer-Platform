// Commands the owner runs from a terminal card in chat (owner request 2026-12-11). The owner's click on 「執行」 is the
// consent: there is no confirmation, permission or approval step. The command goes through the agent terminal's folder
// path (`runTerminalFolder`), so its existing refusals, time limit, environment and redaction apply unchanged.
//
// Runs live in memory only. A card asks for its run's output while it runs and shows the exit code when it ends; nothing
// is written to the conversation, and a restart forgets the runs.
import { randomUUID } from 'node:crypto';
import { HttpError } from '../http/errors.ts';
import type { ProjectFolders } from './assistant-project-folders.ts';
import type { WriterJob } from './project-writer-jobs.ts';
import type { TerminalFolderResult } from './terminal-folder.ts';

export type CardCommandShell = 'powershell' | 'cmd';
export type CardCommandStatus = 'running' | 'done' | 'failed' | 'stopped' | 'refused';
type Piece = { stream: 'stdout' | 'stderr'; text: string };
type Run = {
  id: string; session: string; status: CardCommandStatus; output: Piece[]; size: number; truncated: boolean;
  exitCode?: number; error?: string; startedAt: number; finishedAt?: number; controller: AbortController;
};
export type CardCommandView = Omit<Run, 'session' | 'controller' | 'size'>;
export type CardCommandExecute = (signal: AbortSignal, onOutput: (stream: Piece['stream'], text: string) => void) => Promise<TerminalFolderResult>;

/** What a card keeps of a run's output. The agent terminal keeps 64 KB of each stream; the card shows the same amount. */
const outputLimit = 128 * 1024;
const runsPerSession = 20;
const runningPerSession = 4;
/** Limits across all conversations, so many conversations cannot make the registry grow without bound. */
export const cardCommandLimits = { runs: 200, running: 16, output: 8 * 1024 * 1024 } as const;
const keepMs = 60 * 60_000;

/** The PowerShell command line for a card's script. UTF-8 output keeps non-ASCII text readable in the card. */
export function cardCommandArgs(shell: CardCommandShell, script: string) {
  return shell === 'cmd' ? ['/d', '/c', script]
    : ['-NoLogo', '-NoProfile', '-NonInteractive', '-Command',
      '[Console]::OutputEncoding = [System.Text.Encoding]::UTF8; $OutputEncoding = [System.Text.Encoding]::UTF8\n' + script];
}

type CardProjects = Pick<ProjectFolders, 'get' | 'withWriter' | 'writerJobs' | 'terminalDirectory'>;

/**
 * Runs a card command in a project assistant's folder under its writer lock. The folder goes through the same check as
 * the interactive terminal (`terminalDirectory`): the binding's revision, the folder's identity (a junction or symbolic
 * link swapped in fails) and the grant. It is checked before queueing and again once the lock is held, so a folder
 * changed or a grant revoked while the run waited fails closed and nothing starts (review 2026-12-11).
 */
export async function runProjectCardCommand(projects: CardProjects, agentID: string, session: string, signal: AbortSignal,
  run: (folder: string, job: WriterJob | undefined, signal: AbortSignal) => Promise<TerminalFolderResult>) {
  const binding = projects.get(agentID);
  if (!binding) throw new HttpError(409, 'terminal-project-unavailable');
  projects.terminalDirectory(agentID, binding.revision);
  const writer = 'card:' + randomUUID();
  return projects.withWriter(agentID, writer, signal, () => projects.writerJobs.run(binding.identity, writer,
    { kind: 'command', project: agentID, session }, signal,
    (job, active) => run(projects.terminalDirectory(agentID, binding.revision), job, active)));
}

export class CardCommands {
  private readonly runs = new Map<string, Run>();

  private readonly now: () => number;

  constructor(now: () => number = Date.now) { this.now = now; }

  /**
   * Forgets finished runs: every conversation's runs older than an hour, then the oldest finished runs of this
   * conversation past its limit, then the oldest finished runs anywhere past the global run and output limits.
   */
  private prune(session: string) {
    const limit = this.now() - keepMs;
    for (const run of [...this.runs.values()]) if (run.finishedAt !== undefined && run.finishedAt < limit) this.runs.delete(run.id);
    const finished = (runs: Run[]) => runs.filter(run => run.finishedAt !== undefined).sort((a, b) => a.finishedAt! - b.finishedAt!);
    const own = [...this.runs.values()].filter(run => run.session === session);
    const ownFinished = finished(own);
    let ownCount = own.length;
    while (ownFinished.length && ownCount >= runsPerSession) { this.runs.delete(ownFinished.shift()!.id); ownCount--; }
    const all = finished([...this.runs.values()]);
    let size = [...this.runs.values()].reduce((total, run) => total + run.size, 0);
    while (all.length && (this.runs.size >= cardCommandLimits.runs || size > cardCommandLimits.output - outputLimit)) {
      const oldest = all.shift()!;
      size -= oldest.size;
      this.runs.delete(oldest.id);
    }
  }

  /** Runs kept and output bytes held, across all conversations. */
  usage() {
    const runs = [...this.runs.values()];
    return { runs: runs.length, running: runs.filter(run => run.status === 'running').length, output: runs.reduce((total, run) => total + run.size, 0) };
  }

  /** A run the existing refusals turned down before anything started. */
  refuse(session: string) {
    this.prune(session);
    const run: Run = { id: randomUUID(), session, status: 'refused', output: [], size: 0, truncated: false,
      error: 'terminal-command-refused', startedAt: this.now(), finishedAt: this.now(), controller: new AbortController() };
    this.runs.set(run.id, run);
    return view(run);
  }

  start(session: string, execute: CardCommandExecute) {
    this.prune(session);
    const running = [...this.runs.values()].filter(run => run.status === 'running');
    if (running.filter(run => run.session === session).length >= runningPerSession || running.length >= cardCommandLimits.running ||
        this.runs.size >= cardCommandLimits.runs) throw new HttpError(429, 'terminal-input-busy');
    const run: Run = { id: randomUUID(), session, status: 'running', output: [], size: 0, truncated: false,
      startedAt: this.now(), controller: new AbortController() };
    this.runs.set(run.id, run);
    const append = (stream: Piece['stream'], text: string) => {
      if (!text || run.status !== 'running') return;
      const room = outputLimit - run.size;
      if (room <= 0) { run.truncated = true; return; }
      const piece = text.slice(0, room);
      if (piece.length < text.length) run.truncated = true;
      const last = run.output.at(-1);
      if (last?.stream === stream) last.text += piece;
      else run.output.push({ stream, text: piece });
      run.size += piece.length;
    };
    void execute(run.controller.signal, append).then(result => {
      run.exitCode = result.exitCode;
      run.truncated ||= result.truncated;
      run.status = result.stopped ? 'stopped' : result.exitCode === 0 ? 'done' : 'failed';
      if (result.error) run.error = result.error;
    }, (error: unknown) => {
      run.status = run.controller.signal.aborted ? 'stopped' : 'failed';
      run.error = error instanceof HttpError ? error.detail.code : run.status === 'stopped' ? 'terminal-stopped' : 'terminal-failed';
    }).finally(() => { run.finishedAt = this.now(); });
    return view(run);
  }

  view(session: string, id: string) {
    const run = this.runs.get(id);
    if (!run || run.session !== session) throw new HttpError(404, 'terminal-missing');
    return view(run);
  }

  stop(session: string, id: string) {
    const run = this.runs.get(id);
    if (!run || run.session !== session) throw new HttpError(404, 'terminal-missing');
    run.controller.abort();
    return view(run);
  }

  /** Ends the runs of a deleted conversation. */
  discard(session: string) {
    for (const run of [...this.runs.values()]) {
      if (run.session !== session) continue;
      run.controller.abort();
      this.runs.delete(run.id);
    }
  }
}

function view({ id, status, output, truncated, exitCode, error, startedAt, finishedAt }: Run): CardCommandView {
  return { id, status, output: output.map(piece => ({ ...piece })), truncated, exitCode, error, startedAt, finishedAt };
}
