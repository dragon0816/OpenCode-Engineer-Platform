import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { pythonHelper } from '../../apps/launcher/src/paths.ts';

const powershell = join(process.env.SystemRoot ?? 'C:\\Windows', 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe');

// Stand-ins for the browser flavor's starters: idle Windows PowerShell processes whose command lines name a starter
// script the way Node (quoted with the rest of the argument), Windows PowerShell or a shortcut (forward slashes) do.
test("maintenance ends only this installation's leftover starters", { skip: process.platform !== 'win32', timeout: 120_000 }, async () => {
  const root = mkdtempSync(join(tmpdir(), 'oep-leftovers-'));
  const pids: number[] = [];
  try {
    const install = join(root, 'Program Files', 'OEP');
    const other = join(root, 'Other', 'OEP');
    mkdirSync(install, { recursive: true });
    const idle = (mention: string) => {
      const child = spawn(powershell, ['-NoProfile', '-NonInteractive', '-Command', `Start-Sleep -Seconds 300 # ${mention}`],
        { stdio: 'ignore', windowsHide: true });
      pids.push(child.pid!);
      return child;
    };
    // Since 1.0.46 the runtime supervisor is a script on the bundled Python (scripts/windows/runtime-job.py).
    const supervisor = (script: string) => {
      const child = spawn(pythonHelper('oep_job.py').file, ['-I', '-S', '-B', '-c', 'import time; time.sleep(300)', script],
        { stdio: 'ignore', windowsHide: true });
      pids.push(child.pid!);
      return child;
    };
    const ours = [
      supervisor(join(install, '1.0.46', 'scripts', 'windows', 'runtime-job.py')),
      idle(join(install, '1.0.15', 'scripts', 'windows', 'runtime-job.ps1')),
      idle(`"${join(install, '1.0.15', 'scripts', 'windows', 'Start-OEP.ps1')}" -DataRoot "${join(root, 'data')}"`),
      idle(join(install, '1.0.14', 'scripts/windows/Start-Bundled-OEP.vbs').replaceAll('\\', '/')),
    ];
    const theirs = [
      supervisor(join(other, '1.0.46', 'scripts', 'windows', 'runtime-job.py')),
      // Another helper of this installation is no starter: it ends with the program it runs.
      supervisor(join(install, '1.0.46', 'scripts', 'windows', 'oep_job.py')),
      idle(join(other, '1.0.15', 'scripts', 'windows', 'runtime-job.ps1')),
      idle(join(install, '1.0.15', 'scripts', 'windows', 'Start-OEP.ps1.bak')),
      idle(join(install, '1.0.15', 'nested', 'scripts', 'windows', 'runtime-job.ps1')),
    ];
    await new Promise((done) => setTimeout(done, 2_000));
    const result = spawnSync('pwsh.exe', ['-NoProfile', '-NonInteractive', '-Command', [
      `. '${join(process.cwd(), 'scripts/windows/OEP-Maintenance.ps1')}'`,
      `$found = @(Find-OEPLeftovers '${install}' $null | ForEach-Object { $_.ProcessId })`,
      `Stop-OEPLeftovers '${install}' '${join(root, 'data')}'`,
      '$found | ConvertTo-Json -Compress',
    ].join('\n')], { encoding: 'utf8', timeout: 60_000 });
    assert.equal(result.status, 0, result.stderr);
    assert.deepEqual(JSON.parse(result.stdout.trim()).sort(), ours.map(({ pid }) => pid).sort());
    // spawnSync held the event loop, so exits are observed now.
    await Promise.all(ours.map((child) => new Promise((done, fail) => {
      if (child.exitCode !== null || child.signalCode !== null) return done(undefined);
      const timer = setTimeout(() => fail(new Error('Leftover starter still running')), 10_000);
      child.once('exit', () => { clearTimeout(timer); done(undefined); });
    })));
    const alive = (pid: number) => { try { process.kill(pid, 0); return true; } catch { return false; } };
    for (const child of theirs) assert.ok(alive(child.pid!));
    assert.match(readFileSync(join(install, 'maintenance.log'), 'utf8'), /STOPPED LEFTOVER PROCESSES powershell\.exe=3, python\.exe=1\r?\n$/);
  } finally {
    for (const pid of pids) spawnSync(join(process.env.SystemRoot ?? 'C:\\Windows', 'System32', 'taskkill.exe'), ['/pid', String(pid), '/f']);
    rmSync(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
  }
});
