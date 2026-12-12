import assert from 'node:assert/strict';
import {test} from 'node:test';
import fc from 'fast-check';
import {getMarginNotes, saveMarginNote} from './margin-notes';
import {check} from './property';

function fixture(initial: Record<string, unknown>) {
  let data = initial;
  const calls: string[] = [];
  const node = {
    isEditing: false,
    getData: () => data,
    setData(next: typeof data) {
      data = next;
      calls.push('set');
    },
  };
  const board = {
    readonly: false,
    nodes: new Map([['a', node]]),
    requestPushHistory: {run: () => calls.push('flush')},
    requestSave: () => calls.push('save'),
  };
  return {node, board, calls};
}

const sample = {id: 'a1', quote: '一句话', text: '边注'};

void test('adding, editing and deleting a margin note preserves all other card data', () =>
  check(
    fc.property(
      fc.boolean(),
      fc.string(),
      fc.string(),
      fc.string(),
      (file, quote, comment, content) => {
        const before = {
          ...(file
            ? {type: 'file', file: 'Note.md'}
            : {type: 'text', text: content}),
          canvasLodInk: {strokes: [content]},
          canvasLodSticky: true,
        };
        const {board, node, calls} = fixture(before);
        const note = {id: 'a2', quote: '原文' + quote, text: '记得' + comment};
        assert.ok(saveMarginNote(board, 'a', note));
        const first = node.getData();
        assert.deepEqual(first, {...before, canvasLodMarginNotes: [note]});
        const second = {...sample, extra: content};
        node.setData({
          ...first,
          color: '4',
          canvasLodMarginNotes: [{...note, extra: 1}, second],
        });
        calls.length = 0;
        const edit = {...note, text: note.text + '!'};
        assert.ok(saveMarginNote(board, 'a', edit, note));
        assert.deepEqual(calls.splice(0), ['flush', 'set', 'save', 'flush']);
        assert.deepEqual(getMarginNotes(node), [{...edit, extra: 1}, second]);
        assert.ok(saveMarginNote(board, 'a', {...edit, text: ' '}, edit));
        assert.deepEqual(getMarginNotes(node), [second]);
        assert.ok(saveMarginNote(board, 'a', {...sample, text: ''}, sample));
        assert.deepEqual(node.getData(), {...before, color: '4'});
        assert.deepEqual(first.canvasLodMarginNotes, [note]);
      },
    ),
  ));

void test('stale edits and deletes cannot replace or recreate a changed note', () =>
  check(
    fc.property(fc.string(), fc.boolean(), (external, remove) => {
      const draft = {...sample, text: remove ? '' : 'draft'};
      for (const notes of [
        [],
        [{...sample, text: sample.text + '!' + external}],
        [{...sample, quote: sample.quote + '!' + external}],
      ]) {
        const data = {type: 'text', canvasLodMarginNotes: notes};
        const {board, node, calls} = fixture(data);
        assert.ok(!saveMarginNote(board, 'a', draft, sample));
        if (notes.length) assert.ok(!saveMarginNote(board, 'a', draft));
        assert.equal(node.getData(), data);
        assert.deepEqual(calls, []);
      }
    }),
  ));

void test('unsupported or ambiguous data never becomes an empty writable list', () => {
  for (const value of [null, {}, [sample, sample], [sample, {}], [null]]) {
    const {board, node, calls} = fixture({
      type: 'text',
      canvasLodMarginNotes: value,
    });
    assert.deepEqual(getMarginNotes(node), []);
    assert.ok(!saveMarginNote(board, 'a', sample));
    assert.deepEqual(calls, []);
  }
});

void test('locked, deleted, editing or unsupported cards and blank notes cause no writes', () => {
  const {board, node, calls} = fixture({type: 'text'});
  board.readonly = true;
  assert.ok(!saveMarginNote(board, 'a', sample));
  board.readonly = false;
  assert.ok(!saveMarginNote(board, 'gone', sample));
  assert.ok(!saveMarginNote(board, 'a', {...sample, text: '  '}));
  node.isEditing = true;
  assert.ok(!saveMarginNote(board, 'a', sample));
  assert.deepEqual(calls, []);
  for (const type of ['group', 'file', 'link']) {
    const f = fixture({type, file: 'test.pdf'});
    assert.ok(!saveMarginNote(f.board, 'a', sample));
    assert.deepEqual(f.calls, []);
  }
});

void test('a failed host write restores the original card without saving', t => {
  t.mock.method(console, 'warn', () => {});
  const before = {type: 'text', text: 'stay'};
  const {node, board, calls} = fixture(before);
  const set = node.setData;
  node.setData = data => {
    set(data);
    node.setData = set;
    throw Error('write failed');
  };
  assert.ok(!saveMarginNote(board, 'a', sample));
  assert.equal(node.getData(), before);
  assert.ok(!calls.includes('save'));
});
