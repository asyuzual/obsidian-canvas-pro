import assert from 'node:assert/strict';
import {test} from 'node:test';
import fc from 'fast-check';
import {getMarginNotes, marginWriter, saveMarginNote} from './margin-notes';
import {check} from './property';

function fixture(initial: Record<string, unknown>) {
  let data = initial;
  const calls: string[] = [];
  const node = {
    isEditing: false,
    getData: () => data,
    setData(this: void, next: typeof data) {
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

void test('successive autosaves update one marked passage and skip unchanged drafts', () => {
  const {board, node, calls} = fixture({type: 'text', text: '原文'});
  const note = {
    ...sample,
    text: '',
    marginAnchor: {prefix: '先', suffix: '后'},
  };
  const writer = marginWriter(board, 'a', note, true, () => true);
  assert.ok(writer.save('  '));
  assert.equal(writer.exists, false);
  assert.deepEqual(calls, []);
  for (const text of ['第一版', '第二版', '', '**新内容**']) {
    assert.ok(writer.save(text));
    assert.ok(writer.exists);
    assert.ok(writer.save(text));
    assert.deepEqual(getMarginNotes(node), [{...note, text}]);
    assert.deepEqual(calls.splice(0), ['flush', 'set', 'save', 'flush']);
  }
  assert.ok(writer.remove());
  assert.deepEqual(node.getData(), {type: 'text', text: '原文'});
});

void test('failed autosaves can retry but cannot overwrite another pane or another canvas', () => {
  const {board, node} = fixture({type: 'text', canvasLodMarginNotes: [sample]});
  let sameSource = true;
  const writer = marginWriter(board, 'a', sample, false, () => sameSource);
  board.readonly = true;
  assert.ok(!writer.save('draft'));
  board.readonly = false;
  assert.ok(writer.save('draft'));
  sameSource = false;
  assert.ok(!writer.save('another board'));
  assert.ok(!writer.remove());
  sameSource = true;
  const other = {...sample, text: 'external'};
  node.setData({type: 'text', canvasLodMarginNotes: [other]});
  assert.ok(!writer.save('next'));
  assert.ok(!writer.remove());
  assert.deepEqual(getMarginNotes(node), [other]);
});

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
