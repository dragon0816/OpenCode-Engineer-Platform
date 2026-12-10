// The owner's intent to send or reply, read from the owner's own words of a turn (DECISIONS 2026-12-10, review addendum).
// A sent reply needs an explicit reply or send verb in the owner's message of that turn and a reference to that message:
// its sender's name or address, or (in this or the previous owner turn) its ordinal in a search result, its subject words
// or "this mail" after the owner read it. These are heuristics for a tool rule that saves a draft instead of sending; they
// are not a gate and never ask the owner anything.

// zh-TW and English reply or send verbs. Forms about receiving mail (寄來, 寄件者, 誰寄, 寄給我, 寄的) and 回 compounds that
// do not mean replying (回答, 回顧, 回來, 回報 ...) do not count.
const zhVerb = /回覆|回信|回(?![答顧來去家憶收報饋傳頭到溯升歸合想味音])|(?<!誰)寄(?![件來的過]|給我|信給我)|發信|發送|轉寄/;
const enVerb = /\b(?:send|reply|respond)\b/i;

// A negated send or reply verb (re-check fix 2026-12-11, replacing the narrow word windows of the first review fix).
// Conservative and clause-level: the text is split into clauses on 。！？.!? and line breaks; a clause with a send or
// reply verb that also holds any negation does not ask to send, and then the whole text does not either. English
// negations: no, not, never, nothing, without, later, wait, hold off, stop, cannot and any n't form (don't, dont, won't);
// Chinese: 不, 別/别, 勿, 沒/没, 未, 暫/暂, 等等, 稍後/稍后 (先別 and 先不 contain them). A clause that is only "no" or
// 「不」/「不要」 after a clause with a send verb ("send this draft later? no") blocks too.
// Not negations: quoted text (「」『』“”"" ‘’), the reply's own content after the verb (說/寫/內容/表示, "saying", "say",
// "that says": 「回覆這封信說請勿再寄」 replies with 「請勿再寄」), e-mail addresses (no-reply@...), "no. 3", and fixed
// phrases where the negation does not touch the action: 別忘了 ("don't forget"), 分別/特別/個別... (compound words), 不過
// ("but"), 沒問題, "not urgent", "no problem".
const zhAnyVerb = new RegExp(zhVerb.source + '|送出|傳送');
const contentMarker = /說|说|寫|写|內容|内容|表示|\bsaying\b|\bthat says\b|\bsay\b/i;
const quoted = /「[^」]*」|『[^』]*』|“[^”]*”|"[^"]*"|‘[^’]*’/g;
const harmless = new RegExp([
  /[\w.!#$%&'*+/=?^`{|}~-]+@[\w-]+(?:\.[\w-]+)+/, /\bno\.?\s?#?\d/, /\bnot (?:urgent|important)\b/, /\bno (?:problem|worries)\b/,
  /[別别](?:忘|漏)|不要忘/, /(?:分|特|區|区|個|个|告|離|离|派|差|級|级|識|识|鑑|鉴|類|类|辨|性)[別别]|[別别](?:人|的|處|处)/,
  /不過|不过|不錯|不错|不好意思|不客氣|不客气|不同/, /沒問題|没问题|沒關係|没关系|未讀|未读/,
].map(part => part.source).join('|'), 'gi');
const enNegation = /\b(?:no|not|never|nothing|without|later|wait|stop|cannot|hold\s+off|dont|wont|cant)\b|\b\w+n['’]t\b/i;
const zhNegation = /[不別别勿沒没未暫暂]|等等|稍後|稍后/;
const bareNo = /^(?:no|nope|不|不要|不用|別|别|算了)[\s,，、~～]*$/i;

/** The command part of a clause: quotes and the reply content after the first send verb removed. */
function commandPart(clause: string) {
  const text = clause.replace(quoted, ' ');
  const verb = zhAnyVerb.exec(text)?.index ?? -1;
  const en = enVerb.exec(text)?.index ?? -1;
  const first = [verb, en].filter(at => at >= 0).sort((a, b) => a - b)[0];
  if (first === undefined) return { text, verb: false };
  const marker = contentMarker.exec(text.slice(first + 1));
  return { text: marker ? text.slice(0, first + 1 + marker.index) : text, verb: true };
}

/** Whether the owner's text negates sending or replying (zh-TW, zh-CN or English). */
export function sendNegated(text: string) {
  // Addresses, "no. 3" and the fixed phrases go first, so their dots neither split a clause nor read as a negation.
  const clauses = text.normalize('NFKC').replace(harmless, ' ').split(/[。！？!?\n]|\.(?=\s|$)/);
  let verbBefore = false;
  for (const clause of clauses) {
    if (verbBefore && bareNo.test(clause.trim())) return true;
    const part = commandPart(clause);
    if (!part.verb) continue;
    verbBefore = true;
    if (enNegation.test(part.text) || zhNegation.test(part.text)) return true;
  }
  return false;
}

/** Whether the owner's text asks to send or reply (an explicit verb, zh-TW or English, not negated). */
export function sendVerb(text: string) {
  const normalized = text.normalize('NFKC');
  return (zhVerb.test(normalized) || enVerb.test(normalized)) && !sendNegated(normalized);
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
