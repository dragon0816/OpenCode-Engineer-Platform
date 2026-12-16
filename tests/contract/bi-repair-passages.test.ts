import assert from 'node:assert/strict';
import { test } from 'node:test';
import { locateRepair, repairPassages, writtenPrefix } from '../../apps/adapter/src/bi/repair-passages.ts';
import { repairProposal } from '../../apps/adapter/src/bi/assist.ts';
import { checkProposal, fieldRepair, quoteAsValue } from '../../apps/adapter/src/bi/document-validation.ts';
import { looseSourceQuote } from '../../packages/contracts/src/evidence.ts';

// 「請 AI 幫我修」 answered 「AI 找不到可以核對的修正建議」 although the right sentence was in the source (field report on
// 1.0.62): the AI only saw the first eight passages. Synthetic source, 20 passages, the right sentence in passage 15.
const filler = (index: number) => `Synthetic section ${index} describes the general handling of shipping crates.`;
const segments = Array.from({ length: 20 }, (_, index) => ({ text: filler(index) }));
segments[15] = { text: 'The SYN-ORBIT calibration interval is 18 months for every unit.' };
segments[3] = { text: 'SYN-ORBIT overview: a synthetic instrument used in this test.' };

test('the AI repair sees the passage that names the card and its value, besides the card\'s own passage', () => {
  const passages = repairPassages(segments, ['SYN-ORBIT', 'calibration interval', 'The SYN-ORBIT interval is 12 months'], 3);
  assert.ok(passages.length <= 8);
  const indexes = passages.map(({ index }) => index);
  assert.ok(indexes.includes(15), JSON.stringify(indexes));
  assert.ok(indexes.includes(3), JSON.stringify(indexes));
  assert.equal(passages.find(({ index }) => index === 15)?.text, segments[15].text);
  // Before 1.0.63 the set was passages 0–7 (with the card's own passage in place of the first one).
  assert.notDeepEqual(indexes, [0, 1, 2, 3, 4, 5, 6, 7]);
});

test('Chinese card names match by their characters, and a short source is sent whole', () => {
  const chinese = [{ text: '一般說明。' }, { text: '其他內容。' }, { text: '合成儀器甲的校正週期為十八個月。' }];
  assert.deepEqual(repairPassages(chinese, ['合成儀器甲', '校正週期']).map(({ index }) => index), [0, 1, 2]);
  const many = [...Array.from({ length: 12 }, () => ({ text: '一般說明。' })), { text: '合成儀器甲的校正週期為十八個月。' }];
  assert.ok(repairPassages(many, ['合成儀器甲']).some(({ index }) => index === 12));
});

test('a long passage is cut around its match, so the sentence is not lost past the first 2,200 characters', () => {
  const long = [{ text: 'x '.repeat(2000) + 'The SYN-ORBIT calibration interval is 18 months.' + ' y'.repeat(500) }];
  const [passage] = repairPassages(long, ['SYN-ORBIT calibration interval']);
  assert.equal(passage.index, 0);
  assert.ok(passage.text.length <= 2200);
  assert.match(passage.text, /The SYN-ORBIT calibration interval is 18 months\./);
});

test('a phrase matches whatever its case, and a one-character Chinese name still finds its passage', () => {
  const long = [{ text: 'synthetic ' + 'x '.repeat(2400) + 'The syn-orbit interval is 18 months.' }];
  assert.match(repairPassages(long, ['SYN-ORBIT'])[0].text, /syn-orbit interval is 18 months/);
  const many = [...Array.from({ length: 12 }, () => ({ text: '一般說明。' })), { text: '甲的校正週期為十八個月。' }];
  assert.ok(repairPassages(many, ['甲']).some(({ index }) => index === 12));
});

// 1.0.63 field check: on one knowledge base 「請 AI 幫我修」 said 「AI 找不到可以核對的修正建議」 although the source held the
// right sentence. The passages were offered (see above); the model's copy of them was refused. Converted sources carry
// line breaks inside CJK sentences, full-width letters and digits, typographic quotes and dashes and Markdown marks, and a
// model writes the same sentence without them. Synthetic text only.
test('a quote that differs from the converted source only in formatting is found and returned as the source writes it', () => {
  const cases: [string, string, string][] = [
    // A line break from the PDF conversion inside a Chinese sentence; the model joins the lines.
    ['前言。\n合成儀器甲的校正週期為\n十八個月。其他。', '合成儀器甲的校正週期為十八個月。', '合成儀器甲的校正週期為\n十八個月。'],
    // Full-width letters, digits and dash in the source; half-width in the model's copy, without the spaces.
    ['規格：ＳＹＮ－ＯＲＢＩＴ 的量測範圍為 １０ ｍ。', 'SYN-ORBIT的量測範圍為10 m', 'ＳＹＮ－ＯＲＢＩＴ 的量測範圍為 １０ ｍ'],
    // CJK corner brackets and ideographic punctuation written as ASCII.
    ['產品名稱為「合成甲」、型號為Ａ１。', '產品名稱為"合成甲",型號為A1.', '產品名稱為「合成甲」、型號為Ａ１。'],
    // Typographic quotes and an en dash; English letters spread by the conversion.
    ['The “SYN‑ORBIT” range is 10–20 °C at  sea\nlevel.', 'The "SYN-ORBIT" range is 10-20 °C at sea level.', 'The “SYN‑ORBIT” range is 10–20 °C at  sea\nlevel.'],
    // Markdown emphasis and a table row added by the conversion.
    ['Intro.\n**Calibration interval:** 18 months for SYN-ORBIT.', 'Calibration interval: 18 months', 'Calibration interval:** 18 months'],
    ['| Item | Value |\n| --- | --- |\n| Interval | 18 months |', 'Interval 18 months', 'Interval | 18 months'],
    // Letter case.
    ['THE SYN-ORBIT INTERVAL IS 18 MONTHS.', 'The SYN-ORBIT interval is 18 months.', 'THE SYN-ORBIT INTERVAL IS 18 MONTHS.'],
  ];
  for (const [source, copied, expected] of cases) {
    const found = looseSourceQuote(source, copied);
    assert.equal(found, expected, copied);
    assert.ok(source.includes(found!));
  }
  // An exact copy is returned unchanged, as before.
  assert.equal(looseSourceQuote('The interval is 18 months.', 'interval is 18'), 'interval is 18');
  // Words that are not in the source are still refused, however they are written.
  for (const copied of ['合成儀器甲的校正週期為十九個月。', 'SYN-ORBIT的量測範圍為12 m', 'Calibration interval: 19 months', '', '  \n']) {
    assert.equal(looseSourceQuote('合成儀器甲的校正週期為\n十八個月。ＳＹＮ－ＯＲＢＩＴ 的量測範圍為 １０ ｍ。**Calibration interval:** 18 months', copied), undefined, copied);
  }
});

test('the AI repair finds its quote in the shown passages, with the exact source text and the right passage', () => {
  const source = Array.from({ length: 20 }, (_, index) => ({ text: `Synthetic section ${index} on crates.` }));
  source[15] = { text: '合成儀器甲的校正週期為\n十八個月，適用於全部ＳＹＮ－ＯＲＢＩＴ單元。' };
  source[3] = { text: 'SYN-ORBIT overview.' };
  const shown = repairPassages(source, ['ＳＹＮ－ＯＲＢＩＴ', '校正週期'], 3);
  assert.ok(shown.some(({ index }) => index === 15));
  // The model numbered the passages from 0 (15 is the second one shown) and joined the line break.
  const located = locateRepair({ value: '十八個月', quote: '合成儀器甲的校正週期為十八個月', segment: 1 }, source, shown, { mapValue: true });
  assert.deepEqual(located, { value: '十八個月', quote: '合成儀器甲的校正週期為\n十八個月', segment: 15 });
  // The verbatim check the card uses accepts it.
  assert.equal(checkProposal(located!, source.map(({ text }, index) => ({ text, locator: 'p' + index })) as never,
    { kind: 'str', class: 'fact' }).evidence?.quote, '合成儀器甲的校正週期為\n十八個月');
  // A text value written in half-width is replaced by the source's wording.
  assert.equal(locateRepair({ value: 'SYN-ORBIT單元', quote: '適用於全部SYN-ORBIT單元', segment: 15 }, source, shown, { mapValue: true })?.value,
    'ＳＹＮ－ＯＲＢＩＴ單元');
  // A card title is looked up as the value.
  assert.deepEqual(locateRepair({ value: 'SYN-ORBIT', quote: '', segment: 15 }, source, shown, { title: true }),
    { value: 'ＳＹＮ－ＯＲＢＩＴ', quote: '', segment: 15 });
  // Not in any shown passage: no proposal, even when the sentence is elsewhere in the source.
  assert.equal(locateRepair({ value: '十九個月', quote: '校正週期為十九個月', segment: 15 }, source, shown), undefined);
  const hidden = repairPassages(source, ['crates'], 0).filter(({ index }) => index !== 15);
  assert.equal(locateRepair({ value: '十八個月', quote: '校正週期為十八個月', segment: 15 }, source, hidden), undefined);
});

test('a fact value that adds words after its quote is cut back to what the source says', () => {
  // Company test PC, 1.0.64: the value 「可依序掃描多個路徑的指令」 for a passage with 「可依序掃描多個路徑」 was refused as
  // unsupported (a fact's value must be written in its quote), and the page said 「AI 找不到可以核對的修正建議」.
  const source = [{ text: 'Synthetic introduction.' }, { text: '合成工具 SYN-SCAN 可依序掃描多個路徑，並輸出合成報表。' }];
  const segments = source.map(({ text }, index) => ({ text, locator: 'p' + index })) as never;
  const shown = repairPassages(source, ['SYN-SCAN'], 1);
  const proposal = { value: '可依序掃描多個路徑的指令', quote: '合成工具 SYN-SCAN 可依序掃描多個路徑', segment: 1 };
  const fact = { kind: 'str', class: 'fact' } as const;
  const before = locateRepair(proposal, source, shown, { mapValue: true });
  assert.equal(checkProposal(before!, segments, fact).issue, 'unsupported-value');
  const located = locateRepair(proposal, source, shown, { mapValue: true, verbatim: true });
  assert.deepEqual(located, { value: '可依序掃描多個路徑', quote: '合成工具 SYN-SCAN 可依序掃描多個路徑', segment: 1 });
  assert.equal(checkProposal(located!, segments, fact).evidence?.value, '可依序掃描多個路徑');
  // A value the quote already says is kept as it is.
  assert.equal(locateRepair({ ...proposal, value: '可依序掃描多個路徑' }, source, shown, { mapValue: true, verbatim: true })?.value,
    '可依序掃描多個路徑');
  // Never a cut inside a number or a Latin word, never a dropped digit, never most of the value dropped.
  assert.equal(writtenPrefix('最大長度為 10 m', '最大長度為 100'), undefined);
  assert.equal(writtenPrefix('最大長度為 10 m', '最大長度為 10 公尺以上'), undefined);
  assert.equal(writtenPrefix('Supports scanning of paths', 'Supports scanning of pathways'), undefined);
  assert.equal(writtenPrefix('合成工具可以掃描', '可以掃描所有路徑與子資料夾'), undefined);
  // Loosely written (full-width letters) it still returns the source's own text.
  assert.equal(writtenPrefix('使用ＳＹＮ－ＳＣＡＮ掃描', 'SYN-SCAN掃描的指令'), 'ＳＹＮ－ＳＣＡＮ掃描');
});

test('the AI repair answer is read when the model wraps or loosely types its JSON', () => {
  const expected = { value: '十八個月', quote: '校正週期為十八個月', segment: 15 };
  for (const content of [
    '{"value":"十八個月","quote":"校正週期為十八個月","segment":15}',
    '```\n{"value":"十八個月","quote":"校正週期為十八個月","segment":15}\n```',
    'Here is the correction:\n{"value":"十八個月","quote":"校正週期為十八個月","segment":"15"}\nIt is quoted from passage 15.',
  ]) assert.deepEqual(repairProposal(content), expected, content);
  assert.deepEqual(repairProposal('{"value":18,"quote":null,"segment":2}'), { value: '18', quote: '', segment: 2 });
  for (const content of ['null', 'No correction is possible.', '{"value":"","quote":"x","segment":1}', '{"value":"x","quote":"y","segment":"one"}']) {
    assert.throws(() => repairProposal(content), content);
  }
});

test('a proposal is found inside prose that has braces of its own', () => {
  assert.deepEqual(repairProposal('Using {segment} numbering: {"value":"18","quote":"interval is 18 months","segment":1} (see {note}).'),
    { value: '18', quote: 'interval is 18 months', segment: 1 });
  assert.deepEqual(repairProposal('Answer: {"value":"a}b","quote":"x \\"{y}\\"","segment":0}'), { value: 'a}b', quote: 'x "{y}"', segment: 0 });
  assert.throws(() => repairProposal('No {usable} answer here.'));
});

test('an unsupported text value is repaired with its own quote, without the model', () => {
  // Company test PC, 1.2.11: value 「synthetic bench signal widget」, quote 「fictional bench signal widget」. The AI repair
  // answered nothing after about 160 s and the page said 「AI 找不到可以核對的修正建議」. The quote is what the source says,
  // so it is the proposal (OEP 1.0.65); the person still confirms it.
  const segments = [{ text: 'Synthetic introduction.', locator: 'p0' }, { text: 'Item: fictional bench signal widget, rev B.', locator: 'p1' }] as never;
  const fact = { kind: 'str', class: 'fact' } as const;
  const prior = { value: 'synthetic bench signal widget', quote: 'fictional bench signal widget', segment: 1 };
  assert.equal(checkProposal(prior, segments, fact).issue, 'unsupported-value');
  assert.deepEqual(quoteAsValue(prior, segments, fact), { value: 'fictional bench signal widget', quote: 'fictional bench signal widget', segment: 1 });
  // A quote the source does not say, a number, and a value that already is the quote are left to the model.
  assert.equal(quoteAsValue({ ...prior, quote: 'imaginary bench signal widget' }, segments, fact), undefined);
  assert.equal(quoteAsValue(prior, segments, { kind: 'int', class: 'fact' } as never), undefined);
  assert.equal(quoteAsValue({ ...prior, value: prior.quote }, segments, fact), undefined);
  assert.equal(quoteAsValue(undefined, segments, fact), undefined);
});

test('a quote that is a sentence around a short value goes to the model, which copies the value out of it', async () => {
  // Review of aa53c98: for 「ISO 9001」 against a whole sentence the shortcut proposed the sentence. A quote more than
  // twice as long as the value is left to the model, and its value must be an exact part of the quote.
  const sentence = 'The synthetic plant holds an ISO 9001 certificate from a fictional registrar since 2026';
  const segments = [{ text: 'Synthetic introduction.', locator: 'p0' }, { text: sentence + '.', locator: 'p1' }] as never;
  const shown = [{ index: 0, text: 'Synthetic introduction.' }, { index: 1, text: sentence + '.' }];
  const fact = { kind: 'str', class: 'fact' } as const;
  const prior = { value: 'ISO 9002', quote: sentence, segment: 1 };
  assert.equal(checkProposal(prior, segments, fact).issue, 'unsupported-value');
  assert.equal(quoteAsValue(prior, segments, fact), undefined);
  let asked = 0;
  const repaired = await fieldRepair('unsupported-value', prior, segments, shown, fact, async () => {
    asked++;
    return { value: 'ISO 9001', quote: sentence, segment: 1 };
  });
  assert.equal(asked, 1);
  assert.deepEqual(repaired, { value: 'ISO 9001', quote: sentence, segment: 1 });
  assert.ok(sentence.includes(repaired!.value));
  // A model value the quote does not say is still refused.
  assert.equal(await fieldRepair('unsupported-value', prior, segments, shown, fact, async () => ({ value: 'ISO 14001', quote: sentence, segment: 1 })),
    undefined);
  // The short quote of the field report is still proposed at once, without the model.
  const short = { value: 'synthetic bench signal widget', quote: 'fictional bench signal widget', segment: 1 };
  const widget = [{ text: 'Synthetic introduction.', locator: 'p0' }, { text: 'Item: fictional bench signal widget, rev B.', locator: 'p1' }] as never;
  assert.deepEqual(await fieldRepair('unsupported-value', short, widget, shown, fact, async () => { throw new Error('model called'); }),
    { value: 'fictional bench signal widget', quote: 'fictional bench signal widget', segment: 1 });
});
