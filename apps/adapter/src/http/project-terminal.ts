import { spawn, type ChildProcessWithoutNullStreams } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { rmSync, statSync, writeFileSync } from 'node:fs';
import type { ServerResponse } from 'node:http';
import { join, win32 } from 'node:path';
import { atRepo } from '../../../launcher/src/paths.ts';
import { HttpError } from './errors.ts';
import { writerJobArgs, type ProjectWriterBlocker, type WriterJob } from '../runs/project-writer-jobs.ts';

const inputLimit = 8192;
const pasteFlag = 0x8000;
const scrollbackBytes = 128 * 1024;
const projectLimit = 4;
const totalLimit = 8;

type Shell = 'powershell' | 'cmd' | 'git-bash';
type Size = { cols: number; rows: number };
type Binding = { revision: number };
type WithWriter = (id: string, signal: AbortSignal, launch: (path: string, secrets: Record<string, string>, job?: WriterJob) => Promise<void>,
  waiting: (waiting: boolean, blocker?: ProjectWriterBlocker) => void) => Promise<void>;
type Frame = { id: number; data: string };
type Terminal = {
  id: string;
  project: string;
  revision: number;
  owner: string;
  shell: Shell;
  child?: ChildProcessWithoutNullStreams;
  job?: WriterJob;
  stop: AbortController;
  stopFile: string;
  waiting: boolean;
  blocker?: ProjectWriterBlocker;
  exitCode?: number | null;
  finished: Promise<void>;
  closing: boolean;
  ended: boolean;
  frames: Frame[];
  bytes: number;
  cursor: number;
  stream?: ServerResponse;
};

function systemPowerShell(env: NodeJS.ProcessEnv) {
  return win32.join(env.SystemRoot || 'C:\\Windows', 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe');
}

export function discoverTerminalShells(env: NodeJS.ProcessEnv, isFile: (path: string) => boolean) {
  const programs = [env.ProgramW6432, env.ProgramFiles, env['ProgramFiles(x86)']].filter(path => path && win32.isAbsolute(path));
  const git = [...programs.map(path => win32.join(path!, 'Git')),
    ...(env.LOCALAPPDATA && win32.isAbsolute(env.LOCALAPPDATA) ? [win32.join(env.LOCALAPPDATA, 'Programs', 'Git')] : [])];
  const candidates: Record<Shell, string[]> = {
    powershell: [...programs.map(path => win32.join(path!, 'PowerShell', '7', 'pwsh.exe')), systemPowerShell(env)],
    cmd: [win32.join(env.SystemRoot || 'C:\\Windows', 'System32', 'cmd.exe')],
    'git-bash': git.map(path => win32.join(path, 'bin', 'bash.exe')),
  };
  return new Map((Object.keys(candidates) as Shell[]).flatMap(shell => {
    const path = candidates[shell].find(isFile);
    return path ? [[shell, path] as const] : [];
  }));
}

function shellEnvironment() {
  // The owner gets their normal paths and profile without publishing adapter credentials to the shell.
  const names = ['SystemRoot', 'WINDIR', 'SystemDrive', 'Path', 'PATHEXT', 'ComSpec', 'ProgramFiles', 'ProgramW6432',
    'ProgramFiles(x86)', 'ProgramData', 'CommonProgramFiles', 'CommonProgramFiles(x86)', 'USERPROFILE', 'USERNAME',
    'USERDOMAIN', 'APPDATA', 'LOCALAPPDATA', 'HOMEDRIVE', 'HOMEPATH', 'TEMP', 'TMP', 'OS', 'PSModulePath'];
  const env: NodeJS.ProcessEnv = { TERM: 'xterm-256color', COLORTERM: 'truecolor', CHERE_INVOKING: '1' };
  for (const name of names) if (process.env[name] !== undefined) env[name] = process.env[name];
  return env;
}

// Project secrets never replace a system variable the shell depends on (Windows names are case-insensitive).
export function withSecrets(base: NodeJS.ProcessEnv, secrets: Record<string, string>) {
  const taken = new Set(Object.keys(base).map(name => name.toUpperCase()));
  const env = { ...base };
  for (const [name, value] of Object.entries(secrets)) if (!taken.has(name.toUpperCase()) && !/^OEP_/i.test(name)) env[name] = value;
  return env;
}

function size(input: Record<string, unknown>): Size {
  const { cols, rows } = input;
  if (typeof cols !== 'number' || !Number.isInteger(cols) || cols < 2 || cols > 400 ||
      typeof rows !== 'number' || !Number.isInteger(rows) || rows < 2 || rows > 200) throw new HttpError(400, 'invalid-json');
  return { cols, rows };
}

function sendFrame(response: ServerResponse, data: object) {
  if (response.writableLength > 1024 * 1024) { response.destroy(); return; }
  response.write('data: ' + JSON.stringify(data) + '\n\n');
}

function inputFrame(text: string, paste: boolean) {
  const data = Buffer.from(text);
  const frame = Buffer.alloc(2 + data.length);
  frame.writeUInt16LE(data.length | (paste ? pasteFlag : 0));
  data.copy(frame, 2);
  return frame;
}

export class ProjectTerminals {
  private readonly sessions = new Map<string, Terminal>();
  private stopping = false;

  private readonly root: string;

  constructor(root: string) { this.root = root; }

  private shells() {
    return process.platform === 'win32' ? discoverTerminalShells(process.env, path => statSync(path, { throwIfNoEntry: false })?.isFile() ?? false)
      : new Map<Shell, string>();
  }

  list(project: string, owner: string) {
    return { shells: [...this.shells().keys()], sessions: [...this.sessions.values()]
      .filter(session => session.project === project && session.owner === owner && !session.closing)
      .map(({ id, shell, ended, waiting, blocker }) => ({ id, shell, ended, waiting, blocker })) };
  }

  open(project: string, revision: number, owner: string, input: Record<string, unknown>, withWriter: WithWriter) {
    const { shell, ...dimensions } = input;
    const executable = this.shells().get(shell as Shell);
    if (!executable || this.stopping) throw new HttpError(409, 'terminal-unavailable');
    if (this.sessions.size >= totalLimit || [...this.sessions.values()].filter(session => session.project === project).length >= projectLimit) {
      throw new HttpError(409, 'terminal-limit');
    }
    const dimensionsAtOpen = size(dimensions);
    const id = randomUUID();
    const session: Terminal = { id, project, revision, owner, shell: shell as Shell,
      stop: new AbortController(), stopFile: join(this.root, '.terminal-stop-' + id), waiting: false,
      finished: Promise.resolve(), closing: false, ended: false, frames: [], bytes: 0, cursor: 0 };
    this.sessions.set(id, session);
    session.finished = withWriter(id, session.stop.signal, (path, secrets, job) =>
      this.launch(session, path, executable, dimensionsAtOpen, secrets, job),
      (waiting, blocker) => {
        if (!waiting) return;
        session.waiting = true;
        session.blocker = blocker;
        if (session.stream && !session.closing) sendFrame(session.stream, { waiting, blocker });
      }).catch(() => { session.exitCode = 1; }).finally(() => {
        session.ended = true;
        rmSync(session.stopFile, { force: true });
        if (session.stream && !session.closing) {
          sendFrame(session.stream, { ended: true, failed: session.exitCode !== 0, exitCode: session.exitCode });
          session.stream.end();
        }
      });
    return { id, shell, ended: false, waiting: session.waiting, blocker: session.blocker };
  }

  private launch(session: Terminal, path: string, executable: string, { cols, rows }: Size, secrets: Record<string, string>,
    job?: WriterJob) {
    session.stop.signal.throwIfAborted();
    const child = spawn(systemPowerShell(process.env), ['-NoLogo', '-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass',
      '-File', atRepo('scripts/windows/project-terminal.ps1'), '-Node', process.execPath, '-OwnerProcess', String(process.pid),
      ...(job ? writerJobArgs(job) : ['-StopFile', session.stopFile])],
    { cwd: path, windowsHide: true, env: { ...withSecrets(shellEnvironment(), secrets), OEP_TERMINAL_SHELL: executable,
      OEP_TERMINAL_COLS: String(cols), OEP_TERMINAL_ROWS: String(rows), ...(process.versions.electron && { ELECTRON_RUN_AS_NODE: '1' }) } });
    session.child = child;
    session.job = job;
    job?.wrapper(child);
    session.waiting = false;
    session.blocker = undefined;
    if (session.stream && !session.closing) sendFrame(session.stream, { waiting: false });
    child.stdin.on('error', () => {});
    child.on('error', () => {});
    child.stderr.resume();
    child.stdout.setEncoding('utf8').on('data', (data: string) => {
      if (session.closing) return;
      const frame = { id: ++session.cursor, data };
      session.frames.push(frame);
      session.bytes += Buffer.byteLength(data);
      while (session.frames.length > 512 || session.bytes > scrollbackBytes) {
        session.bytes -= Buffer.byteLength(session.frames.shift()!.data);
      }
      if (session.stream) sendFrame(session.stream, frame);
    });
    return new Promise<void>(resolve => child.once('close', code => {
      session.exitCode = code;
      resolve();
    }));
  }

  private session(project: string, owner: string, id: string) {
    const session = this.sessions.get(id);
    if (!session || session.closing || session.project !== project || session.owner !== owner) throw new HttpError(404, 'terminal-missing');
    return session;
  }

  input(project: string, owner: string, id: string, { text, paste }: Record<string, unknown>) {
    const session = this.session(project, owner, id);
    if (typeof text !== 'string' || !text.length || !text.isWellFormed() || Buffer.byteLength(text) > inputLimit) {
      throw new HttpError(400, 'invalid-json');
    }
    if (paste === true && (session.shell === 'cmd' && /[\r\n\t]/.test(text) ||
        session.shell === 'git-bash' && text.includes('\r'))) throw new HttpError(400, 'invalid-json');
    this.write(session, inputFrame(text, paste === true));
  }

  resize(project: string, owner: string, id: string, dimensions: Record<string, unknown>) {
    const session = this.session(project, owner, id);
    const { cols, rows } = size(dimensions);
    const frame = Buffer.alloc(6);
    frame.writeUInt16LE(cols, 2);
    frame.writeUInt16LE(rows, 4);
    this.write(session, frame);
  }

  private write(session: Terminal, frame: Buffer) {
    const input = session.child?.stdin;
    if (!session.ended && !input) throw new HttpError(409, 'terminal-waiting-writer');
    if (session.ended || !input?.writable) throw new HttpError(409, 'terminal-ended');
    if (input.writableLength + frame.length > 64 * 1024) throw new HttpError(429, 'terminal-input-busy');
    input.write(frame);
  }

  stream(project: string, owner: string, id: string, { after }: Record<string, unknown>, response: ServerResponse) {
    const session = this.session(project, owner, id);
    if (typeof after !== 'number' || !Number.isSafeInteger(after) || after < 0 || after > session.cursor) {
      throw new HttpError(400, 'invalid-json');
    }
    session.stream?.end();
    session.stream = response;
    response.on('close', () => { if (session.stream === response) session.stream = undefined; });
    response.writeHead(200, { 'Content-Type': 'text/event-stream', 'X-Accel-Buffering': 'no' });
    response.flushHeaders();
    if (!session.ended) sendFrame(response, { waiting: session.waiting, blocker: session.blocker });
    const first = session.frames[0]?.id ?? session.cursor + 1;
    if (after < first - 1) sendFrame(response, { reset: true });
    for (const frame of session.frames) if (frame.id > after && !response.destroyed) sendFrame(response, frame);
    if (session.ended && !response.destroyed) {
      const exitCode = session.exitCode;
      sendFrame(response, { ended: true, failed: exitCode !== 0, exitCode });
      response.end();
    }
  }

  private async destroy(session: Terminal) {
    if (!session.closing) {
      // The supervisor acknowledges closure by exiting only after the Windows Job has no descendants.
      if (session.child && !session.ended && !session.job) writeFileSync(session.stopFile, '');
      session.closing = true;
      session.stream?.end();
      session.stop.abort();
    }
    await session.finished;
    this.sessions.delete(session.id);
  }

  closeSession(project: string, owner: string, id: string) {
    return this.destroy(this.session(project, owner, id));
  }

  /** Closes every terminal of a project before OEP removes it, so no shell keeps working in its folder. */
  closeProject(project: string) {
    return Promise.all([...this.sessions.values()].filter(session => session.project === project).map(session => this.destroy(session)));
  }

  reconcile(bound: (project: string) => Binding | undefined, paired: (owner: string) => boolean) {
    return Promise.all([...this.sessions.values()].filter(session =>
      !paired(session.owner) || bound(session.project)?.revision !== session.revision).map(session => this.destroy(session)));
  }

  close() {
    this.stopping = true;
    return Promise.all([...this.sessions.values()].map(session => this.destroy(session)));
  }
}
