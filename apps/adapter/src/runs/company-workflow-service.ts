import { badCompanyInput, companyConnectorError, companyProfile, companyStale, hash, record, string,
  type CompanyConnectors, type CompanyOperation, type CompanyWrite, type RecordValue } from './company-connectors.ts';
import { prepareChipset } from './company-chipset.ts';
import { prepareRelease, releaseChoices } from './company-release.ts';
import { prepareWeekly } from './company-weekly.ts';
import { renderWeeklyDraft } from './company-weekly-mail.ts';
import { prepareWeeklyV2, weeklyV2Files } from './company-weekly-v2.ts';
import type { CompanyWorkflow } from './company-workflows.ts';

const releaseSnapshot = ['release.snapshot'] as const;
const chipsetSnapshot = ['chipset.snapshot'] as const;
const readOperations = {
  weekly: ['weekly.issues', 'weekly.workbook'], weeklyV2: ['weekly.repository-issues'],
  releasePreview: releaseSnapshot, releasePrepare: releaseSnapshot, releaseApply: releaseSnapshot,
  releaseCommit: ['release.inspect-commit'], releasePush: ['release.inspect-push'],
  chipset: chipsetSnapshot, chipsetPreview: chipsetSnapshot, salesOrders: [],
} as const satisfies Record<CompanyWorkflow, readonly CompanyOperation[]>;
const writeOperations: Partial<Record<CompanyWorkflow, CompanyWrite>> = {
  weekly: 'weekly.apply', releasePrepare: 'release.prepare', releaseApply: 'release.apply',
  releaseCommit: 'release.commit', releasePush: 'release.push', chipset: 'chipset.apply',
};

function profileOf(value: unknown) {
  if (typeof value !== 'string' || !companyProfile.test(value)) throw badCompanyInput();
  return value;
}

export class CompanyWorkflowService {
  private readonly connectors: CompanyConnectors;
  private readonly loadMap: (profile: string) => unknown;

  constructor(connectors: CompanyConnectors, loadMap: (profile: string) => unknown) {
    this.connectors = connectors;
    this.loadMap = loadMap;
  }

  choices(profile: unknown, chipset: unknown, signal: AbortSignal) {
    return releaseChoices(this.connectors, profileOf(profile), chipset, signal);
  }

  private identities(profile: string, kind: CompanyWorkflow, write: boolean, mail: boolean) {
    const operations: CompanyOperation[] = [...readOperations[kind]];
    const effect = writeOperations[kind];
    if (write && effect) operations.push(effect);
    if (mail) operations.push('weekly.mail');
    return Object.fromEntries(operations.map(operation => [operation, this.connectors.identity(profile, operation)]));
  }

  private async plan(kind: CompanyWorkflow, request: RecordValue, profile: string, signal: AbortSignal) {
    if (kind === 'weekly') return prepareWeekly(this.connectors, profile, request, signal);
    if (kind === 'weeklyV2') return prepareWeeklyV2(this.connectors, profile, request, signal);
    if (kind === 'chipset' || kind === 'chipsetPreview') return prepareChipset(this.connectors, this.loadMap, profile, request, signal);
    const releaseRequest = { ...request, stage: kind };
    if (kind === 'releaseCommit' || kind === 'releasePush') {
      const operation = kind === 'releaseCommit' ? 'release.inspect-commit' : 'release.inspect-push';
      const reviewed = record(await this.connectors.read(operation, profile, releaseRequest, signal));
      return { complete: true, summary: reviewed, review: reviewed, mutation: { request: releaseRequest, revision: hash(reviewed) } };
    }
    const release = await prepareRelease(this.connectors, profile, releaseRequest, signal);
    return { ...release, mutation: { ...release.mutation, request: { ...releaseRequest, branch: release.mutation.branch } } };
  }

  async prepare(kind: CompanyWorkflow, request: RecordValue, isRun: boolean, signal: AbortSignal) {
    const profile = profileOf(request.profile);
    const canWrite = isRun && request.dry_run === false && (kind === 'weeklyV2' || !!writeOperations[kind]);
    const wantDraft = canWrite && kind === 'weekly' && request.draft_mail === true;
    const identities = this.identities(profile, kind, canWrite, wantDraft);
    const plan = await this.plan(kind, request, profile, signal);
    if (hash(identities) !== hash(this.identities(profile, kind, canWrite, wantDraft))) throw companyStale();
    const mail = 'mail' in plan ? plan.mail : undefined;
    const reviewed = { ...plan.review, ...plan.summary };
    const fits = [reviewed, ...(wantDraft && mail ? [mail] : [])].every(item => Buffer.byteLength(JSON.stringify(item)) <= 16 * 1024);
    const blocked = !plan.complete ? 'incomplete-source' : !fits ? 'review-limit' : undefined;
    const canApply = canWrite && blocked === undefined;
    const canDraft = canApply && wantDraft;
    const summary = { ...plan.summary, ...(canWrite && blocked && { approvalBlocked: blocked }) };
    return { profile, identities, canApply, canDraft, summary, review: { ...reviewed, ...summary },
      ...(canApply && { mutation: plan.mutation }), ...(canDraft && mail && { mailReview: mail }) };
  }

  async apply(kind: CompanyWorkflow, value: RecordValue, consent: boolean, runId: string, signal: AbortSignal) {
    if (value.canApply !== true) throw companyStale();
    const summary = record(value.summary);
    if (!consent) return { ...summary, applied: false, reason: 'declined' };
    const profile = profileOf(value.profile);
    const operation = writeOperations[kind];
    const identities = this.identities(profile, kind, true, false);
    const pinned = record(value.identities);
    const mutation = record(value.mutation);
    if (!operation || Object.entries(identities).some(([key, identity]) => pinned[key] !== identity) ||
        kind === 'chipset' && mutation.rulesDigest !== hash(this.loadMap(profile))) throw companyStale();
    signal.throwIfAborted();
    const result = record(await this.connectors.apply(operation, profile, { ...mutation, connector: identities[operation] }, runId, signal));
    if (result.applied !== true || !string(result.receipt, 160)) throw companyConnectorError();
    return { ...summary, applied: true, receipt: result.receipt,
      ...(result.workbook != null && { workbook: string(result.workbook, 120) }),
      ...(result.checkout != null && { checkout: string(result.checkout, 2048) }),
      ...(result.commit != null && { commit: string(result.commit, 64) }),
      ...(result.fingerprint != null && { fingerprint: string(result.fingerprint, 64) }),
      ...(result.changedFiles != null && { changedFiles: result.changedFiles }) };
  }

  async saveDraft(value: RecordValue, workbook: RecordValue, consent: boolean, runId: string, signal: AbortSignal) {
    if (value.canDraft !== true) throw companyStale();
    if (!consent || workbook.applied !== true) return { ...workbook, draftSaved: false };
    const profile = profileOf(value.profile);
    const connector = this.connectors.identity(profile, 'weekly.mail');
    if (record(value.identities)['weekly.mail'] !== connector) throw companyStale();
    const result = record(await this.connectors.apply('weekly.mail', profile, { connector, draft: renderWeeklyDraft(value.mailReview) }, runId, signal));
    if (result.applied !== true || !string(result.receipt, 160)) throw companyConnectorError();
    return { ...workbook, draftSaved: true, draftReceipt: result.receipt };
  }

  exportWeekly(value: RecordValue, consent: boolean) {
    if (value.canApply !== true) throw companyStale();
    const summary = record(value.summary);
    if (!consent) return { result: { ...summary, applied: false, reason: 'declined' } };
    const profile = profileOf(value.profile);
    if (hash(value.identities) !== hash(this.identities(profile, 'weeklyV2', true, false))) throw companyStale();
    const files = weeklyV2Files(record(value.mutation), summary);
    return { result: { ...summary, applied: true }, files };
  }
}
