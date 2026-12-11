// Commands the owner runs from a terminal card in chat (owner request 2026-12-11). The owner's click on 「執行」 is the
// consent: there is no confirmation, permission or approval step. The command goes through the agent terminal's folder
// path (`runTerminalFolder`), so its existing refusals, time limit, environment and redaction apply unchanged.
//
// Runs live in memory only. A card asks for its run's output while it runs and shows the exit code when it ends; nothing
// is written to the conversation, and a restart forgets the runs.
import { randomUUID } from 'node:crypto';
import { HttpError } from '../http/errors.ts';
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
const keepMs = 60 * 60_000;

/** The PowerShell command line for a card's script. UTF-8 output keeps non-ASCII text readable in the card. */
export function cardCommandArgs(shell: CardCommandShell, script: string) {
  return shell === 'cmd' ? ['/d', '/c', script]
    : ['-NoLogo', '-NoProfile', '-NonInteractive', '-Command',
      '[Console]::OutputEncoding = [System.Text.Encoding]::UTF8; $OutputEncoding = [System.Text.Encoding]::UTF8\n' + script];
}

export class CardCommands {
  private readonly runs = new Map<string, Run>();

  private readonly now: () => number;

  constructor(now: () => number = Date.now) { this.now = now; }

  private prune(session: string) {
    const limit = this.now() - keepMs;
    const own = [...this.runs.values()].filter(run => run.session === session);
    for (const run of own) if (run.finishedAt !== undefined && run.finishedAt < limit) this.runs.delete(run.id);
    const finished = own.filter(run => run.finishedAt !== undefined && this.runs.has(run.id));
    while (finished.length && own.filter(run => this.runs.has(run.id)).length >= runsPerSession) this.runs.delete(finished.shift()!.id);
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
    const running = [...this.runs.values()].filter(run => run.session === session && run.status === 'running').length;
    if (running >= runningPerSession) throw new HttpError(429, 'terminal-input-busy');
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
