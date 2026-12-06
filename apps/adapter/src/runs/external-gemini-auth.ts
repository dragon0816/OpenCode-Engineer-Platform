import { mkdirSync, readFileSync, rmdirSync, unlinkSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { redactFields, redactJson } from '../../../../scripts/phase0/probe-redaction.ts';
import { windowsCredentials } from './custom-mcp-credentials.ts';
import type { CliReceipt } from './external-executor.ts';

export const geminiKeyName = 'GEMINI_API_KEY';
export const geminiKeyFormat = /^[\x21-\x7e]{8,1024}$/;

export function windowsGeminiCredentials() {
  return windowsCredentials({ [geminiKeyName]: 'OEP/EXTERNAL/GEMINI_API_KEY' }, false);
}

export function stageGeminiKeyAuth(work: string) {
  const directory = join(work, '.gemini');
  const file = join(directory, 'settings.json');
  const settings = JSON.stringify({ security: { auth: { selectedType: 'gemini-api-key' } } });
  // OEP excludes .gemini from the copy. Fail if anything already supplied a directory or a link.
  mkdirSync(directory, { mode: 0o700 });
  const dispose = () => {
    try { unlinkSync(file); } catch { /* The file may not have been created. */ }
    try { rmdirSync(directory); } catch { /* Preserve the run receipt. */ }
  };
  try {
    writeFileSync(file, settings, { flag: 'wx', mode: 0o600 });
    if (readFileSync(file, 'utf8') !== settings) throw new Error('Could not verify Gemini auth settings');
    return dispose;
  } catch (error) {
    dispose();
    throw error;
  }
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
