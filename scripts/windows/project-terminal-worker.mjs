import { once } from 'node:events';
import { basename } from 'node:path';
import { spawn } from 'node-pty';

const shell = process.env.OEP_TERMINAL_SHELL;
const cols = Number(process.env.OEP_TERMINAL_COLS);
const rows = Number(process.env.OEP_TERMINAL_ROWS);
const args = { 'powershell.exe': ['-NoLogo'], 'pwsh.exe': ['-NoLogo'], 'cmd.exe': ['/D'], 'bash.exe': ['--login', '-i'] };
const executable = basename(shell).toLowerCase();
const launch = args[executable];
const env = { ...process.env };
for (const name of ['OEP_TERMINAL_SHELL', 'OEP_TERMINAL_COLS', 'OEP_TERMINAL_ROWS', 'ELECTRON_RUN_AS_NODE']) delete env[name];
const terminal = spawn(shell, launch, { cwd: process.cwd(), cols, rows, env, useConpty: true });
// With ConPTY the shell process exists when spawn returns. The adapter holds input back until it has this line and a
// report of the Job that lists the shell, so the shell is never taken for a program the owner ran (see ProjectTerminals).
// The line goes to the error stream, which this worker shares with the wrapper's reports.
process.stderr.write('OEP-TERMINAL-SHELL ' + terminal.pid + '\n');
// node-pty 1.1.0 does not surface the Windows input pipe's backpressure in its public API.
const inputPipe = terminal._agent.inSocket;
const ready = Promise.withResolvers();
terminal.onData(data => {
  ready.resolve();
  if (!process.stdout.write(data)) {
    terminal.pause();
    process.stdout.once('drain', () => terminal.resume());
  }
});
terminal.onExit(() => process.stdout.end(() => process.exit(0)));

function pasteAndSubmit(text) {
  if (executable === 'bash.exe') return '\x1b[200~' + text + '\x1b[201~\r';
  if (executable === 'cmd.exe') return text + '\r';
  // PSReadLine inserts LF with Shift+Enter. An AltGr character event inserts literal TAB or CR.
  const addLine = '\x1b[13;28;13;1;16;1_\x1b[13;28;13;0;16;1_';
  return text.replace(/[\t\r\n]/g, char => char === '\n' ? addLine : `\x1b[0;0;${char.charCodeAt(0)};1;10;1_`) + '\r';
}

// A 16-bit byte count precedes UTF-8 input. The high bit marks a paste followed by Enter.
// A zero header precedes a pair of 16-bit dimensions.
await ready.promise;
let remaining = Buffer.alloc(0);
for await (const chunk of process.stdin) {
  remaining = Buffer.concat([remaining, chunk]);
  while (remaining.length >= 2) {
    const header = remaining.readUInt16LE();
    const paste = (header & 0x8000) !== 0;
    const length = header & 0x7fff;
    const frameLength = (length || 4) + 2;
    if (length > 8192 || (paste && !length)) process.exit(1);
    if (remaining.length < frameLength) break;
    if (length) {
      const text = remaining.toString('utf8', 2, frameLength);
      terminal.write(paste ? pasteAndSubmit(text) : text);
      if (inputPipe.writableNeedDrain) await once(inputPipe, 'drain');
    } else {
      const cols = remaining.readUInt16LE(2), rows = remaining.readUInt16LE(4);
      if (cols < 2 || cols > 400 || rows < 2 || rows > 200) process.exit(1);
      terminal.resize(cols, rows);
    }
    remaining = remaining.subarray(frameLength);
  }
}
process.exit(0);
