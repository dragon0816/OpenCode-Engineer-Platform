// Guided workflow questions adapted from AEP src/channels/telegram_flow.py and src/common/workflow_run_form.py.
// Source: dragon0816/agentic-engineering-platform@861d0c0ca0813073f3944d4aff88818980beff2a
import type { ChannelLocale, ChannelReply, Destination } from '../channels/transport.ts';
import { checkpointHash } from '../runs/workflow-checkpoint.ts';
import { parameterMatches, workflowId, type Parameter } from '../runs/workflow-definition.ts';
import type { WorkflowRun } from '../runs/workflow-store.ts';
import type { WorkflowService } from '../runs/workflow-service.ts';
import type { WebStore } from '../runs/web-store.ts';
import { HttpError } from '../http/errors.ts';
import { cardTargets } from '../runs/business-card-workflows.ts';
import { companyIds, companyWorkflowKind } from '../runs/company-workflows.ts';
import { weeklyWindow } from '../runs/company-weekly.ts';
import { workflowUploadLimit } from '../runs/workflow-uploads.ts';
import { extname } from 'node:path';

type Flow = { workflow: string; fields: Parameter[]; values: Record<string, unknown>; phase: 'questions' | 'running';
  run?: string; prompt?: string; title?: string; review?: string; summary?: string; lastUpdate: number; reply?: ChannelReply;
  choices?: string[]; uploadDone?: string[]; uploadNames?: Record<string, string[]> };
type Attachment = { name: string; size?: number; read: (limit: number) => Promise<Uint8Array> };

// Telegram asks for the week of both weekly reports, with a Current week button (the web form may leave it empty).
const weeklyIds = new Set<string>([companyIds.weekly, companyIds.weeklyV2]);
const weekHelp = '點「本週」使用本週，或傳送其他週次。 / Tap Current week for this week, or send another week.';
function inputValue(field: Parameter, text: string) {
  if (['text_list', 'emails'].includes(field.kind) || field.multiple) return text.split(/[\n,，、]+/).map(item => item.trim()).filter(Boolean);
  if (['integer', 'number'].includes(field.kind)) return Number(text);
  if (field.kind !== 'boolean') return text;
  const lower = text.toLowerCase();
  if ([field.trueLabel?.toLowerCase(), 'yes', 'true', '1', '是', '確認'].includes(lower)) return true;
  if ([field.falseLabel?.toLowerCase(), 'no', 'false', '0', '否', '不要'].includes(lower)) return false;
}

function fieldsForTelegram(fields: Parameter[]) {
  return fields.filter(field => field.scope === 'runtime' && field.channels.includes('telegram'))
    .map((field, index) => ({ field, index }))
    .sort((a, b) => Number(b.field.group === 'identity') - Number(a.field.group === 'identity') ||
      Number(a.field.order ?? a.index) - Number(b.field.order ?? b.index) || a.index - b.index)
    .map(({ field }) => field);
}

const keyFor = (owner: Destination) => checkpointHash(JSON.stringify([owner.accountId, owner.agentId, owner.bindingRevision, owner.conversationKey]));

export class TelegramWorkflowFlow {
  private readonly workflows: WorkflowService;
  private readonly ledger: WebStore;
  private readonly model: () => string;
  private readonly active: (owner: Destination) => boolean;

  constructor(workflows: WorkflowService, ledger: WebStore, model: () => string, active: (owner: Destination) => boolean) {
    this.workflows = workflows;
    this.ledger = ledger;
    this.model = model;
    this.active = active;
  }

  wants(owner: Destination, text: string) {
    return /^\/run(?:\s|$)/i.test(text.trim()) || this.ledger.workflowStore().channelForm(keyFor(owner)) !== undefined;
  }

  async handle(owner: Destination, update: number, raw: string, signal: AbortSignal, callback?: string, attachment?: Attachment) {
    const key = keyFor(owner);
    const store = this.ledger.workflowStore();
    const existing = store.channelForm(key) as Flow | undefined;
    if (existing?.lastUpdate === update && existing.reply) return existing.reply;
    const locale: ChannelLocale = this.ledger.channelLocale(owner.agentId);
    const say = (en: string, zh: string) => locale === 'en' ? en : zh;
    let text = raw.trim();
    const permitted = (workflow: string) => this.active(owner) && this.ledger.agentModelSource(owner.agentId) === 'gateway' &&
      store.grants(owner.agentId).includes(workflow);
    const unavailable = say('This Workflow is unavailable for this conversation.', '這個對話無法使用此工作流程。');
    const failed = say('The Workflow could not continue. Use /run to start a new form.', '工作流程無法繼續。請使用 /run 開新表單。');
    const label = (text: string) => {
      const parts = text.split(' / ');
      return parts.length === 2 ? say(parts[1], parts[0]) : text;
    };
    if (callback) {
      const match = /^oepwf:(\d{1,16}):(\d{1,2})$/.exec(callback);
      const selected = match && existing?.lastUpdate === Number(match[1]) && existing.choices?.[Number(match[2])];
      if (!selected) return say('That button has expired. Use the latest prompt.', '此按鈕已失效。請使用最新提示。');
      text = selected;
    }
    const nextField = (flow: Flow) => flow.fields.find(field => field.kind === 'upload' && field.multiple
      ? !flow.uploadDone?.includes(field.name)
      : !Object.hasOwn(flow.values, field.name) && field.default == null && field.required);
    const save = (flow: Flow, respond = true, notice?: string) => {
      if (!respond) {
        store.saveChannelForm(key, { ...flow, lastUpdate: update, reply: undefined, choices: undefined });
        return;
      }
      const field = nextField(flow);
      const keys: { value: string; label: string }[] = [];
      let question: string;
      if (!field) {
        const values = Object.entries(flow.values).map(([name, value]) =>
          `${name} = ${flow.uploadNames?.[name]?.join(', ') ?? JSON.stringify(value)}`).join('\n');
        keys.push({ value: '/run confirm', label: say('Confirm', '確認') });
        question = [values, say('Send /run confirm to continue or /run cancel.', '傳送 /run confirm 繼續，或 /run cancel 取消。')].filter(Boolean).join('\n');
      } else {
        const hints = field.kind === 'boolean' ? [field.trueLabel ?? say('yes', '是'), field.falseLabel ?? say('no', '否')]
          : field.choices.slice(0, 24).map(choice => choice.value);
        if (weeklyIds.has(flow.workflow) && !flow.run && field.name === 'week') {
          keys.push({ value: '/run current-week', label: say('Current week', '本週') });
        }
        if (field.kind === 'boolean') keys.push({ value: 'yes', label: label(hints[0]) }, { value: 'no', label: label(hints[1]) });
        if (field.kind === 'select' && !field.multiple) keys.push(...field.choices.slice(0, 24));
        if (field.kind === 'upload' && field.multiple && (!field.required || flow.values[field.name])) {
          keys.push({ value: '/run done', label: say('Done uploading', '完成上傳') });
        }
        question = [label(field.label), field.help && label(field.help),
          field.kind === 'upload' ? say('Send an attachment.', '請傳送附件。') : hints.map(label).join(' · ')]
          .filter(Boolean).join('\n');
      }
      keys.push({ value: '/run cancel', label: say('Cancel', '取消') });
      const buttons = keys.map((choice, index) => ({
        text: label(choice.label).slice(0, 64), callbackData: `oepwf:${update}:${index}`,
      }));
      const rows = Array.from({ length: Math.ceil(buttons.length / 2) }, (_, index) => buttons.slice(index * 2, index * 2 + 2));
      const reply = { text: [notice, flow.title && label(flow.title), flow.summary, question].filter(Boolean).join('\n'), buttons: rows };
      store.saveChannelForm(key, { ...flow, lastUpdate: update, reply, choices: keys.map(choice => choice.value) });
      return reply;
    };
    if (text === '/run cancel') {
      if (existing?.run && permitted(existing.workflow)) this.workflows.cancel(existing.run);
      store.saveChannelForm(key);
      return say('Workflow form cancelled.', '已取消工作流程表單。');
    }
    const requested = /^\/run\s+(\S+)$/i.exec(text)?.[1];
    if (requested && workflowId(requested)) {
      if (existing?.phase === 'running' || existing?.run) return say('Finish or cancel the current Workflow first.', '請先完成或取消目前的工作流程。');
      if (!permitted(requested)) return unavailable;
      const form = this.workflows.inspect(requested);
      if (form.missingSettings.length) return say('Set the required values in Capabilities first.', '請先在能力頁儲存必要設定。');
      // Telegram asks for the week, so its help names the 本週 button instead of the web's "leave it empty".
      const fields = fieldsForTelegram(form.fields).map(field => !form.builtIn ? field
        : weeklyIds.has(requested) && field.name === 'week' ? { ...field, required: true, default: undefined, help: weekHelp }
          : field.name === 'dry_run' ? { ...field, required: true, default: undefined } : field);
      if (form.fields.some(field => field.scope === 'runtime' && field.required && field.default == null &&
          (!field.channels.includes('telegram') || ['file', 'folder'].includes(field.kind) || ['repository', 'workspace'].includes(field.name)))) {
        return say('Choose the required files or fields in Capabilities.', '請在能力頁選擇必要檔案或欄位。');
      }
      const values = Object.fromEntries(fields.filter(field => field.default != null).map(field => [field.name, field.default]));
      const flow: Flow = { workflow: requested, fields, values, phase: 'questions', lastUpdate: update };
      return save(flow);
    }
    if (!existing) return say('Use /run namespace/name@version to open an enabled Workflow.', '使用 /run namespace/name@version 開啟已啟用的工作流程。');
    if (!permitted(existing.workflow)) { store.saveChannelForm(key); return unavailable; }
    if (existing.phase === 'running') return failed;
    const field = nextField(existing);
    if (field) {
      if (field.kind === 'upload') {
        if (field.multiple && text === '/run done' && (!field.required || existing.values[field.name])) {
          existing.uploadDone = [...(existing.uploadDone ?? []), field.name];
          return save(existing);
        }
        const suffix = extname(attachment?.name ?? '').toLowerCase();
        const limit = ['.eml', '.msg'].includes(suffix) ? 1024 * 1024 : workflowUploadLimit;
        const previous = existing.values[field.name];
        const nameList = existing.uploadNames?.[field.name] ?? [];
        if (!attachment || (attachment.size ?? 0) > limit || field.accept?.length && !field.accept.includes(suffix) || nameList.length >= 20) {
          return save(existing);
        }
        try {
          const bytes = await attachment.read(limit);
          signal.throwIfAborted();
          const file = this.workflows.uploads.add(attachment.name, bytes, key);
          existing.values[field.name] = field.multiple ? [...(Array.isArray(previous) ? previous : []), file.id] : file.id;
          existing.uploadNames = { ...existing.uploadNames, [field.name]: [...nameList, file.name] };
        } catch {
          return save(existing, true, say('The attachment could not be read. Try again.', '無法讀取附件，請再試一次。'));
        }
        return save(existing);
      }
      const value = weeklyIds.has(existing.workflow) && !existing.run && field.name === 'week' && text === '/run current-week'
        ? weeklyWindow({}).week : inputValue(field, text);
      if (!text || !parameterMatches(field, value)) return save(existing);
      existing.values[field.name] = value;
      return save(existing);
    }
    if (text !== '/run confirm') return save(existing);
    const workflow = this.workflows.get(existing.workflow);
    const company = companyWorkflowKind(workflow.id, workflow.definition);
    save({ ...existing, phase: 'running' }, false);
    let run: WorkflowRun;
    try {
      const current = () => permitted(existing.workflow);
      const job = existing.run
        ? this.workflows.resume(existing.run, existing.prompt, existing.values, current, key, signal)
        : this.workflows.start(workflow, 'run', existing.values, undefined, {
          assistant: owner.agentId, model: this.ledger.agents().find(agent => agent.id === owner.agentId)?.defaultModel ?? this.model(),
          gateway: true, channel: key, signal, current,
        }, 'owner');
      save({ ...existing, phase: 'running', run: job.id }, false);
      run = await job.done;
    } catch (error) {
      if (error instanceof HttpError && error.detail.code === 'business-card-review-pending') {
        return save(existing, true, say('The card proposal is still pending in Review.', '名片提案仍待審核。'));
      }
      store.saveChannelForm(key);
      return failed;
    }
    if (run.checkpoint) {
      const fields = fieldsForTelegram(run.checkpoint.fields);
      if (fields.length !== run.checkpoint.fields.length) {
        this.workflows.cancel(run.id);
        store.saveChannelForm(key);
        return failed;
      }
      const values = Object.fromEntries(fields.filter(field => field.default != null).map(field => [field.name, field.default]));
      const flow: Flow = { workflow: existing.workflow, fields, values, phase: 'questions', run: run.id,
        prompt: run.checkpoint.id, title: run.checkpoint.title, review: run.checkpoint.proposal, lastUpdate: update,
        summary: company ? JSON.stringify(run.checkpoint.summary) : undefined };
      return save(flow);
    }
    store.saveChannelForm(key);
    if (run.error === 'workflow-checkpoint-channel') return say('Open Capabilities to review the full plan.', '請在能力頁審核完整計畫。');
    if (run.status !== 'succeeded') return failed;
    const complete = say('Workflow completed.', '工作流程已完成。');
    if (company && run.outputs) {
      const details = JSON.stringify(run.outputs);
      const files = run.log.some(step => step.files?.length);
      const attachmentNotice = files
        ? say('Download the report from this run in Capabilities.', '請在能力頁開啟本次執行並下載報告。')
        : '';
      const summary = details.length <= 2500
        ? details : say('Open this run in Capabilities for the full results.', '請在能力頁開啟本次執行，查看完整結果。');
      return [complete, run.id, summary, attachmentNotice].filter(Boolean).join('\n');
    }
    if (run.workflow_id === cardTargets.harvest && run.outputs) {
      return `${complete}\n${run.id}\n${JSON.stringify(run.outputs).slice(0, 3000)}`;
    }
    if ([cardTargets.find, cardTargets.list, cardTargets.history, cardTargets.proposals].some(id => id === run.workflow_id) && run.outputs) {
      return complete + '\n' + JSON.stringify(run.outputs).slice(0, 3000);
    }
    return complete;
  }
}
