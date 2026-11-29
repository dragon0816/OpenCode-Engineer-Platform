// General OCR for Workflows, the sandbox and the built-in agent (design OEP_AGENT_CAPABILITY_BUILDER 3.3 (5)).
// It reuses BI's documentOcr: Windows OCR first, and the Gateway image model only after the model probe passed and the
// caller's classification allows it (D12: the company Gateway counts as an internal service). PDFs go through the BI
// document converter, which keeps text-layer pages and rasterizes the others for OCR.
import { documentFileLimit, documentOcr, type DocumentOcr, type OcrOptions } from '../bi/document-ocr.ts';
import { documentWorker, DocumentWorkerError, type Projection } from '../bi/document-worker.ts';
import type { OcrLanguage } from '../bi/windows-ocr.ts';
import type { Runtime } from '../../../launcher/src/runtime.ts';
import { HttpError } from '../http/errors.ts';

/** The JSON-RPC method sandbox and plugin Python use for OCR. `bi.ocr` stays as the BI plugin's older name. */
export const documentsOcrMethod = 'documents.ocr';
export const ocrMethods = new Set([documentsOcrMethod, 'bi.ocr']);

export type OcrEngine = 'auto' | 'local' | 'model';
export type OcrBox = [number, number, number, number];
export type OcrTextLine = { text: string; box: OcrBox | null };
export type OcrPageResult = { page: number; status: 'text-layer' | 'local' | 'model' | 'failed'; engine?: string;
  width?: number; height?: number; lines: OcrTextLine[]; warning?: string };
export type OcrResult = { kind: 'image' | 'pdf'; pages: OcrPageResult[]; text: string; engines: string[]; warnings: string[] };

const maxLines = 800;
const maxText = 32 * 1024;
const maxLine = 500;
const ocrInvalid = () => new HttpError(422, 'ocr-input-invalid');
const ocrEmpty = () => new HttpError(422, 'ocr-no-text');

export function documentKind(bytes: Uint8Array): { kind: 'image'; mime: 'image/png' | 'image/jpeg' } | { kind: 'pdf' } | undefined {
  const head = Buffer.from(bytes.subarray(0, 8));
  if (head.toString('hex') === '89504e470d0a1a0a') return { kind: 'image', mime: 'image/png' };
  if (head.subarray(0, 3).toString('hex') === 'ffd8ff') return { kind: 'image', mime: 'image/jpeg' };
  if (head.subarray(0, 5).toString('latin1') === '%PDF-') return { kind: 'pdf' };
}

export function parseOcrRequest(language: unknown, engine: unknown) {
  const lang = language ?? 'auto';
  const mode = engine ?? 'auto';
  if (!['auto', 'en-US', 'zh-Hant-TW'].includes(String(lang)) || !['auto', 'local', 'model'].includes(String(mode))) throw ocrInvalid();
  return { language: lang as OcrLanguage, engine: mode as OcrEngine };
}

/**
 * The OCR options for a caller. `gateway` is true only when the work runs for an assistant on the company Gateway, which
 * is the classification rule for sending an image to the Gateway image model. Otherwise OCR stays local.
 */
export function ocrOptions(language: OcrLanguage, engine: OcrEngine, gateway: boolean): OcrOptions {
  return { language, mode: gateway ? engine : 'local' };
}

function clip(lines: OcrTextLine[]) {
  const kept: OcrTextLine[] = [];
  let size = 0;
  for (const line of lines) {
    const text = line.text.replace(/\s+/g, ' ').trim().slice(0, maxLine);
    if (!text) continue;
    size += Buffer.byteLength(text) + 1;
    if (kept.length >= maxLines || size > maxText) break;
    kept.push({ text, box: line.box });
  }
  return kept;
}

function textLines(text: string): OcrTextLine[] {
  return text.split(/\r?\n/).map(line => ({ text: line, box: null }));
}

/** Recognizes one image or PDF. Throws `ocr-input-invalid` for other files and `ocr-no-text` when nothing was read. */
export async function recognizeDocument(bytes: Uint8Array, options: OcrOptions, knowledge: Runtime['knowledge'], model: string | undefined,
  signal: AbortSignal, recognize: DocumentOcr = documentOcr(options, knowledge?.ocrVision, model)): Promise<OcrResult> {
  const detected = documentKind(bytes);
  if (!detected || !bytes.length || bytes.length > documentFileLimit) throw ocrInvalid();
  const pages: OcrPageResult[] = [];
  if (detected.kind === 'image') {
    const page = await recognize({ page: 1, mime: detected.mime, base64: Buffer.from(bytes).toString('base64') }, signal);
    const lines = page.lines?.length && page.status === 'local' ? page.lines.map(({ text, box }) => ({ text, box: [...box] as OcrBox }))
      : textLines(page.text ?? '');
    pages.push({ page: 1, status: page.status, ...(page.ocr && { engine: page.ocr.engine }),
      ...(page.width && { width: page.width, height: page.height }), lines, ...(page.warning && { warning: page.warning }) });
  } else {
    let projection: Projection;
    try { projection = await documentWorker<Projection>(['convert', 'pdf', ''], Buffer.from(bytes), signal, recognize); }
    catch (error) {
      signal.throwIfAborted();
      if (error instanceof DocumentWorkerError && error.issue === 'empty') throw ocrEmpty();
      throw ocrInvalid();
    }
    const statuses = new Map((projection.pages ?? []).map(page => [page.locator, page]));
    const segments = new Map(projection.segments.map(segment => [segment.locator, segment]));
    const locators = [...new Set([...statuses.keys(), ...segments.keys()])].filter(locator => /^page:\d+$/.test(locator));
    for (const locator of locators.sort((a, b) => Number(a.slice(5)) - Number(b.slice(5)))) {
      const status = statuses.get(locator);
      const segment = segments.get(locator);
      const lines = segment?.lines?.length ? segment.lines.map(({ text, box }) => ({ text, box: [...box] as OcrBox })) : textLines(segment?.text ?? '');
      pages.push({ page: Number(locator.slice(5)), status: status?.status ?? 'text-layer',
        ...(segment?.ocr && { engine: segment.ocr.engine }), ...(segment?.width && { width: segment.width, height: segment.height }),
        lines, ...(status?.warning && { warning: status.warning }) });
    }
  }
  let budget = maxText;
  let count = 0;
  for (const page of pages) {
    page.lines = clip(page.lines).filter(line => {
      budget -= Buffer.byteLength(line.text) + 1;
      return budget >= 0 && ++count <= maxLines;
    });
  }
  const text = pages.map(page => page.lines.map(line => line.text).join('\n')).filter(Boolean).join('\n\n');
  if (!/[\p{L}\p{N}]/u.test(text)) throw ocrEmpty();
  return { kind: detected.kind, pages, text, engines: [...new Set(pages.flatMap(page => page.engine ? [page.engine] : []))],
    warnings: [...new Set(pages.flatMap(page => page.warning ? [page.warning] : []))] };
}

/**
 * The `documents.ocr` host call for sandbox Python. One image per call, the same frame as BI's `bi.ocr`; pages count up.
 * The reply carries text lines and positions only.
 */
export function sandboxOcr(options: OcrOptions, knowledge: Runtime['knowledge'], model: string | undefined): DocumentOcr {
  return documentOcr(options, knowledge?.ocrVision, model);
}
