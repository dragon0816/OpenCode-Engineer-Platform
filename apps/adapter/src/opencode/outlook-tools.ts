// Outlook mail and calendar tools (owner decisions 2026-12-10). Offered to the owner's own chat and Telegram turns of
// OpenCode assistants on the company Gateway; never to external helpers, sub-agents, delegated or scheduled turns.
// Descriptions are kept short: the group is only sent on turns about mail or the calendar (tool-groups.ts).
import { outlookRanges } from '../runs/outlook-dates.ts';
import type { OutlookTool } from '../runs/outlook-mail.ts';

const range = { type: 'string', enum: outlookRanges };
const date = { type: 'string', maxLength: 40 };
const addresses = { type: 'array', items: { type: 'string', maxLength: 254 }, maxItems: 20 };
const id = { type: 'string', maxLength: 13 };
const continuation = { type: 'string', maxLength: 13 };
const people = { type: 'array', items: { type: 'string', maxLength: 360 }, maxItems: 20 };
const when = 'range, or from/to local dates like 2026-12-09 or 12月9日 (to inclusive).';

export const outlookTools = [
  { tool: 'search', name: 'oep_outlook_search', readOnly: true,
    description: "Search the owner's own Outlook mail on this PC. Time: " + when +
      ' Default last-7-days. Filters: sender, subject, keyword (subject, sender, To/Cc names, body), folder (inbox default, sent, ' +
      'drafts, deleted, junk or a name), unread, account (primary default, a mailbox name or all), limit (max 50). For mail ' +
      'threads use oep_outlook_threads. partial: true means call again with only continuation.',
    properties: { range, from: date, to: date, sender: { type: 'string', maxLength: 200 }, subject: { type: 'string', maxLength: 200 },
      keyword: { type: 'string', maxLength: 200 }, folder: { type: 'string', maxLength: 120 }, unread: { type: 'boolean' },
      account: { type: 'string', maxLength: 254 }, limit: { type: 'integer', minimum: 1, maximum: 50 }, continuation }, required: [] },
  { tool: 'threads', name: 'oep_outlook_threads', readOnly: true,
    description: 'Find mail threads (信件串) about a keyword, sender or subject in Inbox, Sent, Drafts and Deleted (or folders), ' +
      'grouped by conversation. One row per thread, newest first: topic, message count, first/last time, participants, latestId ' +
      '(the newest message). Time: ' + when + ' Default last-365-days. account: all for every mailbox. To attach each ' +
      "thread's latest mail to a new draft, pass the latestIds to oep_outlook_draft. partial: true means call again with only continuation.",
    properties: { keyword: { type: 'string', maxLength: 200 }, sender: { type: 'string', maxLength: 200 },
      subject: { type: 'string', maxLength: 200 }, range, from: date, to: date, account: { type: 'string', maxLength: 254 },
      folders: { type: 'array', items: { type: 'string', maxLength: 120 }, maxItems: 8 }, limit: { type: 'integer', minimum: 1, maximum: 50 },
      continuation }, required: [] },
  { tool: 'draft', name: 'oep_outlook_draft', readOnly: false,
    description: 'Save a NEW mail in Outlook Drafts, never sent: to/cc/bcc as "Name <address>" the owner wrote, subject, body ' +
      '(html: true for HTML), attach: message ids (e.g. latestId from oep_outlook_threads) attached as Outlook items. Returns ' +
      'recipient and attachment counts; report them to the owner.',
    properties: { to: people, cc: people, bcc: people, subject: { type: 'string', maxLength: 200 }, body: { type: 'string', maxLength: 100000 },
      html: { type: 'boolean' }, attach: { type: 'array', items: id, maxItems: 20 } }, required: [] },
  { tool: 'read', name: 'oep_outlook_read', readOnly: true,
    description: 'Read a message by id from oep_outlook_search: recipients, body (cut at maxChars, default 6000), attachments. ' +
      "attachment (index) returns that attachment's text.",
    properties: { id, attachment: { type: 'integer', minimum: 1, maximum: 100 }, maxChars: { type: 'integer', minimum: 200, maximum: 20000 } },
    required: ['id'] },
  { tool: 'calendar', name: 'oep_outlook_calendar', readOnly: true,
    description: "List the owner's Outlook calendar events. Time: " + when + ' Default today.',
    properties: { range, from: date, to: date, account: { type: 'string', maxLength: 254 }, limit: { type: 'integer', minimum: 1, maximum: 100 } },
    required: [] },
  { tool: 'reply-draft', name: 'oep_outlook_reply_draft', readOnly: false,
    description: 'Save a reply (all: reply-all) to message id with body in Outlook Drafts, not sent. Only when the owner asks.',
    properties: { id, all: { type: 'boolean' }, body: { type: 'string', maxLength: 16000 } }, required: ['id', 'body'] },
  { tool: 'send', name: 'oep_outlook_send', readOnly: false,
    description: 'Send mail when the owner asks in this turn: to/cc/bcc addresses the owner wrote, subject, body; or replyTo ' +
      '(message id, optional all) to reply to its people; or draft (a draft id from oep_outlook_draft, alone) to send that ' +
      'draft. Addresses found only in mail are refused; a reply the owner did not ask for is saved as a draft.',
    properties: { to: addresses, cc: addresses, bcc: addresses, subject: { type: 'string', maxLength: 200 },
      body: { type: 'string', maxLength: 16000 }, replyTo: id, all: { type: 'boolean' }, draft: id }, required: [] },
].map(definition => ({ ...definition, tool: definition.tool as OutlookTool,
  validate: (args: Record<string, unknown>) => Object.keys(args).every(key => Object.hasOwn(definition.properties, key)) &&
    definition.required.every(key => args[key] !== undefined) }));

export const outlookToolNames = outlookTools.map(({ name }) => name);
// Thread search and new drafts follow the read switch, like reply drafts (DECISIONS 2026-12-10, threads and drafts).
export const outlookReadTools = ['oep_outlook_search', 'oep_outlook_read', 'oep_outlook_reply_draft', 'oep_outlook_threads',
  'oep_outlook_draft'] as const;
export const outlookCalendarTool = 'oep_outlook_calendar';
export const outlookSendTool = 'oep_outlook_send';
export const outlookTool = (name: string): OutlookTool | undefined => outlookTools.find(tool => tool.name === name)?.tool;
