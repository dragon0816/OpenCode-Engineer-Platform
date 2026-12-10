// The owner's intent to send or reply, read from the owner's own words of a turn (DECISIONS 2026-12-10, review addendum).
// A sent reply needs an explicit reply or send verb in the owner's message of that turn and a reference to that message:
// its sender's name or address, or (in this or the previous owner turn) its ordinal in a search result, its subject words
// or "this mail" after the owner read it. These are heuristics for a tool rule that saves a draft instead of sending; they
// are not a gate and never ask the owner anything.

// zh-TW and English reply or send verbs. Forms about receiving mail (寄來, 寄件者, 誰寄, 寄給我, 寄的) and 回 compounds that
// do not mean replying (回答, 回顧, 回來, 回報 ...) do not count.
const zhVerb = /回覆|回信|回(?![答顧來去家憶收報饋傳頭到溯升歸合想味音])|(?<!誰)寄(?![件來的過]|給我|信給我)|發信|發送|轉寄/;
const enVerb = /\b(?:send|reply|respond)\b/i;

// A negated send or reply verb (review fix 2026-12-11): "don't send this draft", 「不要寄這封草稿」, 「先不寄」. Deliberately
// broad: a sentence that negates sending anywhere does not count as a request to send, even if it also says "send".
// Multi-character negations may be a few words before the verb (「不要把這封草稿寄出去」, "do not ever send"); a bare 不,
// 別 or 勿 must stand right before it (別人寄來 and 分別寄 are not negations), with at most 先/要 between. 「請勿再寄」 or
// 「別再寄」 ("not again") usually is the text of the reply itself (「回覆他說請勿再寄」), so it is not read as a negation.
const zhAction = '(?:寄|回覆|回信|回(?![答顧來去家憶收報饋傳頭到溯升歸合想味音])|發信|發送|送出|傳送|轉寄)';
const zhNegated = new RegExp(`(?:不要|不用|不必|不需要|不需|先不|暫時不|暂时不|暫不|还不要|還不要|沒有要|没有要)[^，。,.!?！？；;:：\\n]{0,8}?${zhAction}` +
  `|(?:不|(?<![分特區区個个告離离派差級级識识鑑鉴類类辨性])[別别]|勿)(?:先|要)?${zhAction}`);
const enNegated = /\b(?:don['’]?t|do\s+not|never|not|no\s+need\s+to|without|won['’]?t|shouldn['’]?t|can['’]?t|cannot|stop)\b[\s\w'’-]{0,24}?\b(?:send(?:ing)?|sent|reply(?:ing)?|respond(?:ing)?)\b/i;

/** Whether the owner's text negates sending or replying (zh-TW, zh-CN or English). */
export function sendNegated(text: string) {
  const normalized = text.normalize('NFKC');
  return zhNegated.test(normalized) || enNegated.test(normalized);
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
