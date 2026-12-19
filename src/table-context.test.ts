import assert from 'node:assert/strict';
import {test} from 'node:test';
import fc from 'fast-check';
import {check} from './property';
import {indexCells, locateMargin, marginAnchor} from './margin-anchor';
import {addHighlights} from './recall-items';
import type {LegacyPrompt} from './recall-memory';
import type {MarginNote} from './margin-notes';

function cell(label: string, value: string, title = 'Answer') {
  const row = {cells: [{textContent: label}, {textContent: value}]};
  const table = {
    rows: [{cells: [{textContent: 'Item'}, {textContent: title}]}, row],
  };
  const answer = Object.assign(row.cells[1], {
    cellIndex: 1,
    parentElement: row,
    closest: (selector: string) => (selector === 'table' ? table : null),
  });
  return answer as unknown as HTMLTableCellElement;
}

function preview(labels: string[], word: string, title?: string) {
  let text = '';
  const cells = labels.map(label => {
    const td = cell(label, word, title);
    text += label;
    const start = text.length;
    text += word;
    return {start, end: text.length, cell: td};
  });
  return {text, cells: indexCells(cells)};
}

const questions = fc.uniqueArray(
  fc.nat(10000).map(id => 'Question' + id),
  {minLength: 2, maxLength: 14},
);

void test('whole and partial cell comments follow the question through sorting and reload', () =>
  check(
    fc.property(
      questions,
      fc.constantFrom('Test', '并发', '🧪test'),
      fc.boolean(),
      (items, word, whole) => {
        const td = cell(items[0], word);
        const quote = whole ? word : word.slice(0, word === 'Test' ? 3 : 2);
        const anchor = marginAnchor(word, 0, quote.length, td);
        const note = JSON.parse(
          JSON.stringify({
            id: 'note',
            text: 'my note',
            quote,
            marginAnchor: anchor,
          }),
        ) as MarginNote;
        const {text, cells} = preview([...items].reverse(), word);
        const start = text.length - word.length;
        assert.deepEqual(locateMargin(text, note, cells), [
          start,
          start + quote.length,
        ]);
        for (const other of [items.slice(1), [items[0], items[0]]]) {
          const changed = preview(other, word);
          assert.equal(
            locateMargin(changed.text, note, changed.cells),
            undefined,
          );
        }
      },
    ),
  ));

void test('cell comments select the visible link label, formatting and escaped pipe', () => {
  for (const [source, visible] of [
    ['A\\|B', 'A|B'],
    ['[文档](https://example.com)', '文档'],
    ['[[文档\\|别名]]', '别名'],
    ['**粗体**', '粗体'],
    ['==Test==', 'Test'],
  ]) {
    const {text, cells} = preview(['X'], visible);
    const anchor = marginAnchor(source, 0, source.length, cell('X', source));
    const note = {id: 'n', text: 'yes', quote: source, marginAnchor: anchor};
    assert.deepEqual(locateMargin(text, note, cells), [1, text.length]);
  }
});

function keys(labels: string[], heading = 'Answer') {
  const root = {querySelectorAll: () => marks};
  const marks = labels.map(label => {
    const td = cell(label, '否', heading);
    return {
      closest: (s: string) =>
        s === '.markdown-preview-view'
          ? root
          : s.startsWith('p,li') || s === 'td,th'
            ? td
            : null,
      textContent: '否',
      matches: () => false,
      querySelector: () => null,
    };
  });
  const result: {key: string; legacy?: LegacyPrompt}[] = [];
  addHighlights(
    {
      id: 'card',
      getBBox: () => ({}),
      getData: () => ({type: 'text'}),
      nodeEl: {querySelector: () => root} as unknown as HTMLElement,
    },
    'board.canvas',
    (_, key, legacy) => result.push({key, legacy}),
  );
  return result;
}

void test('identical answers keep independent schedules through reordering and deletion', () =>
  check(
    fc.property(questions, items => {
      const original = keys(items);
      assert.equal(new Set(original.map(x => x.key)).size, items.length);
      assert.deepEqual(keys([...items].reverse()), [...original].reverse());
      assert.ok(original.every(x => !x.legacy));
      const only = keys([items[1]])[0];
      assert.equal(only.key, original[1].key);
      assert.ok(only.legacy);
      assert.notEqual(keys([items[1]], 'Another question')[0].key, only.key);
      for (const duplicated of keys([items[1], items[1]])) {
        assert.notEqual(duplicated.key, only.key);
        assert.equal(duplicated.legacy, undefined);
      }
    }),
  ));

void test('old Markdown pipe anchors recover only a complete cell with unambiguous context', () => {
  const note = {
    id: 'old',
    text: 'yes',
    quote: 'Test',
    marginAnchor: {
      prefix: 'onetwo|Area|Time||----|-----||',
      suffix: '|14:00||Desk|15:20|',
    },
  };
  const text = 'onetwoAreaTimeTest14:00Desk15:20';
  const start = text.indexOf('Test');
  const range = {cell: cell('Area', 'Test'), start, end: start + 4};
  const cells = indexCells([range]);
  assert.deepEqual(locateMargin(text, note, cells), [start, start + 4]);
  assert.equal(locateMargin(text, note), undefined);
  assert.equal(locateMargin(text + text, note, cells), undefined);
  assert.equal(
    locateMargin(text.replace('Desk', 'Box'), note, cells),
    undefined,
  );
  assert.equal(
    locateMargin(text, note, indexCells([{...range, start: start - 1}])),
    undefined,
  );
});
