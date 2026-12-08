import type { DatabaseSync } from 'node:sqlite';
import type { BiStep } from '../bi/document-extraction.ts';
import type { ConvertIssue } from '../bi/convert-bundle.ts';
import type { Binding, ChannelLocale, Delivery, Destination } from '../channels/transport.ts';
import type { HarnessActivity } from '../http/events.ts';
import type { WorkflowConclusion } from '../runs/workflow-conclusions.ts';
import en from '../../../web/src/i18n/en.js';

export type ProgressResult = 'completed' | 'failed' | 'cancelled' | 'saved' | 'review' | 'unverified';
const labels = {
  'zh-TW': {
    receive: '收件', read: '讀取來源', convert: '轉檔', extract: '擷取', review: '送審', think: '思考', reply: '回覆',
    retry: '重試', plugin: '應用程式處理', tool: '進階 · 工具', search: '網路搜尋', page: '讀取網頁', seconds: '秒',
    completed: '已完成', failed: '未完成', cancelled: '已停止', saved: '已保存', submitted: '已送審', unverified: '待核對',
  },
  en: {
    receive: 'Intake', read: 'Read source', convert: 'Convert', extract: 'Extract', review: 'Submit for review', think: 'Think', reply: 'Reply',
    retry: 'Retry', plugin: 'Application processing', tool: 'Advanced · Tool', search: 'Web search', page: 'Read web page', seconds: 's',
    completed: 'Completed', failed: 'Failed', cancelled: 'Stopped', saved: 'Saved', submitted: 'Submitted for review', unverified: 'Needs verification',
  },
};
const resultLabel = (locale: ChannelLocale, result: ProgressResult) => labels[locale][result === 'review' ? 'submitted' : result];

export function withConversionWarnings(text: string, locale: ChannelLocale, warnings: ConvertIssue[]) {
  if (!warnings.length) return text;
  const en = locale === 'en';
  const title = en ? `Conversion warnings (${warnings.length})` : `轉檔警告（${warnings.length} 項）`;
  const wording: Partial<Record<ConvertIssue['code'], string>> = en ?
    { asset: 'Unavailable image', markup: 'Raw HTML', unsupported: 'Unsupported content', 'images-skipped': 'Images skipped at the limit' } :
    { asset: '無法取得的圖片', markup: '原始 HTML', unsupported: '不支援的內容', 'images-skipped': '已達上限，略過圖片' };
  const items = warnings.slice(0, 3).map(({ code, detail }) =>
    `• ${wording[code] ?? (en ? 'Check conversion' : '請檢查轉檔結果')} · ${detail.replace(/\s+/g, ' ').slice(0, 120).toWellFormed()}`);
  return [text, title, ...items].join('\n');
}
type Step = { label: string; start: number; finish?: number; state: 'running' | 'done' | 'failed' };

export class TurnProgress {
  private readonly steps = new Map<string, Step>();
  private workflowLines: string[] = [];
  private workflowConcluded = false;
  private current?: string;
  private readonly locale: ChannelLocale;
  private readonly save: (text: string) => void;

  constructor(locale: ChannelLocale, save: (text: string) => void) {
    this.locale = locale;
    this.save = save;
  }

  step(step: BiStep | 'think' | 'reply' | 'retry' | 'plugin', now = Date.now()) {
    if (step === this.current) return;
    const previous = this.current && this.steps.get(this.current);
    if (previous && previous.state === 'running') Object.assign(previous, { finish: now, state: 'done' });
    this.current = step;
    this.steps.delete(step);
    this.steps.set(step, { label: labels[this.locale][step], start: now, state: 'running' });
    this.publish();
  }

  plugin(percent: number) {
    this.step('plugin');
    this.steps.get('plugin')!.label = `${labels[this.locale].plugin} ${percent}%`;
    this.publish();
  }

  workflow(lines: WorkflowConclusion[]) {
    if (!lines.length) return;
    this.workflowConcluded = lines.at(-1)?.final === true;
    this.workflowLines = lines.map(line => line.messages.map(({ code, params, text }) => this.locale === 'en'
      ? en['server.' + code].replace(/\{(\w+)\}/g, (match, key: string) => String(params?.[key] ?? match)) : text).join(' · '));
    this.publish();
  }

  harness(event: HarnessActivity) {
    if (event.kind === 'recovering') return this.step('retry', event.at);
    if (event.kind === 'responding') return this.step('reply', event.at);
    if (!event.kind.startsWith('tool-') || !event.toolId) return;
    const key = 'tool:' + event.toolId;
    const known = this.steps.get(key);
    const words = labels[this.locale];
    const name = event.tool === 'oep_web_search' ? words.search : event.tool === 'oep_web_read' ? words.page : undefined;
    const step = known ?? { label: name ? words.tool + ' · ' + name : words.tool, start: event.at, state: 'running' };
    if (known && known.state !== 'running') return;
    const previous = this.current && this.steps.get(this.current);
    if (previous && previous.state === 'running') Object.assign(previous, { finish: event.at, state: 'done' });
    this.current = undefined;
    if (event.kind === 'tool-completed' || event.kind === 'tool-failed') {
      step.finish = event.at;
      step.state = event.kind === 'tool-completed' ? 'done' : 'failed';
    }
    this.steps.set(key, step);
    this.publish();
  }

  finish(result: ProgressResult, now = Date.now()) {
    for (const step of this.steps.values()) {
      if (step.state === 'running') Object.assign(step, { finish: now,
        state: result === 'failed' || result === 'cancelled' || result === 'unverified' ? 'failed' : 'done' });
    }
    const details = this.render();
    return this.workflowConcluded ? details : details + '\n' + resultLabel(this.locale, result);
  }

  private publish() {
    while (this.steps.size > 12) this.steps.delete(this.steps.keys().next().value!);
    try { this.save(this.render()); }
    catch { /* A progress update cannot interrupt the work it describes. */ }
  }

  private render() {
    const steps = [...this.steps.values()].map(({ label, start, finish, state }) => state === 'running' ? label + ' …' :
      `${label} ${state === 'done' ? '✓' : '✗'} ${(Math.max(0, (finish ?? start) - start) / 1000).toFixed(1)} ${labels[this.locale].seconds}`);
    // Keep the most recent conclusions in the editable Telegram progress message. The chat ledger retains every round.
    while (this.workflowLines.length > 1 && [...steps, ...this.workflowLines].join('\n').length > 3900) this.workflowLines.shift();
    return [...steps, ...this.workflowLines].join('\n');
  }
}

type ProgressMessage = { accountId: string; event: string; conversationKey: string; text: string; messageId: number | null };
type ActivityTopic = { conversationKey: string };

export class TelegramProgressStore {
  private readonly db: DatabaseSync;

  constructor(db: DatabaseSync) { this.db = db; }

  recover() {
    // The initial post is an external send. A crash without a receipt has unknown delivery.
    this.db.exec("UPDATE telegram_progress SET state='indeterminate' WHERE state='sending'");
    this.db.exec("UPDATE telegram_progress SET state='sent' WHERE state='indeterminate' AND message_id IS NOT NULL");
    this.db.exec('UPDATE telegram_progress SET active=0 WHERE active=2');
  }

  begin(destination: Destination, event: number, text: string) {
    this.db.prepare(`INSERT OR IGNORE INTO telegram_progress(account_id,event_key,text)
      SELECT account_id,event_key,? FROM channel_inbound WHERE account_id=? AND event_key=? AND conversation_key=?
      AND binding_revision=? AND agent_id=? AND status='handed_off'`)
      .run(text, destination.accountId, String(event), destination.conversationKey, destination.bindingRevision, destination.agentId);
  }

  update(account: string, event: number, text: string) {
    this.db.prepare(`UPDATE telegram_progress SET text=? WHERE account_id=? AND event_key=? AND (active=2 OR active=1 AND EXISTS (
      SELECT 1 FROM channel_inbound i WHERE i.account_id=telegram_progress.account_id
      AND i.event_key=telegram_progress.event_key AND i.status='handed_off'))`).run(text, account, String(event));
  }

  finish(account: string, event: number, locale: ChannelLocale, result: ProgressResult, text?: string) {
    this.db.prepare(`UPDATE telegram_progress SET active=0,text=COALESCE(?,?)
      WHERE account_id=? AND event_key=? AND (active<>0 OR ?<>'unverified')`)
      .run(text ?? null, resultLabel(locale, result), account, String(event), result);
  }

  resumeScheduled(account: string, event: number) {
    return Boolean(this.db.prepare('UPDATE telegram_progress SET active=2 WHERE account_id=? AND event_key=?')
      .run(account, String(event)).changes);
  }

  topics(binding: Binding): ActivityTopic[] {
    return this.db.prepare(`SELECT DISTINCT i.conversation_key AS conversationKey FROM channel_inbound i
      LEFT JOIN telegram_progress p USING(account_id,event_key) WHERE i.account_id=? AND i.binding_revision=? AND i.agent_id=?
      AND (i.status IN ('pending','handed_off') AND COALESCE(p.active,1)=1 OR p.active=2)`)
      .all(binding.accountId, binding.bindingRevision, binding.agentId) as ActivityTopic[];
  }

  next(binding: Binding, now: number) {
    const row = this.db.prepare(`SELECT p.account_id AS accountId,p.event_key AS event,i.conversation_key AS conversationKey,
      p.text,p.message_id AS messageId FROM telegram_progress p JOIN channel_inbound i USING(account_id,event_key)
      WHERE p.account_id=? AND i.agent_id=? AND i.binding_revision=? AND p.due_at<=?
      AND (p.state='pending' OR p.state='sent' AND p.sent_text IS NOT p.text)
      ORDER BY p.due_at,p.rowid LIMIT 1`).get(binding.accountId, binding.agentId, binding.bindingRevision, now) as ProgressMessage | undefined;
    if (row && !row.messageId) this.db.prepare("UPDATE telegram_progress SET state='sending' WHERE account_id=? AND event_key=?")
      .run(row.accountId, row.event);
    return row;
  }

  delivered(message: ProgressMessage, result: Delivery, nextEdit: number) {
    const id = result.state === 'sent' ? Number(result.receipt ?? message.messageId) : message.messageId;
    const hasId = typeof id === 'number' && Number.isSafeInteger(id) && id > 0;
    const state = result.state === 'pending' ? hasId ? 'sent' : 'pending' :
      result.state === 'sent' && !hasId ? 'indeterminate' : result.state;
    this.db.prepare(`UPDATE telegram_progress SET state=?,message_id=?,due_at=?,
      sent_text=CASE WHEN ?='sent' THEN ? ELSE sent_text END WHERE account_id=? AND event_key=?`)
      .run(state, hasId ? id : null, result.state === 'pending' ? result.retryAt : nextEdit,
        result.state, message.text, message.accountId, message.event);
  }
}
