import { StringDecoder } from 'node:string_decoder';
import { objectRecord } from '../opencode/tool-transport.ts';
import { isProvider, type Provider } from './external-ledger.ts';
import type { HelperCli } from './external-executor.ts';

export const effortLevels = ['none', 'minimal', 'low', 'medium', 'high', 'xhigh', 'max'] as const;
export type ModelEffort = typeof effortLevels[number];
export type ModelSelection = { provider: 'gateway' | Provider; model: string | null; effort?: ModelEffort };
export type HelperModel = { id: string; name?: string; efforts?: ModelEffort[]; defaultEffort?: ModelEffort };
export const helperModelId = (value: unknown): value is string => typeof value === 'string' &&
  /^[a-z\d][a-z\d_.:/@+~-]{0,159}$/i.test(value) && !value.includes('://');
export const validEffort = (value: unknown): value is ModelEffort => effortLevels.some(level => level === value);
const maxModels = 100;

export function modelSelectionInput(value: unknown): ModelSelection | undefined {
  const input = objectRecord(value);
  if (!input) return;
  const { provider, model, effort, ...extra } = input;
  if (Object.keys(extra).length || provider !== 'gateway' && !isProvider(provider) ||
      model !== null && !helperModelId(model) || effort !== undefined && (!validEffort(effort) || model === null || provider === 'gateway')) return;
  return { provider, model, ...(validEffort(effort) && { effort }) };
}

export function supportsHelperModel(selection: ModelSelection, models: readonly HelperModel[]) {
  if (selection.model === null) return true;
  const model = models.find(item => item.id === selection.model);
  return Boolean(model && (!selection.effort || model.efforts?.includes(selection.effort)));
}

function catalog(rows: unknown): HelperModel[] {
  if (!Array.isArray(rows)) return [];
  const found = new Map<string, HelperModel>();
  for (const row of rows) {
    const data = objectRecord(row);
    const id = data?.model ?? data?.modelId ?? data?.id ?? row;
    if (!helperModelId(id) || data?.hidden === true || found.has(id)) continue;
    const name = data?.displayName ?? data?.name;
    const levels = data?.supportedReasoningEfforts ?? data?.efforts;
    const efforts = Array.isArray(levels) ? effortLevels.filter(level => levels.some(value =>
      value === level || objectRecord(value)?.reasoningEffort === level)) : [];
    const preferred = data?.defaultReasoningEffort ?? data?.defaultEffort;
    found.set(id, { id, ...(typeof name === 'string' && name.length <= 120 && /^[\p{L}\p{N} ._+()/:-]+$/u.test(name) && { name }),
      ...(efforts.length && { efforts }), ...(validEffort(preferred) && efforts.includes(preferred) && { defaultEffort: preferred }) });
    if (found.size >= maxModels) break;
  }
  return [...found.values()];
}

function listOutput(text: string) {
  try {
    const value: unknown = JSON.parse(text);
    return catalog(objectRecord(value)?.models ?? objectRecord(value)?.data ?? value);
  } catch { return []; }
}

function helpOption(help: string, flag: string) {
  const lines = help.split(/\r?\n/);
  const start = lines.findIndex(line => new RegExp(`^\\s*(?:-\\w,\\s+)?${flag}(?=\\s|=|$)`).test(line));
  if (start === -1) return;
  const end = lines.findIndex((line, index) => index > start && /^\s*(?:-\w,\s+)?--[\w-]+/.test(line));
  return lines.slice(start, end === -1 ? start + 3 : Math.min(end, start + 3)).join(' ');
}

export async function discoverHelperModels(provider: Provider, cli: HelperCli, signal: AbortSignal, geminiHelp?: () => Promise<string>): Promise<HelperModel[]> {
  if (provider === 'codex_cli') {
    return await cli.modelCatalog?.(signal).catch(() => []) ?? [];
  }
  if (provider === 'antigravity_cli') return await cli.modelCatalog?.(signal) ?? [];
  const ask = async (args: string[]) => {
    const receipt = await cli.probe(args, signal);
    return receipt.exit === 0 && !receipt.reason && !receipt.orphans ? receipt.stdout.slice(0, 100_000) : '';
  };
  if (provider === 'cursor_agent') {
    const cursorModels = (output: string) => {
      const structured = listOutput(output);
      if (structured.length) return structured;
      return catalog(output.split(/\r?\n/).map(line => {
      const [, id, name] = /^\s*(?:[•*]\s+)?([a-z\d][\w.-]*)\s{1,}(?:[-–—]\s+)([\p{L}\p{N} ._+()/:-]+)\s*$/iu.exec(line) ?? [];
      return { id, name };
      }));
    };
    const models = cursorModels(await ask(['models']));
    return models.length ? models : cursorModels(await ask(['--list-models']));
  }
  if (provider === 'gemini_cli') {
    const models = await ask(['--list-models', '--output-format', 'json']);
    const listed = listOutput(models);
    if (listed.length) return listed;
    const help = await (geminiHelp?.() ?? ask(['--help']));
    return helpOption(help, '--model') ? catalog(['auto', 'pro', 'flash', 'flash-lite']) : [];
  }
  const help = await ask(['--help']);
  const modelOption = helpOption(help, '--model');
  if (!modelOption) return [];
  // Copilot lists its models only inside a signed-in session; its help offers Auto (Copilot picks the model) and the
  // reasoning levels it accepts. The account's default model is the picker's "default" choice.
  if (provider === 'copilot_cli') {
    const listed = /\[possible values:([^\]]*)\]/.exec(helpOption(help, '--reasoning-effort') ?? '')?.[1].split(',').map(value => value.trim()) ?? [];
    const efforts = effortLevels.filter(level => listed.includes(level));
    return [{ id: 'auto', name: 'Auto', ...(efforts.length && { efforts }) }];
  }
  const effortOption = helpOption(help, '--effort') ?? '';
  const efforts = effortLevels.filter(level => new RegExp(`\\b${level}\\b`, 'i').test(effortOption));
  const models = [...new Set(['sonnet', 'opus', 'haiku', ...[...modelOption.matchAll(/\bclaude-[a-z\d-]+\b/gi)].map(hit => hit[0])])];
  return models.map(id => ({ id, ...((id === 'sonnet' || id === 'opus' || /^claude-(?:opus|sonnet)-(?:4-[6789]|[5-9])/.test(id)) &&
    efforts.length > 0 && { efforts: efforts.filter(level => level !== 'none' && level !== 'minimal') }) }));
}

// Stdio JSON-RPC, with a single bounded page and no account or turn request.
export function codexModelDialogue() {
  const decoder = new StringDecoder('utf8');
  let pending = '';
  let models: HelperModel[] = [];
  let send: (line: string) => void;
  let close: () => void;
  return {
    start(write: (line: string) => void, end: () => void) {
      send = line => write(line + '\n');
      close = end;
      send(JSON.stringify({ id: 1, method: 'initialize', params: { clientInfo: { name: 'oep', version: '1.0' } } }));
    },
    receive(chunk: Buffer, stream = 0) {
      if (stream !== 0) return true;
      const lines = (pending + decoder.write(chunk)).split('\n');
      pending = lines.pop()!;
      if (pending.length > 100_000) return false;
      for (const line of lines) {
        if (line.length > 100_000) return false;
        let frame: ReturnType<typeof objectRecord>;
        try { frame = objectRecord(JSON.parse(line)); } catch { continue; }
        if (frame?.id === 1 && frame.result) {
          send(JSON.stringify({ method: 'initialized' }));
          send(JSON.stringify({ id: 2, method: 'model/list', params: { limit: maxModels, includeHidden: false } }));
        } else if (frame?.id === 1 || frame?.id === 2) {
          models = catalog(objectRecord(frame.result)?.data);
          close();
        }
      }
      return true;
    },
    models: () => models,
  };
}

export function antigravityModelOptions(value: unknown) {
  const config = objectRecord(value);
  const options = Array.isArray(config?.configOptions) ? config.configOptions.map(objectRecord) : [];
  const model = options.find(item => item?.category === 'model' || item?.id === 'model');
  const effort = options.find(item => item?.category === 'thought_level' || item?.category === 'reasoning_effort');
  const values = (option: typeof model) => Array.isArray(option?.options) ? option.options.map(objectRecord)
    .flatMap(item => Array.isArray(item?.options) ? item.options.map(objectRecord) : [item]) : [];
  const levels = effortLevels.filter(level => values(effort).some(item => item?.value === level));
  const models = model ? catalog(values(model).map(item => ({ id: item?.value, name: item?.name, efforts: item?.efforts,
    ...(item?.value === model.currentValue && { efforts: levels, defaultEffort: effort?.currentValue }) }))) :
    catalog(objectRecord(config?.models)?.availableModels);
  return { models, modelOption: typeof model?.id === 'string' ? model.id : undefined, currentModel: model?.currentValue,
    effortOption: typeof effort?.id === 'string' ? effort.id : undefined, effortLevels: levels,
    defaultEffort: validEffort(effort?.currentValue) && levels.includes(effort.currentValue) ? effort.currentValue : undefined };
}
