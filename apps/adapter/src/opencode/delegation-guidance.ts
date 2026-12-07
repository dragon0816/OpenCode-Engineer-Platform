import { helpers, type Provider } from '../runs/external-ledger.ts';
import type { HelperStatus } from '../runs/external-cli.ts';

/**
 * Words that ask for delegation itself: another agent, a sub agent, handing work over. Narrower than the delegation tool
 * group's triggers, which also react to a helper's name, so the notes below are added only when the owner asks for
 * delegation (owner decision 2026-12-07: a refusal says why and how to fix it instead of "no such tool").
 */
export const delegationRequest = /delegat|orchestrat|multi-?agent|sub[- ]?agents?|other (?:assistants?|agents?)|交辦|委派|分派|分工|子智能體|子代理(?!商)|多智能體|多個智能體|其他智能體/i;

/** Owner's words ask for delegation. */
export const asksForDelegation = (text: string) => delegationRequest.test(text);

/**
 * Turn-only note for a folder-bound Gateway assistant whose orchestration the owner turned off. Sent only when the
 * owner's message asks for delegation, so a plain turn's prompt is unchanged.
 */
export const orchestrationOffNote = 'OEP note: the owner asks for delegation, but orchestration is turned off for this assistant, ' +
  'so it has no delegation tools. Never answer that a tool does not exist. Say in plain words that the owner can turn on ' +
  '"Orchestrate other assistants in its project" (「在專案中協調其他智能體」) in this assistant\'s settings, Triggers tab ' +
  '(「觸發」), and send the request again. You may also do the work yourself.';

/**
 * Turn-only note for a Gateway assistant without a project folder: OEP delegates only within a project folder, so the fix
 * is to bind one. Sent only when the owner's message asks for delegation.
 */
export const noProjectFolderNote = 'OEP note: the owner asks for delegation, but this assistant has no project folder, and ' +
  'OEP hands work to other assistants or helpers only within a project folder. Never answer that a tool does not exist. ' +
  'Say in plain words that the owner can choose a folder in this assistant\'s settings, Project folder tab (「專案資料夾」), ' +
  'and send the request again. You may also do the work yourself.';

/** Why an external helper's conversation cannot lead to delegation even after switching back to LLM Gateway. */
export type ExternalDelegationBlock = 'orchestration-off' | 'no-project-folder';

/**
 * Note appended to an external helper's prompt when the owner asks it for delegation: OEP hands work to other agents
 * only from Gateway conversations of a folder-bound assistant whose orchestration is on, so the note names every step.
 */
export function externalDelegationNote(provider: Provider, block?: ExternalDelegationBlock) {
  const extra = block === 'orchestration-off'
    ? ' Orchestration is also turned off for this assistant: turn on "Orchestrate other assistants in its project" ' +
      '(「在專案中協調其他智能體」) in its settings, Triggers tab (「觸發」), as well.'
    : block === 'no-project-folder'
      ? ' This assistant also has no project folder: choose one in its settings, Project folder tab (「專案資料夾」), as well.'
      : '';
  return `\n\nOEP note: this conversation runs on ${helpers[provider].name}. From here OEP cannot hand work to another ` +
    'assistant or helper. If the owner asks for another agent or a sub agent, say so plainly, and that the fix is to switch ' +
    'this conversation\'s model back to LLM Gateway in the model picker under the message box and ask again: the project ' +
    'assistant then delegates to a ready helper such as Codex or Claude Code.' + extra + ' You may also do the work yourself here.';
}

export type HelperBlock = 'read-only-folder' | 'not-checked' | 'not-installed' | 'not-signed-in' | 'turned-off';

/** Why a standing helper cannot take a project delegation, or undefined when it can. */
export function helperBlock(writable: boolean, enabled: boolean, status: HelperStatus | undefined): HelperBlock | undefined {
  if (!writable) return 'read-only-folder';
  if (!status || status.installation === 'unknown') return 'not-checked';
  if (status.installation !== 'detected') return 'not-installed';
  if (status.login !== 'signedIn') return 'not-signed-in';
  if (!enabled) return 'turned-off';
}

/** The plain-words fix for a blocked helper, given to the orchestrator with the listing or the refused delegation. */
export function helperFix(provider: Provider, block: HelperBlock) {
  const name = helpers[provider].name;
  const providers = 'Settings > LLM Provider (「模型提供者」)';
  const recheck = 'Recheck all (「全部重新檢查」)';
  switch (block) {
    case 'read-only-folder': return `This project folder is read-only for its assistants, so ${name}'s changes could not be ` +
      'applied. Give an assistant of this folder write access in its Project folder tab, then ask again.';
    case 'not-checked': return `OEP has not checked ${name} yet. Press ${recheck} in ${providers}, then ask again.`;
    case 'not-installed': return `${name} is not installed on this computer, or OEP cannot run it. Install it, then press ${recheck} in ${providers}.`;
    case 'not-signed-in': return `${name} is installed but not signed in. Sign in from ${providers}, then ask again.`;
    case 'turned-off': return `${name} is turned off. Enable it in ${providers}, then ask again.`;
  }
}
