import assert from 'node:assert/strict';
import {test} from 'node:test';
import * as cm from '@codemirror/state';
import * as commands from '@codemirror/commands';
import fc from 'fast-check';
import {check} from './property';
import {HeaderWriter, tableState} from './table-state';
import type {TableHeader} from './table-headers';

const table = '| One | Two |\n| :-- | --: |\n| 一 | 二 |';
const block = table + '\n\n';
const column = {line: 0, row: false, column: true};
const model = tableState(cm, commands);
function editor(doc: string, headers: TableHeader[]) {
  let state = cm.EditorState.create({
    doc,
    extensions: [commands.history(), model.extension],
  });
  const apply = (spec: cm.TransactionSpec) => {
    state = state.update(spec).state;
  };
  apply(model.seed(headers));
  const target = {
    get state() {
      return state;
    },
    dispatch: (tr: cm.Transaction) => {
      state = tr.state;
    },
  };
  return {
    apply,
    toggle: (line: number) => apply({effects: model.toggle(line, 'column')}),
    undo: () => assert.ok(commands.undo(target)),
    redo: () => assert.ok(commands.redo(target)),
    text: () => state.doc.toString(),
    headers: () => model.read(state),
  };
}

void test('a real history group restores overrides even if the first change kept the divider', () =>
  check(
    fc.property(fc.nat(15), fc.boolean(), (prefix, flag) => {
      const start = 'x\n'.repeat(prefix);
      const text = start + table;
      const headers = [{...column, line: prefix, column: flag}];
      const e = editor(text, headers);
      const last = text.lastIndexOf('\n');
      for (const [from, to] of [
        [last, text.length],
        [start.length, last],
      ])
        e.apply({changes: {from, to}, userEvent: 'delete.backward'});
      assert.deepEqual(e.headers(), []);
      e.undo();
      assert.equal(e.text(), text);
      assert.deepEqual(e.headers(), headers);
      e.redo();
      assert.deepEqual(e.headers(), []);
    }),
  ));

void test('a fresh paste of identical Markdown cannot revive a deleted override on redo', () => {
  const e = editor(table, [column]);
  e.apply({
    changes: {from: 0, to: table.length},
    userEvent: 'delete.selection',
  });
  e.apply({changes: {from: 0, insert: table}, userEvent: 'input.paste'});
  e.undo();
  e.redo();
  assert.equal(e.text(), table);
  assert.deepEqual(e.headers(), []);
  e.undo();
  e.undo();
  assert.deepEqual(e.headers(), [column]);
  e.toggle(0);
  assert.deepEqual(e.headers(), [{...column, column: false}]);
  e.undo();
  assert.deepEqual(e.headers(), [column]);
});

void test('undo groups and independent deletions restore every table beyond sixteen entries', () =>
  check(
    fc.property(
      fc.integer({min: 1, max: 28}),
      fc.boolean(),
      (count, grouped) => {
        const headers = Array.from({length: count + 1}, (_, i) => ({
          ...column,
          line: 4 * i,
          column: i % 2 === 0,
        }));
        const e = editor(block.repeat(count + 1), headers);
        for (let i = 0; i < count; i++)
          e.apply({
            changes: {from: 0, to: block.length},
            userEvent: 'delete.forward',
            annotations: grouped
              ? undefined
              : commands.isolateHistory.of('full'),
          });
        assert.deepEqual(e.headers(), [{...headers[count], line: 0}]);
        for (let i = 0; i < (grouped ? 1 : count); i++) e.undo();
        assert.equal(e.text(), block.repeat(count + 1));
        assert.deepEqual(e.headers(), headers);
        for (let i = 0; i < (grouped ? 1 : count); i++) e.redo();
        assert.deepEqual(e.headers(), [{...headers[count], line: 0}]);
      },
    ),
  ));

void test('deleting any interval of identical tables restores the right overrides on undo only', () =>
  check(
    fc.property(
      fc.nat(8),
      fc.integer({min: 1, max: 21}),
      fc.nat(8),
      (prefix, count, suffix) => {
        const headers = Array.from(
          {length: prefix + count + suffix},
          (_, i) => ({...column, line: 4 * i, column: i % 2 === 0}),
        );
        const text = block.repeat(headers.length);
        const e = editor(text, headers);
        const from = prefix * block.length;
        e.apply({
          changes: {from, to: from + count * block.length},
          userEvent: 'delete.selection',
        });
        const surviving = headers.filter(
          (_, i) => i < prefix || i >= prefix + count,
        );
        assert.deepEqual(
          e.headers(),
          surviving.map((h, i) => ({...h, line: 4 * i})),
        );
        e.undo();
        assert.deepEqual(e.headers(), headers);
        e.redo();
        e.apply({
          changes: {from, insert: block.repeat(count)},
          userEvent: 'input.paste',
        });
        assert.deepEqual(e.headers(), surviving);
      },
    ),
  ));

void test('a metadata change saves once when a draft returns to its committed text', () =>
  check(
    fc.property(fc.string({minLength: 1}), fc.boolean(), (draft, replaced) => {
      const doc = cm.Text.of(table.split('\n'));
      let active = true;
      let saves = 0;
      let snapshots = 0;
      let data: {type: string; text: string; canvasLodTableHeaders?: unknown} =
        {type: 'text', text: table};
      const writer = new HeaderWriter(
        {
          getData: () => data,
          setData: next => {
            data = {...next, text: next.text!};
          },
          history: () => snapshots++,
          save: () => saves++,
          refresh: () => {},
          writable: () => active,
        },
        [],
        table,
      );
      const headers = [column];
      assert.ok(writer.sync(headers, cm.Text.of((draft + table).split('\n'))));
      assert.equal(saves, 0);
      assert.equal(data.text, table);
      active = !replaced;
      writer.sync(headers, doc);
      writer.sync(headers, doc);
      assert.equal(saves, replaced ? 0 : 1);
      assert.equal(snapshots, replaced ? 1 : 2);
    }),
  ));

void test('a mid-edit native commit can advance the baseline without authorizing an unrelated change', () =>
  check(
    fc.property(fc.string({minLength: 1}), fc.boolean(), (prefix, external) => {
      const draft = prefix + table;
      let data = {
        type: 'text',
        text: table,
        canvasLodTableHeaders: [] as unknown,
      };
      let saves = 0;
      const writer = new HeaderWriter(
        {
          getData: () => data,
          setData: partial => Object.assign(data, partial),
          save: () => saves++,
          history: () => {},
          refresh: () => {},
          writable: () => true,
        },
        [],
        table,
      );
      const text = (v: string) => cm.Text.of(v.split('\n'));
      writer.sync([], text(draft), text(table));
      data = {...data, text: external ? draft + 'external' : draft};
      const final = text(draft + 'next');
      writer.sync([], final, text(draft));
      assert.equal(writer.sync([column], final), !external);
      assert.deepEqual(data.canvasLodTableHeaders, external ? [] : [column]);
      assert.equal(saves, 0);
    }),
  ));

void test('composition transactions keep mapping through temporary line changes', () =>
  check(
    fc.property(
      fc.integer({min: 1, max: 10}),
      fc.integer({min: 1, max: 8}),
      (rows, count) => {
        const prefix = 'a\n'.repeat(rows);
        const headers = Array.from({length: count}, (_, i) => ({
          ...column,
          line: rows + i * 4,
        }));
        const e = editor(prefix + block.repeat(count), headers);
        e.apply({
          changes: {from: 0, to: prefix.length, insert: '中\n'},
          userEvent: 'input.type.compose.start',
        });
        e.apply({
          changes: {from: 1, insert: '文'},
          userEvent: 'input.type.compose',
        });
        assert.deepEqual(
          e.headers(),
          headers.map((h, i) => ({...h, line: 1 + i * 4})),
        );
        e.undo();
        assert.deepEqual(e.headers(), headers);
      },
    ),
  ));

void test('inserting a grid is a single reversible transaction', () => {
  const e = editor('', []);
  e.apply({
    changes: {from: 0, insert: table},
    effects: model.toggle(0, 'row'),
    userEvent: 'input',
  });
  const expected = [{...column, column: false}];
  assert.deepEqual(e.headers(), expected);
  e.undo();
  assert.equal(e.text(), '');
  assert.deepEqual(e.headers(), []);
  e.redo();
  assert.equal(e.text(), table);
  assert.deepEqual(e.headers(), expected);
});

void test('a synchronous history flush must not overwrite a replacement or a peer edit', () =>
  check(
    fc.property(
      fc.constantFrom('replaced', 'headers', 'text', 'color'),
      fc.string(),
      (change, value) => {
        let active = true;
        let data = {
          type: 'text',
          text: table,
          color: '',
          canvasLodTableHeaders: [] as TableHeader[],
        };
        let writes = 0;
        let saves = 0;
        const writer = new HeaderWriter(
          {
            getData: () => data,
            setData: next => {
              writes++;
              Object.assign(data, next);
            },
            history: () => {
              if (writes) return;
              if (change === 'replaced') active = false;
              if (change === 'headers')
                data = {
                  ...data,
                  canvasLodTableHeaders: [{...column, column: false}],
                };
              if (change === 'text')
                data = {...data, text: table + '!' + value};
              if (change === 'color') data = {...data, color: value};
            },
            writable: () => active,
            refresh: () => {},
            save: () => saves++,
          },
          [],
          table,
        );
        assert.equal(
          writer.sync([column], cm.Text.of(table.split('\n'))),
          change === 'color',
        );
        assert.equal(writes, change === 'color' ? 1 : 0);
        assert.equal(saves, writes);
        if (change === 'color') assert.equal(data.color, value);
      },
    ),
  ));

void test('mixed edits, undo and redo agree with a list of independent table settings', () => {
  const operation = fc.tuple(
    fc.constantFrom(
      'row',
      'column',
      'insert',
      'delete',
      'undo',
      'redo',
      'paste',
    ),
    fc.nat(12),
  );
  check(
    fc.property(fc.array(operation, {minLength: 1, maxLength: 50}), steps => {
      // The oracle knows only an ordered list of row/column flags. CodeMirror
      // must supply the right history and positions for identical table text.
      const initial = {row: true, column: false};
      let tables = [initial, initial];
      const past: (typeof tables)[] = [];
      const future: (typeof tables)[] = [];
      const e = editor(block.repeat(tables.length), []);
      const annotations = commands.isolateHistory.of('full');
      for (const [action, index] of steps) {
        if (action === 'undo') {
          if (!past.length) continue;
          future.push(tables);
          tables = past.pop()!;
          e.undo();
        } else if (action === 'redo') {
          if (!future.length) continue;
          past.push(tables);
          tables = future.pop()!;
          e.redo();
        } else {
          if (!tables.length && action !== 'insert') continue;
          past.push(tables);
          future.length = 0;
          tables = [...tables];
          const i =
            index % (action === 'insert' ? tables.length + 1 : tables.length);
          const from = i * block.length;
          if (action === 'insert') {
            tables.splice(i, 0, initial);
            e.apply({changes: {from, insert: block}, annotations});
          } else if (action === 'delete') {
            tables.splice(i, 1);
            e.apply({changes: {from, to: from + block.length}, annotations});
          } else if (action === 'paste') {
            const insert = e.text();
            e.apply({
              changes: {from: 0, to: insert.length, insert},
              annotations,
            });
          } else {
            tables[i] = {...tables[i], [action]: !tables[i][action]};
            e.apply({effects: model.toggle(i * 4, action), annotations});
          }
        }
        const expected = tables
          .map((t, i) => ({...t, line: i * 4}))
          .filter(t => !t.row || t.column);
        assert.equal(e.text(), block.repeat(tables.length));
        assert.deepEqual(
          e
            .headers()
            ?.slice()
            .sort((a, b) => a.line - b.line),
          expected,
        );
      }
    }),
  );
});
