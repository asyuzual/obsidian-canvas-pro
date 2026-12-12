import assert from 'node:assert/strict';
import {test} from 'node:test';
import fc from 'fast-check';
import {highlightChange} from './highlight';
import {check} from './property';

void test('highlight toggles restore the exact original selection and surrounding text', () =>
  check(
    fc.property(
      fc
        .string({unit: 'grapheme'})
        .filter(
          s => s.trim().length > 0 && !s.includes('=') && !/[\r\n]/u.test(s),
        ),
      fc.nat({max: 5}),
      fc.nat({max: 5}),
      (phrase, a, b) => {
        const word = phrase.trim();
        const left = '段首：' + ' '.repeat(a);
        const right = ' '.repeat(b) + '。';
        const input = left + word + right;
        const out = highlightChange(
          input,
          3,
          input,
          input.length - 1,
          input.slice(3, -1),
        )!;
        const marked =
          input.slice(0, out.start) + out.text + input.slice(out.end);
        assert.equal(marked, left + '==' + word + '==' + right);
        for (const padding of [0, 2]) {
          const from = left.length + padding;
          const to = marked.length - right.length - padding;
          const restore = highlightChange(
            marked,
            from,
            marked,
            to,
            marked.slice(from, to),
          )!;
          assert.equal(
            marked.slice(0, restore.start) +
              restore.text +
              marked.slice(restore.end),
            input,
          );
        }
      },
    ),
  ));

void test('avoids overwriting partial highlights and empty selections', () => {
  assert.equal(highlightChange('==word==', 3, '==word==', 5, 'or'), undefined);
  assert.equal(
    highlightChange('x==word==', 0, 'x==word==', 5, 'x==wo'),
    undefined,
  );
  assert.equal(highlightChange('  ', 0, '  ', 2, '  '), undefined);
  const gap = '==A== and ==B==';
  assert.equal(highlightChange(gap, 5, gap, 10, ' and '), undefined);
});

void test('crossing the end of one highlight and the start of another never merges them', () =>
  check(
    fc.property(
      fc.array(fc.constantFrom('a', '文', ' ', '🔍', '。'), {maxLength: 30}),
      pieces => {
        const gap = pieces.join('');
        const left = '==first';
        const right = 'second==';
        const line = left + '==' + gap + '==' + right;
        const start = left.length;
        const end = line.length - right.length;
        for (const offset of [0, 1, 2]) {
          const from = start + offset;
          const to = end - offset;
          assert.equal(
            highlightChange(line, from, line, to, line.slice(from, to)),
            undefined,
          );
        }
      },
    ),
  ));
