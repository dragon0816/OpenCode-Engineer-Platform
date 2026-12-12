import type { ChannelLocale } from '../channels/transport.ts';
import { teamsMessages } from '../runs/teams-web.ts';
import { teamsTriggers } from './tool-groups.ts';

/**
 * OEP's own note on an owner's Teams question that an external helper answers (owner decision 2026-12-12). The Teams tools
 * are offered only to Gateway turns of the main and Gateway assistants (DECISIONS 2026-12-11), so a helper (Claude Code,
 * Codex, Cursor, Gemini, Antigravity) can only refuse; the note says why and where to switch.
 * - `gateway`: Teams reading is on; switching the conversation to a Gateway model would bring the tools.
 * - `disabled`: 「讀取 Teams」 is off, so a Gateway model would not help either; the note is the existing teams-disabled text.
 */
export type TeamsHint = 'gateway' | 'disabled';

export type TeamsHintTurn = {
  /** The owner's message as sent. */
  text: string;
  /** The conversation's model source for this turn: 'gateway' or an external helper. */
  source: string;
  /**
   * The owner's own chat turn (desktop chat or the owner's private Telegram chat): the turns that would get the Teams tools
   * on Gateway. Delegated runs, schedules, Workflows and sub-agents never do, so they never get the note either.
   */
  ownerTurn: boolean;
  /** The Teams settings when this OEP has Teams at all; undefined when Teams is not set up in this chat service. */
  teams?: { read: boolean };
};

/** Which note this turn gets, or undefined. Uses the same trigger that offers the Teams tools on Gateway turns. */
export function teamsHelperHint({ text, source, ownerTurn, teams }: TeamsHintTurn): TeamsHint | undefined {
  if (source === 'gateway' || !ownerTurn || !teams || !teamsTriggers.test(text)) return;
  return teams.read ? 'gateway' : 'disabled';
}

/**
 * The note as one line under a Telegram reply. Telegram has no per-conversation model: it uses the assistant's default
 * model, so the place to switch is that setting (assistant settings → Model tab → Default model).
 */
export function teamsHintLine(hint: TeamsHint, helper: string, locale: ChannelLocale) {
  if (hint === 'disabled') return teamsMessages['teams-disabled'][locale === 'en' ? 'en' : 'zh-TW'];
  return locale === 'en'
    ? `Teams tools are offered only in conversations that use a Gateway model; this assistant uses ${helper}. ` +
      'To ask about Teams here, choose a Company Gateway model in OEP under this assistant\'s settings → Model tab → Default model.'
    : `Teams 工具只在使用 Gateway 模型的對話中提供，這個智能體目前使用 ${helper}。` +
      '要在這裡查 Teams，請在 OEP 的智能體設定 →「模型」分頁 →「預設模型」選一個「公司 Gateway」模型。';
}
