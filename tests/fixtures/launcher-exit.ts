// Child process for launcher-exit.test.ts: runs the launcher's after-stop exit guard. In "leak" mode a handle stays
// open (a piped child process) as in the field report; in "clean" mode nothing is left and the process ends by itself.
import { spawn } from 'node:child_process';
import { exitWhenStopped } from '../../apps/launcher/src/web.ts';

const [mode, delay] = process.argv.slice(2);
process.exitCode = 3;
if (mode === 'leak') {
  const leaked = spawn(process.execPath, ['-e', 'setInterval(() => {}, 1e6)'], { stdio: ['pipe', 'pipe', 'pipe'] });
  process.stdout.write(`${leaked.pid}\n`);
}
exitWhenStopped(Number(delay));
