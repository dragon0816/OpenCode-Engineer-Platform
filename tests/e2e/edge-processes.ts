import { execFileSync } from 'node:child_process';
import { setTimeout as pause } from 'node:timers/promises';

/** Counts running processes of one image whose command line contains a fragment, such as a test profile path. */
export function processCount(image: string, fragment: string) {
  if (process.platform !== 'win32') return 0;
  const escaped = fragment.replaceAll("'", "''");
  const output = execFileSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command',
    `@(Get-CimInstance Win32_Process -Filter "name='${image}'" | Where-Object { $_.CommandLine -and $_.CommandLine.Contains('${escaped}') }).Count`],
  { encoding: 'utf8', windowsHide: true });
  return Number(output.trim());
}

/** Waits up to a few seconds for child processes to finish exiting, then returns how many are left. */
export async function leftover(image: string, fragment: string, waitMs = 8_000) {
  const until = Date.now() + waitMs;
  let count = processCount(image, fragment);
  while (count && Date.now() < until) {
    await pause(500);
    count = processCount(image, fragment);
  }
  return count;
}
