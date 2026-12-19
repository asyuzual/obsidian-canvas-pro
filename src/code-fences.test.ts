import assert from 'node:assert/strict';
import {test} from 'node:test';
import fc from 'fast-check';
import {check} from './property';
import {Text} from '@codemirror/state';
import {visibleFences} from './code-fences';
import {MAX_CODE} from './code-language';
import {codeEditor} from './code-editor';

function read(
  lines: string[],
  marks: number[],
  start = 0,
  end?: number,
  parsed?: number,
) {
  const doc = Text.of(lines);
  return visibleFences(
    doc,
    {
      length: parsed ?? doc.length,
      iterate({from, to, enter}) {
        for (const mark of marks) {
          const line = doc.line(Math.abs(mark));
          if (line.to < from || line.from > to) continue;
          enter({
            from: line.from,
            to: line.to,
            name:
              'HyperMD-codeblock_HyperMD-codeblock-' +
              (mark > 0 ? 'begin' : 'end') +
              '_other',
          });
        }
      },
    },
    {from: start, to: end ?? doc.length},
  );
}

void test('only real unlabelled fences get decorations, with original UTF-16 offsets', () => {
  const text = [
    '😀',
    '```',
    'const a = 3',
    '```',
    '~~~js',
    'print(1)',
    '~~~',
    '  ~~~~   ',
    'abc',
    'def',
    '  ~~~~',
  ];
  const found = read(text, [2, -4, 5, -7, 8, -11]);
  assert.deepEqual(
    found.map(b => b.source),
    ['const a = 3', 'abc\ndef'],
  );
  assert.equal(found[0].header, 6);
  for (const b of found)
    assert.equal(
      text.join('\n').slice(b.from, b.from + b.source.length),
      b.source,
    );
  assert.deepEqual(read(text, []), []);
  assert.deepEqual(read(text, [2, -4, 5, -7, 8, -11], 11, 12), [found[0]]);
});

void test('allow in-progress fences, skip empty, excessive and partially parsed blocks', () => {
  assert.deepEqual(read(['~~~', 'SELECT * FROM cards'], [1]), [
    {header: 3, from: 4, source: 'SELECT * FROM cards'},
  ]);
  assert.deepEqual(read(['~~~', 'SELECT * FROM cards'], [1], 0, 18, 10), []);
  assert.deepEqual(read(['~~~', '~~~'], [1, -2]), []);
  assert.deepEqual(read(['~~~', 'x'.repeat(MAX_CODE + 1), '~~~'], [1, -3]), []);
  assert.deepEqual(read(['~~~text', 'print(1)', '~~~'], [1, -3]), []);
});

void test('only unlabelled fences in view expose their exact source range', () =>
  check(
    fc.property(
      fc.constantFrom('~~~', '```', '~~~~'),
      fc.boolean(),
      fc.array(fc.string({unit: 'grapheme'}), {minLength: 1, maxLength: 6}),
      (fence, labelled, parts) => {
        const lines = parts.map(part => '行 ' + part.replace(/[\r\n]/gu, ' '));
        const start = ['🎯', fence + (labelled ? 'ts' : '')];
        const doc = [...start, ...lines, fence];
        const from = start.join('\n').length + 1;
        const found = read(doc, [2, -doc.length], from, from + 1);
        assert.deepEqual(
          found,
          labelled ? [] : [{from, header: from - 1, source: lines.join('\n')}],
        );
        assert.deepEqual(read(doc, [2, -doc.length], 0, 1), []);
      },
    ),
  ));

void test('missing editor APIs do not prevent other features from loading', () => {
  assert.deepEqual(codeEditor({} as never, {} as never, {} as never), []);
});
