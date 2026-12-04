import { execFile, spawn } from 'node:child_process';
import { createHash, randomUUID } from 'node:crypto';
import { createReadStream, lstatSync, mkdirSync, readdirSync, readFileSync, renameSync, rmSync, statSync, utimesSync, writeFileSync } from 'node:fs';
import { basename, extname, join } from 'node:path';
import { atRepo } from '../../../launcher/src/paths.ts';
import { HttpError } from '../http/errors.ts';
import { projectOfficeText } from './attachments.ts';

/**
 * Slide and page views of Office files (project viewer, chat attachments and local files).
 *
 * Slides and documents:
 * 1. With PowerPoint or Word installed, the file is exported to PDF through COM and shown page by page.
 * 2. Without PowerPoint, a deck is laid out by OEP's own reader (positioned text, pictures, shapes and tables).
 * 3. Otherwise the panel shows the file's text outline and says why, next to 「開啟原檔」.
 * Workbooks (.xlsx, .xlsm, .csv) are read by OEP's sheet reader into a sheet view; a legacy .xls is first saved as
 * .xlsx by Excel when Excel is installed.
 *
 * Renderings are cached by the file's SHA-256 under the data folder, so a file opened again (or the same bytes in another
 * chat) is shown at once. The cache keeps the newest entries within fixed count and size limits.
 */
export type OfficeKind = 'slides' | 'document' | 'workbook';
export type ConvertResult = 'ok' | 'missing' | 'unopenable' | 'failed' | 'timeout';
export type OfficeConverter = (kind: OfficeKind, source: string, output: string, signal: AbortSignal) => Promise<ConvertResult>;
export type SlideLayout = (source: string, folder: string, signal: AbortSignal) => Promise<boolean>;
/** Reads a workbook (or a CSV file, with its sheet name) into workbook.json and sheet-N.json. */
export type SheetReader = (source: string, folder: string, csvName: string | undefined, signal: AbortSignal) => Promise<boolean>;
export type OfficeOutline = (data: Buffer, kind: OfficeKind, signal: AbortSignal) => Promise<string | undefined>;
export type OfficeReason = 'office-missing' | 'conversion-failed' | 'conversion-timeout' | 'protected' | 'legacy-format' | 'unreadable';
export type OfficeRendering =
  | { kind: 'pdf'; sha256: string; office: OfficeKind; cached: boolean }
  | { kind: 'layout'; sha256: string; office: OfficeKind; cached: boolean; reason: OfficeReason; layout: SlideDeck }
  | { kind: 'sheets'; sha256: string; office: OfficeKind; cached: boolean; workbook: SheetBook }
  | { kind: 'outline'; office: OfficeKind; reason: OfficeReason; text?: string };
export type SlideDeck = { width: number; height: number; slides: unknown[]; media: string[] };
export type SheetBook = { sheets: { name: string; file?: string }[]; styles: unknown[]; rowLimit: number };
export type OfficePreviewOptions = {
  convert?: OfficeConverter; layout?: SlideLayout; outline?: OfficeOutline; sheets?: SheetReader;
  installed?: (kind: OfficeKind) => Promise<boolean>;
  /** Cache limits: entry count and total bytes. */
  maxEntries?: number; maxBytes?: number; timeout?: number;
};

const kinds = new Map<string, OfficeKind>([['.pptx', 'slides'], ['.ppt', 'slides'], ['.docx', 'document'], ['.doc', 'document'],
  ['.xlsx', 'workbook'], ['.xlsm', 'workbook'], ['.xls', 'workbook'], ['.csv', 'workbook']]);
const outlineFormats = new Map<string, 'pptx' | 'docx' | 'xlsx'>([['.pptx', 'pptx'], ['.docx', 'docx'], ['.xlsx', 'xlsx']]);
const progIds: Record<OfficeKind, string> = { slides: 'PowerPoint.Application', document: 'Word.Application', workbook: 'Excel.Application' };
export const officeFileName = /^(?:document\.pdf|media-\d{1,3}\.(?:png|jpg|gif|bmp)|workbook\.json|sheet-\d{1,3}\.json)$/;
const entryName = /^[a-f\d]{64}$/;
const mimes: Record<string, string> = { json: 'application/json; charset=utf-8', pdf: 'application/pdf', png: 'image/png', jpg: 'image/jpeg', gif: 'image/gif', bmp: 'image/bmp' };

export function officePreviewKind(name: string): OfficeKind | undefined {
  return kinds.get(extname(name).toLowerCase());
}

const windows = () => process.env.SystemRoot ?? 'C:\\Windows';
const powershell = () => join(windows(), 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe');

/** Whether the Office application's COM class is registered for this user (registry lookup, no Office start). */
export function officeInstalled(kind: OfficeKind) {
  if (process.platform !== 'win32') return Promise.resolve(false);
  return new Promise<boolean>(resolve => execFile(join(windows(), 'System32', 'reg.exe'),
    ['query', `HKCR\\${progIds[kind]}\\CLSID`, '/ve'], { windowsHide: true, timeout: 10_000 }, error => resolve(!error)));
}

/** Exports with the installed Office application (scripts/windows/office-preview.ps1) and stops an Office it started on a timeout. */
export const comConverter: OfficeConverter = (kind, source, output, signal) => new Promise(resolve => {
  if (process.platform !== 'win32') return resolve('missing');
  const { SystemRoot, USERPROFILE, LOCALAPPDATA, APPDATA, USERNAME, USERDOMAIN, TEMP } = process.env;
  const child = spawn(powershell(), ['-NoLogo', '-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'RemoteSigned', '-File',
    atRepo('scripts/windows/office-preview.ps1'), '-Kind', kind, '-Source', source, '-Output', output], {
    windowsHide: true, stdio: ['ignore', 'pipe', 'ignore'],
    env: { SystemRoot, USERPROFILE, LOCALAPPDATA, APPDATA, USERNAME, USERDOMAIN, TEMP, TMP: TEMP, PATH: join(windows(), 'System32') },
  });
  let line = '';
  let started: number | undefined;
  child.stdout.on('data', (part: Buffer) => {
    if (line.endsWith('\n') || line.length > 256) return;
    line += part.toString('ascii');
    const first = line.split('\n', 1)[0];
    if (line.includes('\n')) {
      try {
        const value = (JSON.parse(first) as { started?: unknown }).started;
        if (Number.isSafeInteger(value) && (value as number) > 0) started = value as number;
      } catch { /* A malformed line only means no Office process is known. */ }
    }
  });
  const stop = () => {
    child.kill();
    // Only the Office process this export started is stopped, never one the owner had open.
    if (started) try { process.kill(started); } catch { /* It may have exited. */ }
  };
  signal.addEventListener('abort', stop, { once: true });
  child.on('error', () => { /* close follows */ });
  child.once('close', code => {
    signal.removeEventListener('abort', stop);
    resolve(signal.aborted ? 'timeout' : code === 0 ? 'ok' : code === 3 ? 'missing' : code === 4 ? 'unopenable' : 'failed');
  });
});

export const pythonLayout: SlideLayout = (source, folder, signal) => new Promise(resolve => {
  const child = spawn(process.env.OEP_PYTHON || 'python', ['-I', '-B', atRepo('workers/office/pptx_layout.py'), source, folder], {
    windowsHide: true, signal, stdio: ['ignore', 'ignore', 'ignore'],
    env: { SystemRoot: process.env.SystemRoot, WINDIR: process.env.WINDIR, PATH: process.env.PATH },
  });
  child.on('error', () => { /* close follows */ });
  child.once('close', code => resolve(code === 0 && !signal.aborted));
});

export const pythonSheets: SheetReader = (source, folder, csvName, signal) => new Promise(resolve => {
  const child = spawn(process.env.OEP_PYTHON || 'python', ['-I', '-B', atRepo('workers/office/sheet_view.py'), source, folder,
    ...csvName === undefined ? [] : ['--csv', csvName]], {
    windowsHide: true, signal, stdio: ['ignore', 'ignore', 'ignore'],
    env: { SystemRoot: process.env.SystemRoot, WINDIR: process.env.WINDIR, PATH: process.env.PATH,
      ...process.env.OEP_SHEET_ROW_LIMIT && { OEP_SHEET_ROW_LIMIT: process.env.OEP_SHEET_ROW_LIMIT } },
  });
  child.on('error', () => { /* close follows */ });
  child.once('close', code => resolve(code === 0 && !signal.aborted));
});

export const textOutline: OfficeOutline = async (data, kind, signal) => {
  const format = kind === 'slides' ? 'pptx' : kind === 'document' ? 'docx' : 'xlsx';
  try { return (await projectOfficeText(data, format, 20_000, signal)).toString('utf8'); }
  catch { return undefined; }
};

type Entry = { kind: 'pdf' | 'layout' | 'sheets'; office: OfficeKind; reason?: OfficeReason };

export class OfficePreviews {
  private readonly root: string;
  private readonly options: Required<Omit<OfficePreviewOptions, 'installed'>> & Pick<OfficePreviewOptions, 'installed'>;
  private readonly running = new Map<string, Promise<OfficeRendering>>();
  private readonly availability = new Map<OfficeKind, { at: number; value: Promise<boolean> }>();
  private queue: Promise<unknown> = Promise.resolve();

  constructor(dataRoot: string, options: OfficePreviewOptions = {}) {
    this.root = join(dataRoot, 'office-previews');
    this.options = { convert: comConverter, layout: pythonLayout, outline: textOutline, sheets: pythonSheets, maxEntries: 200,
      maxBytes: 1024 * 1024 * 1024, timeout: 120_000, ...options };
  }

  private installed(kind: OfficeKind) {
    if (this.options.installed) return this.options.installed(kind).catch(() => false);
    const known = this.availability.get(kind);
    if (known && Date.now() - known.at < 10 * 60_000) return known.value;
    const value = officeInstalled(kind).catch(() => false);
    this.availability.set(kind, { at: Date.now(), value });
    return value;
  }

  /** Renders (or reuses) the view of one file. The rendering continues for the cache if the caller stops waiting. */
  async render(name: string, data: Buffer, signal: AbortSignal): Promise<OfficeRendering> {
    const office = officePreviewKind(name);
    if (!office) throw new HttpError(415, 'office-preview-format');
    const sha256 = createHash('sha256').update(data).digest('hex');
    const key = sha256 + ':' + office;
    let task = this.running.get(key);
    if (!task) {
      task = this.produce(name, office, sha256, data).finally(() => this.running.delete(key));
      this.running.set(key, task);
    }
    signal.throwIfAborted();
    const aborted = Promise.withResolvers<never>();
    const stop = () => aborted.reject(signal.reason);
    signal.addEventListener('abort', stop, { once: true });
    try { return await Promise.race([task, aborted.promise]); }
    finally { signal.removeEventListener('abort', stop); }
  }

  private async produce(name: string, office: OfficeKind, sha256: string, data: Buffer): Promise<OfficeRendering> {
    const cached = this.cached(sha256);
    if (cached?.kind === 'pdf') return { kind: 'pdf', sha256, office, cached: true };
    if (office === 'workbook') return this.workbook(name, sha256, data, cached);
    const installed = await this.installed(office);
    if (cached?.kind === 'layout' && !installed) return { ...this.layoutResult(sha256, office, cached.reason ?? 'office-missing'), cached: true };
    const extension = extname(name).toLowerCase();
    let reason: OfficeReason = 'office-missing';
    if (installed) {
      const outcome = await this.exclusive(() => this.work(extension, data, async (folder, source) => {
        const deadline = AbortSignal.timeout(this.options.timeout);
        const result = await this.options.convert(office, source, join(folder, 'document.pdf'), deadline);
        if (result !== 'ok') return result;
        const pdf = lstatSync(join(folder, 'document.pdf'), { throwIfNoEntry: false });
        if (!pdf?.isFile() || !pdf.size || readFileSync(join(folder, 'document.pdf')).subarray(0, 5).toString('latin1') !== '%PDF-') return 'failed';
        this.store(folder, sha256, { kind: 'pdf', office });
        return 'ok';
      }));
      if (outcome === 'ok') return { kind: 'pdf', sha256, office, cached: false };
      if (outcome === 'missing' && !this.options.installed) this.availability.set(office, { at: Date.now(), value: Promise.resolve(false) });
      reason = outcome === 'unopenable' ? 'protected' : outcome === 'timeout' ? 'conversion-timeout' : outcome === 'missing' ? 'office-missing' : 'conversion-failed';
    }
    if (office === 'slides' && extension === '.pptx' && reason !== 'protected') {
      // After a failed export the layout is shown, and Office is tried again the next time the file is opened.
      if (cached?.kind === 'layout') return { ...this.layoutResult(sha256, office, reason), cached: true };
      const laidOut = await this.work(extension, data, async (folder, source) => {
        if (!await this.options.layout(source, folder, AbortSignal.timeout(60_000))) return false;
        this.readLayout(folder);
        this.store(folder, sha256, { kind: 'layout', office, reason });
        return true;
      }).catch(() => false);
      if (laidOut) return { ...this.layoutResult(sha256, office, reason), cached: false };
    }
    const format = outlineFormats.get(extension);
    const text = format ? await this.options.outline(data, office, AbortSignal.timeout(30_000)) : undefined;
    if (!format && reason === 'office-missing') reason = 'legacy-format';
    else if (format && text === undefined && reason === 'office-missing') reason = 'unreadable';
    return { kind: 'outline', office, reason, ...(text !== undefined && { text }) };
  }

  private async workbook(name: string, sha256: string, data: Buffer, cached?: Entry): Promise<OfficeRendering> {
    const office = 'workbook';
    if (cached?.kind === 'sheets') return { kind: 'sheets', sha256, office, cached: true, workbook: this.readBook(join(this.root, sha256)) };
    const extension = extname(name).toLowerCase();
    let reason: OfficeReason = 'unreadable';
    const read = await this.work(extension, data, async (folder, source) => {
      let input = source;
      if (extension === '.xls') {
        // A legacy binary workbook is saved as .xlsx by Excel itself, then read like any other workbook.
        if (!await this.installed(office)) {
          reason = 'legacy-format';
          return false;
        }
        input = join(folder, 'converted.xlsx');
        const outcome = await this.exclusive(() => this.options.convert(office, source, input, AbortSignal.timeout(this.options.timeout)));
        if (outcome !== 'ok') {
          reason = outcome === 'unopenable' ? 'protected' : outcome === 'timeout' ? 'conversion-timeout'
            : outcome === 'missing' ? 'legacy-format' : 'conversion-failed';
          return false;
        }
      }
      const csvName = extension === '.csv' ? basename(name, extname(name)).slice(0, 100) || 'CSV' : undefined;
      if (!await this.options.sheets(input, folder, csvName, AbortSignal.timeout(90_000))) return false;
      this.readBook(folder);
      this.store(folder, sha256, { kind: 'sheets', office });
      return true;
    }).catch(() => false);
    if (read) return { kind: 'sheets', sha256, office, cached: false, workbook: this.readBook(join(this.root, sha256)) };
    const text = extension === '.xlsx' && reason === 'unreadable' ? await this.options.outline(data, office, AbortSignal.timeout(30_000)) : undefined;
    return { kind: 'outline', office, reason, ...(text !== undefined && { text }) };
  }

  private readBook(folder: string) {
    const book = JSON.parse(readFileSync(join(folder, 'workbook.json'), 'utf8')) as SheetBook;
    if (!Array.isArray(book.sheets) || !book.sheets.every(sheet => sheet.file === undefined || officeFileName.test(sheet.file))) throw new Error('workbook');
    return book;
  }

  private exclusive<T>(action: () => Promise<T>) {
    // PowerPoint runs one instance per user: exports run one at a time.
    const next = this.queue.then(action, action);
    this.queue = next.catch(() => undefined);
    return next;
  }

  private async work<T>(extension: string, data: Buffer, action: (folder: string, source: string) => Promise<T>) {
    mkdirSync(this.root, { recursive: true });
    const folder = join(this.root, '.work-' + randomUUID());
    mkdirSync(folder);
    try {
      const source = join(folder, 'source' + extension);
      writeFileSync(source, data, { flag: 'wx' });
      return await action(folder, source);
    } finally { rmSync(folder, { recursive: true, force: true }); }
  }

  private store(folder: string, sha256: string, entry: Entry) {
    for (const name of readdirSync(folder)) if (!officeFileName.test(name) && name !== 'layout.json') rmSync(join(folder, name), { force: true });
    writeFileSync(join(folder, 'entry.json'), JSON.stringify(entry), { flag: 'wx' });
    const target = join(this.root, sha256);
    rmSync(target, { recursive: true, force: true });
    renameSync(folder, target);
    this.prune(sha256);
  }

  private cached(sha256: string): Entry | undefined {
    const folder = join(this.root, sha256);
    try {
      const entry = JSON.parse(readFileSync(join(folder, 'entry.json'), 'utf8')) as Entry;
      if (entry.kind === 'pdf' && !lstatSync(join(folder, 'document.pdf')).isFile()) return;
      if (entry.kind === 'layout') this.readLayout(folder);
      if (entry.kind === 'sheets') this.readBook(folder);
      const now = new Date();
      utimesSync(join(folder, 'entry.json'), now, now);
      return entry;
    } catch { return undefined; }
  }

  private readLayout(folder: string) {
    const deck = JSON.parse(readFileSync(join(folder, 'layout.json'), 'utf8')) as SlideDeck;
    if (!Array.isArray(deck.slides) || !Array.isArray(deck.media) || !deck.media.every(name => officeFileName.test(name))) throw new Error('layout');
    return deck;
  }

  private layoutResult(sha256: string, office: OfficeKind, reason: OfficeReason) {
    return { kind: 'layout' as const, sha256, office, reason, layout: this.readLayout(join(this.root, sha256)) };
  }

  private prune(keep: string) {
    const entries: { name: string; at: number; bytes: number }[] = [];
    for (const name of readdirSync(this.root)) {
      const path = join(this.root, name);
      try {
        if (name.startsWith('.work-')) {
          if (Date.now() - statSync(path).mtimeMs > 3600_000) rmSync(path, { recursive: true, force: true });
          continue;
        }
        if (!entryName.test(name)) continue;
        const files = readdirSync(path);
        const bytes = files.reduce((total, file) => total + statSync(join(path, file)).size, 0);
        const at = files.includes('entry.json') ? statSync(join(path, 'entry.json')).mtimeMs : 0;
        entries.push({ name, at, bytes });
      } catch { /* A concurrent removal is fine. */ }
    }
    entries.sort((first, second) => second.at - first.at);
    let total = 0;
    entries.forEach((entry, index) => {
      total += entry.bytes;
      if (entry.name !== keep && (index >= this.options.maxEntries || total > this.options.maxBytes)) {
        rmSync(join(this.root, entry.name), { recursive: true, force: true });
      }
    });
  }

  /** One cached file of a rendering, for the signed GET route. */
  file(sha256: string, name: string) {
    if (!entryName.test(sha256) || !officeFileName.test(name)) throw new HttpError(404, 'office-preview-missing');
    const path = join(this.root, sha256, name);
    const info = lstatSync(path, { throwIfNoEntry: false });
    if (!info?.isFile()) throw new HttpError(404, 'office-preview-missing');
    return { stream: createReadStream(path), bytes: info.size, mime: mimes[name.split('.').at(-1)!] };
  }
}
