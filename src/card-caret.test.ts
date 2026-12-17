import assert from 'node:assert/strict';
import {test} from 'node:test';
import type {EditorView, ViewUpdate} from '@codemirror/view';
import {cardCaret, watchCardCaret} from './card-caret';

type Module = typeof import('@codemirror/view');
type Options = Parameters<Module['layer']>[0];

void test('only a focused, writable Canvas insertion point gets one extra marker', () => {
  let layer!: Options;
  const selection = {main: {empty: true}, ranges: [{}]};
  const classes = new Set(['canvas-lod-sized']);
  let surface = '.markdown-source-view.mod-inside-iframe';
  let highlighted = false;
  const host = {
    dom: {
      ownerDocument: {
        documentElement: {classList: {contains: (s: string) => classes.has(s)}},
      },
      closest: (selector: string) => selector === surface,
    },
    domAtPos: () => ({
      node: {nodeType: 3, parentElement: {closest: () => highlighted}},
    }),
    hasFocus: true,
    state: {selection, readOnly: false},
  };
  const view = host as unknown as EditorView;
  assert.deepEqual(cardCaret({} as Module), []);
  cardCaret({
    layer: (spec: Options) => {
      layer = spec;
    },
    RectangleMarker: {
      forRange(editor: EditorView, name: string, range: unknown) {
        assert.equal(editor, view);
        assert.equal(range, selection.main);
        return [name];
      },
    },
  } as unknown as Module);
  const draw = () => layer.markers(view);
  const onFocus = () =>
    layer.update({view, focusChanged: true} as ViewUpdate, {} as HTMLElement);
  function checkInsertionPoint() {
    assert.ok(onFocus());
    assert.deepEqual(draw(), ['canvas-lod-caret']);
    selection.main.empty = false;
    assert.deepEqual(draw(), []);
    selection.main.empty = true;
    selection.ranges.push({});
    assert.deepEqual(draw(), []);
    selection.ranges.pop();
    host.hasFocus = false;
    assert.deepEqual(draw(), []);
    host.hasFocus = true;
    host.state.readOnly = true;
    assert.deepEqual(draw(), []);
    host.state.readOnly = false;
  }
  checkInsertionPoint();
  highlighted = true;
  assert.deepEqual(draw(), ['canvas-lod-caret canvas-lod-caret-on-light']);
  highlighted = false;
  classes.clear();
  assert.deepEqual(draw(), []);

  surface = '.canvas-lod-margin-editor';
  checkInsertionPoint();
  highlighted = true;
  assert.deepEqual(draw(), ['canvas-lod-caret']);

  surface = '.markdown-source-view';
  assert.equal(onFocus(), false);
  assert.deepEqual(draw(), []);
  classes.add('canvas-lod-sized');
  assert.deepEqual(draw(), []);
});

void test('caret width follows zoom, ignores panning, yields to IME and cleans up', () => {
  let changed!: () => void;
  let stopped = false;
  class Observer {
    constructor(callback: () => void) {
      changed = callback;
    }
    observe() {}
    disconnect() {
      stopped = true;
    }
  }
  const doc = Object.assign(new EventTarget(), {
    defaultView: {AbortController, MutationObserver: Observer},
  });
  const layer = {ownerDocument: doc, style: {transform: 'scale(0.5)'}};
  const classes = new Set<string>();
  const widths: string[] = [];
  const root = {
    ownerDocument: doc,
    classList: {
      add: (key: string) => classes.add(key),
      remove: (key: string) => classes.delete(key),
    },
    style: {
      setProperty: (_: string, value: string) => widths.push(value),
      removeProperty: () => widths.push('removed'),
    },
  };
  const stop = watchCardCaret(
    layer as unknown as HTMLElement,
    root as unknown as HTMLElement,
  );
  layer.style.transform = 'translate(300px, 0) scale(0.5)';
  changed();
  assert.deepEqual(widths, ['4px']);
  for (const [scale, pixels] of [
    [1, 3],
    [2, 3],
    [0.5, 2],
    [0.25, 1.5],
    [0.125, 1],
  ] as const) {
    layer.style.transform = 'scale(' + scale + ')';
    changed();
    assert.equal(parseFloat(widths.at(-1)!) * scale, pixels);
  }
  for (const end of ['compositionend', 'focusout']) {
    doc.dispatchEvent(new Event('compositionstart'));
    assert.ok(classes.has('canvas-lod-composing'));
    doc.dispatchEvent(new Event(end));
    assert.equal(classes.size, 0);
  }
  doc.dispatchEvent(new Event('compositionstart'));
  stop();
  doc.dispatchEvent(new Event('compositionstart'));
  assert.ok(stopped);
  assert.equal(classes.size, 0);
  assert.equal(widths.at(-1), 'removed');
});
