import assert from 'node:assert/strict';
import {test} from 'node:test';
import fc from 'fast-check';
import {check} from './property';
import {previewTitle} from './nested-title';

void test('a pinned lesson exposes just its top heading, without body text or Mermaid', () => {
  assert.equal(
    previewTitle(
      [
        '## Blocking I/O',
        '*正文* ==busy waiting==',
        '```mermaid',
        'flowchart TD',
        '# Fake heading',
        '```',
        '### Resource Cost',
        '### Trade-off',
      ].join('\n'),
    ),
    'Blocking I/O',
  );
  assert.equal(
    previewTitle('### Details\n## **Race condition** ##\n## Sibling'),
    'Race condition',
  );
  assert.equal(
    previewTitle('Intro\r\n\r\n## Detail\r\nMain topic\r\n====\r\n'),
    'Main topic',
  );
  assert.equal(
    previewTitle('---\n# properties\n---\n## [[Notes|Shared state]]'),
    'Shared state',
  );
  assert.equal(
    previewTitle('   ### ==read()== and `write()`'),
    'read() and write()',
  );
  assert.equal(previewTitle('    # example\n## C#'), 'C#');
});

void test('heading rank beats source position, ties retain the first title', () =>
  check(
    fc.property(
      fc.array(fc.integer({min: 1, max: 6}), {minLength: 1, maxLength: 42}),
      fc.constantFrom('\n', '\r\n', '\r'),
      (levels, newline) => {
        const source = levels
          .map((n, i) => '#'.repeat(n) + ' title ' + i + newline + 'body ' + i)
          .join(newline);
        assert.equal(
          previewTitle(source),
          'title ' + levels.indexOf(Math.min(...levels)),
        );
      },
    ),
  ));

void test('heading-like lines inside code never win, including shorter closing fences', () =>
  check(
    fc.property(
      fc.constantFrom('`', '~'),
      fc.integer({min: 3, max: 16}),
      fc.integer({min: 1, max: 6}),
      (mark, width, rank) => {
        const fence = mark.repeat(width);
        const source = [
          fence + 'mermaid',
          '# internal',
          fence.slice(1),
          '# still code',
          fence + mark,
          '#'.repeat(rank) + ' Real title',
          'details',
        ].join('\n');
        assert.equal(previewTitle(source), 'Real title');
      },
    ),
  ));

void test('untitled prose, blank titles and code-only pins never expose body text', () => {
  for (const text of [
    '',
    'ordinary prose',
    '######  ',
    '#tag\nbody',
    '```mermaid\n# secret',
    '~~~\n# secret\n~~~',
    '| A | B |\n| --- | --- |',
  ])
    assert.equal(previewTitle(text), '');
});

void test('comments, display math, and a leading horizontal rule do not replace the title', () => {
  for (const [begin, end] of [
    ['%%', '%%'],
    ['<!--', '-->'],
    ['$$', '$$'],
  ]) {
    assert.equal(
      previewTitle([begin, '# Hidden', end, '## Visible'].join('\n')),
      'Visible',
    );
  }
  assert.equal(previewTitle('---\n\n## Visible'), 'Visible');
});
