import type { RunRecord, WorkflowRound } from '../../../../packages/contracts/src/run.ts';
import { describeTurnError, webMessage, type WebMessageCode } from '../http/messages.ts';

const stages: Record<WorkflowRound['stage'], WebMessageCode> = {
  check: 'workflow-round-check', trial: 'workflow-round-trial', assembly: 'workflow-round-assembly',
  coding: 'workflow-round-coding', draft: 'workflow-round-draft', submit: 'workflow-round-submit', patch: 'workflow-round-patch',
  execution: 'workflow-round-trial', // Execution can update the final result after the coding step has passed its checks.
};
const results: Record<WorkflowRound['result'], WebMessageCode> = {
  pass: 'workflow-round-passed', fail: 'workflow-round-failed', waiting: 'workflow-round-waiting', exhausted: 'workflow-repairs-exhausted',
};
const checks = new Map<string, WebMessageCode>([
  ['static.json', 'workflow-round-json'], ['workflow.missing', 'workflow-round-missing'],
  ['workflow.identity', 'workflow-round-identity'], ['workflow.capability', 'workflow-round-capability'],
  ['workflow.fixed-code', 'workflow-round-fixed-code'], ['static.secret', 'workflow-round-secret'],
  ['static.python.syntax', 'workflow-round-python'], ['static.python.unavailable', 'workflow-round-python-unavailable'],
  ['static.python.import', 'workflow-round-python-import'], ['static.python.process', 'workflow-round-python-process'],
  ['static.python.dynamic', 'workflow-round-python-dynamic'], ['static.encoding', 'workflow-round-encoding'],
  ['workflow.approved', 'workflow-round-approved'], ['workflow.disabled', 'workflow-round-disabled'],
  ['build-check-required', 'workflow-round-check-required'], ['build-trial-required', 'workflow-round-trial-required'],
  ['build-patch-invalid', 'workflow-round-invalid-patch'], ['build-attachment-missing', 'workflow-round-missing-inputs'],
  ['build-secret', 'workflow-round-secret'], ['build-workflow-missing', 'workflow-round-missing'],
  ['expected-output', 'workflow-round-expected-output'], ['missing-inputs', 'workflow-round-missing-inputs'],
  ['workflow-check-failed', 'workflow-check-failed'], ['workflow-budget-models', 'workflow-budget-models'],
  ['workflow-budget-data', 'workflow-budget-data'], ['workflow-budget-time', 'workflow-budget-time'],
  ['workflow-model-failed', 'workflow-model-failed'],
  ['workflow-repairs-exhausted', 'workflow-repairs-exhausted'],
  ['test-suite', 'workflow-round-test-suite'], ['coding-error', 'workflow-round-coding-error'],
  ['cancelled', 'workflow-round-cancelled'],
]);

export type WorkflowConclusion = { at: number; final?: true; messages: ReturnType<typeof webMessage>[] };

export function workflowRoundIssue(value: unknown) {
  return typeof value === 'string' && checks.has(value) ? value : undefined;
}

function reason(round: WorkflowRound) {
  if (round.issue === 'selected-test' && round.step !== undefined) return webMessage('workflow-round-selected-test', { step: round.step });
  if (round.stage === 'check' && round.step !== undefined) return webMessage('workflow-round-validation-step', { step: round.step });
  if (round.stage === 'trial' && round.step !== undefined) return webMessage('workflow-round-trial-step', { step: round.step });
  const fallback = round.stage === 'check' ? 'workflow-round-definition' : 'workflow-round-tool-error';
  return webMessage(checks.get(round.issue ?? '') ?? fallback);
}

/** Project durable tool outcomes into localized transcript lines. A draft edit invalidates its previous outcome. */
export function workflowConclusions(run: RunRecord): WorkflowConclusion[] {
  const lines: WorkflowConclusion[] = [];
  const latest = new Map<string, NonNullable<RunRecord['workflowRounds']>[number]>();
  for (const round of run.workflowRounds ?? []) {
    // Move this group to the end so the most recent outstanding result can explain a stop.
    latest.delete(round.group);
    latest.set(round.group, round);
    if (round.stage === 'execution' || (round.stage === 'draft' || round.stage === 'submit') && round.result === 'pass') continue;
    lines.push({ at: round.at, messages: [webMessage('workflow-round-number', { round: lines.length + 1 }),
      webMessage(stages[round.stage]), webMessage(results[round.result]), ...(round.result === 'pass' ? [] : [reason(round)])] });
  }
  if (!latest.size || !['verified', 'failed', 'cancelled'].includes(run.state)) return lines;
  const outcomes = [...latest.values()];
  const last = outcomes.at(-1)!;
  const failed = outcomes.findLast(round => round.result !== 'pass' || round.stage === 'draft');
  let messages;
  if (run.state === 'cancelled') {
    messages = [webMessage('workflow-final-cancelled')];
  } else if (failed?.result === 'exhausted' || failed?.issue === 'workflow-repairs-exhausted') {
    const lastTest = run.workflowRounds?.findLast(round => round.group === failed.group && round.result === 'exhausted');
    messages = [webMessage('workflow-final-stopped'), webMessage('workflow-repairs-exhausted'),
      ...(lastTest ? [reason(lastTest)] : []), webMessage('workflow-final-retry-tests')];
  } else if (run.state === 'failed') {
    messages = [webMessage('workflow-final-stopped'), describeTurnError(run.errors.at(-1) ?? 'turn-failed'), webMessage('workflow-final-retry')];
  } else if (failed?.stage === 'draft' && failed.result === 'pass') {
    messages = [webMessage('workflow-final-unchecked')];
  } else if (failed) {
    messages = [webMessage('workflow-final-stopped'), reason(failed),
      webMessage(failed.result === 'waiting' ? 'workflow-final-provide-inputs' : 'workflow-final-retry')];
  } else if (last.stage === 'submit') {
    messages = [webMessage('workflow-final-submitted')];
  } else if (last.stage === 'check') {
    messages = [webMessage('workflow-final-checked')];
  } else if (last.stage === 'coding') {
    messages = [webMessage('workflow-final-tested')];
  } else {
    messages = [webMessage('workflow-final-trialed')];
  }
  lines.push({ at: run.finishedAt ?? last.at, final: true, messages });
  return lines;
}
