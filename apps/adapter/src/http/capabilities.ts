import type { IncomingMessage } from 'node:http';
import { basename } from 'node:path';
import { atRepo } from '../../../launcher/src/paths.ts';
import { isLocalAbsoluteFolder } from '../../../../packages/knowledge/src/repository-files.ts';
import { identifier } from '../../../../packages/knowledge/src/snapshot.ts';
import { portableLimit } from '../../../../packages/knowledge/src/portable.ts';
import { portableFailure } from './knowledge-portable.ts';
import type { Runtime } from '../../../launcher/src/runtime.ts';
import { readSkillFolder, readSkillZip, skillZipLimit } from '../runs/capability-library.ts';
import type { ReferencePicker } from '../runs/reference-picker.ts';
import { readSkillPackage, readWorkflowPackage } from '../share-platform/package-formats.ts';
import type { WebStore } from '../runs/web-store.ts';
import { workflowCatalog, workflowDigest } from '../runs/workflow-definition.ts';
import type { WorkflowService } from '../runs/workflow-service.ts';
import type { WorkflowAuthoring } from '../runs/workflow-authoring.ts';
import { documentFileLimit } from '../bi/document-ocr.ts';
import { pythonWorkflow } from '../runs/workflow-python.ts';
import { codingWorkflow } from '../runs/workflow-coding.ts';
import { cardWorkflows } from '../runs/business-card-workflows.ts';
import { salesNotesWorkflow } from '../runs/sales-notes-workflow.ts';
import { sampleWorkflows } from '../runs/sample-workflows.ts';
import { workflowUploadLimit } from '../runs/workflow-uploads.ts';
import { nccWorkflow } from '../runs/ncc-workflow.ts';
import { companyWorkflows, previousCompanyDigests } from '../runs/company-workflows.ts';
import { header } from './auth.ts';
import { HttpError } from './errors.ts';
import { grantKnowledgeUse } from './knowledge-local.ts';
import { objectRecord } from '../opencode/tool-transport.ts';
import type { WebMessageCode } from './messages.ts';
import type { ProposalPlan } from '../runs/chat-proposals.ts';

async function upload(request: IncomingMessage, limit: number, code: WebMessageCode) {
  if (header(request, 'content-type') !== 'application/octet-stream' || header(request, 'content-encoding')) throw new HttpError(415, code);
  const length = Number(header(request, 'content-length'));
  if (!Number.isSafeInteger(length) || length < 1 || length > limit) throw new HttpError(413, code);
  const bytes = Buffer.alloc(length);
  let offset = 0;
  for await (const chunk of request as AsyncIterable<Buffer>) {
    if (offset + chunk.length > length) throw new HttpError(413, code);
    offset += chunk.copy(bytes, offset);
  }
  if (offset !== length) throw new HttpError(400, code);
  return bytes;
}

function sourceName(request: IncomingMessage, code: WebMessageCode) {
  try {
    const name = decodeURIComponent(header(request, 'x-oep-filename'));
    if (name && name.length <= 255 && !/[\\/:\p{Cc}]/u.test(name)) return name;
  } catch { /* Report a fixed input error. */ }
  throw new HttpError(400, code);
}

export type BuilderProofs = { workflow: (id: string) => unknown; skillRevision: (name: string, revision: number) => unknown;
  /** Upload parameters that the assistant's passing trial filled with a conversation attachment. */
  trialFiles?: (id: string) => { parameter: string; name: string }[];
  /** Reads that attachment again for the owner's run, or undefined when it is gone. */
  trialFile?: (id: string, parameter: string) => { name: string; data: Buffer } | undefined };
/** The run form's value for an upload parameter that uses the trial's attachment (the owner can pick another file). */
export const trialFileValue = (parameter: string) => 'trial-attachment:' + parameter;

export function capabilityManagement(store: WebStore, knowledge: Runtime['knowledge'], picker: ReferencePicker,
  workflows: WorkflowService, authoring: WorkflowAuthoring, defaultModel: () => string, proofs?: BuilderProofs) {
  const library = store.capabilityLibrary();
  const skills = () => library.list(store.agents().filter(({ state }) => state === 'active').map(({ id, name, builtin }) => ({ id, name, builtin })));
  let picking = false;
  async function folderInput(input: Record<string, unknown>, signal: AbortSignal) {
    let { folder } = input;
    if (input.pick === true) {
      if (folder !== undefined || input.locale !== 'en' && input.locale !== 'zh-TW') throw new HttpError(400, 'invalid-repository-path');
      if (picking) throw new HttpError(409, 'reference-picker-busy');
      picking = true;
      try { [folder] = await picker('folder', input.locale, signal); }
      finally { picking = false; }
      if (folder === undefined) return;
    }
    if (typeof folder !== 'string' || folder.length > 2048 || !isLocalAbsoluteFolder(folder)) throw new HttpError(400, 'invalid-repository-path');
    return folder;
  }

  return async (path: string, request: IncomingMessage, body: () => Promise<Record<string, unknown>>, signal: AbortSignal,
    artifact?: ProposalPlan['artifact'], chatPreview?: { session: string; notify: () => void }) => {
    const [, , , section, action, ...rest] = path.split('/');
    const get = request.method === 'GET';
    const missing = () => new HttpError(404, 'route-not-found');
    if (rest.length || get === Boolean(action)) throw missing();
    if (section === 'skills') {
      if (get) return skills();
      if (action === 'zip') {
        const filename = artifact?.name ?? sourceName(request, 'skill-package-invalid');
        const bytes = artifact?.bytes ?? await upload(request, skillZipLimit, 'skill-package-invalid');
        library.install(readSkillZip(bytes), filename);
      } else if (action === 'file') {
        // 從檔案匯入: a Skill package (package-formats.ts). Same install as a ZIP; a file of another kind is named.
        const filename = sourceName(request, 'skill-package-invalid');
        library.install(readSkillPackage(await upload(request, skillZipLimit, 'skill-package-invalid')), filename);
      } else if (action === 'folder') {
        const folder = await folderInput(await body(), signal);
        if (folder === undefined) return null;
        library.install(readSkillFolder(folder), basename(folder));
      } else {
        const { name, assistant, enabled, revision, digest, source } = await body();
        if (typeof name !== 'string' || name.length > 64) throw new HttpError(400, 'skill-frontmatter-invalid');
        if (action === 'inspect') return library.skillDetail(name);
        if (action === 'revise') return library.reviseSkill(name);
        if (action === 'revision' || action === 'save' || action === 'check' || action === 'approve' || action === 'discard') {
          if (typeof revision !== 'number' || !Number.isSafeInteger(revision) || revision < 1) throw new HttpError(400, 'skill-frontmatter-invalid');
          if (action === 'revision') {
            const proof = proofs?.skillRevision(name, revision);
            return { ...library.skillRevision(name, revision), ...(proof ? { proof } : {}) };
          }
          const result = library.editSkillRevision(name, revision, action, digest, source);
          if (action === 'approve') store.capabilitiesChanged();
          return result;
        }
        if (action === 'remove') {
          library.remove(name);
          store.capabilitiesChanged();
        } else if (action === 'enable') {
          if (typeof assistant !== 'string' || assistant.length > 80 || typeof enabled !== 'boolean') throw new HttpError(400, 'skill-or-assistant-missing');
          store.updateAgentCapability(assistant, () => library.enable(assistant, name, enabled));
        } else throw missing();
      }
      return skills();
    }
    if (section === 'workflows') {
      // A Workflow file (.oepflow.json or .json) arrives as an unapproved draft; the owner previews and approves it as usual.
      if (action === 'import') {
        const bytes = artifact?.bytes ?? await upload(request, 1024 * 1024, 'workflow-package-invalid');
        readWorkflowPackage(bytes);
        library.importWorkflow(bytes);
      }
      else if (action === 'upload') {
        const filename = sourceName(request, 'workflow-upload-invalid');
        const bytes = await upload(request, workflowUploadLimit, 'workflow-upload-invalid');
        return workflows.uploads.add(filename, bytes);
      }
      else if (action === 'import-aep-cards') {
        await body();
        library.importWorkflows(cardWorkflows);
        try { library.install(readSkillFolder(atRepo('apps/adapter/default-skills/business-cards')), 'AEP · Business cards'); }
        catch (error) {
          if (!(error instanceof HttpError) || error.detail.code !== 'skill-already-installed') throw error;
        }
        store.capabilitiesChanged();
      }
      else if (action === 'import-oep-samples') {
        // OCR and field extraction samples arrive as drafts; the owner previews and approves them as usual.
        await body();
        library.importWorkflows(sampleWorkflows);
      }
      else if (action === 'import-sales-notes') {
        await body();
        library.importWorkflows([salesNotesWorkflow]);
      }
      else if (action === 'import-aep-engineering') {
        await body();
        library.importWorkflows([pythonWorkflow, codingWorkflow, nccWorkflow]);
      }
      else if (action === 'import-aep-company') {
        await body();
        library.importWorkflows(Object.values(companyWorkflows), previousCompanyDigests);
        try { library.install(readSkillFolder(atRepo('apps/adapter/default-skills/sde-weekly-report')), 'AEP · SDE weekly report'); }
        catch (error) {
          if (!(error instanceof HttpError) || error.detail.code !== 'skill-already-installed') throw error;
        }
        store.capabilitiesChanged();
      }
      else if (!get) {
        if (action === 'from-sop') {
          const ref = sourceName(request, 'workflow-sop-format');
          const bytes = await upload(request, documentFileLimit, 'workflow-sop-format');
          const draft = await authoring.generate({ ref, bytes }, signal);
          return { id: draft.id };
        }
        if (action === 'draft') {
          const draft = library.saveWorkflowDraft(await upload(request, 256 * 1024, 'workflow-package-invalid'));
          return workflows.inspect(draft.id);
        }
        const input = await body();
        const { id, run, preview, assistant = 'main', enabled, parameters = {}, budget } = input;
        // An upload parameter left on the trial's attachment is staged like a file the owner picked.
        const stageTrialFiles = (workflowId: string, values: unknown) => {
          const record = objectRecord(values);
          if (!record) return values;
          const staged = { ...record };
          for (const [name, value] of Object.entries(record)) {
            if (value !== trialFileValue(name)) continue;
            const file = proofs?.trialFile?.(workflowId, name);
            if (!file) throw new HttpError(422, 'workflow-upload-invalid');
            staged[name] = workflows.uploads.add(file.name, file.data).id;
          }
          return staged;
        };
        if (action === 'workspace') return workflows.chooseSource(input.kind ?? 'folder', input.locale, signal);
        if (action === 'choices') return workflows.formChoices(id, parameters, signal);
        if (action === 'status') return workflows.run(run);
        if (action === 'cancel') return workflows.cancel(run);
        if (action === 'resume') {
          const source = input.fromChat === true ? workflows.run(run).workflow_id : undefined;
          const job = workflows.resume(run, input.prompt, parameters, (assistant, gateway) => {
            const conversation = chatPreview ? store.sessions(false, chatPreview.session)[0] : undefined;
            return (!chatPreview || !!conversation) && store.agents().some(({ id, state }) => id === assistant && state === 'active') &&
              (store.conversationSource(assistant, conversation) === 'gateway') === gateway &&
              (!source || store.workflowStore().grants(assistant).includes(source));
          }, undefined, undefined, chatPreview?.notify);
          return { id: job.id };
        }
        if (action === 'approve') return workflows.approve(id, preview);
        if (action === 'revise') return workflows.revise(id);
        if (action === 'discard-revision') return workflows.discardRevision(id);
        if (action === 'suggest-revision') {
          const result = await authoring.revise(workflows.revisionDraft(id), input.change, signal);
          return { definition: result.definition };
        }
        if (action === 'settings') { workflows.saveSettings(id, input.values); return { saved: true }; }
        const workflow = workflows.get(id);
        if (action === 'check') return workflows.check(workflow);
        const grants = store.workflowStore();
        // Any active assistant may run an owner run; Gateway assistants also get chat use by default (owner decision 2026-12-11).
        const assistants = store.agents().filter(({ state }) => state === 'active').map(({ id, name, builtin, defaultModel }) =>
          ({ id, name, builtin, defaultModel, enabled: grants.grants(id).includes(workflow.id), defaultGrant: grants.defaultGrant(id) }));
        if (action === 'inspect') {
          // A draft submitted by the built-in agent carries its proof bundle (test evidence) for the review panel.
          const proof = proofs?.workflow(workflow.id);
          const trialFiles = proofs?.trialFiles?.(workflow.id) ?? [];
          return { ...workflows.inspect(id), assistants, catalog: workflowCatalog, ...(proof ? { proof } : {}),
            ...(trialFiles.length && { trialFiles }) };
        }
        const agent = assistants.find(agent => agent.id === assistant);
        if (!agent) throw new HttpError(404, 'workflow-unavailable');
        if (action === 'enable' && typeof enabled === 'boolean') {
          store.updateAgentCapability(agent.id, () => grants.enable(agent.id, workflow, enabled));
          return { enabled };
        }
        if (action === 'preview' || action === 'run') {
          if (chatPreview && input.digest !== workflowDigest(workflow)) throw new HttpError(409, 'workflow-preview-changed');
          const job = workflows.startOwner(workflow, action, stageTrialFiles(workflow.id, parameters), budget,
            { assistant: agent.id, defaultModel: defaultModel(), fromChat: input.fromChat === true, ownerClick: true,
              ...(chatPreview && { sessionId: chatPreview.session, admit: (run: string) => grants.linkChatPreview(chatPreview.session, run),
                onProgress: chatPreview.notify }) });
          return { id: job.id };
        }
        throw missing();
      }
      return workflows.libraryEntries();
    }
    if (section !== 'knowledge') throw missing();
    if (!knowledge) throw new HttpError(503, 'knowledge-import-unavailable');
    // Each imported knowledge base lists the assistants that can choose it, with 管理存取 to change them.
    const imports = () => (knowledge.reviewStore.publishedImports() as { id: string }[])
      .map(row => ({ ...row, assistants: store.knowledgeReaders(row.id) }));
    if (get) return imports();
    if (action === 'remove') {
      const { id, revision } = await body();
      if (typeof id !== 'string' || !identifier.test(id) || typeof revision !== 'string' || !identifier.test(revision) ||
        !knowledge.reviewStore.removePublishedImport(id, revision)) throw new HttpError(409, 'knowledge-import-changed');
      store.removeKnowledgeRead(id);
    } else if (action === 'portable') {
      const name = artifact?.name ?? sourceName(request, 'knowledge-package-invalid');
      if (!/\.oepkb$/i.test(name)) throw new HttpError(422, 'knowledge-package-invalid');
      const bytes = artifact?.bytes ?? await upload(request, portableLimit, 'knowledge-package-invalid');
      let imported: { id: string } | undefined;
      try {
        imported = knowledge.reviewStore.importPortable(bytes, name);
      } catch (error) { portableFailure(error); }
      // An imported offline file is usable at once: Main can choose it (field report on 1.0.35).
      if (imported) grantKnowledgeUse(store, imported.id);
    } else throw missing();
    return imports();
  };
}
