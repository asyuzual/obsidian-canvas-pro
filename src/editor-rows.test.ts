import assert from 'node:assert/strict';
import {test} from 'node:test';
import {clearRowLayout, syncRowLayout, watchEditorRows} from './editor-rows';

void test('updating one line only revisits that row and its preceding sibling once', () => {
  let notify!: (records: MutationRecord[]) => void;
  let paint!: () => void;
  let frames = 0;
  let stopped = false;
  class Observer {
    constructor(callback: typeof notify) {
      notify = callback;
    }
    observe(_: HTMLElement, options: MutationObserverInit) {
      assert.deepEqual(options.attributeFilter, [
        'class',
        'data-latex',
        'data-cif-row',
        'data-cif-highlight-next',
      ]);
    }
    disconnect() {
      stopped = true;
    }
  }
  const content = {querySelectorAll: () => rows};
  const rows = Array.from({length: 1000}, (_, i) => ({
    i,
    nodeType: 1,
    parentElement: content,
    matches: () => true,
  }));
  let scans = 0;
  const root = {
    contains: () => true,
    ownerDocument: {
      defaultView: {
        MutationObserver: Observer,
        requestAnimationFrame(callback: () => void) {
          paint = callback;
          return ++frames;
        },
      },
    },
    querySelectorAll() {
      scans++;
      return rows;
    },
  } as unknown as HTMLElement;
  const visited: HTMLElement[] = [];
  const stop = watchEditorRows(root, row => visited.push(row));
  assert.equal(visited.length, rows.length);
  paint();
  assert.equal(visited.length, 2 * rows.length);
  visited.length = 0;
  const row = Object.assign(rows[532], {previousElementSibling: rows[531]});
  const change = {target: {closest: () => row}} as unknown as MutationRecord;
  notify([change, change, change]);
  assert.deepEqual(visited, [row, rows[531]]);
  visited.length = 0;
  for (const present of [true, false]) {
    notify([
      {
        type: 'attributes',
        target: {closest: () => row, hasAttribute: () => present},
        attributeName: 'data-cif-row',
      } as unknown as MutationRecord,
    ]);
    assert.deepEqual(visited.splice(0), present ? [] : [row]);
  }
  notify([
    {
      type: 'childList',
      target: {closest: () => null, classList: {contains: () => true}},
      addedNodes: [],
      previousSibling: rows[531],
    } as unknown as MutationRecord,
  ]);
  assert.deepEqual(visited, [rows[531]]);
  assert.equal(scans, 1);
  assert.equal(frames, 1);
  stop();
  assert.ok(stopped);
});

void test('recycled lines release stale indent depth and recalculate spacing', () => {
  const attrs = new Map<string, string>();
  const style = new Map<string, string>();
  const source = {
    nextElementSibling: {
      classList: {contains: () => true},
      matches: () => false,
    },
    firstElementChild: {matches: (s: string): boolean => s === 'br:only-child'},
    classList: {contains: () => false},
    matches: (s: string) => s.startsWith('.cm-line'),
    querySelector: () => indent,
    style: {
      getPropertyValue: style.get.bind(style),
      setProperty: style.set.bind(style),
      removeProperty: style.delete.bind(style),
    },
    getAttribute: attrs.get.bind(attrs),
    setAttribute: attrs.set.bind(attrs),
    removeAttribute: attrs.delete.bind(attrs),
  };
  let indent: {className: string} | undefined;
  const row = source as unknown as HTMLElement;
  syncRowLayout(row);
  assert.equal(attrs.get('data-cif-row'), 'blank gap');
  source.firstElementChild.matches = () => false;
  indent = {className: 'cm-hmd-list-indent cm-hmd-list-indent-3'};
  syncRowLayout(row);
  assert.equal(attrs.get('data-cif-row'), 'continuation');
  assert.equal(style.get('--canvas-lod-parent-level'), '2');
  indent = undefined;
  syncRowLayout(row);
  assert.equal(attrs.size + style.size, 0);
  indent = {className: 'cm-hmd-list-indent-1'};
  syncRowLayout(row);
  clearRowLayout({querySelectorAll: () => [row]} as unknown as HTMLElement);
  assert.equal(attrs.size + style.size, 0);
});
