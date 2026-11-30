import { execFile, spawnSync } from 'node:child_process';
import { createHash, randomUUID } from 'node:crypto';
import { mkdtempSync, mkdirSync, readFileSync, realpathSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { basename, dirname, extname, join } from 'node:path';
import { atRepo } from '../../../launcher/src/paths.ts';
import { HttpError } from '../http/errors.ts';
import { objectRecord } from '../opencode/tool-transport.ts';
import { runPythonJob } from '../plugins/python.ts';
import type { HostGrantNeed, HostGrants } from './host-grants.ts';
import { officeFileLimit, officeGrantNeeds, officeTargets, type OfficeCall } from './office-input.ts';
import { dataPackInfo } from './python-env.ts';
import { checkDirectory, openWorkspaceFile } from './workspace.ts';
import { ControlledFiles } from './controlled-files.ts';
import { uuid } from './attachments.ts';

type Result = Record<string, unknown>;
type Com = (plan: Result, stage: string, signal: AbortSignal) => Promise<unknown>;
type OfficeContext = { preview?: boolean; run?: string; signal: AbortSignal; current: () => void };
const digest = (bytes: Buffer) => createHash('sha256').update(bytes).digest('hex');
const unavailable = () => new HttpError(422, 'office-operation-failed');
const noHostCalls = async () => { throw unavailable(); };

async function officeCom(plan: Result, stage: string, signal: AbortSignal) {
  const { SystemRoot, USERPROFILE, LOCALAPPDATA, APPDATA } = process.env;
  if (process.platform !== 'win32' || !SystemRoot) throw unavailable();
  const planPath = join(stage, 'plan.json'), resultPath = join(stage, 'receipt.json');
  writeFileSync(planPath, JSON.stringify(plan), { flag: 'wx' });
  signal.throwIfAborted();
  // Killing the script could bypass Excel's finally block while it owns COM objects.
  const cancel = () => { try { writeFileSync(join(stage, 'cancelled'), ''); } catch { /* The process may have finished. */ } };
  signal.addEventListener('abort', cancel, { once: true });
  try {
    await new Promise<void>((resolve, reject) => {
      execFile(join(SystemRoot, 'System32/WindowsPowerShell/v1.0/powershell.exe'), [
        '-NoLogo', '-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-File', atRepo('scripts/windows/office-capabilities.ps1'),
        '-Plan', planPath, '-Result', resultPath,
      ], { cwd: stage, windowsHide: true, env: { SystemRoot, USERPROFILE, LOCALAPPDATA, APPDATA,
        PATH: join(SystemRoot, 'System32'), TEMP: stage, TMP: stage } }, error => error ? reject(unavailable()) : resolve());
    });
  } finally { signal.removeEventListener('abort', cancel); }
  return JSON.parse(openWorkspaceFile(stage, 'receipt.json', 256 * 1024, undefined, true).data.toString('utf8')) as unknown;
}

export function officeNeeds(call: OfficeCall) {
  return officeGrantNeeds(call.target, call.grant, 'attachmentGrants' in call ? call.attachmentGrants : undefined)!;
}

type Source = { file: string; data: Buffer; identity: { inode: string; sha256: string } };

/** Reads a local file the owner or agent named by its absolute path (no folder permission since 2026-11-30). */
function readLocal(path: string): Source {
  try {
    const file = realpathSync.native(path);
    const info = statSync(file, { bigint: true });
    if (!info.isFile() || info.size > BigInt(officeFileLimit)) throw unavailable();
    const data = readFileSync(file);
    if (data.length > officeFileLimit) throw unavailable();
    return { file, data, identity: { inode: String(info.ino), sha256: digest(data) } };
  } catch { throw unavailable(); }
}

export class OfficeCapabilities {
  readonly grants: HostGrants;
  private readonly root: string;
  private readonly options: { com?: Com; dataPack?: string };
  constructor(grants: HostGrants, root: string, options: OfficeCapabilities['options'] = {}) {
    this.grants = grants;
    this.root = root;
    this.options = options;
  }

  review(call: OfficeCall) {
    const grants = officeNeeds(call).map(need => this.grants.require(need));
    return { operation: call.target, ...(grants.length && { resources: grants.map(({ id, resource }) => ({ id, resource })) }),
      ...call.request };
  }

  publish(file: { name: string; data: Buffer }) {
    const id = randomUUID();
    const output = join(this.root, 'office-output');
    mkdirSync(output, { recursive: true });
    checkDirectory(output, true);
    return { id, ...new ControlledFiles(output, id, officeFileLimit).writeBytes(file.name, file.data) };
  }

  download(id: string, name: string, sha256: string) {
    if (!uuid.test(id) || !/^[a-z\d][a-z\d._-]{0,89}\.docx$/.test(name) || !/^[a-f\d]{64}$/.test(sha256)) throw unavailable();
    try {
      const { data, identity } = openWorkspaceFile(join(this.root, 'office-output', id), name, officeFileLimit, undefined, true);
      if (identity.sha256 === sha256) return { data, sha256, name };
    } catch { /* Keep internal paths out of errors. */ }
    throw unavailable();
  }

  private open(need: HostGrantNeed, name: string): Source {
    if (need.kind !== 'folder') throw unavailable();
    const { resource, file } = this.grants.folderPath(need, name);
    return { file, ...openWorkspaceFile(resource, name, officeFileLimit, undefined, 'project-preview') };
  }

  /** The file of a call: through a legacy permission when it names one, otherwise the absolute path itself. */
  private source(grant: string | undefined, path: string, mode: 'read' | 'read-write') {
    return grant === undefined ? readLocal(path) : this.open({ id: grant, kind: 'folder', mode }, path);
  }

  private async stage<T>(work: (stage: string) => Promise<T>) {
    const parent = join(this.root, 'office-staging');
    mkdirSync(parent, { recursive: true });
    checkDirectory(parent, true);
    const stage = mkdtempSync(join(parent, 'operation-'));
    try { return await work(stage); }
    finally { rmSync(stage, { force: true, recursive: true }); }
  }

  private commit(reopen: () => Source, original: Source, data: Buffer) {
    if (process.platform !== 'win32' || data.length > officeFileLimit) throw unavailable();
    const fresh = reopen();
    if (fresh.identity.inode !== original.identity.inode || fresh.identity.sha256 !== original.identity.sha256) throw unavailable();
    const folder = dirname(fresh.file);
    const inode = statSync(folder, { bigint: true }).ino;
    const file = basename(realpathSync.native(fresh.file));
    const result = spawnSync(process.env.OEP_PYTHON || 'python.exe', [
      '-I', '-B', atRepo('workers/files/windows_write.py'), 'office-replace', folder, file,
      String(inode), original.identity.inode, original.identity.sha256,
    ], { input: data, encoding: 'utf8', windowsHide: true, maxBuffer: 4096, stdio: ['pipe', 'pipe', 'ignore'],
      env: { SystemRoot: process.env.SystemRoot, WINDIR: process.env.WINDIR, PATH: process.env.PATH } });
    if (result.status !== 0) throw unavailable();
    const receipt = objectRecord(JSON.parse(result.stdout));
    if (!receipt || receipt.sha256 !== digest(data) || typeof receipt.backup !== 'string' ||
        !/^oep-backup-[a-f\d]{32}\.xlsx?$/.test(receipt.backup)) throw unavailable();
    return receipt;
  }

  private async sandbox(call: OfficeCall, original: Buffer, context: OfficeContext, operation: string) {
    const legacy = operation === 'excel-check-legacy';
    const pack = dataPackInfo(this.options.dataPack);
    if (!pack.available && !legacy) throw unavailable();
    const word = call.target === officeTargets.word;
    const payload = new Map([['payload/office.py', readFileSync(atRepo('workers/python/office.py'))]]);
    if (legacy) payload.set('payload/card_signatures.py', readFileSync(atRepo('workers/workflows/card_signatures.py')));
    const libraries = word ? ['docx', 'lxml', 'lxml.libs', 'typing_extensions.py'] : ['openpyxl', 'et_xmlfile', 'defusedxml'];
    const output = word ? 'result.docx' : 'result.xlsx';
    let data: Buffer | undefined;
    const result = await runPythonJob(this.root, payload, {
      entry: 'office.py', dependencies: [], timeoutMs: 60_000,
    }, { operation, request: call.request }, context.signal, context.current, noHostCalls, 96 * 1024, undefined,
    new Map([[word ? 'input.docx' : legacy ? 'input.xls' : 'input.xlsx', original]]), undefined, {
      libraries: !legacy && pack.available ? [pack.folder] : [], libraryEntries: libraries,
      limits: { memoryBytes: 512 * 1024 * 1024, cpuMs: 60_000, cpuRate: 50 },
      collect: workspace => {
        if (operation === 'excel-write' || call.target === officeTargets.word && call.request.output) {
          data = openWorkspaceFile(join(workspace, 'output'), output, officeFileLimit, undefined, true).data;
        }
      },
    });
    return { result, data };
  }

  async run(call: OfficeCall, context: OfficeContext): Promise<{ result: Result; file?: { name: string; data: Buffer } }> {
    const { target } = call;
    const classification = 'confidential';
    const operation = target.slice('office/'.length, -'@1'.length);
    const needs = officeNeeds(call);
    if (context.preview && (call.target === officeTargets.outlook || call.target === officeTargets.excelWrite ||
        call.target === officeTargets.excelRead && (call.request.recalculate || extname(call.request.path).toLowerCase() === '.xls'))) {
      context.current();
      for (const need of needs) this.grants.require(need);
      return { result: { planned: true, classification, operation,
        ...(call.target === officeTargets.outlook ? { recipients: call.request.recipients.length, attachments: call.request.attachments?.length ?? 0 }
          : { sheet: call.request.sheet, range: call.request.range }) } };
    }
    context.current();
    const at = Date.now();
    let status = 'failed';
    try {
      for (const need of needs) this.grants.require(need);
      const current = () => { context.signal.throwIfAborted(); context.current(); };
      if (call.target === officeTargets.outlook) {
        const receipt = await this.stage(async stage => {
          let bytes = 0;
          const attachments = (call.request.attachments ?? []).map(({ grant, path }, index) => {
            const file = this.source(grant, path, 'read');
            bytes += file.data.length;
            if (bytes > officeFileLimit) throw unavailable();
            const folder = 'attachment-' + index;
            const name = basename(file.file);
            mkdirSync(join(stage, folder));
            writeFileSync(join(stage, folder, name), file.data, { flag: 'wx' });
            return folder + '\\' + name;
          });
          current();
          for (const need of needs) this.grants.require(need);
          return (this.options.com ?? officeCom)({ operation, recipients: call.request.recipients,
            subject: call.request.subject, body: call.request.body, attachments }, stage, context.signal);
        });
        const entryId = objectRecord(receipt)?.entryId;
        if (typeof entryId !== 'string' || !entryId || entryId.length > 4096) throw unavailable();
        status = 'succeeded';
        return { result: { entryId, classification } };
      }
      const mode = target === officeTargets.excelWrite ? 'read-write' : 'read';
      const source = this.source(call.grant, call.request.path, mode);
      const extension = extname(source.file).toLowerCase();
      const writing = target === officeTargets.excelWrite;
      const useCom = call.target !== officeTargets.word && (extension === '.xls' || call.request.recalculate === true);
      const outcome = useCom ? await this.stage(async stage => {
        const name = 'input' + extension;
        writeFileSync(join(stage, name), source.data, { flag: 'wx' });
        const check = await this.sandbox(call, source.data, context,
          extension === '.xls' ? 'excel-check-legacy' : 'excel-check-recalculation');
        if (objectRecord(check.result)?.checked !== true) throw unavailable();
        current();
        for (const need of needs) this.grants.require(need);
        const { sheet, range, values, recalculate = false } = call.request;
        const result = await (this.options.com ?? officeCom)({ operation, file: name, sheet, range, values, recalculate }, stage, context.signal);
        return { result, data: writing ? openWorkspaceFile(stage, name, officeFileLimit, undefined, true).data : undefined };
      }) : await this.sandbox(call, source.data, context, operation);
      current();
      for (const need of needs) this.grants.require(need);
      const result = objectRecord(outcome.result);
      if (!result) throw unavailable();
      if (writing) {
        if (result.written !== true || !outcome.data) throw unavailable();
        const receipt = this.commit(() => this.source(call.grant, call.request.path, mode), source, outcome.data);
        status = 'succeeded';
        return { result: { ...receipt, classification } };
      }
      if (call.target === officeTargets.word && call.request.output) {
        if (!outcome.data) throw unavailable();
        status = 'succeeded';
        return { result: { ...result, classification, name: call.request.output, bytes: outcome.data.length, sha256: digest(outcome.data) },
          ...(!context.preview && { file: { name: call.request.output, data: outcome.data } }) };
      }
      status = 'succeeded';
      return { result: { ...result, classification } };
    } catch (error) {
      context.signal.throwIfAborted();
      if (error instanceof HttpError) throw error;
      throw unavailable();
    } finally {
      this.grants.record(needs, at, context.run, operation, status);
    }
  }
}
