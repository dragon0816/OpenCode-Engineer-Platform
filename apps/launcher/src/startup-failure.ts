import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import type { StartupStage, StartupStatus } from '../../../packages/contracts/src/startup.ts';

export type StartupReport = StartupStatus & { exitCode?: number | null; stderr?: string };

export class StartupFailure extends Error {
  readonly report: StartupReport;

  constructor(report: StartupReport, cause?: unknown) {
    super(report.stage, { cause });
    this.report = report;
  }
}

export function atStartupStage(error: unknown, stage: StartupStage) {
  if (error instanceof StartupFailure) return error;
  if (error instanceof AggregateError && error.cause instanceof StartupFailure) return new StartupFailure(error.cause.report, error);
  return new StartupFailure({ stage }, error);
}

export function writeStartupFailure(root: string, report: StartupReport) {
  try { writeFileSync(join(root, 'startup-failed'), JSON.stringify(report) + '\n'); }
  catch { console.error('OEP could not write the startup-failed marker (' + report.stage + ')'); }
}

export function logStartupFailure(failure: StartupFailure) {
  console.error(JSON.stringify({ event: 'startup-failed', ...failure.report }));
}
