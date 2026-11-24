// Guided workflow questions adapted from AEP src/channels/telegram_flow.py and src/common/workflow_run_form.py.
// Source: dragon0816/agentic-engineering-platform@861d0c0ca0813073f3944d4aff88818980beff2a
import type { ChannelLocale, Destination } from '../channels/transport.ts';
import { checkpointHash } from '../runs/workflow-checkpoint.ts';
import { parameterMatches, workflowId, type Parameter } from '../runs/workflow-definition.ts';
import type { WorkflowRun } from '../runs/workflow-store.ts';
import type { WorkflowService } from '../runs/workflow-service.ts';
import type { WebStore } from '../runs/web-store.ts';

type Flow = { workflow: string; fields: Parameter[]; values: Record<string, unknown>; phase: 'questions' | 'running';
  run?: string; prompt?: string; lastUpdate: number; reply?: string };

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

  async handle(owner: Destination, update: number, raw: string, signal: AbortSignal) {
    const key = keyFor(owner);
    const store = this.ledger.workflowStore();
    const existing = store.channelForm(key) as Flow | undefined;
    if (existing?.lastUpdate === update && existing.reply) return existing.reply;
    const locale: ChannelLocale = this.ledger.channelLocale(owner.agentId);
    const say = (en: string, zh: string) => locale === 'en' ? en : zh;
    const text = raw.trim();
    const permitted = (workflow: string) => this.active(owner) && this.ledger.agentModelSource(owner.agentId) === 'gateway' &&
      store.grants(owner.agentId).includes(workflow);
    const unavailable = say('This Workflow is unavailable for this conversation.', '這個對話無法使用此工作流程。');
    const failed = say('The Workflow could not continue. Use /run to start a new form.', '工作流程無法繼續。請使用 /run 開新表單。');
    const save = (flow: Flow, reply?: string) => {
      store.saveChannelForm(key, { ...flow, lastUpdate: update, reply });
      return reply;
    };
    const nextField = (flow: Flow) => flow.fields.find(field => !Object.hasOwn(flow.values, field.name) && field.default == null && field.required);
    const question = (flow: Flow) => {
      const field = nextField(flow);
      if (!field) {
        const values = Object.entries(flow.values).map(([name, value]) => `${name} = ${JSON.stringify(value)}`).join('\n');
        return [values, say('Send /run confirm to continue or /run cancel.', '傳送 /run confirm 繼續，或 /run cancel 取消。')].filter(Boolean).join('\n');
      }
      const hints = field.kind === 'boolean' ? [field.trueLabel ?? say('yes', '是'), field.falseLabel ?? say('no', '否')]
        : field.choices.map(choice => choice.value);
      return [field.label, field.help, hints.join(' · ')].filter(Boolean).join('\n');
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
      const fields = fieldsForTelegram(form.fields);
      if (form.fields.some(field => field.scope === 'runtime' && field.required && field.default == null &&
          (!field.channels.includes('telegram') || ['file', 'folder', 'upload'].includes(field.kind) || ['repository', 'workspace'].includes(field.name)))) {
        return say('Choose the required files or fields in Capabilities.', '請在能力頁選擇必要檔案或欄位。');
      }
      const values = Object.fromEntries(fields.filter(field => field.default != null).map(field => [field.name, field.default]));
      const flow: Flow = { workflow: requested, fields, values, phase: 'questions', lastUpdate: update };
      return save(flow, question(flow));
    }
    if (!existing) return say('Use /run namespace/name@version to open an enabled Workflow.', '使用 /run namespace/name@version 開啟已啟用的工作流程。');
    if (!permitted(existing.workflow)) { store.saveChannelForm(key); return unavailable; }
    if (existing.phase === 'running') return failed;
    const field = nextField(existing);
    if (field) {
      const value = inputValue(field, text);
      if (!text || !parameterMatches(field, value)) return save(existing, question(existing));
      existing.values[field.name] = value;
      return save(existing, question(existing));
    }
    if (text !== '/run confirm') return save(existing, question(existing));
    const workflow = this.workflows.get(existing.workflow);
    save({ ...existing, phase: 'running' });
    let run: WorkflowRun;
    try {
      const current = () => permitted(existing.workflow);
      const job = existing.run
        ? this.workflows.resume(existing.run, existing.prompt, existing.values, current, key, signal)
        : this.workflows.start(workflow, 'run', existing.values, undefined, {
          assistant: owner.agentId, model: this.ledger.agents().find(agent => agent.id === owner.agentId)?.defaultModel ?? this.model(),
          gateway: true, channel: key, signal, current,
        }, 'owner');
      save({ ...existing, phase: 'running', run: job.id });
      run = await job.done;
    } catch {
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
      const flow: Flow = { workflow: existing.workflow, fields, values, phase: 'questions', run: run.id, prompt: run.checkpoint.id, lastUpdate: update };
      return save(flow, run.checkpoint.title + '\n' + question(flow));
    }
    store.saveChannelForm(key);
    return run.status === 'succeeded' ? say('Workflow completed.', '工作流程已完成。') : failed;
  }
}
