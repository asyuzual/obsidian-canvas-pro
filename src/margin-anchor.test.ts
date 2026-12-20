import assert from 'node:assert/strict';
import {test} from 'node:test';
import fc from 'fast-check';
import {check} from './property';
import {locateMargin, marginAnchor} from './margin-anchor';
import type {MarginNote} from './margin-notes';

const legacy = (quote: string): MarginNote => ({quote, id: 'a', text: '注'});
function selected(
  markdown: string,
  quote: string,
  at = markdown.indexOf(quote),
) {
  const anchor = marginAnchor(markdown, at, at + quote.length);
  assert.ok(anchor);
  return {...legacy(quote.trim()), marginAnchor: anchor};
}

void test('legacy notes mark only a unique rendered phrase, including overlapping matches', () => {
  assert.deepEqual(locateMargin('初始input。', legacy('初始 input')), [0, 7]);
  assert.deepEqual(
    locateMargin('开始Racecondition结尾', legacy('**Race**\n==condition==')),
    [2, 15],
  );
  assert.deepEqual(locateMargin('ABA==B', legacy('A == B')), [2, 6]);
  for (const value of ['aaa', 'xaaxaa', 'missing'])
    assert.equal(locateMargin(value, legacy('aa')), undefined);
});

void test('identical words retain separate context across edits, formatting and reload', () => {
  const markdown = '# 🐈 先 **相同** 输入\n\n- 后 ==相同== 输出';
  const first = selected(markdown, '相同');
  const last = selected(markdown, '相同', markdown.lastIndexOf('相同'));
  const text = '🐈先相同输入后相同输出';
  assert.deepEqual(locateMargin(text, first), [3, 5]);
  assert.deepEqual(locateMargin(text, last), [8, 10]);
  assert.deepEqual(
    locateMargin('前文' + text, JSON.parse(JSON.stringify(last)) as MarginNote),
    [10, 12],
  );
  assert.equal(locateMargin('🐈先相同输入后输出', last), undefined);
  assert.equal(locateMargin(text, legacy('相同')), undefined);
});

void test('legacy comments resolve exactly one literal occurrence including overlaps', () =>
  check(
    fc.property(
      fc.array(fc.constantFrom('a', '中', '🎈'), {maxLength: 60}),
      fc.array(fc.constantFrom('a', '中', '🎈'), {minLength: 1, maxLength: 6}),
      (input, word) => {
        const text = input.join('');
        const quote = word.join('');
        const start = text.indexOf(quote);
        const unique = start >= 0 && text.lastIndexOf(quote) === start;
        assert.deepEqual(
          locateMargin(text, legacy(quote)),
          unique ? [start, start + quote.length] : undefined,
        );
      },
    ),
  ));

void test('a wrapped bilingual selection keeps its rendered UTF-16 offsets', () => {
  const quote = ' **critical** \n ==区 域== \u200B snake_case ';
  const note = selected('前言' + quote + '尾', quote);
  assert.deepEqual(locateMargin('前言critical区域snake_case尾', note), [2, 22]);
});

void test('bounded context never forces a match on indistinguishable copies', () => {
  const block = '左'.repeat(120) + '词' + '右'.repeat(120);
  const note = selected(block + block, '词');
  assert.ok(note.marginAnchor.prefix.length <= 64);
  assert.ok(note.marginAnchor.suffix.length <= 64);
  assert.equal(locateMargin(block + block, note), undefined);
});

void test('malformed anchors and empty selections fail closed', () => {
  for (const anchor of [
    null,
    false,
    {},
    {prefix: 'a', suffix: '', guard: [0]},
    {prefix: '', suffix: '', guard: new Array(3)},
  ]) {
    const note = {...legacy('a'), marginAnchor: anchor} as MarginNote;
    assert.equal(locateMargin('a', note), undefined);
  }
  for (const [from, to] of [
    [-1, 1],
    [0, 0],
    [1, 2],
    [NaN, 1],
    [0, 3],
  ])
    assert.equal(marginAnchor('a ', from, to), undefined);
});

void test('formatting, UTF-16 offsets and a reload preserve the selected duplicate', () =>
  check(
    fc.property(
      fc.array(fc.constantFrom('词', 'ü', '🪴', 'β'), {
        minLength: 1,
        maxLength: 14,
      }),
      fc.nat(24),
      fc.boolean(),
      (glyphs, n, last) => {
        const word = glyphs.join('');
        const md = '先 **' + word + '** 输入\n\n- 后 ==' + word + '== 输出';
        const mark = selected(
          md,
          word,
          last ? md.lastIndexOf(word) : md.indexOf(word),
        );
        const head = '🎈'.repeat(n);
        const body = head + '先' + word + '输入后' + word + '输出';
        const start = last ? body.lastIndexOf(word) : body.indexOf(word);
        assert.deepEqual(locateMargin(body, structuredClone(mark)), [
          start,
          start + word.length,
        ]);
        assert.equal(
          locateMargin(
            head +
              (last ? '先' + word + '输入后输出' : '先输入后' + word + '输出'),
            mark,
          ),
          undefined,
        );
      },
    ),
  ));
