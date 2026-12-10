// The Outlook driver for classic desktop Outlook: one Windows PowerShell 5.1 process per operation runs
// scripts/windows/outlook-mail.ps1 against OUTLOOK.EXE through COM. Windows PowerShell (not PowerShell 7) because it has
// Marshal.GetActiveObject, which attaches to the Outlook the owner already runs.
//
// Each operation has a technical timeout (not a product time limit). When it passes, OEP classifies the dialog windows of
// OUTLOOK.EXE (scripts/windows/outlook-dialog-probe.ps1): only the Object Model Guard prompt is outlook-security-prompt; a
// profile choice while OEP started Outlook is outlook-not-running; any other dialog (Reminders, Send/Receive progress) or
// none is outlook-timeout (a slow or busy Outlook). Searches stop on their own before the timeout and return what they
// found with a continuation (see Search-OutlookMail).
import { execFile } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { extname, join } from 'node:path';
import { atRepo } from '../../../launcher/src/paths.ts';
import { objectRecord } from '../opencode/tool-transport.ts';
import { projectOfficeText, type OfficeFormat } from './attachments.ts';
import { ocrOptions, recognizeDocument } from './document-recognition.ts';
import { checkDirectory } from './workspace.ts';
import { OutlookError, outlookErrorCodes, type Address, type MailRef, type NewDraft, type OutgoingMail, type OutlookDriver,
  type OutlookErrorCode, type SavedDraft } from './outlook-mail.ts';
import type { Runtime } from '../../../launcher/src/runtime.ts';

type Plan = Record<string, unknown> & { operation: string };
export type OutlookRunner = (plan: Plan, stage: string, signal: AbortSignal) => Promise<unknown>;
const attachmentLimit = 20 * 1024 * 1024;
const iso = (at: number) => new Date(at).toISOString();
const knownCode = (value: unknown): value is OutlookErrorCode => typeof value === 'string' && (outlookErrorCodes as readonly string[]).includes(value);
/** What OUTLOOK.EXE shows now: its Object Model Guard prompt, another dialog, none, or unknown. */
export type DialogKind = 'security-prompt' | 'other-dialog' | 'none' | 'unknown';
export type DialogProbe = () => Promise<DialogKind>;
const dialogKinds: readonly string[] = ['security-prompt', 'other-dialog', 'none', 'unknown'];

/** The probe's printed classification; anything else (including the old 'dialog') counts as unknown. */
export function parseDialogProbe(output: string): DialogKind {
  const answer = output.trim();
  return dialogKinds.includes(answer) ? answer as DialogKind : 'unknown';
}

/** The code for an operation that passed its technical timeout. */
export async function timeoutCode(startedOutlook: boolean, probe: DialogProbe): Promise<OutlookErrorCode> {
  if (startedOutlook) return 'outlook-not-running';
  let dialog: DialogKind = 'unknown';
  try { dialog = await probe(); } catch { /* Without the probe the timeout is reported as such. */ }
  // Only the guard prompt waits for the owner; Reminders, Send/Receive progress and other windows mean Outlook was busy.
  return dialog === 'security-prompt' ? 'outlook-security-prompt' : 'outlook-timeout';
}

/** Runs scripts/windows/outlook-dialog-probe.ps1 (lists windows only, prints a classification) with a short timeout. */
export const powershellDialogProbe: DialogProbe = () => new Promise(resolve => {
  const { SystemRoot } = process.env;
  if (process.platform !== 'win32' || !SystemRoot) { resolve('unknown'); return; }
  execFile(join(SystemRoot, 'System32/WindowsPowerShell/v1.0/powershell.exe'), ['-NoLogo', '-NoProfile', '-NonInteractive',
    '-ExecutionPolicy', 'RemoteSigned', '-File', atRepo('scripts/windows/outlook-dialog-probe.ps1')],
  { windowsHide: true, timeout: 15_000, killSignal: 'SIGKILL', env: { SystemRoot, PATH: join(SystemRoot, 'System32') } },
  (_error, stdout) => resolve(parseDialogProbe(String(stdout ?? ''))));
});

/**
 * What a search found before the technical timeout stopped its process anyway (a hung Restrict or message): the rows and
 * cursor of the script's last progress file (written together), as a partial result. A cursor at the start of a folder
 * means that folder's first step hung, so the continuation skips it and the result names it in `skipped`. Undefined when
 * there is no readable progress.
 */
export function recoverSearchProgress(stage: string, plan: Plan) {
  let progress: Record<string, unknown> | undefined;
  try { progress = objectRecord(JSON.parse(readFileSync(join(stage, 'progress.json'), 'utf8').replace(/^﻿/, ''))); } catch { return undefined; }
  const cursor = objectRecord(progress?.cursor);
  if (!progress || !cursor || !Array.isArray(progress.rows)) return undefined;
  const stores = Array.isArray(plan.stores) ? plan.stores.length : 1;
  const folders = Array.isArray(plan.folders) ? plan.folders.length : 1;
  let next: Record<string, unknown> | undefined = cursor;
  const skipped: { store: number; folder: number }[] = [];
  if (!cursor.before) {
    const store = Number(cursor.store), folder = Number(cursor.folder);
    skipped.push({ store, folder });
    // The next folder of the same mailbox keeps the mailbox's kept-row count (its per-mailbox cap); a new mailbox starts at 0.
    next = folder + 1 < folders ? { store, folder: folder + 1, before: null, seen: [], ...(typeof cursor.kept === 'number' && { kept: cursor.kept }) }
      : store + 1 < stores ? { store: store + 1, folder: 0, before: null, seen: [], kept: 0 } : undefined;
  }
  return { rows: progress.rows, more: progress.more === true, ...(Array.isArray(progress.modes) && { modes: progress.modes }),
    ...(next ? { partial: true, cursor: next } : {}), ...(skipped.length && { skipped }), timedOut: true };
}

/** Runs the plan in Windows PowerShell 5.1 with a per-operation timeout. */
export function powershellRunner(timeoutMs: number, probe: DialogProbe = powershellDialogProbe): OutlookRunner {
  return async (plan, stage, signal) => {
    const { SystemRoot, USERPROFILE, LOCALAPPDATA, APPDATA, USERNAME, USERDOMAIN } = process.env;
    if (process.platform !== 'win32' || !SystemRoot) throw new OutlookError('outlook-not-installed');
    const planPath = join(stage, 'plan.json'), resultPath = join(stage, 'result.json');
    writeFileSync(planPath, JSON.stringify(plan), { flag: 'wx' });
    signal.throwIfAborted();
    const cancel = () => { try { writeFileSync(join(stage, 'cancelled'), ''); } catch { /* The process may have finished. */ } };
    signal.addEventListener('abort', cancel, { once: true });
    let timedOut = false;
    try {
      await new Promise<void>((resolve, reject) => {
        const child = execFile(join(SystemRoot, 'System32/WindowsPowerShell/v1.0/powershell.exe'), [
          '-NoLogo', '-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'RemoteSigned', '-File', atRepo('scripts/windows/outlook-mail.ps1'),
          '-Plan', planPath, '-Result', resultPath,
        ], { cwd: stage, windowsHide: true, timeout: timeoutMs, killSignal: 'SIGKILL',
          env: { SystemRoot, USERPROFILE, LOCALAPPDATA, APPDATA, USERNAME, USERDOMAIN,
            PATH: join(SystemRoot, 'System32') + ';' + join(SystemRoot, 'System32/WindowsPowerShell/v1.0'), TEMP: stage, TMP: stage } },
        error => {
          if (error && (error as { killed?: boolean }).killed) timedOut = true;
          if (error && !existsSync(resultPath)) reject(error); else resolve();
        });
        child.on('error', () => { /* execFile's callback reports it. */ });
      });
    } catch {
      signal.throwIfAborted();
      if (timedOut) {
        const code = await timeoutCode(existsSync(join(stage, 'starting-outlook')), probe);
        // A search returns what it found with a continuation instead of failing (field report TP401555, 1.0.58).
        const recovered = code === 'outlook-timeout' && plan.operation === 'search' ? recoverSearchProgress(stage, plan) : undefined;
        if (recovered) return recovered;
        throw new OutlookError(code);
      }
      throw new OutlookError('outlook-failed');
    } finally { signal.removeEventListener('abort', cancel); }
    const result = objectRecord(JSON.parse(readFileSync(resultPath, 'utf8').replace(/^﻿/, '')));
    if (result?.ok === true) return result.data;
    throw new OutlookError(knownCode(result?.error) ? result.error : 'outlook-failed');
  };
}

/** The per-call technical timeout. A search stops on its own after `searchBudget` (PowerShell start and Outlook connect take
 * part of the rest) and returns a continuation; neither is a product time limit. */
const technicalTimeout = 45_000;
const searchBudget = 30_000;

export class ComOutlookDriver implements OutlookDriver {
  private readonly root: string;
  private readonly run: OutlookRunner;
  private readonly budget: number;
  constructor(root: string, run: OutlookRunner = powershellRunner(technicalTimeout), budget = searchBudget) {
    this.root = root;
    this.run = run;
    this.budget = budget;
  }

  private async call<T>(plan: Plan, signal: AbortSignal, collect?: (stage: string, data: unknown) => T): Promise<T> {
    const parent = join(this.root, 'outlook-staging');
    mkdirSync(parent, { recursive: true });
    checkDirectory(parent);
    const stage = mkdtempSync(join(parent, 'operation-'));
    try {
      const data = await this.run(plan, stage, signal);
      return collect ? collect(stage, data) : data as T;
    } finally { rmSync(stage, { force: true, recursive: true }); }
  }

  stores(signal: AbortSignal) {
    return this.call({ operation: 'stores' }, signal, (_stage, data) => {
      const stores = objectRecord(data)?.stores;
      return Array.isArray(stores) ? stores as Awaited<ReturnType<OutlookDriver['stores']>> : [];
    });
  }

  search(query: Parameters<OutlookDriver['search']>[0], signal: AbortSignal) {
    return this.call({ operation: 'search', ...query, start: iso(query.start), end: iso(query.end), budgetMs: this.budget }, signal, (_stage, data) => {
      const record = objectRecord(data);
      const cursor = objectRecord(record?.cursor);
      const skipped = Array.isArray(record?.skipped) ? record.skipped.map(objectRecord)
        .filter(entry => entry !== undefined).map(entry => ({ store: Number(entry.store), folder: Number(entry.folder) })) : [];
      return { rows: (Array.isArray(record?.rows) ? record.rows : []) as Awaited<ReturnType<OutlookDriver['search']>>['rows'],
        more: record?.more === true, ...(record?.capped === true && { capped: true }),
        ...(record?.partial === true && cursor && { partial: true, cursor }), ...(skipped.length && { skipped }),
        ...(Array.isArray(record?.modes) && { modes: record.modes.filter((mode): mode is string => typeof mode === 'string') }) };
    });
  }

  read(ref: MailRef, signal: AbortSignal) {
    return this.call({ operation: 'read', ...ref }, signal) as ReturnType<OutlookDriver['read']>;
  }

  attachment(ref: MailRef, index: number, signal: AbortSignal) {
    return this.call({ operation: 'attachment', ...ref, index }, signal, (stage, data) => {
      const name = objectRecord(data)?.name;
      if (typeof name !== 'string' || !/^[^<>:"/\\|?*\x00-\x1f]{1,255}$/.test(name)) throw new OutlookError('outlook-failed');
      const file = join(stage, 'attachment', name);
      if (statSync(file).size > attachmentLimit) throw new OutlookError('outlook-input-invalid');
      return { name, data: readFileSync(file) };
    });
  }

  calendar(query: Parameters<OutlookDriver['calendar']>[0], signal: AbortSignal) {
    return this.call({ operation: 'calendar', ...query, start: iso(query.start), end: iso(query.end) }, signal, (_stage, data) => {
      const record = objectRecord(data);
      return { events: (Array.isArray(record?.events) ? record.events : []) as Awaited<ReturnType<OutlookDriver['calendar']>>['events'],
        more: record?.more === true };
    });
  }

  replyDraft(ref: MailRef, all: boolean, body: string, signal: AbortSignal) {
    return this.call({ operation: 'reply-draft', ...ref, all, body }, signal) as ReturnType<OutlookDriver['replyDraft']>;
  }

  draft(mail: NewDraft, signal: AbortSignal) {
    // The script saves each attached message as .msg in this operation's stage folder, attaches it, and the folder is
    // removed with the stage.
    return this.call({ operation: 'draft', ...mail }, signal, (_stage, data): SavedDraft => {
      const record = objectRecord(data);
      const list = (value: unknown) => (Array.isArray(value) ? value : []).map(objectRecord).filter(entry => entry !== undefined)
        .map((entry): Address => ({ name: String(entry.name ?? ''), address: String(entry.address ?? '') }));
      if (typeof record?.entryId !== 'string' || !record.entryId || typeof record.storeId !== 'string') throw new OutlookError('outlook-failed');
      return { ref: { entryId: record.entryId, storeId: record.storeId }, to: list(record.to), cc: list(record.cc), bcc: list(record.bcc),
        subject: String(record.subject ?? ''), attachments: (Array.isArray(record.attachments) ? record.attachments : []).map(String) };
    });
  }

  sendDraft(ref: MailRef, expected: string[], signal: AbortSignal) {
    // The script resolves the recipients, reads their SMTP addresses again and sends only when each is in `expected`.
    return this.call({ operation: 'send-draft', ...ref, expected }, signal) as ReturnType<OutlookDriver['sendDraft']>;
  }

  send(mail: OutgoingMail, signal: AbortSignal) {
    const { reply, ...rest } = mail;
    return this.call({ operation: 'send', ...rest, ...(reply && { reply: { ...reply.ref, all: reply.all } }) }, signal) as
      ReturnType<OutlookDriver['send']>;
  }
}

const textTypes = new Set(['.txt', '.csv', '.md', '.log', '.json', '.xml', '.ics', '.vcf']);
const officeTypes = new Map<string, OfficeFormat>([['.docx', 'docx'], ['.xlsx', 'xlsx'], ['.pptx', 'pptx']]);
const ocrTypes = new Set(['.pdf', '.png', '.jpg', '.jpeg']);
// TextDecoder drops a UTF-8 byte order mark by default.
const decodeText = (data: Buffer) => new TextDecoder('utf-8').decode(data);

/**
 * Attachment text through OEP's existing document extraction: plain text decoding, the Office Open XML projection and,
 * for PDFs and images, the document recognizer with local OCR only (mail content stays on this PC).
 */
export function outlookAttachmentText(knowledge: Runtime['knowledge'], model: () => string | undefined) {
  return async (name: string, data: Buffer, signal: AbortSignal) => {
    const extension = extname(name).toLowerCase();
    if (textTypes.has(extension)) return decodeText(data);
    if (extension === '.html' || extension === '.htm') {
      return decodeText(data).replace(/<(script|style)[\s\S]*?<\/\1>/gi, ' ').replace(/<[^>]+>/g, ' ').replace(/[ \t]+/g, ' ');
    }
    const office = officeTypes.get(extension);
    if (office) return (await projectOfficeText(data, office, 30_000, signal)).toString('utf8');
    if (ocrTypes.has(extension)) return (await recognizeDocument(data, ocrOptions('auto', 'local'), knowledge, model(), signal)).text;
    throw new OutlookError('outlook-input-invalid', { reason: 'attachment-type', extension });
  };
}
