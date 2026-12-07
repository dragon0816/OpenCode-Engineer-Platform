import { lstatSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import filesystem from 'node:fs/promises';
import { join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { redactFields, redactJson } from '../../../../scripts/phase0/probe-redaction.ts';
import { windowsCredentials } from './custom-mcp-credentials.ts';
import { DelegationError } from './delegation-ledger.ts';
import type { CliReceipt } from './external-executor.ts';
import { batchWorkspaceChecks } from './workspace.ts';

export const geminiKeyName = 'GEMINI_API_KEY';
export const geminiKeyFormat = /^[\x21-\x7e]{8,1024}$/;
export const geminiCopyReset = 'external-gemini-copy-reset';
const stagedSettings = Buffer.from(JSON.stringify({ security: { auth: { selectedType: 'gemini-api-key' } } }));

export function windowsGeminiCredentials() {
  return windowsCredentials({ [geminiKeyName]: 'OEP/EXTERNAL/GEMINI_API_KEY' }, false);
}

async function retryRemoval(remove: () => Promise<void>) {
  for (let attempt = 0; ; attempt++) {
    try { await remove(); return; }
    catch (error) {
      const code = (error as NodeJS.ErrnoException).code;
      if (code === 'ENOENT') return;
      if (attempt === 3 || (code !== 'EPERM' && code !== 'EBUSY' && code !== 'EACCES')) throw error;
      await delay(50 * (attempt + 1));
    }
  }
}

// A chat reuses the same work folder. Remove only an exact copy of OEP's settings in a plain directory.
export async function recoverGeminiKeyAuth(work: string, inode?: string) {
  const directory = join(work, '.gemini');
  const file = join(directory, 'settings.json');
  try {
    if (!lstatSync(directory, { throwIfNoEntry: false })) return;
    const checked = batchWorkspaceChecks([work, directory, file]);
    const copy = checked.directory(work);
    if (inode !== undefined && String(copy.ino) !== inode) throw new DelegationError(geminiCopyReset);
    checked.directory(directory);
    const entries = readdirSync(directory);
    if (entries.length !== 1 || entries[0] !== 'settings.json' ||
        !checked.file(directory, 'settings.json', stagedSettings.length).data.equals(stagedSettings)) {
      throw new DelegationError(geminiCopyReset);
    }
    await retryRemoval(() => filesystem.unlink(file));
    await retryRemoval(() => filesystem.rmdir(directory));
  } catch {
    throw new DelegationError(geminiCopyReset);
  }
}

export async function stageGeminiKeyAuth(work: string, inode?: string) {
  const directory = join(work, '.gemini');
  const file = join(directory, 'settings.json');
  await recoverGeminiKeyAuth(work, inode);
  try { mkdirSync(directory, { mode: 0o700 }); }
  catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'EEXIST') throw new DelegationError(geminiCopyReset);
    throw error;
  }
  try {
    writeFileSync(file, stagedSettings, { flag: 'wx', mode: 0o600 });
    if (!readFileSync(file).equals(stagedSettings)) throw new Error('Could not verify Gemini auth settings');
  } catch (error) {
    // A failed write may leave the directory empty. rmdir preserves any unexpected contents.
    try { await retryRemoval(() => filesystem.rmdir(directory)); } catch { /* Preserve the staging error. */ }
    throw error;
  }
  return () => recoverGeminiKeyAuth(work, inode);
}

export function redactGeminiReceipt(receipt: CliReceipt, key: string): CliReceipt {
  const redact = redactFields([key]);
  const literal = new RegExp(key.replace(/[.*+?^$(){}|[\]\\]/g, '\\$&'), 'gi');
  const text = (value: string) => redact.text(value.replace(literal, '[redacted]'));
  let stdout: string;
  try { stdout = JSON.stringify(redactJson(JSON.parse(receipt.stdout), text)); }
  catch { stdout = receipt.stdout.split('\n').map(text).join('\n'); }
  const stderr = receipt.stderr?.split('\n').map(text).join('\n');
  return { ...receipt, stdout, ...(stderr !== undefined && { stderr }) };
}
