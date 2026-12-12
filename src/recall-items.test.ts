import assert from 'node:assert/strict';
import {test} from 'node:test';
import fc from 'fast-check';
import {check} from './property';
import {addHighlights, scope} from './recall-items';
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
