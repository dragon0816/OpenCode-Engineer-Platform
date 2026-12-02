import { setTimeout } from 'node:timers/promises';
import type { Card } from '../../../../packages/knowledge/src/snapshot.ts';
import type { KnowledgeStore } from '../../../../packages/knowledge/src/store.ts';
import type { ChannelLocale, ChannelReply, Destination } from '../channels/transport.ts';
import { objectRecord } from '../opencode/tool-transport.ts';
import { checkpointHash } from '../runs/workflow-checkpoint.ts';
import { salesFields, salesNoteFields, salesNotesVault, salesNotesWorkflowId, salesSource } from '../runs/sales-notes-workflow.ts';
import { workflowNoteId, workflowPhotoBytes, workflowPhotoCount } from '../runs/workflow-note.ts';
import type { WorkflowService } from '../runs/workflow-service.ts';
import { workflowUploadLimit } from '../runs/workflow-uploads.ts';
import type { WebStore } from '../runs/web-store.ts';
import type { Message, TelegramInbox } from './inbox.ts';

const quietMs = 2500;
const maxAlbumWaitMs = 7500;
const scope = (owner: Destination) => [owner.accountId, owner.agentId, owner.bindingRevision, owner.conversationKey];
const uploadChannel = (owner: Destination) => checkpointHash(JSON.stringify(['sales-notes', ...scope(owner)]));
const operation = (owner: Destination, id: number, message: Message) =>
  JSON.stringify(['sales-notes', ...scope(owner), message.photo && message.media_group_id ? ['album', message.media_group_id] : ['update', id]]);
const short = (value: string, length: number) => value.length > length ? value.slice(0, length).toWellFormed() + '…' : value;
const labels: Record<string, string> = { Application: '應用', Budget: '預算', Competitor: '競爭對手', Decision: '決策',
  Time: '時程', 'Customer/company': '客戶／公司', Contact: '聯絡人', Date: '日期' };
const aliases = new Map([...salesNoteFields.map(name => [name.toLowerCase(), name] as const),
  ...Object.entries(labels).map(([name, zh]) => [zh, name] as const), ['客戶', 'Customer/company'], ['公司', 'Customer/company'],
  ['customer', 'Customer/company'], ['company', 'Customer/company'], ['競品', 'Competitor'], ['決策者', 'Decision'], ['時間', 'Time']]);

function correction(text: string) {
  const match = /^(?:change\s+)?(.+?)\s*(?:改為|改成|[：:]|\s+to\s+)\s*(.+)$/iu.exec(text.trim());
  const field = match && aliases.get(match[1].trim().toLowerCase());
  const value = match?.[2].trim();
  if (field && value && value.length <= 1000 && value.isWellFormed() && !/\p{Cc}/u.test(value)) return { field, value };
}

export class TelegramSalesNotes {
  private readonly inbox: TelegramInbox;
  private readonly workflows: WorkflowService;
  private readonly ledger: WebStore;
  private readonly knowledge?: KnowledgeStore;
  private readonly active: (owner: Destination) => boolean;
  private readonly model: () => string;
  private readonly read: (owner: Destination, fileId: string, limit: number, signal: AbortSignal) => Promise<Uint8Array>;

  constructor(inbox: TelegramInbox, workflows: WorkflowService, ledger: WebStore, knowledge: KnowledgeStore | undefined,
    active: TelegramSalesNotes['active'], model: TelegramSalesNotes['model'], read: TelegramSalesNotes['read']) {
    this.inbox = inbox;
    this.workflows = workflows;
    this.ledger = ledger;
    this.knowledge = knowledge;
    this.active = active;
    this.model = model;
    this.read = read;
  }

  private granted(owner: Destination) {
    return this.ledger.workflowStore().grants(owner.agentId).includes(salesNotesWorkflowId);
  }

  private target(owner: Destination, message: Message) {
    if (!message.text || !message.reply_to_message) return;
    const related = this.inbox.relatedMessage(owner, message.reply_to_message.message_id);
    if (!related) return;
    const card = this.knowledge?.workflowCardReceipt(salesNotesVault.id, operation(owner, related.id, related.message));
    if (card && (!related.message.photo?.length || this.source(card.id)?.updates.includes(related.id))) return card.id;
  }

  private source(card: string) {
    const raw = this.knowledge?.workflowCardSourceDetails(salesNotesVault.id, card);
    if (raw && Array.isArray(raw.metadata.updateIds)) return { text: raw.text, updates: raw.metadata.updateIds as number[] };
  }

  wants(owner: Destination, message: Message) {
    return this.granted(owner) && Boolean(message.photo?.length || this.target(owner, message));
  }

  recover(owner: Destination, id: number, message: Message): ChannelReply | undefined {
    const receipt = this.knowledge?.workflowCardReceipt(salesNotesVault.id, operation(owner, id, message));
    if (!receipt) return;
    const locale = this.ledger.channelLocale(owner.agentId);
    if (message.photo?.length) {
      const source = this.source(receipt.id);
      if (source?.updates[0] === id) return this.summary(locale, message, source.text, receipt.fields);
      if (source?.updates.includes(id)) return '';
      return { replyTo: message.message_id, text: locale === 'en' ?
        'This photo arrived after the album was saved. Resend all pages together for a complete note.' :
        '這張照片在相簿儲存後才送達。請一起重送所有頁面，以保存完整筆記。' };
    }
    const changed = correction(message.text ?? '');
    if (changed) return this.changed(locale, message, receipt, changed.field);
  }

  private summary(locale: ChannelLocale, message: Message, transcript: string, fields: Record<string, unknown>): ChannelReply {
    const en = locale === 'en';
    return { replyTo: message.message_id, text: [en ? 'Saved to Sales notes' : '已儲存至 Sales 筆記', short(transcript, 780), '',
      ...salesFields.map(name => `${en ? name + ': ' : labels[name] + '：'}${typeof fields[name] === 'string' ? short(fields[name], 220) : '—'}`), '',
      en ? 'Reply to this message with a correction, e.g. “Budget: 500,000”.' : '可直接回覆這則訊息修正，例如「Budget 改成 50 萬」。'].join('\n') };
  }

  private changed(locale: ChannelLocale, message: Message, card: Card, field: string): ChannelReply {
    return { replyTo: message.message_id, text: locale === 'en' ? `Updated ${field} to ${card.fields[field]}.` :
      `已將${labels[field]}改成 ${card.fields[field]}。` };
  }

  private async album(owner: Destination, id: number, message: Message, signal: AbortSignal) {
    const group = message.media_group_id;
    if (!group) return [{ id, received: this.inbox.receivedAt(owner.accountId, id), message }];
    // Telegram supplies one update per photo and no end marker. Read the durable inbox until the album goes quiet.
    const end = Date.now() + maxAlbumWaitMs;
    while (true) {
      const members = this.inbox.album(owner, group);
      if (members[0]?.id !== id) return [];
      const wait = Math.min(end, members.at(-1)!.received + quietMs) - Date.now();
      if (wait <= 0 || members.length >= workflowPhotoCount) return members;
      await setTimeout(wait, undefined, { signal });
    }
  }

  async handle(owner: Destination, id: number, message: Message, signal: AbortSignal, failed: () => void): Promise<ChannelReply> {
    const locale = this.ledger.channelLocale(owner.agentId);
    const en = locale === 'en';
    const reply = (text: string) => ({ text, replyTo: message.message_id });
    const current = () => this.active(owner) && this.granted(owner) && this.ledger.agentModelSource(owner.agentId) === 'gateway';
    const key = operation(owner, id, message);
    const ids: string[] = [];
    try {
      if (!current()) throw new Error('Sales notes workflow unavailable');
      const existing = this.recover(owner, id, message);
      if (existing !== undefined) return existing;
      if (!message.photo?.length) {
        const card = this.target(owner, message);
        const patch = correction(message.text ?? '');
        if (!card || !patch) return reply(en ? 'Reply to a note with “Budget: 500,000” or another field and its new value.' :
          '請回覆筆記摘要，例如「Budget 改成 50 萬」，或指定其他欄位及新值。');
        signal.throwIfAborted();
        const { field, value } = patch;
        const saved = this.workflows.saveKnowledgeCard({ vault: salesNotesVault, id: card, operation: key, fields: { [field]: value },
          ...(field === 'Customer/company' && { title: value.slice(0, 512).toWellFormed() }),
          confidence: { [field]: 1 }, provenance: { [field]: { source: salesSource(card), basis: 'telegram-correction',
            evidence: value, messageId: message.message_id ?? null, receivedAt: new Date(this.inbox.receivedAt(owner.accountId, id)).toISOString() } } });
        return this.changed(locale, message, saved, field);
      }
      const members = await this.album(owner, id, message, signal);
      if (!members.length) return '';
      if (members.length > workflowPhotoCount) throw new Error('Album is too large');
      const workflow = this.workflows.get(salesNotesWorkflowId);
      const channel = uploadChannel(owner);
      let bytes = 0;
      for (const [index, member] of members.entries()) {
        const photo = member.message.photo?.at(-1);
        if (!photo || bytes >= workflowPhotoBytes) throw new Error('Photo unavailable');
        const data = await this.read(owner, photo.file_id, Math.min(workflowPhotoBytes - bytes, workflowUploadLimit), signal);
        bytes += data.length;
        const extension = Buffer.from(data.subarray(0, 8)).toString('hex') === '89504e470d0a1a0a' ? 'png' : 'jpg';
        ids.push(this.workflows.uploads.add(`photo-${index + 1}.${extension}`, data, channel).id);
      }
      const captions = members.map(item => item.message.caption);
      const caption = [...new Set(captions.filter(value => value?.trim()))].join('\n').slice(0, 4096).toWellFormed();
      const metadata = { origin: 'telegram', senderId: message.from?.id ?? null,
        sentAt: message.date ? new Date(message.date * 1000).toISOString() : null,
        receivedAt: new Date(members[0].received).toISOString(), messageIds: members.map(item => item.message.message_id ?? null),
        updateIds: members.map(item => item.id), ...(message.media_group_id && { mediaGroupId: message.media_group_id }) };
      const { done } = this.workflows.start(workflow, 'run', { photos: ids, caption }, undefined, {
        assistant: owner.agentId, model: this.ledger.agents().find(agent => agent.id === owner.agentId)?.defaultModel ?? this.model(), gateway: true,
        channel, signal, current, note: { operation: key, metadata, captions },
      }, 'owner');
      const run = await done;
      signal.throwIfAborted();
      const output = objectRecord(run.outputs);
      const fields = objectRecord(output?.fields);
      if (run.status !== 'succeeded' || typeof output?.text !== 'string' || !fields) throw new Error('Sales note did not complete');
      return this.summary(locale, message, output.text, fields);
    } catch {
      signal.throwIfAborted();
      failed();
      return reply(en ? 'Could not save the Sales note. Check the Workflow run in Capabilities or resend the message.' :
        '無法儲存 Sales 筆記。請在能力頁查看工作流程執行紀錄，或重送訊息。');
    } finally {
      for (const id of ids) this.workflows.uploads.remove(id);
    }
  }
}
