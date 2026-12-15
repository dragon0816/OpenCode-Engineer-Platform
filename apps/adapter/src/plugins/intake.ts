import { createHash, randomUUID } from 'node:crypto';
import { extname } from 'node:path';
import { approvedLink } from '../../../../packages/knowledge/src/bi/link-intake.ts';
import type { Destination } from '../channels/transport.ts';
import { inboxApplications, intakeByteLimit, type IntakeRule } from './package.ts';
import { type IntakeStore, type IntakeCandidate, type IntakeContext, type IntakeInput, type IntakeRecord } from './intake-store.ts';
import type { PluginRegistry } from './registry.ts';
import { PluginError, requirePlugin } from './zip.ts';

export type IntakeFile = { name: string; size?: number; mime?: string; read(limit: number, signal: AbortSignal): Promise<Uint8Array> };
type IntakeMatch = { text?: string; file?: Pick<IntakeFile, 'name' | 'size' | 'mime'> & Partial<Pick<IntakeFile, 'read'>>; confidential?: boolean };
type Item = IntakeMatch & { file?: IntakeFile };
type ProjectedRule = { plugin: string; rule: IntakeRule; enabled: boolean };
type Progress = (percent: number) => void;
type Execute = (plugin: string, rule: IntakeRule, input: IntakeInput, bytes: Buffer, settings: Record<string, string>,
  signal: AbortSignal, progress: Progress, beforeRequest?: () => void) => Promise<void>;
type Hooks = {
  binding: (destination: Destination) => boolean;
  origins: () => readonly string[];
  notify?: (destination: Destination, receipt: IntakeReceipt) => void;
};

const ruleFingerprint = (rule: IntakeRule) => createHash('sha256').update(JSON.stringify(rule)).digest('hex');
const validName = (name: string) => name.trim().length > 0 && name.length <= 200 && !/[\p{Cc}\p{Cf}\p{Cs}]/u.test(name);
const webLink = (text: string) => /^https?:\/\//i.test(text);
const tokenPattern = /^[a-f\d]{8}-(?:[a-f\d]{4}-){3}[a-f\d]{12}$/;
export const parseIntakeCallback = (value: string) => value.match(/^oepin:([a-f\d-]{36}):(\d{1,2})$/);

function describeInput({ text = '', file, confidential = true }: IntakeMatch): IntakeInput {
  if (file) return { kind: 'file', name: file.name, mime: file.mime?.toLowerCase(), size: file.size, confidential };
  return { kind: webLink(text) ? 'url' : 'text', size: Buffer.byteLength(text), confidential };
}

function matchesSource({ plugin, rule }: ProjectedRule, context: IntakeContext) {
  return rule.sources.some(selector => {
    if (selector.type === 'telegram' && context.type === 'telegram') {
      return selector.assistant === context.destination.agentId &&
        (!selector.account || selector.account === context.destination.accountId);
    }
    if (selector.type === 'web' && context.type === 'web') return plugin === context.plugin && selector.page === context.page;
    if (selector.type === 'schedule' && context.type === 'schedule') return plugin === context.plugin;
    return selector.type === 'delegation' && context.type === 'delegation' && selector.assistant === context.assistant;
  });
}

function matchesInput(rule: IntakeRule, input: IntakeInput, text: string) {
  const { kind, size, name, mime } = input;
  const { kinds, schemes, hosts, extensions, mimeTypes, maxBytes } = rule.match;
  if (!kinds.includes(kind) || size !== undefined && (maxBytes ?? (rule.handler.pipeline ? Infinity : intakeByteLimit)) < size) return false;
  if (kind === 'file') return (!extensions || extensions.includes(extname(name ?? '').toLowerCase())) &&
    (!mimeTypes || Boolean(mime && mimeTypes.includes(mime)));
  if (kind !== 'url' || !schemes && !hosts) return true;
  const url = URL.parse(text);
  return Boolean(url && (!schemes || schemes.includes(url.protocol.slice(0, -1))) &&
    (!hosts || hosts.some(host => host.startsWith('*.') ? url.hostname.endsWith(host.slice(1)) : url.hostname === host)));
}

function telegramEvent(destination: Destination, key: string) {
  return JSON.stringify(['telegram', destination.accountId, destination.bindingRevision, destination.conversationKey, key]);
}

const candidate = ({ plugin, rule }: ProjectedRule): IntakeCandidate => ({ plugin, rule: rule.id, declaration: ruleFingerprint(rule) });

export type IntakeReceipt = ReturnType<IntakeDispatcher['receipt']>;

export class IntakeDispatcher {
  private readonly stop = new AbortController();
  private readonly resumptions = new Set<Promise<void>>();
  private readonly enabled = new Set<string>();
  private readonly ledger: IntakeStore;
  private readonly registry: Pick<PluginRegistry, 'list'>;
  private readonly execute: Execute;
  private readonly hooks: Hooks;

  constructor(ledger: IntakeStore, registry: Pick<PluginRegistry, 'list'>, execute: Execute, hooks: Hooks) {
    this.ledger = ledger;
    this.registry = registry;
    this.execute = execute;
    this.hooks = hooks;
    ledger.recover();
  }

  private rules(context: IntakeContext, pipeline: 'bi' | undefined) {
    return this.registry.list().flatMap(({ id, status, intake }) => (intake ?? [])
      .filter(rule => rule.handler.pipeline === pipeline)
      .map(rule => ({ plugin: id, rule, enabled: status === 'enabled' })))
      .filter(entry => matchesSource(entry, context));
  }

  private matching(context: IntakeContext, item: IntakeMatch, pipeline?: 'bi') {
    const input = describeInput(item);
    return this.rules(context, pipeline).filter(({ rule }) => matchesInput(rule, input, item.text ?? ''));
  }

  // The knowledge inbox (pipeline `bi`). A page or a schedule is checked against its own Application's rules. Telegram
  // and delegation intake is shared by the inbox Applications (BI Knowledge, Knowledge-Base): any installed one's rule
  // may accept it. Earlier versions that declare no intake, and no inbox Application at all, keep the legacy inbox.
  bi(context: IntakeContext, item: IntakeMatch) {
    const own = context.type === 'web' || context.type === 'schedule' ? context.plugin : undefined;
    const declared = this.registry.list().some(({ id, intake }) =>
      (own ? id === own : Object.hasOwn(inboxApplications, id)) && intake?.length);
    return !declared || this.matching(context, item, 'bi').some(({ plugin }) => !own || plugin === own);
  }

  accepts(context: IntakeContext, item: Item) {
    if (!item.file && (!item.text?.trim() || /^\//.test(item.text))) return false;
    return this.matching(context, item).length > 0;
  }

  private key(context: IntakeContext, key: string) {
    return context.type === 'telegram' ? telegramEvent(context.destination, key) : JSON.stringify([context, key]);
  }

  private validBinding(context: IntakeContext) {
    return context.type !== 'telegram' || this.hooks.binding(context.destination);
  }

  private current(record: IntakeRecord, ref: IntakeCandidate) {
    return this.rules(record.context, undefined)
      .find(entry => entry.plugin === ref.plugin && entry.rule.id === ref.rule && ruleFingerprint(entry.rule) === ref.declaration);
  }

  receipt(record: IntakeRecord, plugin?: string) {
    const chosen = record.selected && this.current(record, record.selected);
    const settings = chosen && (!plugin || chosen.plugin === plugin) ? chosen.rule.settings
      .filter(setting => setting.required && !Object.hasOwn(record.settings, setting.key) && setting.default === undefined) : [];
    return { id: record.id, origin: record.context.type, state: record.state, reason: record.reason, progress: record.progress,
      createdAt: record.createdAt, name: record.input.name,
      candidates: record.candidates.flatMap((ref, index) => {
        if (plugin && ref.plugin !== plugin) return [];
        const current = this.current(record, ref);
        return [{ index, rule: ref.rule, description: current?.rule.description }];
      }), settings };
  }

  recover(destination: Destination, event: string) {
    const record = this.ledger.event(telegramEvent(destination, event));
    if (record && record.state !== 'interrupted' && record.state !== 'running') return this.receipt(record);
  }

  recoverChoice(destination: Destination, value: string) {
    const match = parseIntakeCallback(value);
    if (!match) return;
    const record = this.ledger.get(match[1]);
    if (record?.context.type === 'telegram' && telegramEvent(record.context.destination, '') === telegramEvent(destination, '') &&
      record.selected?.rule === record.candidates[Number(match[2])]?.rule && record.selected &&
      record.state !== 'running' && record.state !== 'interrupted') return this.receipt(record);
  }

  delegation(assistant: string, event: string) {
    return this.ledger.event(this.key({ type: 'delegation', assistant }, event))?.state;
  }

  async submit(context: IntakeContext, event: string, item: Item, signal: AbortSignal,
    progress?: Progress, beforeRequest?: () => void): Promise<IntakeReceipt | undefined> {
    const key = this.key(context, event);
    const previous = this.ledger.event(key);
    if (previous) return this.receipt(previous);
    requirePlugin(this.validBinding(context), 'runtime-forbidden');
    const matches = this.matching(context, item).sort((a, b) => b.rule.priority - a.rule.priority);
    if (!matches.length) return;
    const tier = matches.filter(entry => entry.rule.priority === matches[0].rule.priority);
    const defaults = tier.filter(entry => entry.rule.default);
    const preferred = tier.length === 1 ? tier[0] : defaults.length === 1 ? defaults[0] : undefined;
    requirePlugin(tier.length <= 32, 'runtime-busy');
    const limit = Math.min(intakeByteLimit, Math.max(...(preferred ? [preferred] : tier).map(({ rule }) => rule.match.maxBytes ?? intakeByteLimit)));
    let input = describeInput(item);
    if (input.kind === 'url') {
      const ownerSelected = context.type === 'telegram' || context.type === 'web';
      try { item = { ...item, text: approvedLink(item.text!, new Set(this.hooks.origins()), ownerSelected).href }; }
      catch { throw new PluginError('runtime-forbidden'); }
    }
    const file = item.file;
    requirePlugin(!file || validName(file.name), 'runtime-input');
    const stop = AbortSignal.any([signal, this.stop.signal, AbortSignal.timeout(30_000)]);
    const bytes = file ? Buffer.from(await file.read(limit, stop)) : Buffer.from(item.text ?? '');
    stop.throwIfAborted();
    requirePlugin(bytes.length > 0 && bytes.length <= limit, 'runtime-input');
    input = { ...input, size: bytes.length };
    const actualTier = tier.filter(({ rule }) => matchesInput(rule, input, item.text ?? ''));
    requirePlugin(actualTier.length > 0 && (!preferred || actualTier.includes(preferred)), 'runtime-input');
    const actualPreferred = preferred ?? (actualTier.length === 1 ? actualTier[0] : undefined);
    const record: IntakeRecord = { id: randomUUID(), context, input, bytes, candidates: actualTier.map(candidate),
      selected: actualPreferred && candidate(actualPreferred), settings: {}, state: actualPreferred ? 'parked' : 'choice', progress: 0,
      createdAt: Date.now() };
    if (!this.ledger.add(record, key)) {
      const landed = this.ledger.event(key);
      requirePlugin(landed, 'runtime-busy');
      return this.receipt(landed);
    }
    return this.run(record, signal, progress, beforeRequest);
  }

  private async run(record: IntakeRecord, parent: AbortSignal, progress?: Progress, beforeRequest?: () => void) {
    if (!record.selected) return this.receipt(record);
    const signal = AbortSignal.any([parent, this.stop.signal, AbortSignal.timeout(630_000)]);
    const settle = (state: IntakeRecord['state'], reason?: string) => {
      this.ledger.update(record.id, record.state, state, record.selected, record.settings, reason);
      return this.receipt(this.ledger.get(record.id)!);
    };
    if (!this.validBinding(record.context)) return settle('failed', 'binding-changed');
    const entry = this.current(record, record.selected);
    if (!entry && this.registry.list().some(plugin => plugin.id === record.selected!.plugin && plugin.status === 'enabled')) {
      return settle('failed', 'rule-changed');
    }
    if (!entry?.enabled) return settle('parked', 'plugin-unavailable');
    if (entry.rule.settings.some(setting => setting.required && !Object.hasOwn(record.settings, setting.key) && setting.default === undefined)) {
      return settle('settings', 'settings-required');
    }
    signal.throwIfAborted();
    if (!this.ledger.update(record.id, record.state, 'running', record.selected, record.settings)) {
      return this.receipt(this.ledger.get(record.id)!);
    }
    record.state = 'running';
    const resolved = Object.fromEntries(entry.rule.settings.flatMap(setting => {
      const value = Object.hasOwn(record.settings, setting.key) ? record.settings[setting.key] : setting.default;
      return value === undefined ? [] : [[setting.key, value]];
    }));
    try {
      const bytes = record.bytes ?? this.ledger.bytes(record.id);
      requirePlugin(bytes, 'runtime-input');
      await this.execute(entry.plugin, entry.rule, record.input, bytes, resolved, signal, percent => {
        this.ledger.progress(record.id, percent);
        progress?.(percent);
      }, beforeRequest);
      return settle('succeeded');
    } catch (error) {
      if (error instanceof PluginError && error.code === 'runtime-busy') return settle('parked', 'worker-busy');
      if (error instanceof PluginError && ['disabled', 'not-installed', 'integrity-failed'].includes(error.code)) {
        return settle('parked', 'plugin-unavailable');
      }
      const interrupted = signal.aborted || error instanceof PluginError && error.code === 'intake-interrupted';
      return interrupted ? settle('interrupted', 'outcome-unverified') : settle('failed', 'worker-failed');
    }
  }

  async choose(destination: Destination, value: string, signal: AbortSignal, progress?: Progress) {
    const match = parseIntakeCallback(value);
    requirePlugin(match && tokenPattern.test(match[1]), 'runtime-input');
    const record = this.ledger.get(match[1]);
    requirePlugin(record?.context.type === 'telegram' && telegramEvent(record.context.destination, '') === telegramEvent(destination, ''),
      'runtime-forbidden');
    if (record.state !== 'choice') return this.receipt(record);
    const selected = record.candidates[Number(match[2])];
    requirePlugin(selected, 'runtime-input');
    return this.run({ ...record, selected }, signal, progress);
  }

  list(plugin: string, page: string) {
    return this.ledger.ids(plugin).flatMap(id => {
      const record = this.ledger.get(id)!;
      return (!record.selected || record.selected.plugin === plugin) && (record.context.type !== 'web' || record.context.page === page)
        ? [this.receipt(record, plugin)] : [];
    });
  }

  async resume(plugin: string, page: string, id: string, choice: unknown, settings: unknown, signal: AbortSignal) {
    const record = tokenPattern.test(id) && this.ledger.get(id);
    requirePlugin(record && (record.context.type !== 'web' || record.context.page === page), 'runtime-forbidden');
    const selected = record.selected ?? (typeof choice === 'number' ? record.candidates[choice] : undefined);
    requirePlugin(selected?.plugin === plugin && record.candidates.some(ref => ref.plugin === plugin), 'runtime-forbidden');
    if (!['choice', 'settings', 'parked'].includes(record.state)) return this.receipt(record, plugin);
    const entry = this.current(record, selected);
    requirePlugin(settings === undefined || entry && settings && typeof settings === 'object' && !Array.isArray(settings) &&
      Object.entries(settings).every(([key, value]) => entry.rule.settings.some(setting => setting.key === key) &&
        typeof value === 'string' && value.trim().length > 0 && value.length <= 240 && !/[\p{Cc}\p{Cf}\p{Cs}]/u.test(value)), 'runtime-input');
    const receipt = await this.run({ ...record, selected, settings: { ...record.settings, ...settings as Record<string, string> } }, signal);
    if (record.context.type === 'telegram' && receipt.state === 'succeeded') this.hooks.notify?.(record.context.destination, receipt);
    return this.receipt(this.ledger.get(record.id)!, plugin);
  }

  activated(plugin: string) {
    if (this.enabled.has(plugin) || this.stop.signal.aborted) return;
    this.enabled.add(plugin);
    const work = async () => {
      for (const id of this.ledger.ids(plugin, true)) {
        if (this.stop.signal.aborted) break;
        const record = this.ledger.get(id)!;
        if (record.state !== 'parked') continue;
        const receipt = await this.run(record, this.stop.signal);
        if (record.context.type === 'telegram' && receipt.state !== 'parked') this.hooks.notify?.(record.context.destination, receipt);
      }
    };
    const task = work().catch(() => { /* The durable receipt remains available to the owner. */ })
      .finally(() => { this.enabled.delete(plugin); this.resumptions.delete(task); });
    this.resumptions.add(task);
  }

  async close() {
    this.stop.abort('cancelled');
    await Promise.all(this.resumptions);
  }
}
