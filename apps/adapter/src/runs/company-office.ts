// Ported from dragon0816/agentic-engineering-platform src/integrations/{excel_writer,chipset_excel,outlook_draft}.py,
// used with the rights holder's permission.
import { execFile } from 'node:child_process';
import { isAbsolute, join } from 'node:path';
import { atRepo } from '../../../launcher/src/paths.ts';
import { HttpError } from '../http/errors.ts';
import { uuid } from './attachments.ts';
import { companyConnectorError, companyStale, hash, readCompanyProfile, record, requireCompanySetting, rows, string, type CompanyConnectors,
  type CompanyOperation, type CompanyWrite, type RecordValue } from './company-connectors.ts';
import { canonicalWorkspaceDirectory, openWorkspaceFile } from './workspace.ts';

const workbook = (value: unknown) => {
  const path = string(value, 2048);
  if (!isAbsolute(path) || !/\.xls[mx]$/i.test(path)) throw companyConnectorError();
  return path;
};
const sheet = (value: unknown) => {
  const name = string(value, 31);
  if (!name.trim() || /[\\/*?:\[\]\p{Cc}]/u.test(name)) throw companyConnectorError();
  return name;
};
const labels = (value: unknown) => Object.fromEntries(Object.entries(record(value ?? {})).map(([key, label]) => {
  if (!/^[a-z][a-z\d_]*$/i.test(key)) throw companyConnectorError();
  return [key, string(label, 120)];
}));

function isolatedOfficeFolder(value: unknown) {
  const path = string(value, 2048);
  if (!isAbsolute(path)) throw companyConnectorError();
  const folder = canonicalWorkspaceDirectory(path);
  if (openWorkspaceFile(folder, 'oep-office-isolated.txt', 64).data.toString('utf8').trim() !==
    'OEP_OFFICE_ISOLATED_V1') throw companyConnectorError();
  return folder;
}

type OfficeOperation = (operation: CompanyOperation, config: RecordValue, input: RecordValue, signal: AbortSignal,
  runId?: string) => Promise<unknown>;

export class CompanyOffice implements CompanyConnectors {
  private readonly root: string;
  private readonly remote: CompanyConnectors;
  private readonly run: OfficeOperation;

  constructor(root: string, remote: CompanyConnectors, run: OfficeOperation = runOffice) {
    this.root = root;
    this.remote = remote;
    this.run = run;
  }

  private settings(profile: string, operation: CompanyOperation) {
    if (operation === 'weekly.mail') {
      const outlook = readCompanyProfile(this.root, profile)['weekly.outlook'];
      if (outlook === undefined) return;
      const config = record(outlook);
      if (process.platform !== 'win32' || config.allowDraft !== true) throw companyConnectorError();
      return { output: isolatedOfficeFolder(requireCompanySetting(config, 'output', 'weekly.outlook.output')) };
    }
    const kind = operation === 'weekly.workbook' || operation === 'weekly.apply' ? 'weekly' :
      operation === 'chipset.snapshot' || operation === 'chipset.apply' ? 'chipset' : undefined;
    if (!kind) return;
    const raw = readCompanyProfile(this.root, profile)[kind + '.office'];
    if (raw === undefined) return;
    try {
      if (process.platform !== 'win32') throw companyConnectorError();
      const config = record(raw);
      const file = workbook(requireCompanySetting(config, 'workbook', kind + '.office.workbook'));
      const scratch = sheet(requireCompanySetting(config, 'sheet', kind + '.office.sheet'));
      const outputValue = string(config.output ?? '', 2048);
      let output: string | undefined;
      if (operation.endsWith('.apply')) {
        if (config.allowApply !== true) throw companyConnectorError();
        output = isolatedOfficeFolder(kind === 'weekly' ? requireCompanySetting(config, 'output', 'weekly.office.output') : outputValue);
      }
      if (kind === 'weekly') {
        const seedSheet = config.seedSheet === undefined ? undefined : sheet(config.seedSheet);
        const recipients = rows(config.recipients ?? [], 20, item => {
          const address = string(item, 254);
          if (!/^[^@\s;,<>]+@[^@\s;,<>]+\.[^@\s;,<>]+$/.test(address)) throw companyConnectorError();
          return address;
        });
        if (seedSheet?.toLowerCase() === scratch.toLowerCase()) throw companyConnectorError();
        return { workbook: file, sheet: scratch, seedSheet, recipients, output, columns: labels(config.columns) };
      }
      const targetSheet = sheet(config.targetSheet);
      const baselineSheet = sheet(config.baselineSheet);
      if (new Set([scratch, targetSheet, baselineSheet].map(item => item.toLowerCase())).size !== 3) throw companyConnectorError();
      const sources = rows(config.sources, 10, source => {
        const item = record(source);
        return { workbook: workbook(item.workbook), sheet: sheet(item.sheet), columns: labels(item.columns) };
      });
      if (!sources.length) throw companyConnectorError();
      const backup = output ? isolatedOfficeFolder(config.backup) : undefined;
      if (backup && backup.toLowerCase() === output!.toLowerCase()) throw companyConnectorError();
      return { workbook: file, sheet: scratch, targetSheet, baselineSheet, sources, columns: labels(config.columns), output, backup };
    } catch (error) {
      if (error instanceof HttpError && error.detail.code === 'company-workflow-setting') throw error;
      throw companyConnectorError();
    }
  }

  identity(profile: string, operation: CompanyOperation) {
    const local = this.settings(profile, operation);
    return local ? hash(local) : this.remote.identity(profile, operation);
  }

  read(operation: Exclude<CompanyOperation, CompanyWrite>, profile: string, input: RecordValue, signal: AbortSignal) {
    const local = this.settings(profile, operation);
    return local ? this.run(operation, local, input, signal) : this.remote.read(operation, profile, input, signal);
  }

  apply(operation: CompanyWrite, profile: string, input: RecordValue, runId: string, signal: AbortSignal) {
    const local = this.settings(profile, operation);
    if (!local) return this.remote.apply(operation, profile, input, runId, signal);
    if (!uuid.test(runId) || input.connector !== hash(local)) throw companyStale();
    return this.run(operation, local, input, signal, runId);
  }
}

const runOffice: OfficeOperation = (operation, config, input, signal, runId) => {
  signal.throwIfAborted();
  const sys = process.env.SystemRoot;
  if (!sys) throw companyConnectorError();
  return new Promise<unknown>((resolve, reject) => {
    const child = execFile(join(sys, 'System32/WindowsPowerShell/v1.0/powershell.exe'),
      ['-NoProfile', '-NoLogo', '-NonInteractive', '-ExecutionPolicy', 'RemoteSigned', '-File', atRepo('scripts/windows/company-workflows-office.ps1')], {
        windowsHide: true, signal, maxBuffer: 2 * 1024 * 1024, timeout: 85_000,
      }, (error, output) => {
        if (error) return reject(signal.aborted ? signal.reason : companyConnectorError());
        try {
          const result = record(JSON.parse(output.trim()));
          if (result.stale === true) throw companyStale();
          resolve(result);
        } catch (failure) { reject(failure); }
      });
    child.stdin?.on('error', () => { /* The process callback handles a failed invocation. */ });
    child.stdin?.end(JSON.stringify({ operation, config, input, runId }));
  });
};
