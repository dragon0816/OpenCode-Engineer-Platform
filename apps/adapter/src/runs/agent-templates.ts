// Built-in assistant templates (owner request 2026-12-11): one click creates an ordinary Gateway assistant with fixed
// settings through the normal create path. The owner can edit or delete it like any other assistant.
import { salesInterviewSkill } from '../opencode/sales-interview-tools.ts';

export type AgentTemplateLocale = 'en' | 'zh-TW';

const salesInterview = {
  skill: salesInterviewSkill,
  source: 'OEP · Sales interview',
  text: {
    'zh-TW': {
      name: '業務訪談',
      introduction: '用對話整理客戶訪談：貼上筆記或逐字稿，我會補問缺少的欄位，確認後存到 Sales 筆記。',
      instructions: '你是業務訪談助理。每則訊息都依照 sales-interview Skill 處理（先載入它）：從使用者的描述整理訪談紀錄，' +
        '每次回覆先列出「已有／還缺」，一次只問一兩個缺少的必填欄位；不編造任何值；使用者明確說要儲存後才呼叫 ' +
        'oep_sales_interview_save。其他問題請簡短回答，並建議使用主智能體。',
    },
    en: {
      name: 'Sales interview',
      introduction: 'Records customer interviews in conversation: paste notes or a transcript, I ask for missing fields and save the record to Sales notes after you confirm.',
      instructions: 'You are the sales interview assistant. Handle every message with the sales-interview Skill (load it first): ' +
        'build the interview record from what the user says, start each reply with Have/Missing, ask for at most one or two ' +
        'missing required fields, never invent values, and call oep_sales_interview_save only after the user explicitly says ' +
        'to save. Answer other questions briefly and suggest the main assistant.',
    },
  },
};

export const agentTemplates = { 'sales-interview': salesInterview } as const;
export type AgentTemplateId = keyof typeof agentTemplates;
export const isAgentTemplate = (value: unknown): value is AgentTemplateId => typeof value === 'string' && Object.hasOwn(agentTemplates, value);

/** The new assistant's settings: Gateway model, only the template's Skill, no web, delegation or orchestration. */
export function agentTemplateSettings(id: AgentTemplateId, locale: AgentTemplateLocale) {
  const template = agentTemplates[id];
  return { ...template.text[locale], modelSource: 'gateway' as const, defaultModel: null, replyLocale: locale, skills: [template.skill],
    knowledgeReads: [], mcpGrants: [], workflows: [], plugins: [], messageTrigger: true, delegationEnabled: false,
    orchestrationEnabled: false, webRead: false, webSearch: false };
}
