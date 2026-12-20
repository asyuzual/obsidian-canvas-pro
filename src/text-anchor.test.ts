import assert from 'node:assert/strict';
import {test} from 'node:test';
import fc from 'fast-check';
import {check} from './property';
import {
  CardTextLayout,
  describeQuote,
  isTextAnchor,
  locateText,
  locateTextRange,
  TextLookup,
} from './text-anchor';

const glyph = fc.constantFrom('甲', '乙', '🐈', '🐾', 'a', 'b');
const word = fc
  .array(glyph, {minLength: 1, maxLength: 16})
  .map(a => a.join(''));
const mark = (text: string, q: string) => {
  const i = text.lastIndexOf(q);
  return describeQuote(text, i, i + q.length);
};

void test('inserted paragraphs and local edits preserve the distinguished copy, deletion hides it', () => {
  check(
    fc.property(word, word, (q, extra) => {
      const before = `第一段的${q}介绍工具。第二段的`;
      const after = '用来行动。';
      const card = before + q + after;
      const anchor = mark(card, q);
      for (const prefix of [
        extra + q + before,
        before + '【' + extra + '】',
        before,
      ]) {
        assert.equal(locateText(prefix + q + after, anchor), prefix.length);
      }
      assert.equal(locateTextRange(before + after, anchor), undefined);
      assert.equal(locateText(`第一段的${q}介绍工具。`, anchor), undefined);
    }),
  );
});

void test('deletion between adjacent copies and indistinguishable repeated contexts fail closed', () => {
  check(
    fc.property(word, fc.integer({min: 64, max: 160}), (q, n) => {
      const twins = '左' + q + q + '右';
      const block = '左'.repeat(n) + q + '右'.repeat(n);
      for (const start of [1, 1 + q.length]) {
        const anchor = describeQuote(twins, start, start + q.length);
        assert.equal(locateText(twins, anchor), start);
        assert.equal(locateTextRange('左' + q + '右', anchor), undefined);
      }
      // Either the first or the second copy could have been inserted.
      const single = Array.from(q)[0];
      const original = '左' + single + '右';
      const tie = '左' + single + '，' + single + '右';
      assert.equal(locateTextRange(tie, mark(original, single)), undefined);
      const repeated = describeQuote(block + block, n, n + q.length);
      assert.equal(locateTextRange(block + block, repeated), undefined);
      assert.equal(
        locateTextRange((block + block).split(q).join('甲新乙'), repeated),
        undefined,
      );
    }),
  );
});

void test('rejects nonfinite geometry, invalid or sparse guards, and empty quotes', () => {
  check(
    fc.property(
      word,
      fc.constantFrom(NaN, Infinity, -Infinity),
      fc.nat(),
      (q, x, i) => {
        const valid = {...mark(q, q), box: [10, 10, 40, 20], rows: 1};
        assert.ok(isTextAnchor(valid));
        const box = [...valid.box];
        box[i % 4] = x;
        for (const bad of [
          {quote: ''},
          {guard: [1, 1, x]},
          {guard: new Array(3)},
          {box},
          {box: Object.assign(new Array(4), {2: 1, 3: 1})},
          {guard: [1, 1, 66 + i]},
        ])
          assert.ok(!isTextAnchor({...valid, ...bad}));
      },
    ),
  );
});

void test('interior insertions extend the mark, exterior edits do not, and undo restores both ends', () => {
  check(
    fc.property(
      glyph,
      glyph,
      word,
      fc.integer({min: 1, max: 512}),
      (a, b, extra, n) => {
        const q = a + b;
        for (const [left, right] of [
          ['前', '后'],
          ['', ''],
        ]) {
          const anchor = mark(left + q + right, q);
          for (const current of [
            a + q,
            q + b,
            a + extra + b,
            a + '字'.repeat(n) + b,
            q,
          ])
            assert.deepEqual(locateTextRange(left + current + right, anchor), [
              left.length,
              left.length + current.length,
            ]);
        }
        const anchor = mark('前' + q + '后', q);
        const prefix = extra + '前';
        assert.deepEqual(
          locateTextRange(prefix + a + '新' + b + '后', anchor),
          [prefix.length, prefix.length + q.length + 1],
        );
        for (const [left, right] of [
          ['前新', '后'],
          ['前', '新后'],
        ])
          assert.deepEqual(locateTextRange(left + q + right, anchor), [
            left.length,
            left.length + q.length,
          ]);
      },
    ),
  );
});

void test('multi-glyph edits retain the chosen occurrence and reject missing interiors', () => {
  const q = '温度变化趋势';
  const source = q + '。另一处' + q + '。';
  check(
    fc.property(word, word, (a, b) => {
      for (const start of [0, source.lastIndexOf(q)]) {
        const anchor = describeQuote(source, start, start + q.length);
        for (const next of [
          '温度' + a + '变化趋势',
          '温度' + a + '变化' + b + '趋势',
          q,
        ]) {
          const edited =
            source.slice(0, start) + next + source.slice(start + q.length);
          assert.deepEqual(locateTextRange(edited, anchor), [
            start,
            start + next.length,
          ]);
        }
      }
      const anchor = describeQuote('前甲乙丙后，然后是甲乙丙。', 1, 4);
      for (const edited of [
        '前后，然后是甲乙丙。',
        '前甲丙后，然后是甲乙丙。',
        '前甲' + a.replace(/乙/g, '丁') + '丙后',
      ])
        assert.equal(locateTextRange(edited, anchor), undefined);
    }),
  );
});

void test('reflow lookup matches a fresh search after edits, anchor reuse and undo', () => {
  check(
    fc.property(word, word, word, (left, right, q) => {
      const lookup = new TextLookup();
      const original = left + q + right;
      const anchor = describeQuote(
        original,
        left.length,
        left.length + q.length,
      );
      for (const text of [original, left + right, original]) {
        for (const quote of [q, left, q]) {
          anchor.quote = quote;
          const expected = locateTextRange(text, anchor);
          assert.deepEqual(lookup.locate(text, anchor), expected);
          assert.deepEqual(lookup.locate(text, anchor), expected);
        }
      }
    }),
  );
});

void test('mutating context thresholds invalidates cached hits and misses', () => {
  check(
    fc.property(word, fc.integer({min: 1, max: 64}), (q, n) => {
      const text = '左'.repeat(n) + q + '右'.repeat(n);
      const anchor = mark(text, q);
      const lookup = new TextLookup();
      anchor.guard = [n + 1, n + 1, n + 1];
      for (let i = 0; i < 3; i++) {
        assert.equal(lookup.locate(text, anchor), undefined);
        anchor.guard[i] = n;
        assert.deepEqual(lookup.locate(text, anchor), [n, n + q.length]);
        anchor.guard[i] = n + 1;
      }
    }),
  );
});

void test('normalized UTF-16 ranges map back to the correct DOM run and offsets', () => {
  check(
    fc.property(
      fc.array(word),
      word,
      fc.constantFrom('', ' ', '\u200B', '\uFEFF', '\n'),
      (runs, q, gap) => {
        const data = gap + '起' + gap + q + gap + '止' + gap;
        const nodes = [...runs, data, '尾'].map(value => ({data: value}));
        const iter = nodes.values();
        const offsets: number[] = [];
        const range = {
          setStart(node: unknown, offset: number) {
            assert.equal(node, nodes[runs.length]);
            offsets.push(offset);
          },
          setEnd(node: unknown, offset: number) {
            assert.equal(node, nodes[runs.length]);
            offsets.push(offset);
          },
          getClientRects: () => [],
        };
        const root = {
          ownerDocument: {
            createRange: () => range,
            createTreeWalker: () => ({nextNode: () => iter.next().value}),
          },
        } as unknown as HTMLElement;
        const layout = new CardTextLayout(root, () => null);
        const anchor = mark(runs.join('') + '起' + q + '止尾', '起' + q + '止');
        layout.project({...anchor, box: [0, 0, 1, 1], rows: 1}, []);
        assert.deepEqual(offsets, [gap.length, data.length - gap.length]);
      },
    ),
  );
});

void test('context-free quotes require exactly one occurrence, including overlaps', () =>
  check(
    fc.property(
      word,
      fc.array(word, {maxLength: 6}),
      fc.integer({min: 0, max: 5}),
      fc.nat(),
      (quote, pieces, count, offset) => {
        const text = pieces.join(quote) + quote.repeat(count);
        const matches = [];
        for (let i = 0; i <= text.length - quote.length; i++) {
          if (text.startsWith(quote, i)) matches.push(i);
        }
        assert.equal(
          locateText(text, {quote, offset, prefix: '', suffix: ''}),
          matches.length === 1 ? matches[0] : undefined,
        );
      },
    ),
  ));

void test('a complete context outranks any number of partial matches but not another complete copy', () =>
  check(
    fc.property(
      word,
      fc.nat(48),
      fc.nat(48),
      fc.boolean(),
      (q, left, right, tie) => {
        const block = '【' + q + '】';
        const anchor = describeQuote(block, 1, 1 + q.length);
        const prefix = ('【' + q + '!').repeat(left);
        const suffix = ('!' + q + '】').repeat(right);
        const body = prefix + block + suffix + (tie ? block : '');
        assert.equal(
          locateText(body, anchor),
          tie ? undefined : prefix.length + 1,
        );
      },
    ),
  ));
