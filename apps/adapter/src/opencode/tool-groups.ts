import { officeSkill } from '../runs/office-input.ts';
import { officeToolNames } from './office-tools.ts';
import { outlookToolNames } from './outlook-tools.ts';
import { teamsToolNames } from './teams-tools.ts';
import { builderToolNames, delegateTool, delegationResultTool, listSpecialistsTool, pythonTool } from './permissions.ts';
import { proposalStatusTool, proposalTools } from './product-tools.ts';
import { objectRecord } from './tool-transport.ts';
import { helpTools, helpTriggers } from '../help/tools.ts';

// Mail and calendar words. Bare "outlook" and bare meeting/會議 are not enough: "5G market outlook", "3GPP RAN1 meeting"
// and 會議紀錄 are company-knowledge questions, so a meeting needs a calendar context (my, today, 明天, 有什麼 ...).
const outlookTriggers = new RegExp([
  /\be-?mails?\b|\bmails?\b|\bmailbox(?:es)?\b|\binbox\b|\bunread\b|\bcalendar\b|\bwho (?:sent|e-?mailed|mailed)\b|\bsent me\b/,
  /\bmy outlook\b|\boutlook (?:mail|inbox|calendar|folder)s?\b|outlook\s*(?:裡|裏|上|中|的信|信箱|行事曆)/,
  /\b(?:my|today'?s?|tomorrow'?s?|this week'?s?|next week'?s?)\s+(?:meetings?|schedule|agenda|appointments?)\b/,
  /\b(?:meetings?|schedule|agenda|appointments?)\s+(?:for\s+)?(?:today|tomorrow|this week|next week)\b|\bappointments?\b/,
  /寄信|來信|寄給|回信|寄出|發信|收信|誰寄|信件|郵件|信箱|收件匣|寄件|未讀|封信|新信|回覆.{0,8}信|行事曆|約會|開會|行程|有約嗎/,
  // Mail threads and drafts (field report TP401555): 信件串, 郵件串, 討論串, 附到草稿, 附加到草稿, 草稿; mail/e-mail threads,
  // conversations and drafts.
  /信件串|郵件串|討論串|附(?:加)?(?:到|至|在)草稿|草稿/,
  /\b(?:e-?mail|mail|message) (?:threads?|conversations?)\b|\bthreads? (?:in|from) (?:outlook|my (?:mail|inbox))\b|\b(?:outlook|mail|e-?mail) drafts?\b|\b(?:to|in|into) (?:a |the |my )?drafts?\b/,
  // 「…的信」 (老闆的信, 最新的信), but not 的信心, 的信任, 的信號 and similar words.
  /的信(?![心任息號用賴念仰度託譽])/,
  /(?:明天|今天|後天|昨天|下週|這週|本週|下禮拜|這禮拜|我的|我有|有什麼|有哪些|有沒有|幾點)[^。\n]{0,10}會議(?![紀記]錄)/,
  /會議(?![紀記]錄)[^。\n]{0,6}(?:幾點|在哪|有哪些|什麼時候)/,
].map(pattern => pattern.source).join('|'), 'i');

// Microsoft Teams words (DECISIONS 2026-12-11). Bare "teams" is an ordinary English word ("how many teams work on 5G"),
// and bare 聊天 or 頻道 are too ("跟你聊天", a TV channel), so Teams needs a Teams context: Microsoft/MS Teams, "on/in
// Teams", Teams chats/messages/meetings/channels, Teams上/裡/訊息…, 聊天紀錄, 會議聊天, 群組聊天, 頻道訊息 and similar.
// Bare "teams" next to Chinese text is still ordinary ("我們有三個teams", "這兩個teams的分工", "各teams中"), so it counts
// only with a messaging word in the same message (DECISIONS 2026-12-11 "Teams trigger, shown times and message rows").
export const teamsTriggers = new RegExp([
  /\b(?:ms|microsoft)\s*teams\b|\bteams\s+(?:chats?|messages?|meetings?|channels?|calls?|conversations?|discussions?|threads?|posts?)\b/,
  /\b(?:on|in|via|from|over|through|into)\s+teams\b|\bmeeting chats?\b|\bgroup chats?\b|\bmy chats?\s+with\b|\bchat history\b/,
  /teams\s*(?:上|裡|裏|訊息|聊天|會議(?![紀記]錄)|頻道|群組|討論|對話)|(?:在|用|從|到)\s*teams/,
  /聊天(?:紀錄|記錄|室|訊息|內容|清單|列表)|的聊天|會議聊天|群組聊天|頻道(?:訊息|裡|裏|上|中|討論|貼文)/,
  // Bare "teams" with a messaging word anywhere in the message ("今天teams有那些新的訊息", "Teams有人找我嗎"): 訊息 消息
  // 聊天 對話 會議 通知 找我 提到 私訊 回覆 未讀, message, chat, meeting, mention. 會議 followed by 紀錄 or
  // 記錄 (meeting minutes, "三個teams的會議紀錄") does not count, as in outlookTriggers.
  /^(?=[\s\S]*\bteams\b)(?=[\s\S]*(?:\u8a0a\u606f|\u6d88\u606f|\u804a\u5929|\u5c0d\u8a71|\u6703\u8b70(?![\u7d00\u8a18]\u9304)|\u901a\u77e5|\u627e\u6211|\u63d0\u5230|\u79c1\u8a0a|\u56de\u8986|\u672a\u8b80|\b(?:message|chat|meeting|mention)))/,
  // Asking to look at Teams: 查一下teams, 看看 Teams, 查 Teams (查 \u67e5, 看 \u770b, 一下 \u4e00\u4e0b).
  /[\u67e5\u770b][\u67e5\u770b]?(?:\u4e00\u4e0b)?\s*teams\b/,
].map(pattern => pattern.source).join('|'), 'i');

/**
 * Tool groups that are offered to the model only when the conversation needs them, so an ordinary turn does not send
 * their definitions (the builder group alone is about 3,000 tokens). This is not a permission: a granted group is offered
 * as soon as its Skill was loaded in the conversation, one of its tools was used earlier, or the owner's message of this
 * turn mentions its subject. The model can always load the Skill to get the tools.
 */
export const toolGroups = [
  { name: 'builder', skills: ['oep-workflow-builder', 'oep-skill-creator'], tools: builderToolNames,
    triggers: /workflow|skill|\bsop\b|automat|template|capabilit|工作流程|流程|技能|自動化|範本|建置|能力/i },
  { name: 'python', skills: ['oep-log-analyzer', 'oep-workflow-builder'], tools: [pythonTool],
    triggers: /\blogs?\b|csv|python|script|test results?|analy[sz]|日誌|記錄檔|測試結果|分析|腳本|統計/i },
  { name: 'office', skills: [officeSkill], tools: officeToolNames,
    triggers: /excel|\.xlsx?\b|\bword\b|\.docx?\b|outlook|e-?mail|draft|spreadsheet|workbook|郵件|信件|草稿|試算表|活頁簿|文件|表格/i },
  // The owner's own mail and calendar (about 700 tokens): offered when the owner's message is about mail, the inbox or the
  // calendar, and kept once used. No Skill and no withheld-tools line, so other turns pay nothing (DECISIONS 2026-12-10).
  { name: 'outlook', skills: [], tools: outlookToolNames, triggers: outlookTriggers },
  // The owner's Teams chats and meetings, read-only (about 550 tokens): offered on Teams turns and kept once used, like
  // Outlook. No Skill and no withheld-tools line (DECISIONS 2026-12-11).
  { name: 'teams', skills: [], tools: teamsToolNames, triggers: teamsTriggers },
  // Listing specialists and delegating (about 300 tokens): offered when the owner's message is about delegation or work
  // with other agents, or while the conversation has delegations. Main always keeps them (kept by the chat service).
  { name: 'delegation', skills: [], tools: [listSpecialistsTool, delegateTool],
    triggers: /delegat|specialist|orchestrat|multi-?agent|sub[- ]?agents?|other (?:assistants?|agents?)|\bhelpers?\b|claude code|codex|cursor|gemini|交辦|委派|分派|分工|協作|協調|子智能體|子代理(?!商)|多智能體|多個智能體|其他智能體|專家|幫手/i },
  // Reading a delegation's result again: offered while the conversation has a finished delegation (kept by the chat
  // service) or when the owner's message is about one. It has no Skill.
  { name: 'delegation-results', skills: [], tools: [delegationResultTool], triggers: /delegat|交辦|委派/i },
  // Main's install and project proposals have no Skill: they are offered when the owner's message is about them.
  { name: 'install', skills: [], tools: [...proposalTools.map(({ name }) => name), proposalStatusTool],
    triggers: /install|marketplace|plugin|\bmcp\b|connector|knowledge|project|import|package|\.zip\b|\.oep(?:app|plugin)\b|skill|workflow|安裝|裝|外掛|應用程式|插件|市集|知識庫|專案|匯入|套件|連接器|技能|工作流程/i },
  { name: 'help', skills: [], tools: helpTools.map(({ name }) => name),
    triggers: helpTriggers },
] as const;

type Message = { role?: unknown; content?: unknown; tool_calls?: unknown };

function texts(content: unknown): string[] {
  if (typeof content === 'string') return [content];
  if (!Array.isArray(content)) return [];
  return content.flatMap(part => {
    const record = objectRecord(part);
    return record?.type === 'text' && typeof record.text === 'string' ? [record.text] : [];
  });
}

function calls(message: Message) {
  if (!Array.isArray(message.tool_calls)) return [];
  return message.tool_calls.flatMap(call => {
    const fn = objectRecord(objectRecord(call)?.function);
    if (typeof fn?.name !== 'string') return [];
    let args: Record<string, unknown> | undefined;
    try { args = typeof fn.arguments === 'string' ? objectRecord(JSON.parse(fn.arguments)) : objectRecord(fn.arguments); }
    catch { /* Partial or invalid arguments name no Skill. */ }
    return [{ name: fn.name, args }];
  });
}

/**
 * The names of grouped tools to leave out of this request. `ownText` is the owner's own words of the current turn
 * (without OEP's appended context, which would otherwise mention Workflows on every turn). `keep` names groups this
 * conversation already engaged in earlier turns, which stay offered after their calls left the history window.
 * `engaged` lists the groups whose Skill was loaded or whose tools were used.
 */
export function withheldTools(messages: readonly Message[], ownText: string, keep: ReadonlySet<string> = new Set(), matchesHelpLabel = false) {
  const loaded = new Set<string>();
  const used = new Set<string>();
  for (const message of messages) {
    for (const { name, args } of calls(message)) {
      used.add(name);
      if (name === 'skill' && typeof args?.id === 'string') loaded.add(args.id);
    }
    if (message.role === 'system') continue;
    for (const text of texts(message.content)) {
      for (const match of text.matchAll(/<skill_content name="([a-z0-9-]{1,80})"/g)) loaded.add(match[1]);
    }
  }
  const offered = new Set<string>();
  const engaged: string[] = [];
  for (const group of toolGroups) {
    if (group.name === 'help') {
      // A past help call does not add its schemas to unrelated turns in the same conversation.
      if (matchesHelpLabel || group.triggers.test(ownText)) offered.add(group.name);
      continue;
    }
    if (group.skills.some(skill => loaded.has(skill)) || group.tools.some(tool => used.has(tool))) engaged.push(group.name);
    if (engaged.includes(group.name) || keep.has(group.name) || group.triggers.test(ownText) ||
        group.name === 'delegation-results' && used.has(delegateTool)) offered.add(group.name);
  }
  // Sandbox Python is part of building Workflows.
  if (offered.has('builder')) offered.add('python');
  const withheld = new Set<string>();
  const groups: (typeof toolGroups)[number][] = [];
  for (const group of toolGroups) {
    if (offered.has(group.name)) continue;
    groups.push(group);
    for (const tool of group.tools) withheld.add(tool);
  }
  return { withheld, groups, engaged };
}

/** One line telling the model how to get the withheld tools that this turn could otherwise use. */
export function withheldGuidance(groups: readonly (typeof toolGroups)[number][], offered: ReadonlySet<string>) {
  const lines = groups.filter(group => group.skills.length && group.tools.some(tool => offered.has(tool))).map(group => {
    const tools = group.name === 'builder' ? 'the Workflow and Skill builder tools (oep_build_*, oep_capability_*)'
      : group.name === 'python' ? 'sandbox Python (oep_python)' : 'the Office tools (oep_office_*)';
    return `${tools}: load the ${group.skills.join(' or ')} Skill`;
  });
  return lines.length ? 'Some OEP tools are offered only when needed. To use ' + lines.join('; ') + '.' : '';
}

const descriptionLimit = 300;

/** A long Skill description cut at its last full sentence within the limit (the Skill itself still loads in full). */
function shortDescription(text: string) {
  if (text.length <= descriptionLimit) return text;
  const head = text.slice(0, descriptionLimit);
  const end = Math.max(...['. ', '。', '! ', '? '].map(mark => head.lastIndexOf(mark)));
  return end > descriptionLimit / 2 ? head.slice(0, end + 1).trimEnd() : head.trimEnd() + '…';
}

/**
 * The Skill catalog in fewer tokens: without each entry's <name> line when it repeats the <id> (OpenCode loads Skills by
 * ID), and with very long descriptions (often the same text in two languages) cut to their first sentences.
 */
export function compactSkillCatalog(text: string) {
  return text.replace(/<available_skills>[\s\S]*?<\/available_skills>/g, catalog => catalog
    .replace(/(<id>([a-z0-9-]+)<\/id>)\r?\n[ \t]*<name>\2<\/name>/g, '$1')
    .replace(/<description>([\s\S]*?)<\/description>/g, (_entry, description: string) =>
      `<description>${shortDescription(description)}</description>`));
}

/** Short guidance that keeps turns to the tool calls they need (guidance only; OEP sets no turn or tool call limit). */
export function toolUseGuidance({ knowledge, web }: { knowledge: boolean; web: boolean }) {
  return [
    'Answer greetings, thanks and questions you can answer reliably on your own directly, without calling tools.',
    'When a task needs several independent lookups, request them together in one response.',
    'Do not repeat a tool call with the same arguments in a turn; use its earlier result.',
    knowledge && web && 'For domain questions, ask the granted knowledge base (oep_knowledge_ask) first, then search the web for what it does not cover. For questions about OEP itself, use OEP help first whenever available.',
  ].filter(Boolean).join(' ');
}
