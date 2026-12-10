// The owner's intent to send or reply, read from the owner's own words of a turn (DECISIONS 2026-12-10, review addendum).
// A sent reply needs an explicit reply or send verb in the owner's message of that turn and a reference to that message:
// its sender's name or address, or (in this or the previous owner turn) its ordinal in a search result, its subject words
// or "this mail" after the owner read it. These are heuristics for a tool rule that saves a draft instead of sending; they
// are not a gate and never ask the owner anything.

// zh-TW and English reply or send verbs. Forms about receiving mail (寄來, 寄件者, 誰寄, 寄給我, 寄的) and 回 compounds that
// do not mean replying (回答, 回顧, 回來, 回報 ...) do not count.
const zhVerb = /回覆|回信|回(?![答顧來去家憶收報饋傳頭到溯升歸合想味音])|(?<!誰)寄(?![件來的過]|給我|信給我)|發信|發送|轉寄/;
const enVerb = /\b(?:send|reply|respond)\b/i;
const allVerbs = new RegExp(`${zhVerb.source}|${enVerb.source}`, 'gi');

// Message-level send rule (third fix round, 2026-12-11; replaces the clause rule, which every review round found new holes
// in). A message asks to send only when, outside the reply's own content, it has an explicit send or reply verb AND holds
// no negation, deferral or cancellation token ANYWHERE. Over-blocking is accepted: the owner can say 「寄出」 or "send it".
// - Reply content is exempt: text in quotes after a verb, and text after a content marker (說/寫/內容/表示, "saying", "that says") that
//   follows a send or reply verb in the same clause, up to the next boundary (，,；;。.!?！？, a line break, 但/不過/可是,
//   but/except/however, or a space next to a Chinese character). What follows the boundary is checked again.
// - Verbs are read with the quotes and reply content removed: a verb only inside quotes is not a send request. Quotes are
//   reply content only after a send or reply verb; a quote before any verb still counts for the negation check.
// - A small list of harmless phrases is removed first: e-mail addresses, "no. 3", "no problem", "not urgent", 沒問題,
//   別忘了, 分別, 特別, 未讀. 不過 ("but") is a boundary, never a negation.
// - Known over-blocks (by design): any negation word elsewhere in the message ("Send it, no delay"), names with 不
//   (「寄給陳不凡」), and content after 說 written without punctuation runs to the boundary (「回覆說好不要寄」 sends 「好不要寄」).
const quoted = /「[^」]*」|『[^』]*』|“[^”]*”|‘[^’]*’|"[^"]*"|(?<![\p{L}\p{N}])'[^'\n]*'(?![\p{L}\p{N}])/gu;
const address = /[\w.!#$%&'*+/=?^`{|}~-]+@[\w-]+(?:\.[\w-]+)+/g;
const harmless = /\bno\.?\s?#?\d|\bnot (?:urgent|important)\b|\bno problem\b|沒問題|没问题|[別别](?:忘|漏)|分[別别]|特[別别]|未[讀读]/gi;
const boundary = /[，,；;。.!?！？\n]|但|不過|不过|可是|\bbut\b|\bexcept\b|\bhowever\b/i;
const contentMarker = /說|说|寫(?![完好信])|写(?![完好信])|內容|内容|表示|\bsaying\b|\bthat says\b/i;
const zhBlock = new RegExp(['[不別别勿沒没未莫免]', '無[須需]', '无[须需]', '毋[須须]', '暫', '暂', '晚[點点]', '改天', '待[會会]', '等[會会]',
  '等下', '等一下', '之[後后]再', '稍[後后]', '延[後后]', '擱置', '搁置', '取消', '停止', '等我', '等[確确][認认]', '[還还][沒没]', '算了',
  '再[說说]', '等等', '明[天早](?:再|[寄回發发])'].join('|'));
const enBlock = new RegExp(String.raw`\b(?:` + ['no', 'nope', 'nah', 'not', 'never', 'nothing', 'none', 'without', 'later', 'wait',
  'hold', 'cancel', 'avoid', 'postpone', 'defer', 'refrain', 'skip', 'pause', 'stop', 'until', 'tomorrow', 'neither', 'nor', 'cannot',
  'dont', 'doesnt', 'didnt', 'cant', 'wont', 'wouldnt', 'shouldnt', 'couldnt', 'mustnt', 'isnt', 'arent', 'wasnt', 'werent', 'havent',
  'hasnt', 'neednt'].join('|') + String.raw`)\b|\w+n['’]t\b`, 'i');

/** One clause without its reply content: the command part, then the part after a content boundary checked again. */
function commandOf(clause: string): string {
  const verb = [zhVerb.exec(clause)?.index, enVerb.exec(clause)?.index].filter((at): at is number => at !== undefined)
    .sort((a, b) => a - b)[0];
  if (verb === undefined) return clause;
  const marker = contentMarker.exec(clause.slice(verb + 1));
  if (!marker) return clause;
  const start = verb + 1 + marker.index;
  const after = clause.slice(start + marker[0].length);
  const lead = after.length - after.trimStart().length;
  // A space next to a Chinese character ends the content too (「回覆說好 不要寄」).
  const end = /\s(?=\p{Script=Han})|(?<=\p{Script=Han})\s/u.exec(after.slice(lead));
  return clause.slice(0, start) + ' ' + (end ? commandOf(after.slice(lead + end.index)) : '');
}

/** The owner's message as the send rule reads it: quotes, reply content and harmless phrases removed. */
function commandText(text: string) {
  const bare = text.normalize('NFKC').replace(address, ' ');
  // A quote after a send or reply verb is reply content and is dropped. Any other quote keeps its words for the negation
  // check but loses its verbs (「先不要「寄出」」 neither sends nor hides the 不).
  const plain = bare.replace(quoted, (match: string, at: number) => {
    const before = bare.slice(0, at).replace(quoted, ' ');
    return zhVerb.test(before) || enVerb.test(before) ? ' ' : ' ' + match.replace(allVerbs, ' ') + ' ';
  }).replace(harmless, ' ');
  return plain.split(boundary).map(commandOf).join(' | ');
}

/** How the owner's text reads as a send request: `verb` (an explicit send or reply verb) and `blocked` (a negation token). */
export function sendIntent(text: string) {
  const command = commandText(text);
  return { verb: zhVerb.test(command) || enVerb.test(command), blocked: zhBlock.test(command) || enBlock.test(command) };
}

/** Whether the owner's text negates, defers or cancels anything (outside quotes and reply content). */
export function sendNegated(text: string) {
  return sendIntent(text).blocked;
}

/** Whether the owner's text asks to send or reply: an explicit verb and no negation, deferral or cancellation word. */
export function sendVerb(text: string) {
  const { verb, blocked } = sendIntent(text);
  return verb && !blocked;
}

const zhDigits: Record<string, number> = { 一: 1, 二: 2, 兩: 2, 三: 3, 四: 4, 五: 5, 六: 6, 七: 7, 八: 8, 九: 9 };
function zhNumber(value: string) {
  if (/^\d+$/.test(value)) return Number(value);
  const tens = /^([一二兩三四五六七八九])?十([一二三四五六七八九])?$/.exec(value);
  if (tens) return (tens[1] ? zhDigits[tens[1]] : 1) * 10 + (tens[2] ? zhDigits[tens[2]] : 0);
  return zhDigits[value];
}
const enOrdinals = ['first', 'second', 'third', 'fourth', 'fifth', 'sixth', 'seventh', 'eighth', 'ninth', 'tenth'];

/** Positions the owner names in a result list: 0-based, -1 for the last one (第二封, 最後一封, "the second mail", #3). */
export function ordinals(text: string) {
  const normalized = text.normalize('NFKC');
  const found = new Set<number>();
  for (const match of normalized.matchAll(/第\s*([一二兩三四五六七八九十]{1,3}|\d{1,2})\s*(?:封|則|個|筆|項|條|篇)/g)) {
    const number = zhNumber(match[1]);
    if (number && number > 0) found.add(number - 1);
  }
  if (/最後(?:一|那|這)?(?:封|則|個)|\blast (?:one|mail|e-?mail|message)\b/i.test(normalized)) found.add(-1);
  if (/最新(?:的)?(?:一|那|這)(?:封|則)|最上面(?:那|這|的)?(?:一)?(?:封|則)/.test(normalized)) found.add(0);
  for (const match of normalized.matchAll(new RegExp(`\\b(${enOrdinals.join('|')})\\b`, 'gi'))) {
    found.add(enOrdinals.indexOf(match[1].toLowerCase()));
  }
  for (const match of normalized.matchAll(/(?:#|\bno\.\s?|\bnumber\s)(\d{1,2})\b/gi)) {
    if (Number(match[1]) > 0) found.add(Number(match[1]) - 1);
  }
  return [...found];
}

/** Whether the owner points at the message being discussed (這封, 那封, "this mail"). */
export function deictic(text: string) {
  return /這封|那封|此信|這則|那則|\b(?:this|that) (?:one|mail|e-?mail|message)\b/i.test(text.normalize('NFKC'));
}

const genericNames = new Set(['the', 'and', 'team', 'info', 'support', 'noreply', 'no-reply', 'admin', 'mail', 'service', 'office', 'desk']);
const latinWord = (word: string) => new RegExp(`(?<![a-z\\d])${word.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}(?![a-z\\d])`, 'i');

/** Whether the owner's text names this person: the whole address, the whole display name or one of its name parts. */
export function mentionsPerson(text: string, name: string, address: string, ownerWrote: (text: string, address: string) => boolean) {
  const normalized = text.normalize('NFKC');
  if (address && ownerWrote(normalized, address)) return true;
  const clean = name.normalize('NFKC').replace(/[<>"'()[\]]/g, ' ').replace(/\s+/g, ' ').trim();
  if (!clean || clean.includes('@')) return false;
  if (/\p{Script=Han}/u.test(clean)) {
    const han = clean.replace(/[^\p{Script=Han}]/gu, '');
    // A three-character Chinese name may be written as its given name (陳小明 → 小明).
    if (han.length >= 2 && normalized.includes(han) || han.length === 3 && normalized.includes(han.slice(1))) return true;
  }
  return (clean.match(/[a-z][a-z'-]{2,}/gi) ?? []).some(part => !genericNames.has(part.toLowerCase()) && latinWord(part).test(normalized));
}

const subjectPrefix = /^(?:(?:re|fw|fwd|aw|sv|回覆|答覆|轉寄|轉送)\s*[:：]\s*)+/i;
// Characters common in any request; a subject fragment made of them says nothing about which message is meant.
const commonHan = /[的了一下信封回寄覆我你他她請幫說是在有和與及這那個]/;
const stopWords = new Set(['with', 'from', 'your', 'this', 'that', 'have', 'please', 'about', 'mail', 'email', 'e-mail', 'message', 'reply']);

/** Whether the owner's text names this message by its subject words. */
export function mentionsSubject(text: string, subject: string) {
  const clean = subject.normalize('NFKC').replace(subjectPrefix, '').trim();
  if (!clean) return false;
  const normalized = text.normalize('NFKC').toLowerCase();
  if (clean.length >= 4 && normalized.includes(clean.toLowerCase())) return true;
  for (const run of clean.match(/\p{Script=Han}+/gu) ?? []) {
    const size = Math.min(run.length, 3);
    if (size < 2) continue;
    for (let at = 0; at + size <= run.length; at++) {
      const part = run.slice(at, at + size);
      if (!commonHan.test(part) && normalized.includes(part)) return true;
    }
  }
  const words = (clean.toLowerCase().match(/[a-z][a-z\d'-]{3,}/g) ?? []).filter(word => !stopWords.has(word));
  const hits = words.filter(word => latinWord(word).test(normalized)).length;
  return words.length > 0 && hits >= Math.min(2, words.length);
}
