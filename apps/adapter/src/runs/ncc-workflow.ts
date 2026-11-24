// Workflow 14 and its content bindings adapted from AEP src/capabilities/ncc_plan/manifest.py.
// Source: dragon0816/agentic-engineering-platform@861d0c0ca0813073f3944d4aff88818980beff2a
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { basename, dirname, extname } from 'node:path';
import { atRepo } from '../../../launcher/src/paths.ts';
import { HttpError } from '../http/errors.ts';
import { objectRecord } from '../opencode/tool-transport.ts';
import { runPythonJob } from '../plugins/python.ts';
import type { SelectedFile } from './business-card-read.ts';

export const nccPrepare = 'ncc-plan/prepare@1.0.0';
export const nccRender = 'ncc-plan/render@1.0.0';
export const nccPlanId = 'engineering/rs-ncc-improvement-plan@1.0.0';
export const nccFileLimit = 8 * 1024 * 1024;
export const nccInput = () => new HttpError(422, 'ncc-plan-input');
const fixed = (value: unknown) => ({ source: 'fixed', value });
const step = (step_index: number, ...path: string[]) => ({ source: 'step', step_index, path });
const fields = [
  ['transmitter', '發射／補隙系統 / Transmitter'], ['amplifier', '訊號放大器系統 / Amplifier'], ['mixer', '混頻系統 / Mixer'],
  ['sat_decoder', '衛星解碼系統 / Satellite decoder'], ['sat_antenna', '衛星天線 / Satellite antenna'],
  ['gps_antenna', 'GPS 接收天線 / GPS antenna'], ['dvbt_antenna', 'DVB-T 接收／發射天線 / DVB-T antenna'],
  ['aircon', '空調系統 / Air conditioning'], ['voltage_stabiliser', '穩壓系統 / Voltage stabiliser'],
  ['ups', '不斷電系統 / UPS'], ['isolation_transformer', '隔離變壓系統 / Isolation transformer'],
];
const web = ['web'];
const proceed = step(0, 'will_render');

export const nccWorkflow = {
  metadata: { identity: nccPlanId }, kind: 'workflow',
  description: 'Prepare an NCC 改善服務規劃 for one station and render it from selected files. Dry run shows the plan without writing.',
  parameters: [
    { name: 'catalogue_file', label: '目錄檔 / Catalogue', kind: 'file', required: true, channels: web, order: 1 },
    { name: 'template_file', label: 'Word 範本 / Word template', kind: 'file', required: true, channels: web, order: 2 },
    { name: 'photo_dir', label: '站台照片資料夾 / Station photo folder', kind: 'folder', channels: web, order: 3 },
    { name: 'output_dir', label: '輸出資料夾 / Output folder', kind: 'folder', access: 'output', required: true, channels: web, order: 4 },
    { name: 'station', label: '改善站 / Station', kind: 'select', required: true, choices_source: 'fn:ncc-plan.stations', order: 10 },
    { name: 'dry_run', label: '執行方式 / Execution mode', kind: 'boolean', default: false, order: 11,
      true_label: '只試跑 / Dry run', false_label: '產生文件 / Render document' },
    { name: 'channels', label: '改善頻道 / Channels to improve', kind: 'text', order: 40 },
    { name: 'confirm_date', label: '確認日期（民國年） / Confirmation date (ROC)', kind: 'text', order: 60 },
    { name: 'completion_date', label: '預計完成日期（民國年） / Completion date (ROC)', kind: 'text', order: 70 },
    ...fields.map(([name, label], index) => ({ name, label, kind: 'boolean', default: false, group: 'systems', order: 200 + index,
      true_label: '打勾 / Selected', false_label: '不打勾 / Unselected' })),
  ],
  steps: [
    { capability: nccPrepare, inputs: { request: { source: 'run' } } },
    { capability: 'oep/request-input@1.0.0', when: proceed, inputs: {
      prompt: fixed('確認站台的改善規劃並產生 Word 文件 / Review the station plan and render the Word document'),
      fields: fixed([{ name: 'render', label: '產生文件 / Render document', kind: 'boolean', required: true,
        true_label: '產生文件 / Render document', false_label: '結束 / End' }]),
      summary: step(0, 'summary'),
    } },
    { capability: nccRender, when: proceed, inputs: { plan: step(0), consent: step(1, 'render') } },
  ],
  outputs: { plan: step(0, 'summary') },
};

export function stationOptions(catalogue: SelectedFile) {
  if (extname(catalogue.name).toLowerCase() !== '.json') throw nccInput();
  let stations: unknown;
  try {
    const json = new TextDecoder('utf-8', { fatal: true }).decode(catalogue.bytes);
    stations = objectRecord(JSON.parse(json))?.stations;
  } catch { throw nccInput(); }
  if (!Array.isArray(stations) || stations.length > 500) throw nccInput();
  const selected = new Map<string, { value: string; label: string; location: string }>();
  for (const row of stations) {
    const entry = objectRecord(row);
    const value = typeof entry?.station === 'string' ? entry.station.trim() : '';
    if (!value || value.length > 120) continue;
    const location = typeof entry?.location === 'string' ? entry.location.trim().slice(0, 50) : '';
    if (!selected.has(value)) selected.set(value, { value, label: location ? value + '（' + location + '）' : value, location });
  }
  return [...selected.values()].sort((a, b) => a.location.localeCompare(b.location, 'zh-TW') ||
    a.value.localeCompare(b.value, 'zh-TW')).map(({ value, label }) => ({ value, label }));
}

export function nccPhotos(station: string, candidates: SelectedFile[]) {
  const photos = new Map<string, SelectedFile>();
  for (const image of candidates) {
    const name = image.name.replaceAll('\\', '/');
    const ext = extname(name).toLowerCase();
    // Accept a station's folder itself or its parent with one subfolder per station.
    if (!['.png', '.jpg', '.jpeg'].includes(ext) || !['.', station.toLowerCase()].includes(dirname(name).toLowerCase())) continue;
    const label = basename(name, extname(name));
    if (!photos.has(label)) photos.set(label, image);
  }
  return photos;
}

export const fileDigest = (file: SelectedFile) => createHash('sha256').update(file.bytes).digest('hex');

export async function runNccWorker(root: string, operation: 'prepare' | 'render', input: Record<string, unknown>,
  workspace: ReadonlyMap<string, Uint8Array>, signal: AbortSignal, current: () => void) {
  const payload = new Map(['ncc_plan.py', 'ncc_document.py', 'ncc_rules.py'].map(name =>
    ['payload/' + name, readFileSync(atRepo('workers/workflows/' + name))]));
  const chunks: Buffer[] = [];
  let bytes = 0;
  const proof = objectRecord(await runPythonJob(root, payload, { entry: 'ncc_plan.py', timeoutMs: 35_000, dependencies: [] },
    { operation, ...input }, signal, current, async (method, params) => {
      if (operation !== 'render' || method !== 'workflow.document-chunk' || params.index !== chunks.length ||
          typeof params.base64 !== 'string' || params.base64.length > 64 * 1024) throw nccInput();
      const chunk = Buffer.from(params.base64, 'base64');
      bytes += chunk.length;
      if (!chunk.length || bytes > nccFileLimit || chunk.toString('base64') !== params.base64) throw nccInput();
      chunks.push(chunk);
      return null;
    }, 100 * 1024, undefined, workspace));
  if (!proof || operation === 'render' && (proof.chunks !== chunks.length || !bytes || !Array.isArray(proof.warnings))) throw nccInput();
  return { proof, data: Buffer.concat(chunks, bytes) };
}
