import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

export const docsIndexPath = 'config/oep-docs.json';
type Locale = 'zh-TW' | 'en';
type Section = { docId: string; sectionId: string; title: string; heading: string; content: string;
  sha256: string; locale: Locale; terms: Record<string, number> };
export type ProductDocs = { schemaVersion: 1; release: string; corpusCommit: string; sections: Section[] };

const guides = 'docs/guides/OEP_';
const sources: readonly [string, string, Locale, Record<string, string>][] = [
  ['quick-start', guides + 'Quick_Start.md', 'zh-TW', { start: '' }],
  ['colleague', guides + 'Colleague_Guide.md', 'zh-TW', {
    desktop: '安裝桌面版（建議）', browser: '安裝瀏覽器版（舊方式）', gateway: '連上公司 Gateway',
    chat: '建立智能體、開始對話', attachments: '附加檔案與資料夾', help: '遇到問題時',
  }],
  ['applications', guides + '應用程式開發指南.md', 'zh-TW', {
    rules: '先讓 AI 開發工具讀規則', create: '做出第一個應用程式', mailbox: '把工作結果送進事件信箱',
    intake: '宣告收件規則', worker: '收件工作程序',
  }],
  ['settings', guides + '設定與能力.md', 'zh-TW', {
    projects: '專案與資料夾', models: '模型、搜尋與網頁讀取', capabilities: 'Skills、應用程式、Workflow 與知識庫',
    integrations: 'MCP、外部幫手與預覽功能', orchestration: '專案中的多智能體協作',
  }],
  ['security', guides + '安全與權限.md', 'zh-TW', {
    approval: '擁有者確認', scope: '寫入範圍、資料與憑證', diagnostics: '診斷與匯出',
  }],
  ['llm-gateway', guides + '內建LLM_Gateway指南.md', 'zh-TW', {
    install: '安裝', lan: '讓區域網路的其他電腦使用', troubleshooting: '疑難排解', files: '檔案位置',
  }],
  ['faq', guides + 'FAQ.md', 'zh-TW', {
    first: '第一次開啟無法對話', cards: '聊天的待確認卡片', backup: '備份、回報與回退',
  }],
  ['operations', 'docs/OPERATIONS.md', 'zh-TW', {
    install: '安裝與開啟', backup: '備份、回復與憑證', upgrade: '升級與回退', rollback: '升級失敗後的復原',
  }],
  ['release-checklist', 'docs/RELEASE_CHECKLIST.md', 'en', { verification: 'Technical Lead' }],
];
const aliases: Record<string, string> = {
  'settings/projects': 'project projects root default folder directory create clone 專案存在哪裡 專案根目錄 預設資料夾',
  'settings/models': 'gateway health model search bing searxng edge web reading 模型健康 搜尋設定',
  'settings/integrations': 'external helper custom mcp cwd working directory 工具 工作資料夾',
  'settings/orchestration': 'orchestrator orchestrate delegate delegation specialist helper multi agent sandbox stop review staged 協調者 交辦 委派 多智能體 沙箱 停止 待確認',
  'security/approval': 'owner consent confirmation install review approval paired 核准卡 待確認卡片',
  'security/diagnostics': 'doctor export problem report redaction 問題回報包 去識別化',
  'faq/backup': 'backup restore rollback export support bundle',
  'llm-gateway/install': 'built-in llm gateway litellm install oep-gateway.json upstream 內建 閘道 安裝',
  'llm-gateway/lan': 'lan local network firewall other computer key copy 區域網路 防火牆 其他電腦',
  'llm-gateway/troubleshooting': 'kerberos domain vpn proxy port 4000 busy starting not running 登入憑證 連接埠',
};

function tokens(text: string) {
  return (text.normalize('NFKC').toLowerCase().match(/[a-z0-9]+|\p{Script=Han}+/gu) ?? []).flatMap(word => {
    const chars = [...word];
    if (!/\p{Script=Han}/u.test(word) || chars.length === 1) return [word];
    return chars.slice(1).map((character, i) => chars[i] + character);
  });
}

export function buildProductDocs(root: string, release: string, corpusCommit: string): ProductDocs {
  const releaseNotes = [release === '1.0.18' || release === '0.0.0' ? 'docs/releases/1.0.18.md' :
    `docs/releases/${release}.md`, 'docs/releases/1.0.1-preview.md'].find(path => {
    try { readFileSync(join(root, path)); return true; }
    catch (error) { if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error; return false; }
  });
  const entries = [...sources, ...(releaseNotes ? [['release', releaseNotes, 'zh-TW', { changes: '' }] as const] : [])];
  const sections = entries.flatMap(([docId, path, locale, headings]) => {
    const markdown = readFileSync(join(root, path), 'utf8').replace(/\r\n/g, '\n');
    const title = /^# (.+)$/m.exec(markdown)?.[1];
    if (!title) throw new Error('Missing product documentation title: ' + path);
    const blocks = [...markdown.matchAll(/^#{2,6} (.+)$/gm)];
    return Object.entries(headings).map(([sectionId, heading]): Section => {
      const index = blocks.findIndex(block => block[1] === heading);
      if (heading && index < 0) throw new Error('Missing product documentation section: ' + path + '#' + sectionId);
      const content = (heading ? markdown.slice(blocks[index].index + blocks[index][0].length, blocks[index + 1]?.index)
        : docId === 'release' ? markdown : markdown.slice(markdown.indexOf(title) + title.length)).trim();
      if (!content) throw new Error('Empty product documentation section: ' + path + '#' + sectionId);
      const terms: Record<string, number> = Object.create(null);
      for (const [value, weight] of [[content, 1], [heading, 4], [aliases[docId + '/' + sectionId] ?? '', 6]] as const) {
        for (const term of new Set(tokens(value))) terms[term] = (terms[term] ?? 0) + weight;
      }
      return { docId, sectionId, locale, title, heading: heading || title, content,
        sha256: createHash('sha256').update(content).digest('hex'), terms };
    });
  });
  return { schemaVersion: 1, release, corpusCommit, sections };
}

export function loadProductDocs(root: string): ProductDocs | undefined {
  try {
    const manifest = JSON.parse(readFileSync(join(root, 'config/release.manifest.json'), 'utf8'));
    const bytes = readFileSync(join(root, docsIndexPath));
    const reference = manifest.documentation;
    if (reference?.path !== docsIndexPath || reference.sha256 !== createHash('sha256').update(bytes).digest('hex')) return;
    const docs: ProductDocs = JSON.parse(bytes.toString('utf8'));
    if (docs.schemaVersion === 1 && docs.release === manifest.version && docs.corpusCommit === reference.corpusCommit) return docs;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT') return;
    // Source checkouts have no release manifest. Keep the same compiler and corpus.
    try {
      readFileSync(join(root, 'config/release.manifest.json'));
    } catch {
      try { return buildProductDocs(root, '1.0.18', 'development'); } catch { /* Incomplete checkout. */ }
    }
  }
}

export function searchProductDocs(docs: ProductDocs | undefined, query: string, locale: Locale = 'zh-TW', limit = 5) {
  if (!docs) return { state: 'docs_unavailable' };
  const terms = [...new Set(tokens(query))];
  const ranked = docs.sections.map(section => ({
    section, score: terms.reduce((sum, term) => sum + (Object.hasOwn(section.terms, term) ? section.terms[term] : 0), 0),
  })).filter(({ score }) => score > 0).sort((left, right) =>
    right.score - left.score || Number(right.section.locale === locale) - Number(left.section.locale === locale));
  const matches = ranked.slice(0, limit).map(({ section: { docId, sectionId, title, heading, content, locale } }) => ({
    docId, sectionId, title, heading, locale, excerpt: content.slice(0, 460).toWellFormed(),
    href: `/#oep-doc=${docs.release}/${docId}/${sectionId}`,
  }));
  return { state: matches.length ? 'found' : 'no_match', release: docs.release, corpusCommit: docs.corpusCommit, matches };
}
