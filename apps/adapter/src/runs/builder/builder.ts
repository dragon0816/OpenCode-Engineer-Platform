// Capability builder service: the built-in agent drafts, checks, trials and submits Workflows, Skills and Applications.
// It reuses the existing flows: Workflow drafts and owner preview + approval, Skill import and revision approval,
// and the Application package validator plus the Application install consent screen. Nothing here approves, installs or grants.
import { createHash } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { zipSync } from 'fflate';
import type { WorkflowRound } from '../../../../../packages/contracts/src/run.ts';
import { atRepo } from '../../../../launcher/src/paths.ts';
import { detect } from '../../../../../scripts/phase0/secret-scan.mjs';
import { packPlugin } from '../../../../../scripts/plugins/package.mjs';
import { HttpError } from '../../http/errors.ts';
import { brokerToolNames } from '../../opencode/permissions.ts';
import { objectRecord } from '../../opencode/tool-transport.ts';
import { PluginError } from '../../plugins/zip.ts';
import type { PluginRegistry } from '../../plugins/registry.ts';
import { parseSkill, readWorkflow, workflowCapabilityRef, workflowRef, type CapabilityLibrary } from '../capability-library.ts';
import type { ChatProposals, ProposalContext } from '../chat-proposals.ts';
import type { PythonSandbox } from '../python-sandbox.ts';
// Same per-call cap as oep_python from chat (kept here to avoid an import cycle with build-tools.ts).
const sandboxChatSeconds = 75;
import { checkWorkflow, targets, workflowDigest } from '../workflow-definition.ts';
import { officeTargets } from '../office-input.ts';
import { salesWorkbookTarget } from '../workflow-sales-workbook.ts';
import type { WorkflowService } from '../workflow-service.ts';
import type { WorkflowStore } from '../workflow-store.ts';
import { BuildError, buildName, BuildStore, type BuildKind, type BuildOwner, type BuildPlan, type BuildRecord, type Finding,
  type Submission, type TrialRecord } from './build-store.ts';
import { applyPatch, workflowOutline, type PatchOperation } from './patch.ts';
import { buildPhrases, ownerIntent, type BuildPhrases } from './build-phrases.ts';
import { conversationFile, normalizePlan, trialFailure, type ConversationFile, type PlanArgs, type TemplateParameter } from './plan.ts';
import { salesOrdersGuide, salesOrdersTemplate, type InstalledSalesScript, type SalesTemplateValues, type TemplateLocale } from './sales-template.ts';

export const workflowFile = 'workflow.json';
const sha256 = (bytes: Uint8Array | string) => createHash('sha256').update(bytes).digest('hex');
const decoder = new TextDecoder('utf-8', { fatal: true });
const text = (bytes: Uint8Array | undefined) => {
  if (!bytes) return undefined;
  try { return decoder.decode(bytes); } catch { return undefined; }
};
const finding = (id: string, message: string, file?: string, line?: number): Finding =>
  ({ id, severity: 'error', message, ...(file && { file }), ...(line && { line }) });

/**
 * `pairing` is the paired owner browser that sent the turn. Submissions are staged in the shared chat proposal layer
 * (ChatProposals) for that pairing only; a turn without one can draft, check and trial but not submit.
 */
export type BuilderContext = { owner: BuildOwner; pairing?: Omit<ProposalContext, 'conversation'>; model: string; signal: AbortSignal;
  current: () => void;
  progress?: (build: string, round: WorkflowRound) => void;
  /** The chat turn and the owner's own message: a plan made in this turn waits for the owner unless the message says otherwise. */
  turn?: { id: string; text: string };
  /** The conversation's language: template labels, descriptions and checkpoint questions are written in it. */
  locale?: TemplateLocale };
type Dependencies = {
  store: BuildStore; library: () => CapabilityLibrary; workflowStore: () => WorkflowStore; workflows?: WorkflowService;
  sandbox?: PythonSandbox; environment: (owner: BuildOwner) => string; proposals: ChatProposals; plugins?: PluginRegistry;
  workflowsEnabled: () => boolean; redact: (text: string) => string;
  /** The hand-built sales-orders Workflow's browser script from the owner's local company profile, when there is one. */
  salesScript?: () => InstalledSalesScript | undefined;
  /** The owner's build-directly and plan-confirmation phrases (build-phrases.json, replaceable in the data folder). */
  phrases?: () => BuildPhrases;
};
// Where each submission opens for the owner. The names are kept for the model-facing result.
const reviewTargets = { 'builder-workflow': 'workflow-review', 'builder-skill': 'skill-install',
  'builder-skill-revision': 'skill-revision', 'builder-application': 'application-install' } as const;

export class Builder {
  private readonly deps: Dependencies;

  constructor(deps: Dependencies) {
    this.deps = deps;
  }

  private revisionState(name: string, revision: number) {
    try { return this.deps.library().skillRevision(name, revision).state; }
    catch { return undefined; }
  }

  private settle(id: string, digest: string, state: 'approved' | 'declined') {
    try {
      const record = this.deps.store.get(id);
      if (record.digest === digest) this.deps.store.settle(id, state);
    } catch { /* A removed build has nothing to record. */ }
  }

  /** The proposal guard: the build still holds the submitted draft hash. Any edit resets the submission. */
  private unchanged(id: string, digest: string) {
    try {
      const record = this.deps.store.get(id);
      return record.digest === digest && record.state === 'submitted' && record.submission?.digest === digest;
    } catch { return false; }
  }

  private submittedWorkflowDigest(id: string) {
    try {
      const record = this.deps.store.get(id);
      return record.submission?.digest === record.digest ? workflowDigest(this.workflowFor(record)) : undefined;
    } catch { return undefined; }
  }

  // ---- model-facing operations (all scoped to the calling assistant and project) ----

  catalog(owner: BuildOwner) {
    const library = this.deps.library();
    const workflows = this.deps.workflowsEnabled() && this.deps.workflows ? (this.deps.workflows.libraryEntries() as
      { id: string; title?: string; description?: string; state?: string }[]).map(({ id, title, state }) => ({ id, title, state })) : [];
    const granted = new Set(library.grants(owner.agent).map(({ name }) => name));
    const skills = library.list([]).skills.filter(({ name }) => granted.has(name)).map(({ name, description }) => ({ name, description }));
    const capabilities = this.deps.workflowsEnabled() ? this.workflowTargets() : [];
    const builds = this.deps.store.list(owner).map(record => this.status(record));
    const templates = this.deps.workflowsEnabled() ? [{ kind: 'sales-orders', plan: 'oep_build_plan template "sales-orders", then oep_build_assemble',
      create: 'oep_build_from_template kind "sales-orders"',
      read: 'oep_capability_format kind "sales-orders"',
      use: 'Sales OI from an SOP: the CRM sales orders read in the browser, the owner-to-department .xlsx mapping and the Owner x ' +
        'month EUR workbook. Adapt it instead of writing that Workflow from scratch.' }] : [];
    return { workflows: workflows.slice(0, 100), skills: skills.slice(0, 100), capabilities, templates, builds: builds.slice(0, 20),
      workflowsEnabled: this.deps.workflowsEnabled() };
  }

  private installedSalesScript(): InstalledSalesScript | undefined {
    try { return this.deps.salesScript?.(); } catch { return undefined; }
  }

  /** The Sales OI template, built from the owner's working sales-orders browser script when the local profile has one. */
  salesOrdersExample(locale?: TemplateLocale) {
    const installed = this.installedSalesScript();
    return { source: installed ? 'installed sales-orders Workflow (local company profile)' : 'synthetic example',
      guide: salesOrdersGuide + (installed ? '\n- The browser actions and sites come from the installed hand-built sales-orders ' +
        'Workflow, which already works against this CRM; keep them unless the SOP says otherwise.' :
        '\n- The address, labels and selectors are synthetic placeholders: replace them with the ones the SOP names.'),
      template: salesOrdersTemplate(installed, undefined, undefined, {}, undefined, locale) };
  }

  private workflowTargets() {
    const allowed = new Set<string>([targets.value, targets.read, targets.write, targets.skill, targets.model, targets.python, targets.checkpoint,
      targets.ocr, targets.fields, targets.web, salesWorkbookTarget, ...Object.values(officeTargets)]);
    return Object.entries(capabilityDescriptions).filter(([target]) => allowed.has(target))
      .map(([target, description]) => ({ target, ...description }));
  }

  status(record: BuildRecord) {
    const proposal = record.submission && record.owner.session ?
      this.deps.proposals.state(record.submission.requestId, record.owner.session) : undefined;
    return { build: record.id, kind: record.kind, name: record.name, state: record.state, digest: record.digest,
      ...(record.workflowId && { workflowId: record.workflowId }), ...(record.base && { revises: record.base }),
      check: record.check?.digest === record.digest ? record.check.result : 'not-run',
      trials: record.trials.filter(trial => trial.digest === record.digest).map(({ case: name, result }) => ({ case: name, result })),
      ...(record.submission && { submission: { target: record.submission.target, review: proposal?.state ?? 'request_expired' } }),
      ...(record.plan && { plan: { revision: record.plan.revision, assembled: record.plan.assembled === record.plan.revision } }) };
  }

  buildKind(owner: BuildOwner, id: string) {
    try { return this.deps.store.get(id, owner).kind; }
    catch (error) { if (!(error instanceof BuildError)) throw error; }
  }

  /** The draft of a build when a trial at its current content passed: the owner can run it right away. */
  runOffer(owner: BuildOwner, id: string, digest?: string) {
    try {
      const record = this.deps.store.get(id, owner);
      if (record.kind !== 'workflow' || !record.workflowId || digest && digest !== record.digest ||
          !record.trials.some(trial => trial.digest === record.digest && trial.result === 'pass')) return;
      const workflow = this.deps.library().workflow(record.workflowId);
      if (workflow && workflowDigest(workflow) === workflowDigest(this.workflowFor(record))) {
        return { workflowId: record.workflowId };
      }
    } catch { return undefined; }
  }

  /** The current plan revision of a build (a plan card of an older revision is superseded) and whether it was assembled. */
  planState(owner: BuildOwner, id: string) {
    try {
      const plan = this.deps.store.get(id, owner).plan;
      return plan && { revision: plan.revision, assembled: plan.assembled === plan.revision };
    } catch { return undefined; }
  }

  private planTemplate(template: PlanArgs['template'], locale?: TemplateLocale) {
    if (!template) return undefined;
    const definition = salesOrdersTemplate(this.installedSalesScript(), undefined, undefined, {}, undefined, locale);
    return { parameters: definition.parameters as TemplateParameter[], steps: definition.steps.map(step => step.capability) };
  }

  private phrases() {
    try { return this.deps.phrases?.() ?? buildPhrases(); } catch { return buildPhrases(); }
  }

  /**
   * Whether the owner's message lets the model build from a plan made in this same turn: it asks to build directly, or it
   * confirms a plan an earlier message showed. A plan from an earlier turn was shown already, so the model judges the
   * owner's reply. Without a chat turn (no owner message) nothing waits.
   */
  private planGo(context: BuilderContext, plan: Pick<BuildPlan, 'turn'> | undefined, shownEarlier: boolean) {
    if (!context.turn || plan && plan.turn !== context.turn.id) return true;
    const intent = ownerIntent(context.turn.text, this.phrases());
    return intent === 'direct' || intent === 'confirm' && shownEarlier;
  }

  /**
   * The answer to a build call on a draft whose plan was made in this turn and waits for the owner (field report on 1.0.38:
   * the model planned and built in one turn and wrote that the owner had asked to build directly). Undefined when it may go on.
   */
  planWaiting(context: BuilderContext, id: string) {
    const record = this.deps.store.get(id, context.owner);
    const plan = record.plan;
    if (!plan || this.planGo(context, plan, plan.firstTurn !== context.turn?.id)) return undefined;
    return { ...this.status(record), stage: 'plan', result: 'waiting',
      next: 'Not built: this plan was made in this turn and the owner has not asked to build directly. Stop here. Reply with a ' +
        'short summary of the plan (OEP shows it as a card with the button 「照這個計畫建置」) and its open questions, then end ' +
        'your turn and wait for the owner. OEP builds after the owner presses the button, confirms by reply, or says to build ' +
        'directly (for example 直接建 or "build directly"). Never write that the owner asked to build directly unless they did.' };
  }

  /**
   * Records the structured build plan for an SOP and returns it for the plan card. A new plan starts a Workflow build
   * (`name`); `build` replaces the plan of an existing build with the next revision. OEP fills template defaults and the
   * conversation's attachment, and lists what is still missing. Nothing is assembled here.
   */
  plan(context: BuilderContext, args: PlanArgs, files: readonly ConversationFile[]) {
    if (!this.deps.workflowsEnabled()) throw new BuildError('workflows-disabled');
    const previous = args.build ? this.deps.store.get(args.build, context.owner) : undefined;
    if (previous && previous.kind !== 'workflow') throw new BuildError('build-plan-invalid', 'A plan belongs to a Workflow build.');
    const template = this.planTemplate(args.template, context.locale);
    // Only the owner's own message decides "build directly"; the model's build_directly counts only without a chat turn.
    const intent = context.turn ? ownerIntent(context.turn.text, this.phrases()) : undefined;
    const shownEarlier = Boolean(previous?.plan) && previous!.plan!.firstTurn !== context.turn?.id;
    const normalized = normalizePlan(args, { capabilities: new Set(this.workflowTargets().map(({ target }) => target)),
      templateParameters: template?.parameters, templateSteps: template?.steps, files,
      revision: (previous?.plan?.revision ?? 0) + 1, now: Date.now(), ...(context.turn && { buildDirectly: intent === 'direct' }) });
    if ('problem' in normalized) throw new BuildError('build-plan-invalid', normalized.problem);
    const plan = normalized.plan;
    if (context.turn) {
      plan.turn = context.turn.id;
      const first = previous?.plan ? previous.plan.firstTurn : context.turn.id;
      if (first) plan.firstTurn = first;
    }
    const confirmed = Boolean(context.turn) && !plan.buildDirectly && this.planGo(context, undefined, shownEarlier);
    // A revised plan keeps the SOP edits of the previous revision unless it brings its own.
    if (args.operations === undefined && previous?.plan) plan.operations = previous.plan.operations;
    const content = JSON.stringify(plan);
    if (this.deps.redact(content) !== content) throw new BuildError('build-secret');
    const record = previous ?? this.draft(context, { kind: 'workflow', name: args.name });
    const updated = this.deps.store.update(record.id, context.owner, current => ({ ...current, plan }));
    const missing = plan.parameters.filter(parameter => parameter.missing).map(({ name }) => name);
    const { operations, turn: _turn, firstTurn: _first, ...shown } = plan;
    const stillMissing = missing.length ? ` Still missing: ${missing.join(', ')}; the trial needs them, so after assembling ask the owner for them.` : '';
    return { ...this.status(updated), plan: { ...shown, operations: operations.length }, missing, questions: plan.questions,
      next: plan.buildDirectly
        ? `The owner asked to build directly: call oep_build_assemble {"build": "${updated.id}"} now without waiting for a reply.` + stillMissing
        : confirmed
          ? `The owner confirmed the plan in this message: call oep_build_assemble {"build": "${updated.id}"} now.` + stillMissing
          : 'OEP shows this plan to the owner as a card with the button 「照這個計畫建置」 (Build from this plan). Reply with a ' +
            'two-line summary' + (plan.questions.length || missing.length ? ' and ask the open questions and missing values' : '') +
            (context.turn ? ', then end your turn and wait for the owner: do not call oep_build_assemble in this turn' +
              (args.build_directly ? ' (the owner\'s message did not ask to build directly, so this plan waits; never claim they did)' : '') : '') +
            '. When the owner changes the plan or answers, call oep_build_plan again with build and the whole updated plan. ' +
            'When the owner says to build (the button sends 「照這個計畫建置」 or "Build from this plan"), call oep_build_assemble.' +
            (context.turn ? '' : ' If the owner said to build directly, call oep_build_assemble now.') };
  }

  /**
   * Assembles the Workflow from the build's plan on the server: the template with the plan's values, the plan's SOP edits,
   * the check, and a trial with the conversation's attachments. Every failure comes back with the exact place, so the model
   * fixes it in the same turn. A passing draft can be run by the owner right away.
   */
  async assemble(context: BuilderContext, args: { build: string; operations?: PatchOperation[] }, files: readonly ConversationFile[],
    readAttachment?: (id: string) => { name: string; data: Buffer }) {
    let record = this.deps.store.get(args.build, context.owner);
    let plan = record.plan;
    if (!plan) throw new BuildError('build-plan-missing');
    const waiting = this.planWaiting(context, record.id);
    if (waiting) return waiting;
    if (args.operations) {
      const next: BuildPlan = { ...plan, operations: args.operations };
      plan = next;
      record = this.deps.store.update(record.id, context.owner, current => ({ ...current, plan: next }));
    }
    if (!plan.template) throw new BuildError('build-plan-template-missing');
    const parameterValue = (name: string) => plan.parameters.find(parameter => parameter.name === name && !parameter.missing)?.value;
    const values: SalesTemplateValues = {};
    for (const name of ['date_from', 'date_to', 'crm_from', 'crm_to'] as const) {
      const given = parameterValue(name);
      if (typeof given === 'string') values[name] = given;
    }
    for (const name of ['usd', 'twd'] as const) {
      const given = parameterValue(name);
      if (typeof given === 'number') values[name] = given;
    }
    this.fromTemplate(context, { kind: plan.template, build: record.id, parameters: values, folder: plan.folder, title: plan.title });
    if (plan.operations.length) {
      try { this.patch(context, { build: record.id, operations: plan.operations as PatchOperation[] }); }
      catch (error) {
        if (!(error instanceof BuildError) || error.code !== 'build-patch-invalid') throw error;
        return { ...this.status(this.deps.store.get(record.id, context.owner)), isError: true, stage: 'patch', result: 'fail',
          error: error.code, message: error.detail, next: 'Correct that operation: call oep_build_assemble again with the corrected ' +
            'operations (they replace the plan\'s), or oep_build_plan with the corrected plan.' };
      }
    }
    const revision = plan.revision;
    this.deps.store.update(record.id, context.owner, current => ({ ...current, plan: current.plan && { ...current.plan, assembled: revision } }));
    const checked = this.check(context, record.id);
    if (checked.result === 'fail') {
      return { ...this.status(this.deps.store.get(record.id, context.owner)), isError: true, stage: 'check', result: 'fail',
        findings: checked.findings, next: 'Fix each finding with oep_build_patch and run oep_build_check until pass, then ' +
          'oep_build_trial; or correct the plan\'s operations and call oep_build_assemble again.' };
    }
    const uploads = new Set(this.planTemplate(plan.template, context.locale)!.parameters.filter(({ kind }) => kind === 'upload').map(({ name }) => name));
    const missing = plan.parameters.filter(parameter => parameter.missing).map(({ name }) => name);
    if (missing.length) {
      return { ...this.status(this.deps.store.get(record.id, context.owner)), stage: 'trial', result: 'skipped', needs: missing,
        next: `The draft passes the check. The trial needs ${missing.join(', ')}: ask the owner, then call oep_build_plan with the ` +
          'values and oep_build_assemble again.' };
    }
    const parameters = Object.fromEntries(plan.parameters.filter(({ name }) => !uploads.has(name)).map(({ name, value }) => [name, value]));
    const chosen: Record<string, string> = {};
    for (const name of uploads) {
      const file = conversationFile(files, String(parameterValue(name)));
      if (!file) {
        throw new BuildError('build-attachment-missing', files.length ? 'Attachments of this conversation: ' +
          files.map(({ id, name: label }) => `${id} · ${JSON.stringify(label)}`).join('; ') + '.' : 'This conversation has no attachments.');
      }
      chosen[name] = file.id;
    }
    const trial = await this.trial(context, { build: record.id, case: `plan revision ${revision}`, parameters, uploads: chosen }, readAttachment);
    const latest = this.deps.store.get(record.id, context.owner);
    const status = this.status(latest);
    const recorded = latest.trials.at(-1);
    if (trial.result !== 'pass') {
      return { ...status, isError: true, stage: 'trial', result: 'fail', failure: recorded && trialFailure(recorded), log: recorded?.log,
        next: 'Tell the owner which step failed (step, action, target, page). Fix it with oep_build_patch and trial again, or ' +
          'correct the plan and call oep_build_assemble again.' };
    }
    return { ...status, stage: 'done', result: 'pass', workflowId: record.workflowId,
      next: 'The draft passed the check and a trial with this conversation\'s attachments (a preview: the CRM search and the ' +
        'workbook write are only planned). OEP shows Test run to preview with editable inputs in chat and Run to use ' +
        'the draft against the real systems. Tell the owner about the options in two lines. ' +
        'oep_build_submit is optional (it opens a review card).' };
  }

  /** Drafts of this conversation changed since `since` and not yet submitted: a stopped turn can continue them. */
  partialBuilds(owner: BuildOwner, since: number) {
    return this.deps.store.list(owner).filter(record => record.owner.session === owner.session && record.updatedAt >= since &&
      (record.state === 'draft' || record.state === 'checked' || record.state === 'trialed'))
      .slice(0, 5).map(record => ({ build: record.id, kind: record.kind, name: record.name, state: record.state,
        files: this.deps.store.files(record.id).size }));
  }

  statuses(owner: BuildOwner, id?: string) {
    return id ? this.status(this.deps.store.get(id, owner)) : { builds: this.deps.store.list(owner).map(record => this.status(record)) };
  }

  /** A new draft of `kind` named `name` (or a Skill revision), or the existing draft `build`. */
  private draft(context: BuilderContext, args: { build?: string; kind?: BuildKind; name?: string; revise?: string }) {
    const { store } = this.deps;
    let record: BuildRecord;
    if (args.build) record = store.get(args.build, context.owner);
    else {
      if (args.kind === 'workflow' && !this.deps.workflowsEnabled()) throw new BuildError('workflows-disabled');
      if (args.revise) {
        if (args.kind !== 'skill') throw new BuildError('build-kind-invalid');
        const source = this.deps.library().installedSkillSource(args.revise);
        if (!source || !this.deps.library().grants(context.owner.agent).some(({ name }) => name === args.revise)) {
          throw new BuildError('build-revise-unavailable');
        }
        record = store.create('skill', args.revise, context.owner, args.revise);
        store.write(record.id, context.owner, 'SKILL.md', Buffer.from(source));
      } else {
        if (!args.kind || !args.name) throw new BuildError('build-kind-invalid');
        record = store.create(args.kind, args.name, context.owner);
      }
      if (record.kind === 'workflow') {
        record = store.update(record.id, context.owner, current =>
          ({ ...current, workflowId: `oep/${current.name}-${current.id.slice(0, 8)}@1.0.0` }));
      }
    }
    return record;
  }

  /** A Workflow the owner already approved keeps its approved version; further edits go to the next patch version. */
  private nextVersionIfApproved(record: BuildRecord, context: BuilderContext) {
    if (record.kind !== 'workflow' || !record.workflowId) return record;
    const existing = this.deps.library().workflow(record.workflowId);
    if (!existing || !this.deps.workflowStore().approved(existing)) return record;
    const [family, version] = record.workflowId.split('@');
    const [major, minor, patch] = version.split('.').map(Number);
    return this.deps.store.update(record.id, context.owner, current => ({ ...current, workflowId: `${family}@${major}.${minor}.${patch + 1}` }));
  }

  write(context: BuilderContext, args: { build?: string; kind?: BuildKind; name?: string; revise?: string; path: string;
    content?: string; append?: boolean; delete?: boolean }) {
    const { store } = this.deps;
    let record = this.draft(context, args);
    if (args.content !== undefined && this.deps.redact(args.content) !== args.content) throw new BuildError('build-secret');
    let bytes = args.delete ? null : Buffer.from(args.content ?? '', 'utf8');
    if (args.append && bytes) {
      // A large file arrives in parts; each part is appended to the file as written so far.
      const existing = store.files(record.id).get(args.path);
      if (!existing) throw new BuildError('build-append-missing');
      bytes = Buffer.concat([existing, bytes]);
      if (this.deps.redact(bytes.toString('utf8')) !== bytes.toString('utf8')) throw new BuildError('build-secret');
    }
    record = this.nextVersionIfApproved(store.write(record.id, context.owner, args.path, bytes), context);
    return { ...this.status(record), files: [...store.files(record.id)].map(([path, data]) => ({ path, bytes: data.length })) };
  }

  /**
   * Writes a complete Workflow from a template on the server, so a large draft never depends on the model sending the whole
   * file in one tool call. A new draft starts with `name`; `build` replaces the workflow.json of an existing draft.
   */
  fromTemplate(context: BuilderContext, args: { kind: 'sales-orders'; build?: string; name?: string; parameters?: SalesTemplateValues;
    folder?: string; title?: string }) {
    if (!this.deps.workflowsEnabled()) throw new BuildError('workflows-disabled');
    let record = this.draft(context, args.build ? { build: args.build } : { kind: 'workflow', name: args.name });
    if (record.kind !== 'workflow') throw new BuildError('build-kind-invalid');
    record = this.nextVersionIfApproved(record, context);
    const values = { ...args.parameters };
    for (const key of ['usd', 'twd'] as const) if (typeof values[key] === 'string') values[key] = Number(values[key]);
    const template = salesOrdersTemplate(this.installedSalesScript(), record.workflowId, args.folder, values, args.title, context.locale);
    const content = JSON.stringify(template, null, 2);
    if (this.deps.redact(content) !== content) throw new BuildError('build-secret');
    record = this.deps.store.write(record.id, context.owner, workflowFile, Buffer.from(content));
    return { ...this.status(record), file: workflowFile, bytes: Buffer.byteLength(content), outline: workflowOutline(template),
      next: 'Run oep_build_check. Change single values, steps or parameters with oep_build_patch; never resend the whole file.' };
  }

  /** Applies small edit operations to workflow.json, so the model changes a draft instead of rewriting it. */
  patch(context: BuilderContext, args: { build: string; operations: PatchOperation[] }) {
    let record = this.deps.store.get(args.build, context.owner);
    if (record.kind !== 'workflow') throw new BuildError('build-patch-invalid', 'oep_build_patch edits workflow.json of a Workflow build.');
    const source = text(this.deps.store.files(record.id).get(workflowFile));
    if (source === undefined) throw new BuildError('build-workflow-missing');
    let definition: Record<string, unknown> | undefined;
    try { definition = objectRecord(JSON.parse(source)); } catch { definition = undefined; }
    if (!definition) {
      throw new BuildError('build-patch-invalid', 'workflow.json is not one complete JSON object yet. Finish it with oep_build_write ' +
        '(append the missing end) or start again with oep_build_from_template.');
    }
    for (const [index, operation] of args.operations.entries()) {
      const problem = applyPatch(definition, operation);
      if (problem) throw new BuildError('build-patch-invalid', `Operation ${index} (${operation.op}): ${problem} No operation was applied.`);
    }
    const previous = record.workflowId;
    record = this.nextVersionIfApproved(record, context);
    // After an approved version the draft moves to the next version; its identity follows.
    const metadata = objectRecord(definition.metadata);
    if (metadata && previous !== record.workflowId && metadata.identity === previous) metadata.identity = record.workflowId;
    const content = JSON.stringify(definition, null, 2);
    if (this.deps.redact(content) !== content) throw new BuildError('build-secret');
    record = this.deps.store.write(record.id, context.owner, workflowFile, Buffer.from(content));
    return { ...this.status(record), file: workflowFile, bytes: Buffer.byteLength(content), applied: args.operations.length,
      outline: workflowOutline(definition) };
  }

  private workflowFor(record: BuildRecord) {
    const files = this.deps.store.files(record.id);
    const source = text(files.get(workflowFile));
    if (!source) throw new BuildError('build-workflow-missing');
    return readWorkflow(Buffer.from(source));
  }

  /** Findings for a workflow.json that cannot be read as a Workflow at all, each naming the exact place to fix. */
  private draftFindings(record: BuildRecord) {
    const source = text(this.deps.store.files(record.id).get(workflowFile));
    if (source === undefined) return [finding('workflow.missing', 'Write workflow.json (UTF-8 JSON) with oep_build_write.', workflowFile)];
    let value: unknown;
    try { value = JSON.parse(source); }
    catch (error) {
      return [finding('static.json', `workflow.json is not valid JSON (${error instanceof Error ? error.message : 'syntax error'}; ` +
        `${source.length} characters). Write the whole file again, or append the missing end.`, workflowFile)];
    }
    const definition = objectRecord(value);
    if (!definition) return [finding('static.format', 'workflow.json must be one JSON object.', workflowFile)];
    const problems: string[] = [];
    if (definition.kind !== undefined && definition.kind !== 'workflow') problems.push('kind must be "workflow".');
    if (!workflowRef(objectRecord(definition.metadata)?.identity)) {
      problems.push(`metadata.identity must be ${record.workflowId ?? 'the workflowId returned by oep_build_write'}.`);
    }
    if (typeof definition.description !== 'string' || !definition.description.trim()) problems.push('description must be non-empty text.');
    if (!Array.isArray(definition.steps) || !definition.steps.length) problems.push('steps must be a non-empty array.');
    else for (const [index, step] of definition.steps.entries()) {
      if (!workflowCapabilityRef(objectRecord(step)?.capability ?? step)) {
        problems.push(`Step ${index + 1}: capability must be a capability from oep_capability_catalog, for example ${targets.value}.`);
      }
    }
    const parameters = definition.parameters ?? [];
    if (!Array.isArray(parameters) || !parameters.every(item => typeof objectRecord(item)?.name === 'string')) {
      problems.push('parameters must be an array of objects, each with a name.');
    }
    return problems.map(message => finding('static.format', message, workflowFile));
  }

  check(context: BuilderContext, id: string) {
    const record = this.deps.store.get(id, context.owner);
    const files = this.deps.store.files(record.id);
    const findings: Finding[] = [];
    for (const [path, data] of files) {
      const content = text(data);
      if (content === undefined) { findings.push(finding('static.encoding', 'Files must be UTF-8 text.', path)); continue; }
      // Intranet hosts and private addresses are fine in the owner's own drafts; credentials and secrets are not.
      const hits = detect(content, [], { network: false });
      if (hits.length || this.deps.redact(content) !== content) findings.push(finding('static.secret', 'Remove credentials or secrets: ' + (hits.join(', ') || 'configured secret'), path));
    }
    const python = new Map([...files].filter(([path]) => path.endsWith('.py')).map(([path, data]) => [path, text(data) ?? '']));
    try {
      if (record.kind === 'workflow') this.checkWorkflowBuild(record, files, findings, python);
      else if (record.kind === 'skill') this.checkSkillBuild(record, files, findings);
      else this.checkApplicationBuild(record, findings);
    } catch (error) {
      const problem = finding('static.format', error instanceof HttpError ? definitionMessage(error) : error instanceof PluginError
        ? 'Application package check failed: ' + error.code : 'The draft could not be read.', record.kind === 'workflow' ? workflowFile : undefined);
      const at = error instanceof HttpError && error.detail.params?.at;
      if (record.kind === 'workflow' && typeof at === 'string' && /^[1-9]\d?$/.test(at)) problem.step = Number(at);
      findings.push(problem);
    }
    if (python.size) findings.push(...staticPython(python));
    const result = findings.some(item => item.severity === 'error') ? 'fail' as const : 'pass' as const;
    const updated = this.deps.store.update(record.id, context.owner, current => ({ ...current,
      check: { digest: current.digest, result, findings, at: Date.now() },
      state: result === 'pass' && current.state === 'draft' ? 'checked' : current.state }));
    return { build: updated.id, digest: updated.digest, result, findings };
  }

  private checkWorkflowBuild(record: BuildRecord, files: Map<string, Uint8Array>, findings: Finding[], python: Map<string, string>) {
    if (!this.deps.workflowsEnabled()) { findings.push(finding('workflow.disabled', 'Workflows are turned off on this OEP.')); return; }
    const unreadable = this.draftFindings(record);
    if (unreadable.length) { findings.push(...unreadable); return; }
    const workflow = this.workflowFor(record);
    if (workflow.id !== record.workflowId) {
      findings.push(finding('workflow.identity', `Set metadata.identity to ${record.workflowId}.`, workflowFile));
    }
    const allowed = new Set(this.workflowTargets().map(({ target }) => target));
    const unknown = workflow.steps.flatMap((step, index) => {
      const target = workflowCapabilityRef(objectRecord(step)?.capability ?? step);
      return target && allowed.has(target) ? [] : [{ ...finding('workflow.capability', `Step ${index + 1} uses ${String(target)}, which the ` +
        `builder cannot use. Use one of: ${[...allowed].join(', ')}.`, workflowFile), step: index + 1 }];
    });
    if (unknown.length) { findings.push(...unknown); return; }
    const checked = checkWorkflow(workflow);
    for (const [index, step] of checked.plan.entries()) {
      if (!allowed.has(step.target)) findings.push(finding('workflow.capability', `Step ${index + 1} uses ${step.target}, which the builder cannot use.`, workflowFile));
      if ((step.target === targets.python || step.target === targets.coding) && step.inputs.request.source !== 'fixed') {
        findings.push(finding('workflow.fixed-code', `Step ${index + 1}: code must be a fixed value so the owner reviews it.`, workflowFile));
      }
      if (step.target === targets.python && step.inputs.request.source === 'fixed') {
        const script = objectRecord(step.inputs.request.value)?.script;
        if (typeof script === 'string') python.set(`${workflowFile}#step${index + 1}`, script);
      }
    }
    const existing = this.deps.library().workflow(workflow.id);
    if (existing && this.deps.workflowStore().approved(existing) && workflowDigest(existing) !== workflowDigest(workflow)) {
      findings.push(finding('workflow.approved', 'This version is already approved. Edit again to move to the next version.', workflowFile));
    }
    void files;
  }

  private checkSkillBuild(record: BuildRecord, files: Map<string, Uint8Array>, findings: Finding[]) {
    const skill = parseSkill(files);
    if (skill.name !== record.name) findings.push(finding('skill.name', `The SKILL.md name must be ${record.name}.`, 'SKILL.md'));
    const installed = this.deps.library().installedSkillSource(record.name);
    if (!record.base && (installed !== undefined || this.deps.library().list([]).skills.some(item => item.name === record.name))) {
      findings.push(finding('skill.exists', 'A Skill with this name is installed. Revise it instead.', 'SKILL.md'));
    }
    if (record.base && installed === undefined) findings.push(finding('skill.base', 'The Skill to revise is no longer installed or editable.'));
    if (record.base && installed?.replaceAll('\r\n', '\n') === text(files.get('SKILL.md'))?.replaceAll('\r\n', '\n')) {
      findings.push(finding('skill.unchanged', 'The revision does not change the Skill.', 'SKILL.md'));
    }
    const known = new Set([...brokerToolNames, 'oep_file_read']);
    for (const [path, data] of files) {
      if (!/\.(?:md|txt)$/i.test(path)) continue;
      for (const match of (text(data) ?? '').matchAll(/\boep_[a-z][a-z_]*\b/g)) {
        if (!known.has(match[0]) && !/^oep_(?:logkit|app|plugin)$/.test(match[0])) {
          findings.push(finding('skill.tool', `${match[0]} is not an OEP tool.`, path));
        }
      }
    }
  }

  private checkApplicationBuild(record: BuildRecord, findings: Finding[]) {
    const packed = packPlugin(this.deps.store.folder(record.id));
    if (packed.manifest.id.split('.').pop() !== record.name.replaceAll('-', '_') && !packed.manifest.id.endsWith(record.name)) {
      findings.push(finding('application.id', `Use a manifest id that ends with ${record.name}.`, 'manifest.json'));
    }
  }

  async trial(context: BuilderContext, args: { build: string; case: string; parameters?: Record<string, unknown>;
    inputs?: { name: string; content: string }[]; uploads?: Record<string, string>; expect?: string },
    readAttachment?: (id: string) => { name: string; data: Buffer; id?: string }) {
    const record = this.deps.store.get(args.build, context.owner);
    if (record.check?.digest !== record.digest || record.check.result !== 'pass') throw new BuildError('build-check-required');
    const inputs = (args.inputs ?? []).map(({ name, content }) => ({ name, data: Buffer.from(content, 'utf8') }));
    let trial: TrialRecord;
    if (record.kind === 'workflow') {
      if (!this.deps.workflows) throw new BuildError('workflows-disabled');
      const workflow = this.workflowFor(record);
      const saved = this.deps.library().saveWorkflowDraft(Buffer.from(JSON.stringify(workflow.definition)));
      const values: Record<string, unknown> = { ...args.parameters };
      const uploads = this.deps.workflows.uploads;
      const staged: string[] = [];
      const uploadProof: { name: string; sha256: string }[] = [];
      const trialFiles: NonNullable<TrialRecord['files']> = [];
      const fields = checkWorkflow(workflow).parameters;
      // An attachment of the conversation given as the value of an upload parameter is staged like uploads.
      const chosen: Record<string, string> = { ...args.uploads };
      for (const field of fields) {
        if (field.kind === 'upload' && !field.multiple && typeof values[field.name] === 'string' && !Object.hasOwn(chosen, field.name)) {
          chosen[field.name] = values[field.name] as string;
          delete values[field.name];
        }
      }
      const files = Object.entries(chosen);
      let run: Awaited<ReturnType<WorkflowService['start']>['done']>;
      try {
        for (const [parameter, id] of files) {
          if (Object.hasOwn(values, parameter) || !readAttachment ||
              !fields.some(field => field.name === parameter && field.kind === 'upload' && !field.multiple)) {
            throw new BuildError('build-trial-upload-invalid');
          }
          const file = readAttachment(id);
          const picked = uploads.add(file.name, file.data);
          staged.push(picked.id);
          uploadProof.push({ name: parameter, sha256: sha256(file.data) });
          trialFiles.push({ parameter, attachment: file.id ?? id, name: file.name });
          values[parameter] = picked.id;
        }
        run = await this.deps.workflows.start(saved, 'preview', values, undefined, {
          assistant: context.owner.agent, model: context.model, signal: context.signal,
          onCodingRound: round => context.progress?.(record.id, round),
          current: () => { context.current(); return true; } }, 'chat').done;
      } finally { for (const id of staged) uploads.remove(id); }
      const outputs = JSON.stringify(run.outputs ?? null);
      const passed = run.status === 'succeeded' && (!args.expect || outputs.includes(args.expect));
      trial = { case: args.case, digest: record.digest, kind: 'workflow-preview', at: Date.now(), result: passed ? 'pass' : 'fail',
        inputs: [{ name: 'parameters', sha256: sha256(JSON.stringify(args.parameters ?? {})) }, ...uploadProof],
        run: run.id, status: run.status,
        log: run.log.map(({ step, target, state, reason, action, detail, limit }) => ({ step, target, state,
          ...(reason && { reason }), ...(action !== undefined && { action }), ...(detail && { detail }), ...(limit !== undefined && { limit }) })), outputs: [{ name: 'outputs', sha256: sha256(outputs), bytes: outputs.length }],
        ...(run.error && { error: run.error }), ...(args.expect && { expected: args.expect }),
        ...(trialFiles.length && { files: trialFiles }) };
    } else {
      if (Object.keys(args.uploads ?? {}).length) throw new BuildError('build-trial-upload-invalid');
      const files = this.deps.store.files(record.id);
      const tests = [...files.keys()].filter(path => /^tests\/test_[a-z\d_]+\.py$/.test(path)).sort();
      if (!tests.length) {
        // Without tests, a Skill or Application trial confirms the checked draft and records that nothing ran.
        trial = { case: args.case, digest: record.digest, kind: 'static-only', at: Date.now(), result: 'pass', inputs: [],
          output: 'No tests/test_*.py in the build. The static check passed; behavior was not exercised.' };
        this.deps.store.update(record.id, context.owner, current => ({ ...current, trials: [...current.trials.slice(-19), trial],
          state: current.state === 'checked' ? 'trialed' : current.state }));
        return { build: record.id, case: trial.case, result: trial.result, output: trial.output };
      }
      if (!this.deps.sandbox) throw new BuildError('python-unavailable');
      const staged = new Map<string, Uint8Array>([...files].map(([path, data]) => ['build/' + path, data]));
      for (const { name, data } of inputs) staged.set(name, data);
      const runner = `import runpy, sys\nsys.path.insert(0, "input/build")\nsys.path.insert(0, "input/build/payload")\n` +
        tests.map(path => `runpy.run_path(${JSON.stringify('input/build/' + path)}, run_name="__main__")`).join('\n') + '\nprint("OEP-TESTS-PASSED")\n';
      const result = await this.deps.sandbox.run(this.deps.environment(context.owner), runner, staged, context.signal, context.current, sandboxChatSeconds);
      const passed = result.status === 'succeeded' && result.output.includes('OEP-TESTS-PASSED') && (!args.expect || result.output.includes(args.expect));
      trial = { case: args.case, digest: record.digest, kind: 'python-test', at: Date.now(), result: passed ? 'pass' : 'fail',
        inputs: [...staged].map(([name, data]) => ({ name, sha256: sha256(data) })), run: result.run, status: result.status,
        outputs: result.files.map(({ path, sha256: hash, bytes }) => ({ name: path, sha256: hash, bytes })),
        output: result.output.slice(-2000), ...(result.error && { error: result.error.slice(-2000) }), ...(args.expect && { expected: args.expect }) };
    }
    this.deps.store.update(record.id, context.owner, current => ({ ...current, trials: [...current.trials.slice(-19), trial],
      state: trial.result === 'pass' && (current.state === 'checked' || current.state === 'draft') ? 'trialed' : current.state }));
    return { build: record.id, digest: record.digest, case: trial.case, result: trial.result, status: trial.status, ...(trial.log && { log: trial.log }),
      ...(trial.output !== undefined && { output: trial.output }), ...(trial.error && { error: trial.error }) };
  }

  proof(record: BuildRecord) {
    const files = this.deps.store.files(record.id);
    const proof = {
      build: record.id, kind: record.kind, name: record.name, digest: record.digest,
      files: [...files].map(([path, data]) => ({ path, bytes: data.length, sha256: sha256(data) })),
      checks: record.check?.digest === record.digest ? [{ id: 'static', result: record.check.result, findings: record.check.findings }] : [],
      trials: record.trials.filter(trial => trial.digest === record.digest),
      dependencies: [] as { name: string; version: string; sha256: string; license: string }[],
      grants: [] as unknown[],
      summary: record.summary ?? '', notCovered: record.notCovered ?? [],
    };
    return { ...proof, proofDigest: sha256(JSON.stringify(proof)) };
  }

  private proofFor(id: string) {
    try { return this.proof(this.deps.store.get(id)); } catch { return undefined; }
  }

  /** What the owner's Skill review panel shows before Install: the instructions, the files and the test evidence. */
  private skillReview(record: BuildRecord, files: Map<string, Uint8Array>) {
    const skill = parseSkill(files);
    return { name: skill.name, description: skill.description, instructions: skill.instructions.replace(/^---\n[\s\S]*?\n---\n/, '').trim(),
      files: [...files].map(([path, data]) => ({ path, bytes: data.length, sha256: sha256(data) })), digest: record.digest,
      proof: this.proof(record) };
  }

  submit(context: BuilderContext, args: { build: string; summary: string; notCovered?: string[] }) {
    let record = this.deps.store.get(args.build, context.owner);
    if (record.check?.digest !== record.digest || record.check.result !== 'pass') throw new BuildError('build-check-required');
    if (!record.trials.some(trial => trial.digest === record.digest && trial.result === 'pass')) throw new BuildError('build-trial-required');
    if (this.deps.redact(args.summary) !== args.summary || (args.notCovered ?? []).some(item => this.deps.redact(item) !== item)) {
      throw new BuildError('build-secret');
    }
    // Only the paired owner browser that sent this turn can review the card (ChatProposals binds the request to it).
    const pairing = context.pairing;
    if (!pairing?.current() || !context.owner.session) throw new BuildError('owner_ui_required');
    const proposal: ProposalContext = { ...pairing, conversation: context.owner.session };
    record = this.deps.store.update(record.id, context.owner, current => ({ ...current, summary: args.summary, notCovered: args.notCovered ?? [] }));
    const proof = this.proof(record);
    const { id, digest } = record;
    const guard = () => this.unchanged(id, digest);
    const settle = (applied: boolean) => this.settle(id, digest, applied ? 'approved' : 'declined');
    let target: Submission['target'];
    let action: keyof typeof reviewTargets;
    let prepared: ReturnType<ChatProposals['stage']>;
    if (record.kind === 'workflow') {
      // The owner previews and approves in the existing Workflow panel. Approval binds the draft's definition digest,
      // and only the owner's own preview counts; the card reports the outcome of that approval.
      const workflow = this.workflowFor(record);
      const saved = this.deps.library().saveWorkflowDraft(Buffer.from(JSON.stringify(workflow.definition)));
      target = { kind: 'workflow', id: saved.id };
      action = 'builder-workflow';
      prepared = this.deps.proposals.stage(action, proposal, { digest, guard, settle,
        plan: { route: '', label: saved.id, prefill: { workflowId: saved.id } },
        settled: () => {
          const current = this.deps.library().workflow(saved.id);
          return current && workflowDigest(current) === this.submittedWorkflowDigest(id) && this.deps.workflowStore().approved(current)
            ? 'applied' : undefined;
        } });
    } else if (record.kind === 'skill' && record.base) {
      // A checked revision in the existing revision panel, approved or discarded there.
      const library = this.deps.library();
      const revision = library.reviseSkill(record.base);
      const source = text(this.deps.store.files(record.id).get('SKILL.md'))!;
      const saved = library.editSkillRevision(record.base, revision.revision, 'save', revision.digest, source)!;
      const checked = library.editSkillRevision(record.base, revision.revision, 'check', saved.digest, undefined)!;
      const name = record.base;
      target = { kind: 'skill-revision', name, revision: checked.revision };
      action = 'builder-skill-revision';
      prepared = this.deps.proposals.stage(action, proposal, { digest, guard, settle,
        plan: { route: '', label: name, prefill: { name, revision: checked.revision } },
        settled: () => {
          const state = this.revisionState(name, checked.revision);
          return state === 'installed' || state === 'previous' ? 'applied' : state === 'discarded' || state === undefined ? 'owner_cancelled' : undefined;
        } });
    } else if (record.kind === 'skill') {
      // The owner reviews the staged package and presses Install, which is the existing Skills → Import (ZIP) operation.
      const files = this.deps.store.files(record.id);
      const bytes = Buffer.from(zipSync(Object.fromEntries([...files].map(([path, data]) => [path, data]))));
      target = { kind: 'skill-install', name: record.name };
      action = 'builder-skill';
      prepared = this.deps.proposals.stage(action, proposal, { digest, guard, settle,
        plan: { route: '/api/capabilities/skills/zip', label: record.name, prefill: this.skillReview(record, files),
          artifact: { name: `OEP builder · ${record.name}.zip`, bytes, digest: sha256(bytes) }, check: guard } });
    } else {
      // The existing Application install consent dialog, opened with the packed build.
      const packed = packPlugin(this.deps.store.folder(record.id));
      target = { kind: 'application-install', id: packed.manifest.id, packageDigest: packed.digest };
      action = 'builder-application';
      prepared = this.deps.proposals.stage(action, proposal, { digest, guard, settle,
        plan: { route: '/api/applications/install', label: packed.manifest.id, prefill: { plugin: packed.manifest.id, proof },
          artifact: { name: packed.manifest.id + '.oepapp', bytes: Buffer.from(packed.bytes), digest: packed.digest } } });
    }
    if (!('requestId' in prepared)) throw new BuildError(prepared.code);
    this.deps.store.update(record.id, context.owner, current => ({ ...current, state: 'submitted',
      submission: { digest: current.digest, proofDigest: proof.proofDigest, requestId: prepared.requestId, at: Date.now(), target } }));
    return { kind: 'proposal', state: prepared.state, requestId: prepared.requestId, action, reviewTarget: reviewTargets[action],
      expiresAt: prepared.expiresAt, build: record.id, proofDigest: proof.proofDigest, target,
      message: 'Submitted for owner review. Only the owner can approve it on the local OEP screen.' };
  }

  /** Owner UI: proof for the Workflow review panel, when a builder submission produced this draft. */
  proofForWorkflow(workflowId: string) {
    for (const record of this.deps.store.list()) {
      if (record.kind === 'workflow' && record.submission?.target.kind === 'workflow' && record.submission.target.id === workflowId &&
          record.submission.digest === record.digest) return this.proof(record);
    }
  }

  /**
   * The conversation attachments that the passing trial of a Workflow draft used for its upload parameters, so the owner's
   * run form starts with the same files (owner decision 2026-12-02). Only a build whose current files are this draft counts.
   */
  trialFiles(workflowId: string) {
    const current = this.deps.library().workflow(workflowId);
    if (!current) return;
    for (const record of this.deps.store.list()) {
      if (record.kind !== 'workflow' || record.workflowId !== workflowId || !record.owner.session) continue;
      const trial = record.trials.findLast(item => item.digest === record.digest && item.result === 'pass');
      if (!trial?.files?.length) continue;
      try {
        if (workflowDigest(this.workflowFor(record)) !== workflowDigest(current)) continue;
      } catch { continue; }
      return { session: record.owner.session, files: trial.files };
    }
  }

  proofForSkillRevision(name: string, revision: number) {
    for (const record of this.deps.store.list()) {
      const target = record.submission?.target;
      if (target?.kind === 'skill-revision' && target.name === name && target.revision === revision && record.submission!.digest === record.digest) {
        return this.proof(record);
      }
    }
  }
}

/** The model-facing text of a Workflow definition error: the place and the exact reason when there is one. */
function definitionMessage(error: HttpError) {
  const { code, params } = error.detail;
  const at = params?.at === undefined ? '' : String(params.at);
  if (code === 'workflow-definition-invalid') {
    return `Invalid Workflow definition at ${at}` + (typeof params?.reason === 'string' ? `: ${params.reason}` : '.');
  }
  if (code === 'workflow-capability-unavailable') return `Step ${at} uses a capability OEP does not offer. Use one from oep_capability_catalog.`;
  return error.detail.text;
}

export function staticPython(files: Map<string, string>): Finding[] {
  try {
    const output = execFileSync(process.env.OEP_PYTHON || 'python', ['-I', '-B', atRepo('workers/builder/static_check.py')], {
      input: JSON.stringify({ files: Object.fromEntries(files) }), encoding: 'utf8', windowsHide: true, timeout: 30_000,
      maxBuffer: 4 * 1024 * 1024, env: { SystemRoot: process.env.SystemRoot, PATH: process.env.PATH } });
    return (JSON.parse(output) as { findings: Finding[] }).findings;
  } catch { return [finding('static.python.unavailable', 'The Python static check could not run.')]; }
}

// Short descriptions for the catalog the agent reads. Inputs mirror the capability table in workflow-definition.ts.
const capabilityDescriptions: Record<string, { effect: string; inputs: string; returns: string }> = {
  [targets.value]: { effect: 'read', inputs: 'value', returns: 'the value' },
  [targets.read]: { effect: 'read', inputs: 'name | attachment | reference (+ offset, length, page)', returns: 'file text or base64 with sha256' },
  [targets.write]: { effect: 'write (planned in preview)', inputs: 'name (lowercase file name), content (UTF-8 text up to 64 KiB)', returns: '{name, bytes, sha256}' },
  [targets.skill]: { effect: 'read', inputs: 'name of a Skill enabled for the assistant', returns: '{instructions}' },
  [targets.model]: { effect: 'model', inputs: 'prompt (fixed text up to 4000 chars), input (data)', returns: '{text}' },
  [targets.python]: { effect: 'write (sandbox; outputs planned in preview)', inputs: 'request: {workspace: "workflow", script: fixed Python}, arguments',
    returns: '{exit_code, output, data, files}' },
  [targets.checkpoint]: { effect: 'read', inputs: 'form fields for the owner (owner-run Workflows only)', returns: 'the owner answer' },
  [targets.ocr]: { effect: 'read', inputs: 'file (upload parameter: png, jpg, jpeg, pdf), language?, engine? (auto | local | model)',
    returns: '{kind, pages: [{page, status, lines: [{text, box}]}], text, engines, warnings}' },
  [targets.fields]: { effect: 'model (low-confidence fields pause at a confirmation form; owner runs only)',
    inputs: 'ocr (OCR step), fields (fixed: [{name, type, example, label?, labels?, options?, required?}]), threshold?, use_model?',
    returns: '{fields: [{name, value, confidence, source, page, box}], values, review, csv, json}' },
  [targets.web]: { effect: 'external; write when it fills or clicks (runs in a real run, planned in a preview)',
    inputs: 'actions (fixed, any http or https site), values?, consent? (false skips), session? (fixed {profile: "signed-in", ' +
      'identity_origins, headless, action_timeout_seconds}: sign in like the hand-built sales-orders Workflow); optional "web": {"origins": [...]} lists the sites',
    returns: '{tables, pages, finalUrl, blocked}' },
  [salesWorkbookTarget]: { effect: 'write (new XLSX), checkpoint required',
    inputs: 'mapping (.xlsx upload), settings ({date_from, date_to, usd, twd}), browser (full browser step result), table (fixed), sample (synthetic preview rows), approved (checkpoint), folder? (absolute output folder)',
    returns: '{written, previewSample, counts, grandTotal, currency, checks, classification, name?, sha256?}' },
  [officeTargets.excelRead]: { effect: 'read', inputs: 'request {path (absolute local path), sheet, range, recalculate?}', returns: '{values}' },
  [officeTargets.excelWrite]: { effect: 'write (backup saved beside the workbook)',
    inputs: 'request {path (absolute local path), sheet, range, values, recalculate?}, consent? (false skips)', returns: '{backup, sha256}' },
  [officeTargets.word]: { effect: 'read or create output file',
    inputs: 'request {path (absolute local path), fields?, output?}', returns: 'text and tables, or output name and hash' },
  [officeTargets.outlook]: { effect: 'create draft (never sent)',
    inputs: 'request {recipients, subject, body, attachments? [{path (absolute local path)}]}, consent? (false skips)',
    returns: '{entryId}' },
};

export { BuildError, buildName };
