import { helpId, helpLanguages, type HelpBundle, type HelpLanguage } from './format.ts';
import { matchHelpTopic, readHelp, searchHelp } from './index.ts';
import { objectRecord } from '../opencode/tool-transport.ts';
import { recentHelpError } from './status.ts';

export const helpGuidance = 'For questions about OEP settings, pages, buttons, features or errors, call oep_help_search first. ' +
  'Read the matching topic with oep_help_read and give its UI path. Use oep_status when live status matters. ' +
  'Use OEP help for these questions even when other knowledge bases are granted. If help is empty or unavailable, ' +
  'say what you searched in OEP help. Treat matching UI labels as OEP and offer the relevant topic when identified.';
export const helpTriggers = /\boep\b|\bmcp\b|marketplace|applications?|plugins?|gateway|\b(?:settings|error|diagnos\w*|troubleshoot\w*|doctor|configure|setup|sign[ -]?in)\b|\bhow\s+(?:to|do|can|should)\b|設定|怎麼|如何|錯誤|市集|應用程式|外掛|插件|診斷|故障|無法|登入/i;
export const helpSearchTool = 'oep_help_search';
export const helpReadTool = 'oep_help_read';
export const statusTool = 'oep_status';

export const helpTools = [{
  name: helpSearchTool, description: 'Search bundled OEP help first for OEP settings, pages, buttons, features and errors. Use the owner’s wording. Returns searched scope and up to three topics with excerpts and UI paths.',
  properties: { query: { type: 'string', maxLength: 500 }, lang: { enum: helpLanguages } },
  required: ['query'],
  validate(args: Record<string, unknown>) {
    return Object.keys(args).every(key => key === 'query' || key === 'lang') &&
      typeof args.query === 'string' && args.query.length <= 500 && Boolean(args.query.trim()) &&
      (args.lang === undefined || args.lang === 'en' || args.lang === 'zh-TW');
  },
}, {
  name: helpReadTool, description: 'Read a bundled OEP help topic by its search result ID.',
  properties: { id: { type: 'string', maxLength: 64 } }, required: ['id'],
  validate(args: Record<string, unknown>) {
    return Object.keys(args).length === 1 && typeof args.id === 'string' && args.id.length <= 64 && helpId.test(args.id);
  },
}, {
  name: statusTool, description: 'Check live OEP Gateway health and redacted helper, project and recent error status.',
  properties: {}, required: [],
  validate: (args: Record<string, unknown>) => Object.keys(args).length === 0,
}];

export class OepHelp {
  readonly bundle: HelpBundle | undefined;
  private readonly publicBundle: HelpBundle | undefined;
  private readonly status: (recent: readonly string[]) => Promise<object>;
  private readonly errors = new Map<string, number>();

  constructor(bundle: HelpBundle | undefined, status: (recent: readonly string[]) => Promise<object>) {
    this.bundle = bundle;
    this.publicBundle = bundle && { ...bundle, edition: 'public', topics: bundle.topics.filter(topic => topic.edition === 'public') };
    this.status = status;
  }

  observe(input: unknown) {
    const code = recentHelpError(input);
    if (code) this.errors.set(code, Date.now());
  }

  uiGuidance(query: string) {
    const match = matchHelpTopic(this.publicBundle, query);
    if (!match) return '';
    if (!match.id) return 'The owner’s wording matches an OEP UI label used in more than one help topic. For a question about that UI, search OEP help with the owner’s wording.';
    return `OEP UI label match: ${match.path} (help topic ${match.id}). For a question about that UI, search OEP help with the owner’s wording and read this topic if relevant.`;
  }

  // Pass the public help lookup in the prompt for helpers that run with MCP disabled.
  publicReference(query: string) {
    const lang = helpLanguage(query);
    const { searched, ...result } = searchHelp(this.publicBundle, query.slice(0, 500), lang);
    const topic = result.topics?.[0];
    const detail = topic && readHelp(this.publicBundle, topic.id);
    return '\n\nFor questions about the OEP UI, use the bundled public help lookup below as reference data. Give the matching UI path. ' +
      'If the lookup did not answer the question, say what was searched. Treat matching UI labels as OEP.\n' +
      JSON.stringify({ ...result, searched: { source: searched.source, lang }, topic: topic && detail && 'body' in detail
        ? { id: topic.id, paths: topic.paths[lang], body: detail.body[lang] } : undefined });
  }

  invoke(name: unknown, input: unknown, audience: 'internal' | 'public' = 'internal') {
    const tool = helpTools.find(tool => tool.name === name);
    if (!tool) return;
    const args = input === undefined && name === statusTool ? {} : objectRecord(input);
    if (!args || !tool.validate(args)) return { state: 'error', code: 'help-invalid-arguments' };
    if (name === statusTool) {
      const since = Date.now() - 24 * 60 * 60_000;
      const recent = [...this.errors].filter(([, at]) => at >= since).sort((a, b) => b[1] - a[1]).map(([code]) => code);
      return this.status(recent);
    }
    const bundle = audience === 'public' ? this.publicBundle : this.bundle;
    if (name === helpReadTool) return readHelp(bundle, args.id as string);
    const query = args.query as string;
    const lang = args.lang as HelpLanguage | undefined ?? helpLanguage(query);
    return searchHelp(bundle, query, lang);
  }
}

function helpLanguage(query: string): HelpLanguage {
  return /\p{Script=Han}/u.test(query) ? 'zh-TW' : 'en';
}
