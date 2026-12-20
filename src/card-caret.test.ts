import assert from 'node:assert/strict';
import {test, type TestContext} from 'node:test';
import fc from 'fast-check';
import {check} from './property';
import {
  Direction,
  RectangleMarker,
  type EditorView,
  type PluginValue,
  type ViewUpdate,
} from '@codemirror/view';
import {cardCaret, refreshOpenCardEditors, watchCardCaret} from './card-caret';

type Module = typeof import('@codemirror/view');
type Measure = {
  read(): RectangleMarker | undefined;
  write(marker?: RectangleMarker): void;
};

// Use CodeMirror's real RectangleMarker coordinates and DOM reuse logic.
function fixture(t: TestContext) {
  const lifetime = new AbortController();
  const selection = {main: {empty: true}, ranges: [{}]};
  const classes = new Set<string>();
  const coords = {left: 45, top: 64, bottom: 84};
  let surface = '.markdown-source-view';
  let highlighted = false;
  let layer: ReturnType<typeof createLayer> | undefined;
  const createLayer = () => ({
    style: {},
    firstElementChild: undefined as HTMLElement | undefined,
    replaceChildren(el?: HTMLElement) {
      this.firstElementChild = el;
    },
    remove() {
      layer = undefined;
    },
  });
  Object.assign(globalThis, {
    createDiv: createLayer,
    document: {createElement: () => ({style: {}})},
  });
  t.after(() => {
    Reflect.deleteProperty(globalThis, 'createDiv');
    Reflect.deleteProperty(globalThis, 'document');
  });
  const requests: Measure[] = [];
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
    scaleX: 1,
    scaleY: 1,
    textDirection: Direction.LTR,
    coordsAtPos: () => coords,
    hasFocus: true,
    state: {selection, readOnly: false},
    scrollDOM: {
      classList: {
        add: (s: string) => classes.add(s),
        remove: (s: string) => classes.delete(s),
      },
      scrollLeft: 0,
      scrollTop: 0,
      getBoundingClientRect: () => ({left: 5, top: 4}),
      appendChild(el: ReturnType<typeof createLayer>) {
        layer = el;
        return el;
      },
    },
    requestMeasure: (m: Measure) => requests.push(m),
  };
  const view = host as unknown as EditorView;
  let plugin!: PluginValue;
  cardCaret(
    {
      ViewPlugin: {
        define(create: (v: EditorView) => PluginValue) {
          plugin = create(view);
        },
      },
      RectangleMarker,
    } as unknown as Module,
    lifetime.signal,
  );
  const redraw = () => plugin.docViewUpdate!(view);
  const draw = () => {
    redraw();
    const request = requests.pop();
    if (request) request.write(request.read());
    return layer?.firstElementChild;
  };
  return {
    host,
    selection,
    coords,
    classes,
    requests,
    lifetime,
    plugin,
    redraw,
    draw,
    painted: () => classes.has('canvas-lod-caret-painted'),
    mounted: () => !!layer,
    highlight: () => (highlighted = true),
    setSurface: (s: string) => (surface = s),
  };
}

void test('reload only reconfigures an active card missing its editor extensions', t => {
  const e = fixture(t);
  e.setSurface('.markdown-source-view.mod-inside-iframe');
  let updates = 0;
  const mode = {updateOptions: () => updates++};
  const active = {
    isEditing: true,
    child: {editor: {cm: e.host}, editMode: mode},
  };
  const detached = {dom: {closest: () => true}, composing: false};
  const other = {
    isEditing: true,
    child: {editor: {cm: detached}, editMode: mode},
  };
  const selection = new Set([active, other, {...other, isEditing: false}]);
  refreshOpenCardEditors({selection});
  assert.equal(updates, 1);
  detached.composing = true;
  refreshOpenCardEditors({selection});
  assert.equal(updates, 1);
  refreshOpenCardEditors(undefined);
});

void test('ordinary Markdown never schedules caret work, even on redraw', t => {
  assert.deepEqual(cardCaret({} as Module), []);
  const e = fixture(t);
  for (let i = 0; i < 100; i++) {
    e.plugin.update!({geometryChanged: true} as ViewUpdate);
    e.redraw();
  }
  assert.equal(e.requests.length, 0);
  assert.ok(!e.mounted());
  e.setSurface('.markdown-source-view.mod-inside-iframe');
  assert.equal(e.draw(), undefined);
  e.classes.add('canvas-lod-sized');
  assert.equal(e.draw()?.className, 'canvas-lod-caret');
  e.highlight();
  assert.equal(
    e.draw()?.className,
    'canvas-lod-caret canvas-lod-caret-on-light',
  );
  e.classes.clear();
  assert.equal(e.draw(), undefined);
  e.setSurface('.canvas-lod-margin-editor');
  assert.equal(e.draw()?.className, 'canvas-lod-caret');
  e.host.hasFocus = false;
  e.plugin.update!({focusChanged: true} as ViewUpdate);
  assert.ok(!e.mounted());
  assert.ok(!e.painted());
});

for (const surface of ['card', 'comment']) {
  void test(
    surface + ' only suppresses the native caret for a valid rectangle',
    t => {
      const e = fixture(t);
      if (surface === 'card') {
        e.classes.add('canvas-lod-sized');
        e.setSurface('.markdown-source-view.mod-inside-iframe');
      } else e.setSurface('.canvas-lod-margin-editor');
      const original = e.draw();
      assert.ok(original && e.painted());
      assert.equal(original.style.top, '60px');
      e.coords.top = 73;
      assert.equal(e.draw(), original);
      assert.equal(original.style.height, '11px');
      check(
        fc.property(
          fc.integer({min: -2000, max: 2000}),
          fc.oneof(
            fc.integer({min: -8, max: 80}),
            fc.constantFrom(NaN, Infinity, 0),
          ),
          (top, height) => {
            e.coords.top = top;
            e.coords.bottom = top + height;
            const marker = e.draw();
            const valid = Number.isFinite(height) && height > 0;
            assert.equal(e.painted(), valid);
            assert.equal(Boolean(marker), valid);
            if (marker) {
              assert.equal(marker.style.top, top - 4 + 'px');
              assert.equal(marker.style.height, height + 'px');
            }
          },
        ),
      );
      e.coords.top = 73;
      e.coords.bottom = 100;
      e.coords.left = NaN;
      assert.equal(e.draw(), undefined);
      e.coords.left = 45;
      assert.ok(e.draw() && e.painted());
      e.selection.main.empty = false;
      assert.equal(e.draw(), undefined);
      e.selection.main.empty = true;
      e.selection.ranges.push({});
      assert.equal(e.draw(), undefined);
      e.selection.ranges.pop();
      e.host.state.readOnly = true;
      assert.equal(e.draw(), undefined);
      assert.ok(!e.painted());
      assert.ok(e.mounted());
      e.lifetime.abort();
      assert.ok(!e.mounted());
      assert.equal(e.draw(), undefined);
      e.plugin.destroy!();
    },
  );
}

void test('a pending measure cannot restore a removed caret', t => {
  const e = fixture(t);
  e.setSurface('.canvas-lod-margin-editor');
  assert.ok(e.draw());
  e.redraw();
  const request = e.requests.pop()!;
  const marker = request.read();
  e.plugin.destroy!();
  check(
    fc.property(fc.integer({min: 1, max: 8}), count => {
      for (let i = 0; i < count; i++) request.write(marker);
      assert.ok(!e.mounted() && !e.painted());
    }),
  );
});

void test('late card attachment wakes a focused editor and handles zoom and IME', t => {
  const e = fixture(t);
  e.setSurface('.markdown-source-view.mod-inside-iframe');
  assert.equal(e.draw(), undefined);
  e.classes.add('canvas-lod-sized');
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
    querySelector: () => e.host.dom,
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
  assert.equal(e.requests.length, 1);
  const request = e.requests.pop()!;
  request.write(request.read());
  assert.ok(e.painted());
  layer.style.transform = 'translate(300px, 0) scale(0.5)';
  changed();
  assert.deepEqual(widths, ['4px']);
  check(
    fc.property(fc.integer({min: 1, max: 1024}), steps => {
      const scale = steps / 128;
      layer.style.transform = 'scale(' + scale + ')';
      changed();
      const width = parseFloat(widths.at(-1)!);
      assert.ok(width > 0 && width <= 8);
      const expected = Math.min(8 * scale, 1 + 2 * scale, 3);
      assert.ok(Math.abs(width * scale - expected) < 1e-9);
    }),
  );
  for (const end of ['compositionend', 'focusout']) {
    doc.dispatchEvent(new Event('compositionstart'));
    assert.ok(classes.has('canvas-lod-composing'));
    doc.dispatchEvent(new Event(end));
    assert.equal(classes.size, 0);
  }
  doc.dispatchEvent(new Event('compositionstart'));
  stop();
  e.lifetime.abort();
  assert.ok(!e.mounted() && !e.painted());
  assert.equal(e.draw(), undefined);
  doc.dispatchEvent(new Event('compositionstart'));
  assert.ok(stopped);
  assert.equal(classes.size, 0);
  assert.equal(widths.at(-1), 'removed');
});
