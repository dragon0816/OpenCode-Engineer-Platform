import { createHash, randomUUID } from 'node:crypto';
import { createReadStream, createWriteStream, existsSync, mkdirSync, readdirSync, renameSync, rmdirSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { pipeline } from 'node:stream/promises';
import { Transform } from 'node:stream';
import { canonical, sha256 } from '../../../../packages/knowledge/src/snapshot.ts';
import { parseSkill, readSkillFolder, readSkillZip } from '../runs/capability-library.ts';
import { checkDirectory, openWorkspaceFile } from '../runs/workspace.ts';
import { conversionMarkdownLimit } from './conversion-markdown.ts';
import { markdownLines } from '../../../web/src/conversion-markers.js';
import type { Projection, Segment } from './document-worker.ts';
import type { OfficeFile } from '../runs/attachments.ts';

export const builtinConvertSkill = 'bi-document-convert';
export const convertRevisionFormat = 'oep.bi.convert/v1';
export type ConvertChoice = { skill?: string; agent?: string };
export type ConvertPolicy = { skill: string; agent: string };
export type ConvertIssue = { code: 'coverage' | 'table' | 'link' | 'asset' | 'limit' | 'video' | 'agent-skipped' |
  'unsupported' | 'office-projection' | 'markup' | 'unsafe-markup' | 'visual-reference' | 'images-skipped' | 'projection-unavailable' |
  'script-failed' | 'script-output';
  detail: string; severity?: 'warning' | 'notice' };
export const conversionBlocked = (issues?: ConvertIssue[]) => Boolean(issues?.some(({ code, severity }) => code !== 'agent-skipped' && !severity));
export const conversionNeedsAck = (issues?: ConvertIssue[]) => Boolean(issues?.some(({ severity }) => severity === 'warning'));
export type ConvertAsset = { path: string; mime: string; sha256: string; bytes: number };
export type ConvertManifest = { format: typeof convertRevisionFormat; source: string; policy: ConvertPolicy;
  sections: { locator: string; start: number; end: number; status: 'converted' | 'blank' | 'unsupported' }[];
  assets: ConvertAsset[]; issues: ConvertIssue[] };
export type SkillPackage = { id: string; name: string; instructions: string; files: Map<string, Uint8Array> };
export type ConvertAgent = { id: string; label: string; provider: string };
export type ConvertAgentOutput = { sections: { locator: string; text: string }[]; images?: Projection['images'] };
type AgentSection = ConvertAgentOutput['sections'][number];
type GatewaySection = AgentSection & { tableContinuation?: true };
type SectionPart = GatewaySection & { separator: string; tableContinues?: true };

function splitSection({ locator, text, tableContinuation, tableContinues }: SectionPart): [SectionPart, SectionPart] | undefined {
  let middle = Math.floor(text.length / 2);
  if (!text.slice(0, middle).isWellFormed()) middle--;
  const nearby = text.slice(middle, Math.min(text.length - 1, middle + 256));
  const boundary = /\n[ \t]*\n\s*/u.exec(nearby) ?? /\n\s*/u.exec(nearby) ?? /\s+/u.exec(nearby);
  let separator = boundary && boundary.index < middle / 2 ? boundary[0] : '';
  if (separator) middle += boundary!.index;
  let header = '';
  for (const { lines, index, offset, fenced, openingFence } of markdownLines(text)) {
    if (offset > middle + separator.length) break;
    if (fenced || openingFence || !tableHeader(lines[index], lines[index + 1])) continue;
    let rowOffset = offset + lines[index].length + lines[index + 1].length + 2;
    const rows: number[] = [];
    for (let row = index + 2; lines[row]?.includes('|'); row++) {
      rows.push(rowOffset);
      rowOffset += lines[row].length + 1;
    }
    if (middle >= rowOffset - 1 || middle + separator.length <= offset) continue;
    const nextRow = rows.slice(1).find(start => start > middle) ?? rows.at(-1);
    if (rows.length >= 2 && nextRow !== undefined) {
      middle = nextRow - 1;
      separator = '\n';
      header = lines[index] + '\n' + lines[index + 1] + '\n';
    } else if (offset > 0) {
      middle = offset - 1;
      separator = '\n';
    } else if (rowOffset < text.length) {
      middle = rowOffset - 1;
      separator = '\n';
    } else return;
    break;
  }
  const left = text.slice(0, middle);
  const right = text.slice(middle + separator.length);
  // A single oversized row cannot be divided while preserving the table.
  if (!left || !right || header.length + right.length >= text.length) return;
  return [{ locator, text: left, separator, tableContinuation, ...(header && { tableContinues: true }) },
    { locator, text: header + right, separator: '', tableContinues, ...(header && { tableContinuation: true }) }];
}

// Use serialized bytes as a conservative proxy for tokens, including escaping and locator overhead.
const gatewaySectionBudget = 12_000;
export const gatewayConversionRequestLimit = 100;
export class GatewayConversionRequestLimitError extends Error {
  constructor() { super(`Gateway conversion exceeded ${gatewayConversionRequestLimit} requests`); }
}
const conversionImageLimit = 12;

function gatewaySectionGroups(sections: AgentSection[]) {
  const groups: SectionPart[][] = [];
  let size = 2;
  const append = (part: SectionPart) => {
    const { locator, text, separator, tableContinuation } = part;
    const bytes = Buffer.byteLength(JSON.stringify({ locator, text, tableContinuation })) + 1;
    const split = bytes + 2 > gatewaySectionBudget && text.length > 2 ? splitSection(part) : undefined;
    if (split) {
      const [left, right] = split;
      append(left);
      append({ ...right, separator });
      return;
    }
    if (!groups.length || size + bytes > gatewaySectionBudget || groups.at(-1)!.at(-1)?.locator === locator) {
      groups.push([]);
      size = 2;
    }
    groups.at(-1)!.push(part);
    size += bytes;
  };
  for (const section of sections) append({ ...section, separator: '' });
  return groups;
}

function continuationRows(text: string, input: string) {
  const body = text.trim();
  const lines = body.split('\n');
  if (!tableHeader(lines[0], lines[1])) return body;
  const header = tableCells(lines[0]);
  const source = input.split('\n');
  if (JSON.stringify(header) !== JSON.stringify(tableCells(source[0]))) return body;
  // Rows can themselves look like a header and separator. Keep them when the
  // continuation has the expected number of rows and starts with that data.
  if (lines[0] === source[2] && lines[1] === source[3] && lines.length === source.length - 2) return body;
  return lines.slice(2).join('\n');
}

export async function convertGatewaySections(sections: AgentSection[], complete: (sections: GatewaySection[], whole: boolean) =>
  Promise<ConvertAgentOutput | undefined>) {
  const groups = gatewaySectionGroups(sections);
  const images: NonNullable<Projection['images']> = [];
  const seenImages = new Set<string>();
  let requests = 0;
  const request = async (group: SectionPart[], whole: boolean): Promise<AgentSection[]> => {
    if (requests >= gatewayConversionRequestLimit) throw new GatewayConversionRequestLimitError();
    requests++;
    const result = await complete(group.map(({ locator, text, tableContinuation }) =>
      ({ locator, text, ...(tableContinuation && { tableContinuation }) })), whole);
    if (result) {
      for (const image of result.images ?? []) {
        if (seenImages.has(image.asset)) continue;
        seenImages.add(image.asset);
        if (images.length < conversionImageLimit) images.push(image);
      }
      const byLocator = new Map(group.map(part => [part.locator, part]));
      return result.sections.map(({ locator, text }) => {
        const part = byLocator.get(locator);
        const converted = part?.tableContinuation ? continuationRows(text, part.text) : text;
        return { locator, text: part?.tableContinues ? converted.trimEnd() : converted };
      });
    }
    if (group.length > 1) {
      const middle = Math.floor(group.length / 2);
      const left = await request(group.slice(0, middle), false);
      const right = await request(group.slice(middle), false);
      return [...left, ...right];
    }
    const [section] = group;
    const split = section.text.length > 256 ? splitSection(section) : undefined;
    if (!split) throw new Error('Gateway conversion response was truncated');
    const [first, second] = split;
    const left = await request([first], false);
    const right = await request([second], false);
    return left.length && right.length ? [{ locator: section.locator, text: left[0].text + first.separator + right[0].text }] : [];
  };
  const merged = new Map<string, string | undefined>();
  for (const group of groups) {
    const result = await request(group, groups.length === 1);
    const byLocator = new Map(result.map(({ locator, text }) => [locator, text]));
    for (const { locator, separator } of group) {
      const text = byLocator.get(locator);
      const previous = merged.has(locator) ? merged.get(locator) : '';
      merged.set(locator, text === undefined || previous === undefined ? undefined : previous + text + separator);
    }
  }
  return { sections: sections.flatMap(({ locator }) => {
    const text = merged.get(locator);
    return text === undefined ? [] : [{ locator, text }];
  }), images, skippedImages: seenImages.size - images.length };
}

export function importConvertSkill(input: string | Uint8Array): SkillPackage {
  const files = typeof input === 'string' ? readSkillFolder(input) : readSkillZip(input);
  const { name } = parseSkill(files);
  if (!files.has('convert.py') || name === builtinConvertSkill ||
      new Set([...files.keys()].map(path => path.toLowerCase())).size !== files.size ||
      [...files.keys()].some(path => !/\.(?:py|txt|md|json|ya?ml)$/i.test(path))) {
    throw new Error('Invalid BI convert skill');
  }
  const manifest = [...files].sort(([a], [b]) => a.localeCompare(b, 'en')).map(([path, bytes]) => [path, sha256(bytes)]);
  return { id: sha256(canonical(manifest)), name, instructions: Buffer.from(files.get('SKILL.md')!).toString('utf8'), files };
}

export function convertPolicy(source: ConvertChoice = {}, domain: ConvertChoice = {}, base: ConvertChoice = {}): ConvertPolicy {
  return { skill: source.skill || domain.skill || base.skill || builtinConvertSkill,
    agent: source.agent || domain.agent || base.agent || '' };
}

const markdownLinks = /(?<!!)(!)?\[((?:\\.|[^\\\]\n])*)\]\(\s*(<[^<>\n]+>|[^\s()]+(?:\([^\s()]*\)[^\s()]*)*)(\s+(?:"[^"\n]*"|'[^'\n]*'|\([^)\n]*\)))?\s*\)/g;
const definitions = /^ {0,3}\[([^\[\]\n]+)\]:[ \t]*(<[^<>\n]+>|\S+)/;
const referenceLinks = /(!)?\[([^\[\]\n]+)\](?:\[([^\[\]\n]*)\])?/g;
const referenceKey = (value: string) => value.trim().replace(/\s+/g, ' ').toLowerCase();
const destination = (value: string) => value.startsWith('<') && value.endsWith('>') ? value.slice(1, -1) : value;
const mediaExt = new Map([['image/png', 'png'], ['image/jpeg', 'jpg'], ['image/gif', 'gif'], ['image/webp', 'webp'], ['image/svg+xml', 'svg']]);
export const relativeAsset = /^assets\/image-(\d{1,3})\.(?:png|jpg|gif|webp|svg)$/;

export function conversionAssetPath(asset: string, mime: string) {
  const number = /^image:(\d{1,3})$/.exec(asset)?.[1];
  const extension = mediaExt.get(mime);
  return number && extension ? `assets/image-${number}.${extension}` : undefined;
}

function tableCells(line: string) {
  const cells = [''];
  for (const token of line.trim().match(/(?<!\x60)(\x60+)(?!\x60).*?(?<!\x60)\1(?!\x60)|\\.|[^|\\\x60]+|[\\|\x60]/g) ?? []) {
    if (token === '|') cells.push('');
    else cells[cells.length - 1] += token;
  }
  if (line.trimStart().startsWith('|')) cells.shift();
  if (cells.length > 1 && cells.at(-1) === '') cells.pop();
  return cells.map(value => value.trim());
}

function tableHeader(header: string, separator?: string) {
  if (!header.includes('|') || !separator?.includes('|')) return false;
  const columns = tableCells(separator);
  return tableCells(header).length === columns.length && columns.every(value => /^:?-{3,}:?$/.test(value));
}

const scriptMarkup = /<\/?script\b/i;
const eventAttribute = /[\s\/"'\x60]on[a-z][\w:-]*\s*=/i;
const htmlTags = /<\/?[a-z][\w-]*(?=[\s/>])(?:[^"'<>]|"[^"]*"|'[^']*')*>/gi;
const unsafeTag = (tag: string) => scriptMarkup.test(tag) || eventAttribute.test(tag);

export function unsafeConversionMarkup(markdown: string) {
  const raw = Array.from(markdownLines(markdown), ({ line, fenced }) => fenced ? '' : line).join('\n');
  if (scriptMarkup.test(raw)) return true;
  // Check malformed tags as well as tags containing quoted angle brackets.
  for (const [tag] of raw.matchAll(/<[a-z][^>]*/gi)) if (eventAttribute.test(tag)) return true;
  for (const [tag] of raw.matchAll(htmlTags)) if (eventAttribute.test(tag)) return true;
  return false;
}

function linkDefinitions(segments: Segment[]) {
  const refs = new Map<string, string>();
  for (const segment of segments) for (const { line, fenced, openingFence } of markdownLines(segment.text)) {
    if (fenced || openingFence) continue;
    const definition = definitions.exec(line);
    if (definition && !refs.has(referenceKey(definition[1]))) refs.set(referenceKey(definition[1]), destination(definition[2]));
  }
  return refs;
}

function structure(markdown: string, refs: ReadonlyMap<string, string>) {
  const tables: string[] = [];
  const links: { image: boolean; href: string; definition?: boolean }[] = [];
  const proseLines: string[] = [];
  for (const { lines, index: i, line, fenced, openingFence } of markdownLines(markdown)) {
    if (fenced || openingFence) continue;
    const definition = definitions.exec(line);
    if (definition) {
      links.push({ image: false, href: destination(definition[2]), definition: true });
      continue;
    }
    const prose = line.replace(/(?<!\x60)(\x60+)(?!\x60).*?(?<!\x60)\1(?!\x60)/g, '');
    for (const [, image, , href] of prose.matchAll(markdownLinks)) links.push({ image: Boolean(image), href: destination(href) });
    const remaining = prose.replace(markdownLinks, '');
    proseLines.push(remaining);
    for (const [, image, label, name] of remaining.matchAll(referenceLinks)) {
      const href = refs.get(referenceKey(name || label));
      if (href || name !== undefined) links.push({ image: Boolean(image), href: href ?? '[' + (name || label) + ']' });
    }
    const separator = /^\s*\|?\s*:?-+/.test(line) && line.includes('|') &&
      (lines[i - 1]?.includes('|') || /^\s*\|?\s*:?-{3,}/.test(line));
    if (!separator) continue;
    const width = tableCells(line).length;
    let rows = 0;
    let valid = tableHeader(lines[i - 1] ?? '', line);
    for (let j = i + 1; lines[j]?.includes('|'); j++) {
      rows++;
      if (tableCells(lines[j]).length !== width) valid = false;
    }
    tables.push(valid ? `${width}x${rows}` : 'invalid');
  }
  let markup = false;
  const prose = proseLines.join('\n');
  for (const { 0: tag, index } of prose.matchAll(htmlTags)) {
    if (prose[index - 1] === '\\') continue;
    if (!unsafeTag(tag)) markup = true;
    for (const [, name, double, single, bare] of tag.matchAll(/\s(href|src|poster)\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s>]+))/gi)) {
      links.push({ image: name.toLowerCase() !== 'href', href: double ?? single ?? bare });
    }
  }
  return { tables, links, markup };
}

const normalizeVisualReference = (text: string) =>
  text.replace(/\\([!-\/:-@\[-\x60{-~])/g, '$1').replace(/"/g, '').replace(/\s+/g, ' ').trim().toLowerCase();

export function referencedConversionAssets(sections: AgentSection[]) {
  const refs = linkDefinitions(sections);
  return new Set(sections.flatMap(({ text }) => structure(text, refs).links
    .filter(({ href, definition }) => !definition && (relativeAsset.test(href) || /^bi-asset:image:\d{1,3}$/.test(href)))
    .map(({ href }) => href)));
}

function sectionAnchors(segments: Segment[]) {
  const anchors = new Set<string>();
  for (const { anchor, locator, text } of segments) {
    const named = locator.startsWith('#') ? locator.slice(1) : locator.replace(':', '-');
    anchors.add(named);
    if (anchor) anchors.add(encodeURIComponent(anchor));
    for (const heading of text.matchAll(/^#{1,6} (.+)$/gm)) {
      anchors.add(encodeURIComponent(heading[1].trim().toLowerCase().replace(/[^\p{L}\p{N}_ -]/gu, '').replace(/ +/g, '-')));
    }
  }
  return anchors;
}

export function validateConversion(segments: Segment[], inventory: readonly string[], paths: ReadonlySet<string>, expected?: Segment[]) {
  const issues: ConvertIssue[] = [];
  const reported = new Set<string>();
  const report = (code: ConvertIssue['code'], detail: string, severity?: ConvertIssue['severity']) => {
    const key = JSON.stringify([code, detail, severity]);
    if (!reported.has(key)) {
      reported.add(key);
      issues.push({ code, detail, ...(severity && { severity }) });
    }
  };
  const locators = new Set<string>();
  const anchors = sectionAnchors(segments);
  const expectedLocators = new Set(inventory);
  const refs = linkDefinitions(segments);
  const priorRefs = expected && linkDefinitions(expected);
  const byLocator = new Map(expected?.map(segment => [segment.locator, segment]));
  for (const { locator, text, empty, unit = empty ? 'blank' : undefined } of segments) {
    if (!expectedLocators.has(locator) || locators.has(locator) || !unit && !text.trim()) report('coverage', locator);
    if (unit === 'unsupported') report('unsupported', locator, 'warning');
    locators.add(locator);
    const { tables, links, markup } = structure(text, refs);
    if (unsafeConversionMarkup(text)) report('unsafe-markup', locator);
    if (markup) report('markup', locator, 'warning');
    if (tables.includes('invalid')) report('table', locator);
    for (const { image, href } of links) {
      if (paths.has(href)) continue;
      if (image && href === 'assets/unsupported') report('unsupported', locator, 'warning');
      else if (image) report('asset', href, /^assets\/image-\d{1,3}\.unavailable$/.test(href) ? 'warning' : undefined);
      else if (href.startsWith('#') && anchors.has(href.slice(1))) continue;
      else {
        const url = URL.parse(href);
        if (!url || !['https:', 'http:', 'mailto:'].includes(url.protocol) || url.username || url.password) report('link', href);
      }
    }
    const before = byLocator.get(locator);
    if (!before) continue;
    const prior = structure(before.text, priorRefs!);
    if (prior.tables.some((table, index) => table !== tables[index])) report('table', locator);
    const seen = new Set(links.map(({ image, href }) => JSON.stringify([image, href])));
    for (const { image, href, definition } of prior.links) {
      if (!definition && !seen.has(JSON.stringify([image, href]))) report(image ? 'asset' : 'link', href);
    }
    for (const video of before.text.matchAll(/video at original (?:page|slide) \d+/g)) {
      if (!text.includes(video[0])) report('video', locator);
    }
    if (before.visuals?.length) {
      const normalized = normalizeVisualReference(text);
      if (before.visuals.some(visual => !normalized.includes(normalizeVisualReference(visual)))) report('visual-reference', locator);
    }
  }
  for (const locator of inventory) if (!locators.has(locator)) report('coverage', locator);
  if (!segments.length) report('coverage', 'source');
  if (segments.length > 1 && segments.some(({ text }) => /<\/?[a-z]/i.test(text)) &&
      !issues.some(({ code }) => code === 'unsafe-markup') && unsafeConversionMarkup(segments.map(({ text }) => text).join('\n\n'))) {
    report('unsafe-markup', 'converted.md');
  }
  if (segments.length > 1500 || segments.reduce((total, item) => total + Buffer.byteLength(item.text) + 2, 0) > conversionMarkdownLimit) {
    report('limit', 'converted.md');
  }
  return issues.sort((a, b) => Number(Boolean(a.severity)) - Number(Boolean(b.severity)));
}

export function convertAgentOutput(value: unknown, segments: readonly AgentSection[]): ConvertAgentOutput {
  if (!value || typeof value !== 'object' || !Array.isArray((value as ConvertAgentOutput).sections)) throw new Error('Invalid conversion result');
  const { sections, images } = value as ConvertAgentOutput;
  const locators = new Set(segments.map(({ locator }) => locator));
  if (sections.length > segments.length || new Set(sections.map(section => section?.locator)).size !== sections.length ||
      sections.some(section => !locators.has(section?.locator) || typeof section.text !== 'string' ||
        !section.text.isWellFormed() || section.text.length > conversionMarkdownLimit)) {
    throw new Error('Invalid conversion sections');
  }
  if (images !== undefined && (!Array.isArray(images) || images.length > conversionImageLimit || images.some(image =>
    !/^image:[1-9]\d{0,2}$/.test(image?.asset) || !image.embedded || !mediaExt.has(image.embedded.mime) ||
      image.embedded.mime === 'image/svg+xml' || typeof image.embedded.base64 !== 'string' || image.embedded.base64.length > 11_184_812))) {
    throw new Error('Invalid conversion assets');
  }
  return { sections, images };
}

/** Names the first part of an owner script's result that the conversion cannot use, or undefined when it can. */
export function scriptOutputProblem(value: unknown, segments: readonly AgentSection[]): string | undefined {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return 'result';
  const { sections } = value as { sections?: unknown };
  if (!Array.isArray(sections)) return 'sections';
  if (sections.length > segments.length) return 'sections: more sections than the source has';
  const locators = new Set(segments.map(({ locator }) => locator));
  const seen = new Set<unknown>();
  for (const [index, section] of sections.entries()) {
    const { locator, text } = (section ?? {}) as { locator?: unknown; text?: unknown };
    if (!locators.has(locator as string)) return `sections[${index}].locator: unknown locator`;
    if (seen.has(locator)) return `sections[${index}].locator: repeated locator`;
    seen.add(locator);
    if (typeof text !== 'string' || !text.isWellFormed()) return `sections[${index}].text`;
    if (text.length > conversionMarkdownLimit) return `sections[${index}].text: too long`;
  }
  try { convertAgentOutput(value, segments); } catch { return 'images'; }
  return undefined;
}

export const markdownForAssetPaths = (markdown: string, assets: ConvertAsset[]) =>
  markdown.replace(/\]\(bi-asset:image:(\d{1,3})\)/g, (_, number) =>
    `](${assets.find(item => relativeAsset.exec(item.path)?.[1] === number)?.path ?? 'assets/image-' + number + '.unavailable'})`);

export function bundleFromProjection(projection: Projection, policy: ConvertPolicy, inventory: string[],
  assetInfo: (digest: string) => { mime: string; bytes: Uint8Array }, expected?: Segment[], baseUrl?: string) {
  const assets = Object.entries(projection.assets ?? {}).flatMap(([asset, digest]) => {
    const info = assetInfo(digest);
    const path = conversionAssetPath(asset, info.mime);
    return path ? [{ path, mime: info.mime, sha256: digest, bytes: info.bytes.length }] : [];
  });
  const segments = projection.segments.map(segment => {
    const text = markdownForAssetPaths(segment.text.replace(/\r\n?/g, '\n'), assets);
    return { ...segment, text: baseUrl ? text.replace(markdownLinks, (match, image, label, href, title) => {
      const target = destination(href);
      if (image || target.startsWith('#') || URL.parse(target)?.protocol || relativeAsset.test(target)) return match;
      const resolved = URL.parse(target, baseUrl);
      return resolved && ['https:', 'http:'].includes(resolved.protocol) && !resolved.username && !resolved.password ?
        `[${label}](${resolved.href.replace(/[()]/g, character => character === '(' ? '%28' : '%29')}${title ?? ''})` : match;
    }) : text };
  });
  let markdown = '';
  const sections = segments.map(({ locator, text, unit, empty }, index) => {
    if (index) markdown += '\n\n';
    const start = markdown.length;
    markdown += text;
    return { locator, start, end: markdown.length, status: unit ?? (empty ? 'blank' : 'converted') as 'blank' | 'converted' | 'unsupported' };
  });
  const issues = validateConversion(segments, inventory, new Set(assets.map(({ path }) => path)), expected);
  const manifest: ConvertManifest = { format: convertRevisionFormat, source: projection.sha256, policy, assets, sections, issues };
  return { markdown, manifest, segments };
}

/** The database indexes completed bundles. The files are written before that index changes. */
export class ConvertFiles {
  private readonly root: string;

  constructor(root: string) { this.root = root; }

  private directory(...parts: string[]) {
    let path = this.root;
    checkDirectory(path);
    for (const part of parts) {
      path = join(path, part);
      mkdirSync(path, { recursive: true });
      checkDirectory(path);
    }
    return path;
  }

  original(digest: string, limit: number) {
    if (!/^[a-f0-9]{64}$/.test(digest)) throw new Error('Invalid BI original');
    const path = this.directory('bi-conversions', 'originals');
    const file = openWorkspaceFile(path, digest, limit);
    if (file.identity.sha256 !== digest) throw new Error('BI original changed');
    return file.data;
  }

  async retain(input: Buffer | OfficeFile, signal: AbortSignal) {
    const directory = this.directory('bi-conversions', 'originals');
    const temp = join(directory, randomUUID() + '.tmp');
    let digest: string;
    try {
      if (Buffer.isBuffer(input)) {
        digest = sha256(input);
        if (existsSync(join(directory, digest))) return digest;
        writeFileSync(temp, input, { flag: 'wx' });
      } else {
        const hash = createHash('sha256');
        const source = createReadStream('', { fd: input.fd, start: 0, end: input.size - 1, autoClose: false });
        await pipeline(source, new Transform({ transform(chunk: Buffer, _, callback) {
          hash.update(chunk);
          callback(null, chunk);
        } }), createWriteStream(temp, { flags: 'wx' }), { signal });
        digest = hash.digest('hex');
      }
      if (!existsSync(join(directory, digest))) renameSync(temp, join(directory, digest));
      return digest;
    } finally { rmSync(temp, { force: true }); }
  }

  write(id: string, markdown: string, manifest: ConvertManifest, read: (digest: string) => Uint8Array) {
    const directory = this.directory('bi-conversions', 'revisions', id);
    const assets = join(directory, 'assets');
    mkdirSync(assets, { recursive: true });
    checkDirectory(assets);
    for (const asset of manifest.assets) writeFileSync(join(assets, asset.path.slice('assets/'.length)), read(asset.sha256), { flag: 'wx' });
    writeFileSync(join(directory, 'converted.md'), markdown, { flag: 'wx' });
    writeFileSync(join(directory, 'manifest.json'), JSON.stringify(manifest, null, 2) + '\n', { flag: 'wx' });
  }

  removeOriginal(digest: string) {
    if (!/^[a-f0-9]{64}$/.test(digest)) throw new Error('Invalid BI original');
    const path = join(this.root, 'bi-conversions', 'originals');
    if (!existsSync(path)) return;
    checkDirectory(path);
    rmSync(join(path, digest), { force: true });
  }

  removeRevision(id: string) {
    if (!/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/.test(id)) throw new Error('Invalid BI conversion revision');
    const path = join(this.root, 'bi-conversions', 'revisions', id);
    if (!existsSync(path)) return;
    checkDirectory(path);
    const assets = join(path, 'assets');
    if (existsSync(assets)) {
      checkDirectory(assets);
      const files = readdirSync(assets);
      if (files.some(name => !relativeAsset.test('assets/' + name))) throw new Error('Invalid BI conversion asset');
      for (const name of files) rmSync(join(assets, name), { force: true });
      rmdirSync(assets);
    }
    for (const name of ['converted.md', 'manifest.json']) rmSync(join(path, name), { force: true });
    rmdirSync(path);
  }
}
