import { once } from 'node:events';
import { basename } from 'node:path';
import { spawn } from 'node-pty';

const shell = process.env.OEP_TERMINAL_SHELL;
const cols = Number(process.env.OEP_TERMINAL_COLS);
const rows = Number(process.env.OEP_TERMINAL_ROWS);
const args = { 'powershell.exe': ['-NoLogo'], 'pwsh.exe': ['-NoLogo'], 'cmd.exe': ['/D'], 'bash.exe': ['--login', '-i'] };
const launch = args[basename(shell).toLowerCase()];
const env = { ...process.env };
for (const name of ['OEP_TERMINAL_SHELL', 'OEP_TERMINAL_COLS', 'OEP_TERMINAL_ROWS', 'ELECTRON_RUN_AS_NODE']) delete env[name];
const terminal = spawn(shell, launch, { cwd: process.cwd(), cols, rows, env, useConpty: true });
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

// UTF-8 input is prefixed by a 16-bit byte count. A zero count precedes a pair of 16-bit dimensions.
await ready.promise;
let remaining = Buffer.alloc(0);
for await (const chunk of process.stdin) {
  remaining = Buffer.concat([remaining, chunk]);
  while (remaining.length >= 2) {
    const length = remaining.readUInt16LE();
    const frameLength = (length || 4) + 2;
    if (length > 8192) process.exit(1);
    if (remaining.length < frameLength) break;
    if (length) {
      terminal.write(remaining.toString('utf8', 2, frameLength));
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
