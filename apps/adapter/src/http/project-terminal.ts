import { spawn, type ChildProcessWithoutNullStreams } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { rmSync, statSync, writeFileSync } from 'node:fs';
import type { ServerResponse } from 'node:http';
import { join, win32 } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { HttpError } from './errors.ts';
import { terminalWrapper, type FolderHold, type ProjectWriterBlocker, type WriterJob } from '../runs/project-writer-jobs.ts';
import { jobHelperFailed, jobHelperNow } from '../runs/windows-job-helper.ts';

/** The line the wrapper writes to its error stream to name the processes in the terminal's Job (project-terminal-job.cs). */
const membersLine = 'OEP-TERMINAL-MEMBERS ';
/** The line the worker writes to the same stream once it has started the shell, with the shell's PID (project-terminal-worker.mjs). */
const shellLine = 'OEP-TERMINAL-SHELL ';
/**
 * The folder is given back this long after the last input and output, once the Job runs nothing but the idle shell.
 * A program that starts later than this after Enter without printing anything (a first module load, a slow antivirus
 * scan, `Start-Sleep 2; tool`) finds the folder given back and takes it again as a start of its own.
 */
const quietMs = 2_500;
/**
 * How long a process is given to start what it starts at once. A report counts for a release only if it was made this
 * long after the last input, and the shell counts as started only in a report made this long after the worker named it
 * (Git Bash is a launcher that starts the real shell as its child).
 */
const settleMs = 300;
/** The wrapper reports at least twice a second. An older report says nothing about the Job as it is now. */
const staleMs = 3_000;
/**
 * How long the stop action waits for a terminal to give its folder back after it interrupted the shell's command. The
 * folder comes back after the quiet time; a shell that goes on printing after Ctrl+C has not stopped.
 */
const interruptWaitMs = quietMs + 2_500;
/**
 * What the terminal emulator answers by itself when the shell asks: cursor position, device attributes, status, focus
 * and colours. These arrive as input but the owner typed nothing and they start nothing, so they never take the folder.
 */
export const emulatorReplies = /^(?:\x1b\[[?>]?[\d;]*[Rcn]|\x1b\[[IO]|\x1b\]\d+;[^\x07\x1b]*(?:\x07|\x1b\\))+$/;
const consoleHosts = new Set(['conhost.exe', 'openconsole.exe']);
const inputLimit = 8192;
const pasteFlag = 0x8000;
const scrollbackBytes = 128 * 1024;
const projectLimit = 4;
const totalLimit = 8;

type Shell = 'powershell' | 'cmd' | 'git-bash';
type Size = { cols: number; rows: number };
type Binding = { revision: number };
type Launch = (path: string, secrets: Record<string, string>, job?: WriterJob, folder?: FolderHold) => Promise<void>;
type WithWriter = (id: string, signal: AbortSignal, launch: Launch) => Promise<void>;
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
  /** Input is held back until another writer of the folder is done. */
  waiting: boolean;
  blocker?: ProjectWriterBlocker;
  /** The folder of a terminal whose Job is observed. Absent on a host without Jobs, where the folder is held throughout. */
  folder?: FolderHold;
  /** `held`: this terminal is the folder's writer. `taking`: input waits for another writer. `idle`: neither. */
  hold: 'idle' | 'taking' | 'held';
  /** A program started in this terminal while another writer held the folder. */
  conflict: boolean;
  /** Input received before the folder was taken, in order. */
  pending: Buffer[];
  /** The processes in the Job, by PID and creation time, as last reported. Undefined until the first report. */
  members?: string[];
  /** The file names of those processes, by the same key. */
  names: Map<string, string>;
  /** The last report could not be made: what the Job runs is not known. */
  unknown: boolean;
  /** The PID of the shell, once the worker has started it, and when the worker said so. */
  shellPid?: number;
  shellAt: number;
  /** A report made after the shell started lists the shell. Input is passed on from then. */
  ready: boolean;
  /** Every process reported before the first input: the terminal's own start (worker, console host, shell, profile). */
  startup: Set<string>;
  /** The processes that are not programs the owner ran. Fixed when the first input is passed on. */
  baseline?: Set<string>;
  reportedAt: number;
  inputAt: number;
  outputAt: number;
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

/**
 * The owner's interactive terminals in project folders.
 *
 * A terminal is the folder's writer only while it runs something (owner decision after the 1.0.41 field report: an open
 * terminal used to hold the folder for its whole session, so an assistant's file write waited for minutes behind an idle
 * prompt). The wrapper reports the processes in the terminal's Job. Those present before the first input is passed on
 * are the terminal itself: the worker, the console host, the shell and whatever its profile left running. Any other
 * process is a program the owner ran, including one left in the background.
 * - Input is passed on only once the shell exists. The worker names the shell when it has started it, and the first
 *   input waits for a report of the Job, made a moment later, that lists it. Input can arrive earlier: a command sent
 *   from the chat into a new terminal, or the owner typing ahead. Passed on at once, it fixed the terminal's own
 *   processes before the shell was among them, the shell then counted as a program for good, and the folder was never
 *   given back.
 * - Input takes the folder before it reaches the shell, so whatever it starts is covered from its first moment. While
 *   another writer holds the folder, the input waits in order and the terminal shows that it is waiting, with the
 *   action that stops the other writer.
 * - The folder is given back when the Job holds no program any more and input and output have been quiet for a moment.
 *   A fresh report made after the last input is required, so a stalled wrapper never releases a folder.
 * - A program that appears while the terminal is idle (a delayed or background start) takes the folder at once. If
 *   another writer holds it, the program is already running and cannot be held back: the terminal joins as a second
 *   writer, says so, and the folder stays taken until both are done.
 * A shell command that changes files without starting a process is covered while it prints and for the quiet moment
 * after the input, not longer.
 */
export class ProjectTerminals {
  private readonly sessions = new Map<string, Terminal>();
  private stopping = false;
  private timer?: NodeJS.Timeout;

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
      hold: 'idle', conflict: false, pending: [], names: new Map(), unknown: false, shellAt: 0, ready: false,
      startup: new Set(), reportedAt: 0, inputAt: 0, outputAt: 0,
      finished: Promise.resolve(), closing: false, ended: false, frames: [], bytes: 0, cursor: 0 };
    this.sessions.set(id, session);
    session.finished = withWriter(id, session.stop.signal, (path, secrets, job, folder) =>
      this.launch(session, path, executable, dimensionsAtOpen, secrets, job, folder))
      .catch(() => { session.exitCode = 1; }).finally(() => {
        session.ended = true;
        session.pending = [];
        // The Job's own reservation has taken over (see ProjectWriterJobs.standby) under the name this terminal held the
        // folder with. It is not released here: a Job that still has processes keeps its folder.
        session.hold = 'idle';
        rmSync(session.stopFile, { force: true });
        if (session.stream && !session.closing) {
          sendFrame(session.stream, { ended: true, failed: session.exitCode !== 0, exitCode: session.exitCode });
          session.stream.end();
        }
      });
    return { id, shell, ended: false, waiting: session.waiting, blocker: session.blocker };
  }

  private status(session: Terminal) {
    if (session.stream && !session.closing) {
      sendFrame(session.stream, { waiting: session.waiting, blocker: session.blocker, conflict: session.conflict });
    }
  }

  private setWaiting(session: Terminal, waiting: boolean, blocker?: ProjectWriterBlocker) {
    if (session.waiting === waiting && session.blocker?.jobId === blocker?.jobId &&
        session.blocker?.programs?.join('|') === blocker?.programs?.join('|') && session.blocker?.shell === blocker?.shell) return;
    session.waiting = waiting;
    session.blocker = waiting ? blocker : undefined;
    this.status(session);
  }

  /** The programs in the Job: every reported process that is not part of the terminal's own start. */
  private programs(session: Terminal) {
    const { baseline, members } = session;
    return baseline && members ? members.filter(member => !baseline.has(member)) : [];
  }

  /** Whether the Job runs a program, as far as the last report tells. A Job that cannot be asked counts as running one. */
  private busy(session: Terminal) {
    return Boolean(session.baseline && (session.unknown || this.programs(session).length));
  }

  /**
   * The file names of the programs, for the status of a writer that waits for this terminal. The console host Windows
   * starts next to a console program says nothing to the owner, so it is named only when nothing else is.
   */
  private programNames(session: Terminal) {
    if (session.ended || session.hold !== 'held') return [];
    const names = [...new Set(this.programs(session).map(member => session.names.get(member)).filter((name): name is string => Boolean(name)))]
      .sort((left, right) => left.localeCompare(right));
    const programs = names.filter(name => !consoleHosts.has(name.toLowerCase()));
    return (programs.length ? programs : names).slice(0, 8);
  }

  /**
   * Ends the programs the owner ran in this terminal and keeps the shell: a build daemon or an agent left behind would
   * otherwise hold the folder for minutes. Only processes the wrapper reported for this terminal's own Job are named,
   * and the native code ends one only after Windows confirmed that it is that process and a member of the Job. True
   * once a report made afterwards shows no program. The folder is then given back as soon as that is confirmed (see
   * releaseStopped), or by the usual rule where it cannot be.
   */
  private async stopPrograms(session: Terminal) {
    const { job } = session;
    if (!job || !session.baseline) return false;
    for (let attempt = 0; attempt < 3 && !session.ended; attempt++) {
      // A process whose creation time is unknown cannot be identified, so it is never ended this way.
      const targets = this.programs(session).filter(member => /^\d+:[1-9]\d*$/.test(member));
      if (!targets.length) break;
      await job.endProcesses(targets).catch(() => {});
      const asked = Date.now();
      while (!session.ended && session.reportedAt <= asked && Date.now() - asked < 3_000) await delay(25, undefined, { ref: false });
    }
    const gone = !session.ended && !session.unknown && !this.programs(session).length && Date.now() - session.reportedAt < staleMs;
    if (gone) await this.releaseStopped(session);
    return gone;
  }

  /**
   * After the owner ended this terminal's programs so that a waiting writer can go on (「停止這些程式」), the folder is
   * given back as soon as that is verified, without the 2.5 s of quiet of the usual rule: the stop took 8.2 s to free
   * the folder in the field. Verified means two things, both for at least the settle time. A second report, made that
   * long after the one that showed the programs gone, shows none either, so a program the shell starts next in the same
   * command line is seen. And the terminal has printed nothing for that long: a shell that goes on after the stop (a
   * loop that runs the program again, the rest of a script) prints, while a shell that is done prints its prompt once
   * and is quiet. Nothing is released while a program is alive, while the Job cannot be asked, while output keeps
   * coming, or after input of the last moments, which could still start something: then the usual rule decides.
   * A loop that sleeps without printing between two runs cannot be told from an idle shell this way (nor by the usual
   * rule, once it sleeps longer than the quiet time); the program it starts next takes the folder as a start of its own.
   */
  private async releaseStopped(session: Terminal) {
    const verified = session.reportedAt;
    const asked = Date.now();
    const settled = () => session.reportedAt - verified >= settleMs && Date.now() - session.outputAt >= settleMs;
    while (!session.ended && !settled() && Date.now() - asked < 2_000) await delay(25, undefined, { ref: false });
    const now = Date.now();
    if (session.ended || session.hold !== 'held' || session.pending.length || session.unknown || this.programs(session).length ||
        !settled() || now - session.reportedAt >= staleMs || now - session.inputAt < quietMs) return;
    this.giveBack(session);
  }

  /**
   * Interrupts what the shell itself is doing, for a writer that waits while this terminal holds the folder with no
   * program of its own in the Job: a loop that prints, a long built-in command. Nothing in the Job can be ended then
   * without ending the shell, and the waiting status used to offer only the action that closes the whole terminal
   * (field report on 1.0.43). Ctrl+C goes to the shell as if the owner had pressed it in that terminal. It counts as
   * input, so the folder is given back by the usual rule: no program, and 2.5 s without input and output. True once
   * that happened. A shell that goes on printing keeps the folder, and the caller stops the terminal instead.
   */
  private async interrupt(session: Terminal) {
    const input = session.child?.stdin;
    const released = () => !session.ended && session.hold === 'idle';
    if (session.ended || session.hold !== 'held' || !input?.writable) return released();
    session.inputAt = Date.now();
    this.forward(session, inputFrame('\x03', false));
    const asked = Date.now();
    while (!session.ended && !released() && Date.now() - asked < interruptWaitMs) await delay(25, undefined, { ref: false });
    return released();
  }

  private giveBack(session: Terminal) {
    session.folder?.release();
    session.hold = 'idle';
    if (session.conflict) {
      session.conflict = false;
      this.status(session);
    }
  }

  /**
   * This terminal now is the folder's writer. The first time, what its Job holds so far becomes the baseline. Where the
   * Job cannot be asked, nothing is known to be the terminal's own, so everything reported later counts as a program.
   */
  private held(session: Terminal) {
    session.hold = 'held';
    session.baseline ??= new Set(session.ready ? session.startup : []);
    this.setWaiting(session, false);
  }

  /** Whether input can be passed on: the shell is in a report, or the Job cannot be asked at all. */
  private usable(session: Terminal) {
    return session.ready || session.unknown;
  }

  private flush(session: Terminal) {
    const input = session.child?.stdin;
    for (const frame of session.pending.splice(0)) {
      if (!input?.writable) break;
      session.inputAt = Date.now();
      input.write(frame);
    }
  }

  /** Waits for the folder while another writer holds it, then passes the waiting input on. */
  private async take(session: Terminal) {
    const folder = session.folder!;
    session.hold = 'taking';
    try {
      await folder.take(session.stop.signal, waiting => { if (waiting) this.setWaiting(session, true, folder.other()?.blocker); });
      if (session.ended) { folder.release(); return; }
      this.held(session);
      this.flush(session);
    } catch {
      // The terminal was closed while it waited.
      session.hold = 'idle';
      session.pending = [];
    }
  }

  /** Passes typed input on once this terminal holds the folder; the input takes it when it is free. */
  private typed(session: Terminal, frame: Buffer) {
    const { folder } = session;
    if (!folder) return this.forward(session, frame);
    // Until a report lists the shell, the terminal's own processes cannot be told from its programs, so input waits.
    if (session.hold === 'idle' && this.usable(session) && !session.pending.length && folder.tryTake()) this.held(session);
    if (session.hold === 'held' && !session.pending.length) {
      session.inputAt = Date.now();
      return this.forward(session, frame);
    }
    if (session.pending.reduce((sum, entry) => sum + entry.length, frame.length) > 64 * 1024) throw new HttpError(429, 'terminal-input-busy');
    session.pending.push(frame);
    if (session.hold === 'idle' && this.usable(session)) void this.take(session);
  }

  /** Takes or gives back the folder as the Job's programs and the terminal's activity change. */
  private settle(session: Terminal) {
    const { folder } = session;
    if (!folder || session.ended) return;
    // While this terminal waits, the status names what the other writer runs now.
    const other = session.waiting ? folder.other() : undefined;
    if (other) this.setWaiting(session, true, other.blocker);
    if (!this.usable(session)) return;
    const programs = this.busy(session);
    if (session.hold === 'idle') {
      if (session.pending.length) void this.take(session);
      else if (programs) {
        // A program started without input of this moment: a delayed or background start.
        session.conflict = !folder.tryTake();
        if (session.conflict) folder.join();
        this.held(session);
        if (session.conflict) this.status(session);
      }
    } else if (session.hold === 'held') {
      const now = Date.now();
      const quiet = now - Math.max(session.inputAt, session.outputAt) >= quietMs;
      const current = session.reportedAt - session.inputAt >= settleMs && now - session.reportedAt < staleMs;
      if (programs || !quiet || !current) return;
      this.giveBack(session);
    }
  }

  private report(session: Terminal, line: string) {
    const now = Date.now();
    const shell = line.indexOf(shellLine);
    if (shell >= 0) {
      const pid = Number(line.slice(shell + shellLine.length).trim());
      if (Number.isSafeInteger(pid) && pid > 0 && session.shellPid === undefined) {
        session.shellPid = pid;
        session.shellAt = now;
      }
      return;
    }
    const at = line.indexOf(membersLine);
    if (at < 0) return;
    // Each entry is "PID:creation time:file name". "?" stands for a report that could not be made.
    const entries = line.slice(at + membersLine.length).trim().split('|').filter(Boolean)
      .map(entry => /^(\d+:\d+)(?::(.*))?$/.exec(entry));
    session.unknown = !entries.length || entries.includes(null);
    session.members = entries.flatMap(entry => entry ? [entry[1]] : []);
    session.names = new Map(entries.flatMap(entry => entry?.[2] ? [[entry[1], entry[2]]] : []));
    session.reportedAt = now;
    // A process whose creation time is unknown (time 0) is never part of the baseline: it counts as a program.
    if (!session.baseline) for (const member of session.members) if (/^\d+:[1-9]\d*$/.test(member)) session.startup.add(member);
    const { shellPid } = session;
    session.ready ||= shellPid !== undefined && now - session.shellAt >= settleMs &&
      session.members.some(member => member.startsWith(shellPid + ':'));
    this.settle(session);
  }

  private async launch(session: Terminal, path: string, executable: string, { cols, rows }: Size, secrets: Record<string, string>,
    job?: WriterJob, folder?: FolderHold) {
    session.stop.signal.throwIfAborted();
    if (folder && !job) {
      // No Job, so nothing can be observed: the terminal holds the folder for its whole session.
      await folder.take(session.stop.signal, waiting => { if (waiting) this.setWaiting(session, true, folder.other()?.blocker); });
      session.stop.signal.throwIfAborted();
    } else if (folder) {
      session.folder = folder;
      // Checked ten times a second, so a folder is given back within a moment of its quiet time being over.
      this.timer ??= setInterval(() => { for (const open of this.sessions.values()) this.settle(open); }, 100);
      this.timer.unref();
    }
    const options = { cwd: path, windowsHide: true, env: { ...withSecrets(shellEnvironment(), secrets), OEP_TERMINAL_SHELL: executable,
      OEP_TERMINAL_COLS: String(cols), OEP_TERMINAL_ROWS: String(rows), ...(process.versions.electron && { ELECTRON_RUN_AS_NODE: '1' }) } };
    const wrapped = (helper?: string) => {
      const wrapper = terminalWrapper(helper, process.env, process.execPath, session.stopFile, job);
      return spawn(wrapper.file, wrapper.args, options);
    };
    // The Job helper program starts the worker at once. Windows PowerShell, which compiles the same code first, is the
    // other way where that program is not available or cannot be started. The program is not waited for here: the
    // worker must exist when `open` returns, because input can follow at once (the request that opens a terminal waits
    // for the program before it calls `open`).
    const helper = jobHelperNow();
    let child = wrapped(helper);
    if (helper && child.pid === undefined) {
      child.on('error', () => {});
      jobHelperFailed();
      child = wrapped();
    }
    session.child = child;
    session.job = job;
    job?.wrapper(child);
    job?.programs({ names: () => this.programNames(session), stop: () => this.stopPrograms(session),
      interrupt: () => this.interrupt(session) });
    this.setWaiting(session, false);
    child.stdin.on('error', () => {});
    child.on('error', () => {});
    let reports = '';
    child.stderr.setEncoding('utf8').on('data', (data: string) => {
      reports += data;
      const lines = reports.split('\n');
      reports = lines.pop()!.slice(-4096);
      for (const line of lines) this.report(session, line);
    });
    child.stdout.setEncoding('utf8').on('data', (data: string) => {
      session.outputAt = Date.now();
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
    this.write(session, inputFrame(text, paste === true), paste === true || !emulatorReplies.test(text));
  }

  resize(project: string, owner: string, id: string, dimensions: Record<string, unknown>) {
    const session = this.session(project, owner, id);
    const { cols, rows } = size(dimensions);
    const frame = Buffer.alloc(6);
    frame.writeUInt16LE(cols, 2);
    frame.writeUInt16LE(rows, 4);
    this.write(session, frame);
  }

  private write(session: Terminal, frame: Buffer, typed = false) {
    const input = session.child?.stdin;
    if (!session.ended && !input) throw new HttpError(409, 'terminal-waiting-writer');
    if (session.ended || !input?.writable) throw new HttpError(409, 'terminal-ended');
    if (typed) this.typed(session, frame);
    else this.forward(session, frame);
  }

  private forward(session: Terminal, frame: Buffer) {
    const input = session.child!.stdin;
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
    if (!session.ended) sendFrame(response, { waiting: session.waiting, blocker: session.blocker, conflict: session.conflict });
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
    clearInterval(this.timer);
    return Promise.all([...this.sessions.values()].map(session => this.destroy(session)));
  }
}
