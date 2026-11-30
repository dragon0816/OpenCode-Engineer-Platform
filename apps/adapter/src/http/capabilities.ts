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
import type { WebStore } from '../runs/web-store.ts';
import { workflowCatalog } from '../runs/workflow-definition.ts';
import type { WorkflowService } from '../runs/workflow-service.ts';
import type { WorkflowAuthoring } from '../runs/workflow-authoring.ts';
import { documentFileLimit } from '../bi/document-ocr.ts';
import { pythonWorkflow } from '../runs/workflow-python.ts';
import { codingWorkflow } from '../runs/workflow-coding.ts';
import { cardWorkflows } from '../runs/business-card-workflows.ts';
import { sampleWorkflows } from '../runs/sample-workflows.ts';
import { workflowUploadLimit } from '../runs/workflow-uploads.ts';
import { nccWorkflow } from '../runs/ncc-workflow.ts';
import { companyWorkflows, previousCompanyDigests } from '../runs/company-workflows.ts';
import { header } from './auth.ts';
import { HttpError } from './errors.ts';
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

export type BuilderProofs = { workflow: (id: string) => unknown; skillRevision: (name: string, revision: number) => unknown };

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
    artifact?: ProposalPlan['artifact']) => {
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
      if (action === 'import') library.importWorkflow(artifact?.bytes ?? await upload(request, 1024 * 1024, 'workflow-package-invalid'));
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
        if (action === 'workspace') return workflows.chooseSource(input.kind ?? 'folder', input.locale, signal);
        if (action === 'choices') return workflows.formChoices(id, parameters, signal);
        if (action === 'status') return workflows.run(run);
        if (action === 'cancel') return workflows.cancel(run);
        if (action === 'resume') {
          const source = input.fromChat === true ? workflows.run(run).workflow_id : undefined;
          const job = workflows.resume(run, input.prompt, parameters, (assistant, gateway) =>
            store.agents().some(({ id, state }) => id === assistant && state === 'active') &&
            (store.agentModelSource(assistant) === 'gateway') === gateway &&
            (!source || store.workflowStore().grants(assistant).includes(source)));
          return { id: job.id };
        }
        if (action === 'approve') return workflows.approve(id, preview, input.hostGrants);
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
        const assistants = store.agents().filter(({ state }) => state === 'active').map(({ id, name, builtin, defaultModel }) =>
          ({ id, name, builtin, defaultModel, enabled: grants.grants(id).includes(workflow.id) }));
        if (action === 'inspect') {
          // A draft submitted by the built-in agent carries its proof bundle (test evidence) for the review panel.
          const proof = proofs?.workflow(workflow.id);
          return { ...workflows.inspect(id), assistants, catalog: workflowCatalog, ...(proof ? { proof } : {}) };
        }
        const agent = assistants.find(agent => agent.id === assistant);
        if (!agent) throw new HttpError(404, 'workflow-unavailable');
        if (action === 'enable' && typeof enabled === 'boolean') {
          store.updateAgentCapability(agent.id, () => grants.enable(agent.id, workflow, enabled));
          return { enabled };
        }
        if (action === 'preview' || action === 'run') {
          if (input.fromChat === true && (!agent.enabled || action !== 'run')) throw new HttpError(404, 'workflow-unavailable');
          const source = store.agentModelSource(agent.id);
          const job = workflows.start(workflow, action, parameters, budget, { assistant: agent.id, model: agent.defaultModel ?? defaultModel(),
            gateway: source === 'gateway', hostOwner: true,
            current: () => store.agents().some(({ id, state }) => id === agent.id && state === 'active') &&
              store.agentModelSource(agent.id) === source &&
              (input.fromChat !== true || store.workflowStore().grants(agent.id).includes(workflow.id)) }, 'owner');
          return { id: job.id };
        }
        throw missing();
      }
      return workflows.libraryEntries();
    }
    if (section !== 'knowledge') throw missing();
    if (!knowledge) throw new HttpError(503, 'knowledge-import-unavailable');
    if (get) return knowledge.reviewStore.publishedImports();
    if (action === 'remove') {
      const { id, revision } = await body();
      if (typeof id !== 'string' || !identifier.test(id) || typeof revision !== 'string' || !identifier.test(revision) ||
        !knowledge.reviewStore.removePublishedImport(id, revision)) throw new HttpError(409, 'knowledge-import-changed');
      store.removeKnowledgeRead(id);
    } else if (action === 'portable') {
      const name = artifact?.name ?? sourceName(request, 'knowledge-package-invalid');
      if (!/\.oepkb$/i.test(name)) throw new HttpError(422, 'knowledge-package-invalid');
      const bytes = artifact?.bytes ?? await upload(request, portableLimit, 'knowledge-package-invalid');
      try {
        const imported = knowledge.reviewStore.importPortable(bytes, name);
        if (imported.changed) store.removeKnowledgeRead(imported.id);
      } catch (error) { portableFailure(error); }
    } else throw missing();
    return knowledge.reviewStore.publishedImports();
  };
}
