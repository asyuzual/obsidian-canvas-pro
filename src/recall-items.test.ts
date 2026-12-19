import assert from 'node:assert/strict';
import {test} from 'node:test';
import fc from 'fast-check';
import {check} from './property';
import {addHighlights, isReviewKey, reviewCards, scope} from './recall-items';
import type {RecallBoard} from './recall-items';

function card(id: string, file?: string, group = false) {
  const root = {
    marks: [] as object[],
    querySelectorAll: () => root.marks,
  };
  return {
    id,
    nodeEl: {
      classList: {contains: () => group},
      querySelector: () => root,
    } as unknown as HTMLElement,
    getBBox: () => ({}),
    getData: () => (file ? {type: 'file', file} : {type: 'text'}),
    highlight(word: string, embedded = false) {
      root.marks.push({
        textContent: word,
        closest: (selector: string) => {
          if (selector === '.markdown-preview-view')
            return embedded ? {} : root;
          return selector.startsWith('p,')
            ? {textContent: 'same paragraph'}
            : null;
        },
        matches: () => false,
        querySelector: () => null,
      });
    },
  };
}

void test('file prompts follow the note, text prompts stay on their own canvas, repeated words remain independent', () =>
  check(
    fc.property(fc.integer({min: 1, max: 12}), fc.string(), (count, suffix) => {
      const keys = (path: string, id: string, file?: string) => {
        const node = card(id, file);
        for (let i = 0; i < count; i++) {
          node.highlight('word' + suffix, true);
          node.highlight('word' + suffix);
        }
        const ids: string[] = [];
        addHighlights(node, path, (_, id) => ids.push(id));
        assert.equal(ids.length, count);
        assert.equal(new Set(ids).size, count);
        return ids;
      };
      const note = keys('A.canvas', '1', 'note.md');
      assert.deepEqual(keys('B.canvas', '2', 'note.md'), note);
      assert.notDeepEqual(keys('A.canvas', '1', 'other.md'), note);
      const local = keys('A.canvas', '1');
      assert.notDeepEqual(keys('A.canvas', '2'), local);
      assert.notDeepEqual(keys('B.canvas', '1'), local);
    }),
  ));

void test('extracted text keeps its prompt IDs, duplicates stay independent and child previews never enter a round', () => {
  function keys(
    path: string,
    id: string,
    data: {
      type: string;
      file?: string;
      canvasLodRecallSource?: unknown;
      canvasLodChild?: boolean;
    },
  ) {
    const note = card(id);
    note.highlight('復習');
    note.highlight('復習');
    const ids: string[] = [];
    addHighlights({...note, getData: () => data}, path, (_, key) =>
      ids.push(key),
    );
    return ids;
  }
  const text = {type: 'text'};
  const original = keys('A.canvas', 'id', text);
  assert.equal(original.length, 2);
  const moved = {...text, canvasLodRecallSource: 'A.canvas'};
  assert.deepEqual(keys('B.canvas', 'id', moved), original);
  assert.notDeepEqual(keys('B.canvas', 'copy', moved), original);
  assert.deepEqual(
    keys('A.canvas', 'id', {...text, canvasLodRecallSource: {}}),
    original,
  );
  const note = {type: 'file', file: 'note.md'};
  assert.deepEqual(
    keys('B.canvas', 'id', {...note, canvasLodRecallSource: 'A.canvas'}),
    keys('A.canvas', 'id', note),
  );
  assert.deepEqual(
    keys('A.canvas', 'id', {
      type: 'file',
      file: 'B.canvas',
      canvasLodChild: true,
    }),
    [],
  );
});

void test('a selected group keeps its original review scope after selection changes', () => {
  const group = card('group', undefined, true);
  const child = card('child');
  const other = card('other');
  const selection = new Set([group, child]);
  const board = {
    selection,
    nodes: new Map([group, child, other].map(node => [node.id, node])),
    getContainingNodes: () => [child],
  } as unknown as RecallBoard;
  const original = scope(board);
  selection.clear();
  assert.equal(scope(board), null);
  selection.add(other);
  assert.deepEqual(scope(board), new Set(['other']));
  assert.deepEqual(original, new Set(['group', 'child']));
});

void test('a delayed review follows remounted IDs without expanding its original scope', async () => {
  const layer = {};
  function mount(id: string) {
    const note = card(id);
    Object.assign(note.nodeEl, {parentElement: layer});
    return note;
  }
  const first = mount('first');
  const other = mount('other');
  const selection = new Set([first]);
  const nodes = new Map([first, other].map(n => [n.id, n]));
  const board = {nodes, selection, canvasEl: layer} as unknown as RecallBoard;
  const requested = scope(board);
  selection.clear();
  await Promise.resolve();
  const cards = reviewCards(board, requested);
  assert.deepEqual(cards([first.nodeEl, other.nodeEl]), [first]);
  const replacement = mount('first');
  nodes.set(first.id, replacement);
  const changed = [other.nodeEl, first.nodeEl, replacement.nodeEl];
  assert.deepEqual(cards(changed), [replacement]);
  assert.deepEqual(reviewCards(board, null)(changed), [other, replacement]);
  nodes.delete(first.id);
  assert.deepEqual(cards(changed), []);
});

void test('reused elements and remounted cards match a fresh review of the captured IDs', () =>
  check(
    fc.property(
      fc.array(fc.boolean(), {minLength: 2, maxLength: 30}),
      fc.boolean(),
      (flags, all) => {
        const layer = {};
        const rows = flags.map((_, i) => card(String(i)));
        const elements = rows.map(node =>
          Object.assign(node.nodeEl, {parentElement: layer}),
        );
        const nodes = new Map(rows.map(node => [node.id, node]));
        const board = {nodes, canvasEl: layer} as unknown as RecallBoard;
        const ids = all
          ? null
          : new Set(rows.filter((_, i) => flags[i]).map(n => n.id));
        const resolve = reviewCards(board, ids);
        const expected = () => rows.filter(node => !ids || ids.has(node.id));
        assert.deepEqual(resolve(elements), expected());
        // The same DOM objects now belong to different cards after an undo.
        rows.forEach((row, i) => {
          row.nodeEl = elements[(i + 1) % rows.length];
        });
        assert.deepEqual(resolve(rows.map(n => n.nodeEl)), expected());
        nodes.delete(rows[0].id);
        assert.deepEqual(
          resolve(rows.map(n => n.nodeEl)),
          expected().filter(n => n !== rows[0]),
        );
      },
    ),
  ));

void test('a selection never enumerates the whole board, including after undo', () => {
  const layer = {};
  const node = card('selected');
  const nodes = new Map([[node.id, node]]);
  nodes.values = () => assert.fail('unexpected full-board scan');
  const board = {nodes, canvasEl: layer} as unknown as RecallBoard;
  const resolve = reviewCards(board, new Set([node.id]));
  assert.deepEqual(resolve([node.nodeEl]), []);
  Object.assign(node.nodeEl, {parentElement: layer});
  assert.deepEqual(resolve([node.nodeEl]), [node]);
  assert.deepEqual(resolve(), [node]);
});

void test('review keys belong to this canvas and leave editing and shortcuts alone', () => {
  const body = {closest: () => null};
  const mark = {closest: () => null};
  const input = {closest: () => ({})};
  const sidebar = {closest: () => null};
  let active = true;
  let modal = false;
  const doc = {
    body,
    activeElement: body,
    querySelector: () => (modal ? {} : null),
  };
  const wrapper = {
    ownerDocument: doc,
    contains: (target: unknown) => target === mark || target === input,
    closest: () => (active ? {} : null),
  } as unknown as HTMLElement;
  const key = (target: unknown, name: string, flags: object = {}) =>
    isReviewKey(wrapper, {key: name, target, ...flags} as KeyboardEvent);
  for (const name of ['Escape', 'Enter', ' ']) {
    assert.ok(key(mark, name));
    assert.ok(!key(input, name));
    assert.ok(!key(sidebar, name));
    for (const flag of [
      'isComposing',
      'defaultPrevented',
      'repeat',
      'metaKey',
      'ctrlKey',
      'altKey',
      'shiftKey',
    ])
      assert.ok(!key(mark, name, {[flag]: true}));
  }
  assert.ok(!key(mark, 'Tab'));
  assert.ok(key(body, 'Escape'));
  doc.activeElement = sidebar;
  assert.ok(!key(body, 'Escape'));
  doc.activeElement = body;
  active = false;
  assert.ok(!key(body, 'Escape'));
  modal = true;
  assert.ok(!key(mark, 'Escape'));
});
