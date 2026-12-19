import assert from 'node:assert/strict';
import {test} from 'node:test';
import fc from 'fast-check';
import {check} from './property';
import {ChangeSet, Text, type ChangeSpec} from '@codemirror/state';
import {
  headerHistory,
  tableInsertion,
  readHeaders,
  remapHeaders,
  toggleHeader,
  type TableHeader,
} from './table-headers';

const first = {line: 0, row: false, column: false};
const second = {line: 4, row: true, column: true};
const table = '| One | Two |\n| :-- | --: |\n| 一 | 二 |';
const two = table + '\n\n' + table;

function edit(
  text: string,
  edits: ChangeSpec,
  headers: TableHeader[] = [first],
) {
  const doc = Text.of(text.split('\n'));
  const changes = ChangeSet.of(edits, doc.length);
  return remapHeaders(headers, doc, changes.apply(doc), changes.desc);
}

void test('unknown header formats and duplicate anchors are not rewritten', () => {
  assert.deepEqual(readHeaders(undefined), []);
  assert.deepEqual(readHeaders([first, second]), [first, second]);
  for (const raw of [
    null,
    {},
    [null],
    [first, first],
    [{...first, extra: true}],
    [{...first, line: -1}],
    [{...first, line: 1.2}],
    [{...first, column: 1}],
    [{line: 2, row: false}],
  ])
    assert.equal(readHeaders(raw), undefined);
});

void test('each header axis depends only on the parity of its own switches', () =>
  check(
    fc.property(
      fc.array(fc.constantFrom('row' as const, 'column' as const)),
      actions => {
        const result = actions.reduce(
          (headers, axis) => toggleHeader(headers, 0, axis),
          [second],
        );
        const rows = actions.filter(action => action === 'row').length;
        const row = rows % 2 === 0;
        const column = (actions.length - rows) % 2 === 1;
        assert.deepEqual(
          result,
          row && !column ? [second] : [second, {line: 0, row, column}],
        );
      },
    ),
  ));

void test('inserting or deleting an identical table leaves overrides on their own blocks', () => {
  assert.deepEqual(
    edit(two, {from: 0, insert: table + '\n\n'}, [first, second]),
    [
      {...first, line: 4},
      {...second, line: 8},
    ],
  );
  assert.deepEqual(
    edit(two, {from: 0, to: table.length + 2}, [first, second]),
    [{...second, line: 0}],
  );
  assert.deepEqual(
    edit(two, {from: table.length, to: two.length}, [first, second]),
    [first],
  );
  assert.deepEqual(edit(two, {from: 0, to: two.length}, [first, second]), []);
});

void test('native table rewrites, alignment, cells, and ordinary text edits preserve the target', () => {
  const inserted =
    '| **One** | ==Two== |\n| --- | :---: |\n| a \\| b | `code` |\n|  |  |';
  assert.deepEqual(
    edit(two, {from: 0, to: table.length, insert: inserted}, [first, second]),
    [first, {...second, line: 5}],
  );
  assert.deepEqual(
    edit(table, [
      {from: 0, insert: 'hi\n\n'},
      {from: 2, to: 5, insert: '*1*'},
    ]),
    [{...first, line: 2}],
  );
  const from = table.indexOf(':--');
  assert.deepEqual(edit(table, {from, to: from + 3, insert: '---:'}), [first]);
  assert.deepEqual(edit('A | B\n- | -', {from: 0, insert: 'hi\n\n'}), [
    {...first, line: 2},
  ]);
  assert.deepEqual(edit('| A |\n| --- |', {from: 2, insert: 'hi'}), [first]);
});

void test('removed dividers and stale anchors never attach to the next table', () => {
  const from = table.indexOf(':--');
  assert.deepEqual(edit(two, {from, to: from + 3, insert: 'data'}), []);
  assert.deepEqual(edit(table, {from: 0, insert: 'X'}, [second]), []);
  assert.deepEqual(edit('Some prose\n---', {from: 0, insert: 'X'}), []);
});

void test('only undo restores deleted settings between identical tables', () =>
  check(
    fc.property(
      fc.nat(12),
      fc.integer({min: 1, max: 24}),
      fc.nat(12),
      (prefix, count, suffix) => {
        const block = table + '\n\n';
        const headers = Array.from(
          {length: prefix + count + suffix},
          (_, i) => ({line: 4 * i, row: false, column: i % 2 === 0}),
        );
        const before = Text.of(block.repeat(headers.length).split('\n'));
        const change = ChangeSet.of(
          {from: prefix * block.length, to: (prefix + count) * block.length},
          before.length,
        );
        const after = change.apply(before);
        const reverse = change.invert(before);
        const apply = headerHistory();
        const left = apply(headers, before, after, change, false);
        const surviving = headers.filter(
          (_, i) => i < prefix || i >= prefix + count,
        );
        assert.deepEqual(
          left,
          surviving.map((h, i) => ({...h, line: 4 * i})),
        );
        assert.deepEqual(apply(left, after, before, reverse, false), surviving);
        const restored = apply(
          left,
          after,
          reverse.apply(after),
          reverse,
          true,
        );
        assert.deepEqual(
          restored.sort((a, b) => a.line - b.line),
          headers,
        );
      },
    ),
  ));

void test('grouped undo restores every deleted table but respects a later header reset', () =>
  check(
    fc.property(fc.integer({min: 2, max: 14}), count => {
      const block = table + '\n\n';
      const original = Text.of(block.repeat(count + 1).split('\n'));
      const apply = headerHistory();
      const headers = Array.from({length: count + 1}, (_, i) => ({
        ...first,
        line: 4 * i,
      }));
      let left = headers;
      let doc = original;
      let grouped = ChangeSet.empty(doc.length);
      for (let i = 0; i < count; i++) {
        const change = ChangeSet.of({from: 0, to: block.length}, doc.length);
        const after = change.apply(doc);
        left = apply(left, doc, after, change, false);
        grouped = grouped.compose(change);
        doc = after;
      }
      assert.deepEqual(left, [first]);
      const reset = toggleHeader(left, 0, 'row');
      const undo = grouped.invert(original);
      assert.deepEqual(
        apply(reset, doc, undo.apply(doc), undo, true),
        headers.slice(0, count),
      );
    }),
  ));

void test('inserting a grid separates both neighbors and targets its first cell', () => {
  const side = fc
    .array(fc.constantFrom('a', '文', '😀', '|', '\n'))
    .map(chars => chars.join(''));
  check(
    fc.property(side, side, (left, right) => {
      const doc = Text.of((left + right).split('\n'));
      const {insert, cursor} = tableInsertion(doc, left.length);
      const result = left + insert + right;
      assert.equal(result.slice(cursor - 2, cursor + 1), '|  ');
      assert.equal(insert.trim().split('\n').length, 4);
      if (left.trim()) assert.ok(result.slice(0, cursor - 2).endsWith('\n\n'));
      if (right.trim())
        assert.ok(
          (insert.slice(insert.lastIndexOf('|') + 1) + right).startsWith(
            '\n\n',
          ),
        );
    }),
  );
});
