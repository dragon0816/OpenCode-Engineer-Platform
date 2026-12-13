import assert from 'node:assert/strict';
import { test } from 'node:test';
import { repairPassages } from '../../apps/adapter/src/bi/repair-passages.ts';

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
