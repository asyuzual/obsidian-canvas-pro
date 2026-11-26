import {test} from 'node:test';
import assert from 'node:assert/strict';
import {
  describeQuote,
  isTextAnchor,
  locateText,
  locateTextRange,
} from './text-anchor';

const quote = '关键词';
const card = '第一段的关键词介绍工具。第二段的关键词用来行动。';
const start = card.lastIndexOf(quote);
const anchor = describeQuote(card, start, start + quote.length);

void test('keeps the circled copy when earlier paragraphs or a new occurrence are inserted', () => {
  const prefix = '最前面加的一行也有关键词。';
  assert.equal(locateText(prefix + card, anchor), prefix.length + start);
  const edit = '第一段的关键词介绍工具。第二段的新增内容，关键词用来行动。';
  assert.equal(locateText(edit, anchor), edit.lastIndexOf(quote));
});

void test('deleting the circled occurrence hides the ink; restoring it restores its identity', () => {
  const removed = card.slice(0, start) + card.slice(start + quote.length);
  assert.equal(locateText(removed, anchor), undefined);
  assert.equal(locateText(card, anchor), start);
  assert.equal(locateText('第一段的关键词介绍工具。', anchor), undefined);
});

void test('indistinguishable repeated contexts decline an unsafe match', () => {
  const block = '刚'.repeat(65) + quote + '好'.repeat(65);
  const text = block + block;
  const i = text.indexOf(quote);
  assert.equal(
    locateText(text, describeQuote(text, i, i + quote.length)),
    undefined,
  );
});

void test('removing one of two adjacent identical words does not transfer the circle', () => {
  const before = '左词词右';
  const target = describeQuote(before, 1, 2);
  assert.equal(locateText(before, target), 1);
  assert.equal(locateText('左词右', target), undefined);
});

void test('rejects empty quotes, invalid duplicate thresholds and nonfinite measurements', () => {
  const valid = {...anchor, box: [10, 10, 40, 20], rows: 1};
  assert.equal(isTextAnchor(valid), true);
  assert.equal(isTextAnchor({...valid, quote: ''}), false);
  assert.equal(isTextAnchor({...valid, guard: [1, 1, Infinity]}), false);
  assert.equal(isTextAnchor({...valid, box: [0, 0, Infinity, 20]}), false);
});

void test('extends an old mark across repeated interior insertions and shrinks it on undo', () => {
  const source = '温度变化趋势。另一处温度变化趋势。';
  const word = '温度变化趋势';
  for (const pos of [0, source.lastIndexOf(word)]) {
    const mark = describeQuote(source, pos, pos + word.length);
    for (const current of ['温度的变化趋势', '温度的变化新趋势', word]) {
      const card =
        source.slice(0, pos) + current + source.slice(pos + word.length);
      assert.deepEqual(locateTextRange(card, mark), [
        pos,
        pos + current.length,
      ]);
    }
  }
});

void test('includes inserted copies of the first or last glyph and handles a whole-card mark', () => {
  for (const [prefix, suffix] of [
    ['前', '后'],
    ['', ''],
  ]) {
    const mark = describeQuote(
      prefix + '甲乙' + suffix,
      prefix.length,
      prefix.length + 2,
    );
    for (const current of [
      '甲甲乙',
      '甲乙乙',
      '甲🌱乙',
      '甲' + '字'.repeat(512) + '乙',
    ]) {
      assert.deepEqual(locateTextRange(prefix + current + suffix, mark), [
        prefix.length,
        prefix.length + current.length,
      ]);
    }
  }
  const emoji = describeQuote('a🐈🐾b', 1, 5);
  assert.deepEqual(locateTextRange('a🐈新🐾b', emoji), [1, 6]);
});

void test('does not include newly typed text outside the two ends', () => {
  const mark = describeQuote('前甲乙后', 1, 3);
  assert.deepEqual(locateTextRange('前新甲乙后', mark), [2, 4]);
  assert.deepEqual(locateTextRange('前甲乙新后', mark), [1, 3]);
  assert.deepEqual(locateTextRange('新增一段前甲新乙后', mark), [5, 8]);
});

void test('never expands a deleted mark onto its surviving duplicate or unrelated text', () => {
  const mark = describeQuote('前甲乙丙后，然后是甲乙丙。', 1, 4);
  assert.equal(locateTextRange('前后，然后是甲乙丙。', mark), undefined);
  assert.equal(locateTextRange('前甲丙后，然后是甲乙丙。', mark), undefined);
  assert.equal(locateTextRange('前甲丁丙后', mark), undefined);
  const twins = describeQuote('左甲乙甲乙右', 1, 3);
  assert.equal(locateTextRange('左甲乙右', twins), undefined);
  const block = '左'.repeat(65) + '甲乙' + '右'.repeat(65);
  const ambiguous = describeQuote(block + block, 65, 67);
  assert.equal(
    locateTextRange((block + block).split('甲乙').join('甲新乙'), ambiguous),
    undefined,
  );
});
