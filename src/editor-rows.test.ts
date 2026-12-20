import assert from 'node:assert/strict';
import {test} from 'node:test';
import fc from 'fast-check';
import {check} from './property';
import {
  clearRowLayout,
  flushEditorRows,
  syncRowLayout,
  watchEditorRows,
} from './editor-rows';

void test('a redraw restores blank line spacing before the caret is measured', () => {
  const pending: MutationRecord[] = [];
  class Observer {
    observe() {}
    disconnect() {}
    takeRecords() {
      return pending.splice(0);
    }
  }
  let gap = false;
  const row = {
    matches: () => true,
    closest: () => row,
    hasAttribute: () => gap,
  };
  const root = {
    ownerDocument: {defaultView: {MutationObserver: Observer}},
    contains: () => true,
    querySelectorAll: () => [row],
  } as unknown as HTMLElement;
  let calls = 0;
  const stop = watchEditorRows(root, () => {
    gap = true;
    calls++;
  });
  const redraw = () => {
    gap = false;
    pending.push({
      target: row,
      type: 'attributes',
      attributeName: 'data-cif-row',
    } as unknown as MutationRecord);
  };
  check(
    fc.property(
      fc.integer({min: 1, max: 16}),
      fc.nat(6),
      (count, unrelated) => {
        const before = calls;
        for (let i = 0; i < count; i++) redraw();
        for (let i = 0; i < unrelated; i++) flushEditorRows({} as HTMLElement);
        assert.equal(gap, false);
        flushEditorRows(root);
        assert.ok(gap);
        flushEditorRows(root);
        assert.equal(calls, before + 1);
      },
    ),
  );
  stop();
  redraw();
  flushEditorRows(root);
  assert.equal(gap, false);
});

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
  const br = {tagName: 'BR', matches: (s: string) => s === 'br:only-child'};
  const source = {
    firstChild: br as unknown,
    lastChild: br,
    nextElementSibling: {
      classList: {contains: () => true},
      matches: () => false,
    },
    firstElementChild: br,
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
  check(
    fc.property(fc.integer({min: 1, max: 32}), level => {
      source.firstChild = {nodeType: 3};
      syncRowLayout(row);
      assert.equal(attrs.size + style.size, 0);
      indent = {className: 'cm-hmd-list-indent cm-hmd-list-indent-' + level};
      syncRowLayout(row);
      assert.equal(attrs.get('data-cif-row'), 'continuation');
      assert.equal(style.get('--canvas-lod-parent-level'), String(level - 1));
      indent = undefined;
      source.firstChild = br;
      syncRowLayout(row);
      assert.equal(attrs.get('data-cif-row'), 'blank gap');
      assert.equal(style.size, 0);
    }),
  );
  source.firstChild = {nodeType: 3};
  indent = {className: 'cm-hmd-list-indent-1'};
  syncRowLayout(row);
  clearRowLayout({querySelectorAll: () => [row]} as unknown as HTMLElement);
  assert.equal(attrs.size + style.size, 0);
});
