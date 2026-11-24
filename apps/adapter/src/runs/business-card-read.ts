// Card field reading and signature boundaries adapted from AEP
// src/capabilities/business_cards/{reading,signatures,harvest}.py.
// Source: dragon0816/agentic-engineering-platform@861d0c0ca0813073f3944d4aff88818980beff2a
import { readFileSync } from 'node:fs';
import { extname } from 'node:path';
import { atRepo } from '../../../launcher/src/paths.ts';
import type { Runtime } from '../../../launcher/src/runtime.ts';
import { documentOcr, workflowImageMode } from '../bi/document-ocr.ts';
import { objectRecord } from '../opencode/tool-transport.ts';
import { runPythonJob } from '../plugins/python.ts';
import { cardFields, cardInputError, maxCardCandidates } from './business-card-store.ts';

export type SelectedFile = { name: string; bytes: Buffer };
const labels = new Map(Object.entries({
  name: 'name', 姓名: 'name', 'english name': 'romanised_name', 英文名: 'romanised_name',
  company: 'company', 公司: 'company', 'tax id': 'company_tax_id', 統編: 'company_tax_id', 統一編號: 'company_tax_id',
  'business group': 'business_group', 事業群: 'business_group', division: 'division', 部門: 'department', department: 'department',
  title: 'title', 職稱: 'title', tel: 'phone', phone: 'phone', 電話: 'phone',
  ext: 'ext', 分機: 'ext', mobile: 'mobile', 手機: 'mobile', fax: 'fax', 傳真: 'fax', email: 'email',
  address: 'address', 地址: 'address', website: 'website', 網站: 'website',
}));
const emailPattern = /[\w.!#$%&'*+/=?^{}~-]+@[\p{L}\d.-]+\.[\p{L}]{2,}/iu;

export function readContact(text: string, evidence: { name?: string; email?: string } = {}) {
  const result: Record<string, string> = {};
  const lines: string[] = [];
  const normalized = text.normalize('NFKC').replace(/\r/g, '');
  for (const line of normalized.split('\n').map(item => item.trim()).filter(Boolean).slice(0, 40)) {
    const labelled = /^([^:]{1,25}):\s*(.+)$/.exec(line);
    const field = labelled && labels.get(labelled[1].trim().toLowerCase());
    const email = emailPattern.exec(line)?.[0];
    if (email && !result.email) result.email = email;
    if (field && field !== 'email') result[field] = labelled![2].slice(0, 200);
    else if (!email && /^https?:\/\//i.test(line)) result.website = line.slice(0, 200);
    else if (!email && /^\+?\d[\d ()#.-]{6,}$/.test(line)) result.phone ??= line.slice(0, 60);
    else if (!email && !labelled && !/^(?:thanks|thank you|regards|best regards|kind regards|sincerely|--)[,.!]?$/i.test(line)) {
      lines.push(line.slice(0, 120));
    }
  }
  result.email ||= evidence.email && emailPattern.exec(evidence.email)?.[0] || '';
  result.name ||= evidence.name || lines.shift() || '';
  if (lines[0]?.toLowerCase() === result.name.toLowerCase()) lines.shift();
  // Conventional signature order is name, role, organization. A single
  // remaining line usually names the organization.
  if (!result.title && lines.length > 1) result.title = lines.shift()!;
  if (!result.company && lines.length) result.company = lines.shift()!;
  return Object.fromEntries(cardFields.filter(field => result[field]).map(field => [field, result[field]]));
}

export async function readCardPhoto(file: SelectedFile, knowledge: Runtime['knowledge'], model: string, allowVision: boolean, signal: AbortSignal) {
  const ext = extname(file.name).toLowerCase();
  if (!['.png', '.jpg', '.jpeg'].includes(ext)) throw cardInputError();
  const recognize = documentOcr(workflowImageMode(allowVision), knowledge?.ocrVision, model);
  const result = await recognize({ page: 1, mime: ext === '.png' ? 'image/png' : 'image/jpeg', base64: file.bytes.toString('base64') }, signal);
  if (!result.text) throw cardInputError();
  return readContact(result.text);
}

export async function harvestCardSignatures(workerRoot: string, files: SelectedFile[], domain: unknown, signal: AbortSignal, current: () => void) {
  if (domain != null && (typeof domain !== 'string' || !/^@?[\w.-]{3,200}$/.test(domain))) throw cardInputError();
  const wanted = typeof domain === 'string' ? domain.toLowerCase().replace(/^@/, '') : '';
  const selected = new Map<string, Uint8Array>();
  for (const file of files) {
    const suffix = extname(file.name).toLowerCase();
    if (!['.eml', '.msg'].includes(suffix)) continue;
    if (file.bytes.length > 1024 * 1024 || selected.size >= maxCardCandidates) throw cardInputError();
    selected.set(String(selected.size + 1) + suffix, file.bytes);
  }
  if (!selected.size) throw cardInputError();
  const payload = new Map([['payload/card_signatures.py', readFileSync(atRepo('workers/workflows/card_signatures.py'))]]);
  const proof = objectRecord(await runPythonJob(workerRoot, payload,
    { entry: 'card_signatures.py', dependencies: [], timeoutMs: 25_000 }, [...selected.keys()], signal, current,
    () => { throw cardInputError(); }, undefined, undefined, selected));
  if (!Array.isArray(proof?.messages) || typeof proof.skipped !== 'number') throw cardInputError();
  const seen = new Set<string>();
  const candidates = proof.messages.flatMap(message => {
    const item = objectRecord(message);
    if (typeof item?.name !== 'string' || typeof item.email !== 'string' || typeof item.signature !== 'string') throw cardInputError();
    const email = item.email.toLowerCase();
    if (wanted && !email.endsWith('@' + wanted) && !email.split('@')[1]?.endsWith('.' + wanted) || email && seen.has(email)) return [];
    if (email) seen.add(email);
    const contact = readContact(item.signature, { name: item.name, email: item.email });
    if (item.email && emailPattern.exec(item.email)?.[0] === item.email) contact.email = item.email;
    return contact.name || contact.email ? [contact] : [];
  });
  return { candidates: candidates.map((contact, index) => ({ candidate_id: String(index + 1), ...contact })),
    scanned: selected.size, skipped: selected.size - candidates.length };
}
