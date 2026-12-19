import assert from 'node:assert/strict';
import {test} from 'node:test';
import fc from 'fast-check';
import {
  getMarginNotes,
  marginWriter,
  saveMarginNote,
  watchMarginPane,
} from './margin-notes';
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
  assert.equal(writer.exists, false);
  assert.equal(writer.latest, undefined);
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

void test('only successful comments advance the autosave baseline, including retries and deletes', () =>
  check(
    fc.property(
      fc.array(
        fc.record({
          value: fc.string(),
          locked: fc.boolean(),
          remove: fc.boolean(),
        }),
        {minLength: 1, maxLength: 24},
      ),
      steps => {
        const {board, node, calls} = fixture({type: 'text'});
        const writer = marginWriter(board, 'a', sample, true, () => true);
        let saved: string | undefined;
        let writes = 0;
        for (const {value, locked, remove} of steps) {
          board.readonly = locked;
          const next = remove ? undefined : value;
          const writesData =
            next !== saved && (saved !== undefined || !!next?.trim());
          const result = remove ? writer.remove() : writer.save(value);
          assert.equal(result, !locked || !writesData);
          if (writesData && !locked) {
            saved = next;
            writes++;
          }
          assert.equal(writer.latest?.text, saved);
          assert.equal(writer.exists, saved !== undefined);
          assert.deepEqual(
            getMarginNotes(node),
            saved === undefined ? [] : [{...sample, text: saved}],
          );
        }
        assert.equal(calls.filter(c => c === 'save').length, writes);
      },
    ),
  ));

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
        [{...sample, marginAnchor: {prefix: external, suffix: '尾'}}],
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

void test('a failed save request can be retried and a rejected card write never advances the draft', t => {
  t.mock.method(console, 'warn', () => {});
  const {board, node, calls} = fixture({
    type: 'text',
    canvasLodMarginNotes: [sample],
  });
  const writer = marginWriter(board, 'a', sample, false, () => true);
  const set = node.setData;
  node.setData = () => {};
  assert.ok(!writer.save('ignored'));
  assert.equal(writer.latest, sample);
  assert.ok(!calls.includes('save'));
  node.setData = set;
  const save = board.requestSave;
  board.requestSave = () => {
    save();
    board.requestSave = save;
    throw Error('host unavailable');
  };
  assert.ok(!writer.save('retry me'));
  assert.equal(writer.latest, sample);
  assert.deepEqual(getMarginNotes(node), [sample]);
  assert.ok(writer.save('retry me'));
  assert.equal(calls.filter(c => c === 'save').length, 2);
  assert.ok(writer.save('next'));
  assert.deepEqual(getMarginNotes(node), [{...sample, text: 'next'}]);
});

void test('history failure after a successful request does not turn the next save into a conflict', t => {
  t.mock.method(console, 'warn', () => {});
  const {board, node} = fixture({type: 'text'});
  let count = 0;
  board.requestPushHistory.run = () => {
    if (++count === 2) throw Error('history failed');
    return count;
  };
  const writer = marginWriter(board, 'a', sample, true, () => true);
  assert.ok(writer.save('first'));
  assert.ok(writer.save('second'));
  assert.deepEqual(getMarginNotes(node), [{...sample, text: 'second'}]);
});

const other = {...sample, id: 'x2', text: 'other'};

function pane(file: object, content: string) {
  const initial = {
    id: 'a',
    type: 'text',
    text: content,
    canvasLodMarginNotes: [sample, other],
  };
  const f = fixture(initial);
  const board = {
    ...f.board,
    view: {file},
    data: {nodes: [initial], edges: [{id: 'unrelated'}]},
  };
  const refresh: string[] = [];
  const stop = watchMarginPane(board, id => refresh.push(id));
  return {...f, board, refresh, stop};
}

void test('sibling panes merge different comments and protect stale drafts, deletes and undo snapshots', t => {
  const file = {};
  const a = pane(file, 'A');
  const b = pane(file, 'B');
  const c = pane({}, 'C');
  for (const p of [a, b, c]) t.after(p.stop);
  const prior = b.board.data;
  const first = marginWriter(a.board, 'a', sample, false, () => true);
  const stale = marginWriter(b.board, 'a', sample, false, () => true);
  const second = marginWriter(b.board, 'a', other, false, () => true);
  assert.ok(first.save('alpha'));
  assert.ok(!stale.save('conflicting'));
  assert.ok(!stale.remove());
  assert.deepEqual(b.refresh, ['a']);
  assert.deepEqual(c.refresh, []);
  assert.equal(b.calls.includes('save'), false);
  assert.equal(b.board.data.nodes[0].text, 'B');
  assert.equal(b.board.data.nodes[0].canvasLodMarginNotes[0].text, 'alpha');
  assert.equal(b.board.data.edges, prior.edges);
  assert.equal(prior.nodes[0].canvasLodMarginNotes[0].text, sample.text);
  assert.ok(second.save('bravo'));
  for (const p of [a, b])
    assert.deepEqual(
      getMarginNotes(p.node).map(n => n.text),
      ['alpha', 'bravo'],
    );
  assert.ok(first.remove());
  assert.deepEqual(
    getMarginNotes(b.node).map(n => n.text),
    ['bravo'],
  );
  assert.deepEqual(getMarginNotes(c.node), [sample, other]);
  b.stop();
  assert.ok(!stale.save('deleted'));
  assert.ok(saveMarginNote(a.board, 'a', sample));
  assert.deepEqual(
    getMarginNotes(b.node).map(n => n.text),
    ['bravo'],
  );
});

void test('an editing or diverged peer cannot be overwritten and a failed batch can retry', t => {
  t.mock.method(console, 'warn', () => {});
  const file = {};
  const a = pane(file, 'A');
  const b = pane(file, 'B');
  for (const p of [a, b]) t.after(p.stop);
  const writer = marginWriter(a.board, 'a', sample, false, () => true);
  b.node.isEditing = true;
  assert.ok(!writer.save('draft'));
  assert.equal(a.calls.length, 0);
  b.node.isEditing = false;
  const before = b.node.getData();
  b.node.setData({...before, canvasLodMarginNotes: [other]});
  assert.ok(!writer.save('draft'));
  b.node.setData(before);
  const set = b.node.setData;
  b.node.setData = () => {};
  assert.ok(!writer.save('draft'));
  assert.deepEqual(getMarginNotes(a.node), [sample, other]);
  assert.ok(!a.calls.includes('save'));
  b.node.setData = set;
  assert.ok(writer.save('draft'));
  assert.deepEqual(getMarginNotes(a.node), getMarginNotes(b.node));
});

void test('a missing sibling card blocks stale writes; history flush preserves new metadata', t => {
  const file = {};
  const a = pane(file, 'A');
  const b = pane(file, 'B');
  for (const p of [a, b]) t.after(p.stop);
  const writer = marginWriter(a.board, 'a', sample, false, () => true);
  b.board.nodes.delete('a');
  assert.ok(!writer.save('draft'));
  assert.equal(a.calls.length, 0);
  b.board.nodes.set('a', b.node);
  const action = b.board.requestPushHistory.run;
  b.board.requestPushHistory.run = () => {
    b.node.setData({...b.node.getData(), color: '2'});
    return action();
  };
  assert.ok(writer.save('draft'));
  assert.equal(b.node.getData().color, '2');
  b.board.data.nodes.unshift({...b.board.data.nodes[0], id: 'other'});
  assert.ok(writer.save('second'));
  assert.equal(b.board.data.nodes[0].canvasLodMarginNotes[0].text, 'draft');
  assert.equal(b.board.data.nodes[1].canvasLodMarginNotes[0].text, 'second');
});

void test('a host exception after replacing its snapshot rolls back only this write', t => {
  t.mock.method(console, 'warn', () => {});
  const a = pane({}, 'A');
  t.after(a.stop);
  const save = a.board.requestSave;
  a.board.requestSave = () => {
    a.board.data = {
      ...a.board.data,
      nodes: [
        {
          ...a.board.data.nodes[0],
          canvasLodMarginNotes: getMarginNotes(a.node),
        },
      ],
    };
    a.node.setData({...a.node.getData(), color: '4'});
    a.board.requestSave = save;
    throw Error('save rejected');
  };
  const writer = marginWriter(a.board, 'a', sample, false, () => true);
  assert.ok(!writer.save('draft'));
  assert.equal(a.node.getData().color, '4');
  assert.deepEqual(getMarginNotes(a.node), [sample, other]);
  assert.deepEqual(a.board.data.nodes[0].canvasLodMarginNotes, [sample, other]);
  assert.ok(writer.save('draft'));
});
