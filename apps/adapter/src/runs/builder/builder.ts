// Capability builder service: the built-in agent drafts, checks, trials and submits Workflows, Skills and plugins.
// It reuses the existing flows: Workflow drafts and owner preview + approval, Skill import and revision approval,
// and the plugin package validator plus the plugin install consent screen. Nothing here approves, installs or grants.
import { createHash } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { atRepo } from '../../../../launcher/src/paths.ts';
import { detect } from '../../../../../scripts/phase0/secret-scan.mjs';
import { packPlugin } from '../../../../../scripts/plugins/package.mjs';
import { HttpError } from '../../http/errors.ts';
import { brokerToolNames } from '../../opencode/permissions.ts';
import { objectRecord } from '../../opencode/tool-transport.ts';
import { PluginError } from '../../plugins/zip.ts';
import type { PluginRegistry } from '../../plugins/registry.ts';
import { parseSkill, readWorkflow, type CapabilityLibrary } from '../capability-library.ts';
import type { Proposals, ProposalOrigin } from '../proposals.ts';
import type { PythonSandbox } from '../python-sandbox.ts';
// Same per-call cap as oep_python from chat (kept here to avoid an import cycle with build-tools.ts).
const sandboxChatSeconds = 75;
import { checkWorkflow, targets, workflowDigest } from '../workflow-definition.ts';
import type { WorkflowService } from '../workflow-service.ts';
import type { WorkflowStore } from '../workflow-store.ts';
import { BuildError, buildName, BuildStore, type BuildKind, type BuildOwner, type BuildRecord, type Finding,
  type Submission, type TrialRecord } from './build-store.ts';

export const workflowFile = 'workflow.json';
const sha256 = (bytes: Uint8Array | string) => createHash('sha256').update(bytes).digest('hex');
const decoder = new TextDecoder('utf-8', { fatal: true });
const text = (bytes: Uint8Array | undefined) => {
  if (!bytes) return undefined;
  try { return decoder.decode(bytes); } catch { return undefined; }
};
const finding = (id: string, message: string, file?: string, line?: number): Finding =>
  ({ id, severity: 'error', message, ...(file && { file }), ...(line && { line }) });

export type BuilderContext = { owner: BuildOwner; origin: ProposalOrigin; model: string; signal: AbortSignal; current: () => void };
type Dependencies = {
  store: BuildStore; library: () => CapabilityLibrary; workflowStore: () => WorkflowStore; workflows?: WorkflowService;
  sandbox?: PythonSandbox; environment: (owner: BuildOwner) => string; proposals: Proposals; plugins?: PluginRegistry;
  workflowsEnabled: () => boolean; redact: (text: string) => string;
};
type WorkflowStaged = { build: string; workflowId: string; digest: string };
type SkillInstallStaged = { build: string; name: string; digest: string };
type SkillRevisionStaged = { build: string; name: string; revision: number; digest: string };
type PluginStaged = { build: string; packageDigest: string; digest: string };

export class Builder {
  private readonly deps: Dependencies;

  constructor(deps: Dependencies) {
    this.deps = deps;
    const { proposals } = deps;
    // Workflows: the owner previews and approves in the existing Workflow panel. Approval binds the draft's digest.
    proposals.register<WorkflowStaged>({ action: 'builder.workflow', reviewTarget: 'workflow-review', ttlMs: 24 * 60 * 60_000,
      open: staged => ({ workflowId: staged.workflowId, proof: this.proofFor(staged.build) }),
      outcome: staged => {
        const workflow = this.deps.library().workflow(staged.workflowId);
        if (!workflow || workflowDigest(workflow) !== this.submittedWorkflowDigest(staged.build)) return 'pending';
        if (!this.deps.workflowStore().approved(workflow)) return 'pending';
        this.settle(staged.build, staged.digest, 'approved');
        return 'applied';
      } });
    // New Skills: the owner reviews the staged package and presses Import, the same operation as Skills → Import.
    proposals.register<SkillInstallStaged>({ action: 'builder.skill-install', reviewTarget: 'skill-install', ttlMs: 24 * 60 * 60_000,
      open: staged => this.skillReview(staged),
      apply: staged => {
        const record = this.current(staged.build, staged.digest);
        const files = this.deps.store.files(record.id);
        if (parseSkill(files).name !== staged.name) throw new HttpError(409, 'proposal-conflict');
        this.deps.library().install(files, 'OEP builder · ' + staged.name);
        this.settle(staged.build, staged.digest, 'approved');
        return { name: staged.name };
      } });
    // Skill edits: a checked revision in the existing revision panel, approved there.
    proposals.register<SkillRevisionStaged>({ action: 'builder.skill-revision', reviewTarget: 'skill-revision', ttlMs: 24 * 60 * 60_000,
      open: staged => ({ name: staged.name, revision: staged.revision, proof: this.proofFor(staged.build) }),
      outcome: staged => {
        const state = this.revisionState(staged.name, staged.revision);
        if (state === 'installed' || state === 'previous') { this.settle(staged.build, staged.digest, 'approved'); return 'applied'; }
        if (state === 'discarded' || state === undefined) { this.settle(staged.build, staged.digest, 'declined'); return 'declined'; }
        return 'pending';
      } });
    // Plugins: the existing install consent screen, opened with the packed build.
    proposals.register<PluginStaged>({ action: 'builder.plugin-install', reviewTarget: 'plugin-install', ttlMs: 24 * 60 * 60_000,
      open: (staged, owner) => {
        const record = this.current(staged.build, staged.digest);
        if (!this.deps.plugins) throw new HttpError(503, 'proposal-missing');
        const packed = packPlugin(this.deps.store.folder(record.id));
        if (packed.digest !== staged.packageDigest) throw new HttpError(409, 'proposal-conflict');
        return { preview: this.deps.plugins.preview(packed.bytes, owner), proof: this.proofFor(staged.build) };
      },
      outcome: staged => {
        const installed = this.deps.plugins?.list().some(plugin => (plugin as { digest?: string }).digest === staged.packageDigest);
        if (installed) { this.settle(staged.build, staged.digest, 'approved'); return 'applied'; }
        return 'pending';
      } });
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

  private current(id: string, digest: string) {
    let record: BuildRecord;
    try { record = this.deps.store.get(id); }
    catch { throw new HttpError(409, 'proposal-conflict'); }
    if (record.digest !== digest || record.state !== 'submitted' || record.submission?.digest !== digest) {
      throw new HttpError(409, 'proposal-conflict');
    }
    return record;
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
    return { workflows: workflows.slice(0, 100), skills: skills.slice(0, 100), capabilities, builds: builds.slice(0, 20),
      workflowsEnabled: this.deps.workflowsEnabled() };
  }

  private workflowTargets() {
    const allowed = new Set<string>([targets.value, targets.read, targets.write, targets.skill, targets.model, targets.python, targets.checkpoint]);
    return Object.entries(capabilityDescriptions).filter(([target]) => allowed.has(target))
      .map(([target, description]) => ({ target, ...description }));
  }

  status(record: BuildRecord) {
    const proposal = record.submission ? this.deps.proposals.status(record.submission.requestId, record.owner.session) : undefined;
    return { build: record.id, kind: record.kind, name: record.name, state: record.state, digest: record.digest,
      ...(record.workflowId && { workflowId: record.workflowId }), ...(record.base && { revises: record.base }),
      check: record.check?.digest === record.digest ? record.check.result : 'not-run',
      trials: record.trials.filter(trial => trial.digest === record.digest).map(({ case: name, result }) => ({ case: name, result })),
      ...(record.submission && { submission: { target: record.submission.target, review: proposal?.state ?? 'request_expired' } }) };
  }

  statuses(owner: BuildOwner, id?: string) {
    return id ? this.status(this.deps.store.get(id, owner)) : { builds: this.deps.store.list(owner).map(record => this.status(record)) };
  }

  write(context: BuilderContext, args: { build?: string; kind?: BuildKind; name?: string; revise?: string; path: string;
    content?: string; delete?: boolean }) {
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
    if (args.content !== undefined && this.deps.redact(args.content) !== args.content) throw new BuildError('build-secret');
    record = store.write(record.id, context.owner, args.path, args.delete ? null : Buffer.from(args.content ?? '', 'utf8'));
    // A Workflow the owner already approved keeps its approved version; further edits go to the next patch version.
    if (record.kind === 'workflow' && record.workflowId) {
      const existing = this.deps.library().workflow(record.workflowId);
      if (existing && this.deps.workflowStore().approved(existing)) {
        const [family, version] = record.workflowId.split('@');
        const [major, minor, patch] = version.split('.').map(Number);
        record = store.update(record.id, context.owner, current => ({ ...current, workflowId: `${family}@${major}.${minor}.${patch + 1}` }));
      }
    }
    return { ...this.status(record), files: [...store.files(record.id)].map(([path, data]) => ({ path, bytes: data.length })) };
  }

  private workflowFor(record: BuildRecord) {
    const files = this.deps.store.files(record.id);
    const source = text(files.get(workflowFile));
    if (!source) throw new BuildError('build-workflow-missing');
    return readWorkflow(Buffer.from(source));
  }

  check(context: BuilderContext, id: string) {
    const record = this.deps.store.get(id, context.owner);
    const files = this.deps.store.files(record.id);
    const findings: Finding[] = [];
    for (const [path, data] of files) {
      const content = text(data);
      if (content === undefined) { findings.push(finding('static.encoding', 'Files must be UTF-8 text.', path)); continue; }
      const hits = detect(content);
      if (hits.length || this.deps.redact(content) !== content) findings.push(finding('static.secret', 'Remove credentials or secrets: ' + (hits.join(', ') || 'configured secret'), path));
    }
    const python = new Map([...files].filter(([path]) => path.endsWith('.py')).map(([path, data]) => [path, text(data) ?? '']));
    try {
      if (record.kind === 'workflow') this.checkWorkflowBuild(record, files, findings, python);
      else if (record.kind === 'skill') this.checkSkillBuild(record, files, findings);
      else this.checkPluginBuild(record, findings);
    } catch (error) {
      findings.push(finding('static.format', error instanceof HttpError ? error.detail.text : error instanceof PluginError
        ? 'Plugin package check failed: ' + error.code : 'The draft could not be read.'));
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
    const workflow = this.workflowFor(record);
    if (workflow.id !== record.workflowId) {
      findings.push(finding('workflow.identity', `Set metadata.identity to ${record.workflowId}.`, workflowFile));
    }
    const checked = checkWorkflow(workflow);
    const allowed = new Set(this.workflowTargets().map(({ target }) => target));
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
        if (!known.has(match[0]) && !/^oep_(?:logkit|plugin)$/.test(match[0])) {
          findings.push(finding('skill.tool', `${match[0]} is not an OEP tool.`, path));
        }
      }
    }
  }

  private checkPluginBuild(record: BuildRecord, findings: Finding[]) {
    const packed = packPlugin(this.deps.store.folder(record.id));
    if (packed.manifest.id.split('.').pop() !== record.name.replaceAll('-', '_') && !packed.manifest.id.endsWith(record.name)) {
      findings.push(finding('plugin.id', `Use a manifest id that ends with ${record.name}.`, 'manifest.json'));
    }
  }

  async trial(context: BuilderContext, args: { build: string; case: string; parameters?: Record<string, unknown>;
    inputs?: { name: string; content: string }[]; expect?: string }) {
    const record = this.deps.store.get(args.build, context.owner);
    if (record.check?.digest !== record.digest || record.check.result !== 'pass') throw new BuildError('build-check-required');
    const inputs = (args.inputs ?? []).map(({ name, content }) => ({ name, data: Buffer.from(content, 'utf8') }));
    let trial: TrialRecord;
    if (record.kind === 'workflow') {
      if (!this.deps.workflows) throw new BuildError('workflows-disabled');
      const workflow = this.workflowFor(record);
      const saved = this.deps.library().saveWorkflowDraft(Buffer.from(JSON.stringify(workflow.definition)));
      const job = this.deps.workflows.start(saved, 'preview', args.parameters ?? {}, undefined, {
        assistant: context.owner.agent, model: context.model, signal: context.signal,
        current: () => { context.current(); return true; } }, 'chat');
      const run = await job.done;
      const outputs = JSON.stringify(run.outputs ?? null);
      const passed = run.status === 'succeeded' && (!args.expect || outputs.includes(args.expect));
      trial = { case: args.case, digest: record.digest, kind: 'workflow-preview', at: Date.now(), result: passed ? 'pass' : 'fail',
        inputs: [{ name: 'parameters', sha256: sha256(JSON.stringify(args.parameters ?? {})) }], run: run.id, status: run.status,
        log: run.log.map(({ step, target, state }) => ({ step, target, state })), outputs: [{ name: 'outputs', sha256: sha256(outputs), bytes: outputs.length }],
        ...(run.error && { error: run.error }), ...(args.expect && { expected: args.expect }) };
    } else {
      const files = this.deps.store.files(record.id);
      const tests = [...files.keys()].filter(path => /^tests\/test_[a-z\d_]+\.py$/.test(path)).sort();
      if (!tests.length) {
        // Without tests, a Skill or plugin trial confirms the checked draft and records that nothing ran.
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
    return { build: record.id, case: trial.case, result: trial.result, status: trial.status, ...(trial.log && { log: trial.log }),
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

  private skillReview(staged: SkillInstallStaged) {
    const record = this.current(staged.build, staged.digest);
    const files = this.deps.store.files(record.id);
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
    record = this.deps.store.update(record.id, context.owner, current => ({ ...current, summary: args.summary, notCovered: args.notCovered ?? [] }));
    const proof = this.proof(record);
    let target: Submission['target'];
    let prepared;
    const summary = { kind: record.kind, name: record.name, checks: record.check!.result, trials: proof.trials.length };
    if (record.kind === 'workflow') {
      const workflow = this.workflowFor(record);
      const saved = this.deps.library().saveWorkflowDraft(Buffer.from(JSON.stringify(workflow.definition)));
      target = { kind: 'workflow', id: saved.id };
      prepared = this.deps.proposals.prepare<WorkflowStaged>('builder.workflow', context.origin,
        { sourceType: 'builder-workflow', digest: record.digest, summary: { ...summary, workflowId: saved.id },
          staged: { build: record.id, workflowId: saved.id, digest: record.digest } });
    } else if (record.kind === 'skill' && record.base) {
      const library = this.deps.library();
      const revision = library.reviseSkill(record.base);
      const source = text(this.deps.store.files(record.id).get('SKILL.md'))!;
      const saved = library.editSkillRevision(record.base, revision.revision, 'save', revision.digest, source)!;
      const checked = library.editSkillRevision(record.base, revision.revision, 'check', saved.digest, undefined)!;
      target = { kind: 'skill-revision', name: record.base, revision: checked.revision };
      prepared = this.deps.proposals.prepare<SkillRevisionStaged>('builder.skill-revision', context.origin,
        { sourceType: 'builder-skill', digest: record.digest, summary: { ...summary, revision: checked.revision },
          staged: { build: record.id, name: record.base, revision: checked.revision, digest: record.digest } });
    } else if (record.kind === 'skill') {
      target = { kind: 'skill-install', name: record.name };
      prepared = this.deps.proposals.prepare<SkillInstallStaged>('builder.skill-install', context.origin,
        { sourceType: 'builder-skill', digest: record.digest, summary, staged: { build: record.id, name: record.name, digest: record.digest } });
    } else {
      const packed = packPlugin(this.deps.store.folder(record.id));
      target = { kind: 'plugin-install', id: packed.manifest.id, packageDigest: packed.digest };
      prepared = this.deps.proposals.prepare<PluginStaged>('builder.plugin-install', context.origin,
        { sourceType: 'builder-plugin', digest: record.digest, summary: { ...summary, plugin: packed.manifest.id },
          staged: { build: record.id, packageDigest: packed.digest, digest: record.digest } });
    }
    this.deps.store.update(record.id, context.owner, current => ({ ...current, state: 'submitted',
      submission: { digest: current.digest, proofDigest: proof.proofDigest, requestId: prepared.requestId, at: Date.now(), target } }));
    return { ...prepared, build: record.id, proofDigest: proof.proofDigest, target,
      message: 'Submitted for owner review. Only the owner can approve it on the local OEP screen.' };
  }

  /** Owner UI: proof for the Workflow review panel, when a builder submission produced this draft. */
  proofForWorkflow(workflowId: string) {
    for (const record of this.deps.store.list()) {
      if (record.kind === 'workflow' && record.submission?.target.kind === 'workflow' && record.submission.target.id === workflowId &&
          record.submission.digest === record.digest) return this.proof(record);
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
};

export { BuildError, buildName };
