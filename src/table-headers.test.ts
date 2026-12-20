import assert from 'node:assert/strict';
import {test} from 'node:test';
import fc from 'fast-check';
import {check} from './property';
import {ChangeSet, Text, type ChangeSpec} from '@codemirror/state';
import {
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

void test('inserting a grid separates both neighbors and targets its first cell', () => {
  const side = fc
    .array(fc.constantFrom('a', '文', '😀', '|', '\n'))
    .map(chars => chars.join(''));
  check(
    fc.property(side, side, (left, right) => {
      const doc = Text.of((left + right).split('\n'));
      const {insert, cursor, line} = tableInsertion(doc, left.length);
      const result = left + insert + right;
      assert.equal(result.slice(0, cursor).split('\n').length - 1, line);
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

void test('equal replacements preserve every override, even on identical tables', () =>
  check(
    fc.property(
      fc.nat(10),
      fc.integer({min: 1, max: 18}),
      fc.boolean(),
      (prefix, count, partial) => {
        const start = 'intro\n'.repeat(prefix);
        const text = start + (table + '\n\n').repeat(count);
        const from = partial ? start.length : 0;
        const headers = Array.from({length: count}, (_, i) => ({
          ...first,
          line: prefix + i * 4,
          column: !!(i % 2),
        }));
        assert.deepEqual(
          edit(
            text,
            {from, to: text.length, insert: text.slice(from)},
            headers,
          ),
          headers,
        );
      },
    ),
  ));

void test('unique table blocks follow a bulk rewrite without assigning defaults to their neighbors', () =>
  check(
    fc.property(
      fc.uniqueArray(fc.nat(10000), {minLength: 2, maxLength: 12}),
      fc.nat(4),
      (ids, gap) => {
        const render = (keys: number[]) =>
          keys.map(k => table.replace('One', 'K' + k)).join('\n\n');
        const text = 'context\n' + render(ids);
        const insert = 'new\n'.repeat(gap) + render([...ids].reverse());
        const records = ids
          .map((_, i) => ({...first, line: 1 + 4 * i, column: !!(i % 2)}))
          .slice(1);
        assert.deepEqual(
          edit(text, {from: 0, to: text.length, insert}, records),
          records.map((h, i) => ({...h, line: gap + 4 * (ids.length - i - 2)})),
        );
      },
    ),
  ));

void test('ambiguous pasted blocks cannot borrow another copy’s headers', () => {
  const editAll = (value: string) =>
    edit(two, {from: 0, to: two.length, insert: value}, [first, second]);
  assert.deepEqual(editAll('updated\n\n' + two), []);
  assert.deepEqual(editAll(table), []);
  assert.deepEqual(editAll(two.replace('One', 'changed')), []);
});

void test('removing a run of identical tables never lends its headers to a neighbor', () =>
  check(
    fc.property(
      fc.array(fc.boolean(), {minLength: 1, maxLength: 18}),
      fc.nat(),
      fc.nat(),
      (flags, a, b) => {
        const headers = flags.map((column, i) => ({
          line: 4 * i,
          row: false,
          column,
        }));
        const start = a % flags.length;
        const count = 1 + (b % (flags.length - start));
        const block = table + '\n\n';
        const actual = edit(
          block.repeat(flags.length),
          {from: block.length * start, to: block.length * (start + count)},
          headers,
        );
        const remaining = flags.slice();
        remaining.splice(start, count);
        assert.deepEqual(
          actual,
          remaining.map((column, i) => ({line: 4 * i, row: false, column})),
        );
      },
    ),
  ));
