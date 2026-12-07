import { canonical, sha256 } from '../../../../packages/knowledge/src/snapshot.ts';
import type { Turn } from '../http/chat.ts';
import type { AttachmentService } from './attachments.ts';
import { DelegationError } from './delegation-ledger.ts';
import { helpers, type Provider, type Snapshot, type SnapshotFile } from './external-ledger.ts';
import { blockedExternalName, blockedExternalText, collectExternalReferences, externalExtension, maxExternalInput } from './external-sources.ts';
import type { LocalReferences } from './local-references.ts';
import type { WebSession, WebStore } from './web-store.ts';
import type { ExternalTiming } from './external-timing.ts';
import { defaultDocumentRoot, reservedDocumentPath } from './project-document-paths.ts';

export async function externalTurnSnapshot(ledger: WebStore, store: WebStore, session: WebSession, provider: Provider,
  input: Turn, reply: { id: string; text: string } | undefined, attachments: AttachmentService, directory: string,
  signal: AbortSignal, references?: LocalReferences, timing?: ExternalTiming, includeContent = true,
  projectDelegation?: () => boolean): Promise<Snapshot> {
  const original = store.sessionOwner(session);
  const validSource = (agent: string) => projectDelegation ? original?.origin === 'delegation' && projectDelegation() :
    ledger.conversationModel(session, agent).provider === provider;
  if (!original || !validSource(original.agentID)) throw new DelegationError('external-settings-changed');
  if (!ledger.external.settings(provider).enabled) throw new DelegationError('external-disabled');
  if (input.workbook) throw new DelegationError('external-workbook-unavailable');
  const folders = ledger.assistantProjects;
  const binding = original.origin === 'web' || projectDelegation ? folders?.get(original.agentID) : undefined;
  if (projectDelegation && !binding) throw new DelegationError('external-changed');
  // The owner's own rule (2026-12-07): a project marked 機密專案 is never processed by an external helper, whatever the
  // turn came from (web, Telegram, a workflow, a delegation or a resend), so the assistant's folder decides it.
  if (folders?.get(original.agentID)?.classification === 'confidential') throw new DelegationError('external-project-confidential');
  const paths = input.projectFiles ?? [];
  if (paths.length && !binding) throw new DelegationError('external-provenance-missing');
  if (paths.some(path => reservedDocumentPath(path, binding?.documentRoots) || path.split('/').some(part => blockedExternalName.test(part)))) {
    throw new DelegationError('external-secret', 'project file');
  }
  const owner = original;
  const selection = projectDelegation ? ledger.assistantHelperModel(owner.agentID, provider) : ledger.conversationModel(session, owner.agentID);
  const modelSelection = selection?.model ? selection : undefined;
  const settings = ledger.external.settings(provider);
  const policy = ledger.external.policy();
  if (!settings.enabled) throw new DelegationError('external-disabled');
  const target = helpers[provider].id;
  const workspaceLabel = ledger.external.workspace(owner.workspaceID) ?? 'unclassified';
  // Classification labels no longer stop work from reaching a helper (DECISIONS 2026-11-30); only secrets are held back.
  const qualify = (name: string, ...buffers: Buffer[]) => {
    if (buffers.some((data) => blockedExternalText.test(data.toString('utf8')))) throw new DelegationError('external-secret', name);
  };
  const text = Buffer.from(input.text);
  qualify('message', text);
  const quote = reply ? Buffer.from(reply.text) : undefined;
  // A prior answer may incorporate knowledge or file reads that are outside this turn's evidence.
  if (quote) {
    const prior = store.turns(session.id).find((run) => run.submissionID === reply!.id || run.id + '-external-reply' === reply!.id);
    if (prior?.external?.includesSources !== false) throw new DelegationError('external-reference-unverified');
    qualify('quoted message', quote);
  }
  const prompt = quote ? Buffer.concat([text, Buffer.from('\n\nQuoted message:\n'), quote]) : text;
  if (prompt.byteLength > maxExternalInput) throw new DelegationError('external-input-limit');
  const buffers: Buffer[] = [prompt];
  const files: SnapshotFile[] = [];
  const labels: string[] = [];
  const referenceIds: string[] = [];
  let total = prompt.length;
  const readProject = async () => {
    if (!binding) return;
    const started = performance.now();
    const project = await folders!.helperInput(owner.agentID, session.id, signal,
      id => store.turn(session.id, id)?.run.external?.provider === provider);
    timing?.add('pendingMs', project.pendingMs);
    timing?.add('projectMs', performance.now() - started - project.pendingMs);
    return project;
  };
  const readAttachments = async () => {
    for (const id of input.attachments) {
      const attachment = store.attachment(session.id, id);
      if (!attachment) {
        referenceIds.push(id);
        continue;
      }
      if (blockedExternalName.test(attachment.name)) throw new DelegationError('external-secret', attachment.name);
      const label = ledger.delegations.attachmentClassification(owner.workspaceID, id, attachment.original.sha256);
      let selected: ReturnType<ReturnType<AttachmentService['verifiedSelection']>['next']>['value'];
      try { selected = attachments.verifiedSelection(session.id, directory, [id]).next().value; }
      catch { throw new DelegationError('external-changed', attachment.name); }
      if (!selected) throw new DelegationError('external-changed', attachment.name);
      const { data, projection } = selected;
      qualify(attachment.name, ...[data, projection].filter((item): item is Buffer => Boolean(item)));
      total += data.length + (projection?.length ?? 0);
      if (total > maxExternalInput) throw new DelegationError('external-input-limit');
      files.push({ sourceId: id, name: id + externalExtension(attachment.name), kind: 'attachment', sha256: sha256(data), bytes: data.length,
        provenance: attachment.original, parents: [], ...(projection && { projection: { bytes: projection.length, sha256: sha256(projection) } }) });
      labels.push(label);
      buffers.push(data);
      if (projection) buffers.push(projection);
    }
    const selected = collectExternalReferences(references, session.id, referenceIds, workspaceLabel, maxExternalInput - total,
      path => ledger.assistantProjects?.classificationForPath(path), path => Boolean(ledger.assistantProjects?.reservedDocumentReference(path)));
    for (const { file, data } of selected.entries) { files.push(file); buffers.push(data); total += data.length; }
    labels.push(...selected.revisions);
  };
  const [projectInput] = await Promise.all([readProject(),
    timing ? timing.measure('attachmentsMs', readAttachments) : readAttachments()]);
  signal.throwIfAborted();
  const currentOwner = store.sessionOwner(session);
  if (!currentOwner || currentOwner.agentID !== owner.agentID || currentOwner.workspaceID !== owner.workspaceID ||
      !validSource(owner.agentID) || ledger.external.settings(provider).revision !== settings.revision ||
      ledger.external.policy().revision !== policy.revision) throw new DelegationError('external-settings-changed');
  const currentSelection = projectDelegation ? ledger.assistantHelperModel(owner.agentID, provider) : ledger.conversationModel(session, owner.agentID);
  if (JSON.stringify(selection) !== JSON.stringify(currentSelection)) throw new DelegationError('external-settings-changed');
  let project;
  if (binding && projectInput) {
    const current = ledger.assistantProjects?.get(owner.agentID);
    if (current?.revision !== binding.revision || current.identity !== binding.identity ||
        JSON.stringify(current.documentRoots) !== JSON.stringify(binding.documentRoots)) throw new DelegationError('external-changed');
    for (const [name, { data, sha256 }] of projectInput.files) {
      total += data.length;
      if (total > maxExternalInput) throw new DelegationError('external-input-limit');
      files.push({ sourceId: name, name, kind: 'workspace', sha256, bytes: data.length, provenance: {}, parents: [] });
      buffers.push(data);
    }
    const documentRoots = binding.documentRoots?.filter(root => root !== defaultDocumentRoot);
    project = { assistant: owner.agentID, revision: binding.revision, ...(projectInput.drafts.length && { drafts: projectInput.drafts }),
      ...(documentRoots?.length && { documentRoots }), root: projectInput.root, identity: projectInput.identity,
      ...(paths.length && { selected: [...paths] }) };
  }
  const grants = conversationGrants(store, session.id, input);
  const manifest = { task: { sourceId: session.id, kind: 'owner_text' as const, name: 'message.txt', sha256: sha256(prompt),
    bytes: prompt.length, provenance: {}, parents: [] }, inputs: files, ...(referenceIds.length && { referenceIds }), ...(project && { project }),
    ...(grants.length && { access: { grants } }) };
  const digest = sha256(canonical({ manifest, provider, settings: settings.revision, policy: policy.revision, owner: owner.agentID,
    session: session.id, workspace: owner.workspaceID, workspaceLabel, labels, target, targetRevision: ledger.external.workspaceRevision(target),
    workspaceRevision: ledger.external.workspaceRevision(owner.workspaceID), ...(modelSelection && { modelSelection }) }));
  return { id: input.id, sessionId: session.id, parentRunId: input.id, provider, settingsRevision: settings.revision, digest, manifest,
    content: includeContent ? Buffer.concat(buffers) : Buffer.alloc(0), ...(modelSelection && { modelSelection }) };
}

/**
 * The folders and files outside the project that the owner allowed an external helper to read in this conversation:
 * those granted by earlier turns, and the one this turn grants. Later turns do not count, so the answer is the same at
 * acceptance and at dispatch.
 */
export function conversationGrants(store: Pick<WebStore, 'turns'>, sessionId: string, input: Pick<Turn, 'id' | 'grantPath'>) {
  const turns = store.turns(sessionId);
  const index = turns.findIndex(({ id }) => id === input.id);
  const grants = new Set<string>();
  for (const run of index === -1 ? turns : turns.slice(0, index)) if (run.external?.grantedPath) grants.add(run.external.grantedPath);
  if (input.grantPath) grants.add(input.grantPath);
  return [...grants].sort();
}
