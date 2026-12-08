import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { decodeText } from '../../../scripts/phase0/secret-scan.mjs';
import { sensitiveKnowledgeKey, sensitiveKnowledgeText } from '../../../packages/knowledge/src/portable.ts';
import { attachmentBranchPrefix, attachmentTreeRules } from '../../../packages/knowledge/src/bi/attachments.ts';
import { emptyOid, objectLimit, oidPattern } from './config.ts';

export function branchName(value: unknown): value is string {
  return typeof value === 'string' && /^[A-Za-z0-9][A-Za-z0-9._/-]{0,199}$/.test(value) &&
    !value.includes('..') && value.split('/').every(part => part && !part.startsWith('.') &&
      !part.endsWith('.') && !part.endsWith('.lock'));
}

export function sensitive(text: string) {
  // An intranet locator is valid knowledge. Apply the shared credential rules and encoding checks.
  return sensitiveKnowledgeText(text);
}

function hasSensitiveJson(text: string) {
  if (!/^\s*[{[]/.test(text)) return false;
  let value: unknown;
  try { value = JSON.parse(text); } catch { return false; }
  const pending = [value];
  while (pending.length) {
    const item = pending.pop();
    if (typeof item === 'string' && sensitive(item)) return true;
    if (item && typeof item === 'object') {
      for (const [key, entry] of Object.entries(item)) {
        if (sensitive(key) || entry !== null && entry !== '' && sensitiveKnowledgeKey.test(key)) return true;
        pending.push(entry);
      }
    }
  }
  return false;
}

export class PushRefused extends Error {}

export const scanBudgetMs = 45_000;
export const scanTimedOut = 'OEP rejected this push because inspection exceeded 45 seconds. Split the push into smaller updates and retry.';
const refuseSecret = () => new PushRefused('OEP rejected this push because a credential pattern was detected. Remove it from the outgoing history and retry.');
const refuseLimit = () => new PushRefused('OEP rejected this push because its new Git objects exceed the inspection limits.');
const refuseAttachments = () => new PushRefused('OEP rejected this push because an attachment branch exceeds the attachment limits ' +
  '(2 MiB per page, 16 MiB per edition) or holds files other than the attachment bundle.');

function remaining(deadline: number) {
  const timeout = deadline - Date.now();
  if (timeout <= 0) throw new PushRefused(scanTimedOut);
  return timeout;
}

function git(deadline: number, args: string[], input: string, limit = 8 * 1024 * 1024) {
  // Preserve the receive-pack quarantine environment. Everything comes from the current bare repository.
  try {
    return execFileSync('git', ['--no-replace-objects', ...args], {
      input, maxBuffer: limit, timeout: remaining(deadline), windowsHide: true, stdio: ['pipe', 'pipe', 'ignore'],
    });
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ETIMEDOUT') throw new PushRefused(scanTimedOut);
    throw error;
  }
}

function scanObject(kind: string, bytes: Buffer) {
  if (kind === 'tree') {
    for (let start = 0; start < bytes.length;) {
      const end = bytes.indexOf(0, start);
      if (end < 0 || end + 21 > bytes.length) throw refuseLimit();
      if (sensitive(decodeText(bytes.subarray(start, end)))) throw refuseSecret();
      start = end + 21; // NUL followed by the 20-byte SHA-1 object ID.
    }
    return;
  }
  const text = decodeText(bytes);
  if (sensitive(text) || kind === 'blob' && hasSensitiveJson(text)) throw refuseSecret();
}

function scanBatch(deadline: number, ids: string[], length: number) {
  if (!ids.length) return;
  const response = git(deadline, ['cat-file', '--batch'], ids.join('\n') + '\n', length + ids.length * 80);
  let offset = 0;
  for (const id of ids) {
    remaining(deadline);
    const end = response.indexOf(10, offset);
    const [oid, kind, size] = response.toString('ascii', offset, end).split(' ');
    const bytes = Number(size);
    if (end < 0 || oid !== id || !Number.isSafeInteger(bytes) || bytes < 0 ||
        end + 1 + bytes >= response.length || response[end + 1 + bytes] !== 10) throw refuseLimit();
    scanObject(kind, response.subarray(end + 1, end + 1 + bytes));
    offset = end + bytes + 2;
  }
}

/**
 * A companion attachment branch (`oep-attachments/<branch>`, DECISIONS 2026-12-08) may hold only `manifest.json` and
 * `files/<sha256>.html`, within the limits OEP publishes: 2 MiB per page, 16 MiB per edition, plus the manifest.
 * Subscribers apply the same limits before reading the bundle; this keeps an oversized branch off the server.
 */
function checkAttachmentTree(deadline: number, commit: string) {
  const listing = git(deadline, ['ls-tree', '-r', '-l', '-z', '--full-tree', commit], '').toString('utf8');
  let total = 0;
  let count = 0;
  for (const item of listing.split('\0')) {
    if (!item) continue;
    const match = /^(\d{6}) (\w+) ([a-f0-9]{40}) +(\d+|-)\t(.+)$/s.exec(item);
    if (!match || match[1] !== '100644' || match[2] !== 'blob' || !attachmentTreeRules.accept(match[5])) throw refuseAttachments();
    const size = Number(match[4]);
    total += size;
    if (++count > attachmentTreeRules.entryLimit || size > attachmentTreeRules.fileLimit(match[5]) || total > attachmentTreeRules.totalLimit) {
      throw refuseAttachments();
    }
  }
}

export function scanPush(input: string, deadline = Date.now() + scanBudgetMs) {
  remaining(deadline);
  const refs = input.trimEnd().split('\n');
  if (refs.length > 256) throw refuseLimit();
  const tips = new Set<string>();
  for (const line of refs) {
    const [oldOid, newOid, ref, extra] = line.trimEnd().split(' ');
    if (extra !== undefined || !oidPattern.test(oldOid) || !oidPattern.test(newOid) ||
        !ref?.startsWith('refs/heads/') || !branchName(ref.slice(11))) {
      throw new PushRefused('OEP rejected this push. Only valid branch refs can be updated.');
    }
    if (sensitive(ref)) throw refuseSecret();
    if (newOid !== emptyOid) tips.add(newOid);
    if (newOid !== emptyOid && ref.slice(11).startsWith(attachmentBranchPrefix)) checkAttachmentTree(deadline, newOid);
  }
  if (!tips.size) return;
  const objects = git(deadline, ['rev-list', '--objects', '--no-object-names', '--stdin', '--not', '--all'],
    [...tips].join('\n') + '\n').toString('ascii').trimEnd();
  if (!objects) return;
  const ids = objects.split(/\r?\n/);
  if (ids.length > 50_000 || ids.some(id => !oidPattern.test(id))) throw refuseLimit();
  const info = git(deadline, ['cat-file', '--batch-check'], ids.join('\n') + '\n').toString('ascii').trimEnd().split(/\r?\n/);
  if (info.length !== ids.length) throw refuseLimit();
  let total = 0;
  let length = 0;
  let batch: string[] = [];
  for (const [index, line] of info.entries()) {
    const [id, kind, size] = line.split(' ');
    const bytes = Number(size);
    if (id !== ids[index] || !['blob', 'tree', 'commit'].includes(kind) || !Number.isSafeInteger(bytes) ||
        bytes < 0 || bytes > objectLimit || (total += bytes) > 256 * 1024 * 1024) throw refuseLimit();
    if (length + bytes > 8 * 1024 * 1024 || batch.length >= 512) {
      scanBatch(deadline, batch, length);
      batch = [];
      length = 0;
    }
    batch.push(id);
    length += bytes;
  }
  scanBatch(deadline, batch, length);
  remaining(deadline);
}

export function scanInput() { return readFileSync(0, 'utf8'); }
