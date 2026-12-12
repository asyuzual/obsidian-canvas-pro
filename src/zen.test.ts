import assert from 'node:assert/strict';
import {test} from 'node:test';
import fc from 'fast-check';
import {check} from './property';
import {installZen} from './zen';

function fixture(pairs: [number, number][]) {
  let refresh: (() => void) | undefined;
  class Observer {
    constructor(private readonly update: (records: object[]) => void) {}
    observe() {
      refresh = () => this.update([{target: layer}]);
    }
    disconnect() {
      refresh = undefined;
    }
  }
  function element(group = false) {
    const classes = new Set(group ? ['canvas-node-group'] : []);
    return {
      bright: false,
      classList: {
        add: (name: string) => classes.add(name),
        remove: (name: string) => classes.delete(name),
        contains: (name: string) => classes.has(name),
      },
      setAttribute() {
        this.bright = true;
      },
      removeAttribute() {
        this.bright = false;
      },
    };
  }
  const wrapper = Object.assign(new EventTarget(), element(), {
    ownerDocument: {
      defaultView: Object.assign(new EventTarget(), {
        MutationObserver: Observer,
      }),
      activeElement: null as {closest(selector: string): unknown} | null,
      querySelector: () => null,
    },
    focus(options: FocusOptions) {
      assert.equal(options.preventScroll, true);
      this.ownerDocument.activeElement = null;
    },
  });
  let editing = false;
  const layer = {...element(), querySelector: () => (editing ? {} : null)};
  const group = {id: 'g', nodeEl: element(true), getBBox: () => ({})};
  const cards = Array.from({length: 8}, (_, i) => ({
    id: String(i),
    nodeEl: element(),
  }));
  const edges = pairs.map(([a, b], i) => ({
    id: String(i),
    from: {node: cards[a]},
    to: {node: cards[b]},
    lineGroupEl: element(),
    lineEndGroupEl: element(),
    labelElement: {wrapperEl: element()},
  }));
  const selection = new Set<unknown>();
  const board = {
    selection,
    view: {file: {}},
    nodes: new Map([group, ...cards].map(card => [card.id, card])),
    edges: new Map(edges.map(edge => [edge.id, edge])),
    canvasEl: layer,
    getContainingNodes: () => cards.slice(0, 2),
    getEdgesForNode: (n: unknown) =>
      edges.filter(e => e.from.node === n || e.to.node === n),
  };
  const zen = installZen(board, wrapper as unknown as HTMLElement)!;
  const update = () => refresh?.();
  function key(name: string, options: object = {}) {
    const event = Object.assign(
      new Event('keydown', {cancelable: true}),
      {key: name},
      options,
    );
    wrapper.dispatchEvent(event);
    return event.defaultPrevented;
  }
  function setEditing(value: boolean) {
    editing = value;
  }
  function expect(selected: number[]) {
    const near = new Set(selected);
    for (const [i, [a, b]] of pairs.entries()) {
      const include = selected.includes(a) || selected.includes(b);
      if (include) near.add(a).add(b);
      const {lineGroupEl, lineEndGroupEl, labelElement} = edges[i];
      for (const el of [lineGroupEl, lineEndGroupEl, labelElement.wrapperEl])
        assert.equal(el.bright, include);
    }
    for (const [i, card] of cards.entries())
      assert.equal(card.nodeEl.bright, near.has(i));
    assert.equal(zen.active, !!selected.length);
    assert.equal(layer.classList.contains('canvas-lod-zen'), zen.active);
    assert.equal(!!refresh, zen.active);
  }
  return {
    zen,
    selection,
    cards,
    group,
    wrapper,
    board,
    edges,
    update,
    expect,
    key,
    setEditing,
  };
}

const id = fc.integer({min: 0, max: 7});
const pairs = fc.array(fc.tuple(id, id));

void test('Zen transfers focus from hidden controls but leaves card editors alone', () => {
  for (const selector of [
    '.canvas-menu-container',
    '.canvas-controls',
    '.canvas-card-menu',
    'iframe',
    'textarea',
  ]) {
    const f = fixture([]);
    const origin = {
      closest: (query: string) => query.split(', ').includes(selector),
    };
    f.wrapper.ownerDocument.activeElement = origin;
    f.selection.add(f.cards[0]);
    f.zen.toggle();
    f.expect([0]);
    assert.equal(
      f.wrapper.ownerDocument.activeElement,
      selector.startsWith('.') ? null : origin,
    );
    f.zen.destroy();
    f.expect([]);
  }
});

void test('Zen follows the selection by exactly one edge and restores all elements', () =>
  check(
    fc.property(pairs, fc.uniqueArray(id), (links, ids) => {
      const f = fixture(links);
      f.expect([]);
      f.selection.add(f.group);
      f.zen.toggle();
      f.expect([0, 1]);
      f.selection.clear();
      for (const i of ids) f.selection.add(f.cards[i]);
      f.update();
      const expected = ids.length ? ids : [0, 1];
      f.expect(expected);
      f.selection.clear();
      f.update();
      f.update();
      f.expect(expected);
      assert.equal(f.selection.size, 0);
      assert.equal(f.group.nodeEl.bright, !ids.length);
      f.zen.destroy();
      f.zen.toggle();
      f.expect([]);
    }),
  ));

void test('Enter exits only in Zen with no active editor or shortcut', () => {
  for (const clear of [true, false]) {
    const f = fixture([[0, 1]]);
    f.selection.add(f.cards[0]);
    assert.ok(!f.key('Enter'));
    f.zen.toggle();
    f.setEditing(true);
    assert.ok(!f.key('Enter'));
    assert.ok(!f.key('Escape'));
    f.expect([0]);
    f.setEditing(false);
    if (clear) f.selection.clear();
    f.update();
    for (const modifier of [
      'ctrlKey',
      'metaKey',
      'shiftKey',
      'altKey',
      'isComposing',
      'repeat',
    ]) {
      assert.ok(!f.key('Enter', {[modifier]: true}));
      f.expect([0]);
    }
    assert.ok(f.key('Enter'));
    f.expect([]);
    assert.ok(!f.key('Enter'));
    assert.equal(f.selection.size, clear ? 0 : 1);
  }
});

void test('Escape recovers focus only for a closed editor in the same Zen session', () =>
  check(
    fc.property(
      fc.record({
        closed: fc.boolean(),
        switched: fc.boolean(),
        lostFocus: fc.boolean(),
        stopped: fc.boolean(),
        replaced: fc.boolean(),
      }),
      ({closed, switched, lostFocus, stopped, replaced}) => {
        const f = fixture([]);
        const card = f.cards[0];
        const doc = f.wrapper.ownerDocument;
        const body = {closest: () => null};
        const frame = {...body, isConnected: true, matches: () => true};
        const callbacks: Array<() => void> = [];
        Object.assign(doc, {body});
        Object.assign(doc.defaultView, {
          requestAnimationFrame: (fn: () => void) => callbacks.push(fn),
        });
        const contains = (child: unknown) => child === frame;
        Object.assign(f.board.canvasEl, {contains});
        Object.assign(card.nodeEl, {
          contains,
          isConnected: true,
          querySelector: () => (replaced ? {} : null),
        });
        let editing = true;
        Object.assign(card, {
          isEditing: true,
          setIsEditing: (value: boolean) => {
            editing = value;
          },
        });
        f.selection.add(card);
        f.zen.toggle();
        doc.activeElement = frame;
        doc.defaultView.dispatchEvent(
          Object.assign(new Event('keydown'), {key: 'Escape'}),
        );
        assert.equal(callbacks.length, 1);
        assert.ok(editing);
        frame.isConnected = !closed;
        if (lostFocus) doc.activeElement = body;
        if (switched) f.selection.clear();
        if (stopped) f.zen.destroy();
        callbacks[0]();
        const recovered =
          closed && !switched && lostFocus && !stopped && !replaced;
        assert.equal(editing, !recovered);
        assert.equal(doc.activeElement === null, recovered);
        f.zen.destroy();
      },
    ),
  ));

void test('Zen drops deleted targets and does not follow an ID to another canvas', () => {
  const f = fixture([]);
  f.selection.add(f.cards[0]).add(f.cards[1]);
  f.zen.toggle();
  f.selection.clear();
  f.board.nodes.delete('0');
  f.update();
  f.expect([1]);
  f.board.nodes.delete('1');
  f.update();
  f.expect([]);
  f.selection.add(f.cards[2]);
  f.zen.toggle();
  f.expect([2]);
  f.board.view.file = {};
  f.update();
  f.expect([]);
});

void test('a selected edge stays focused without expanding through its endpoints', () => {
  const f = fixture([
    [0, 1],
    [1, 2],
  ]);
  f.selection.add(f.edges[0]);
  f.zen.toggle();
  f.selection.clear();
  f.update();
  assert.ok(f.zen.active);
  assert.ok(f.edges[0].lineGroupEl.bright);
  assert.ok(!f.edges[1].lineGroupEl.bright);
  assert.ok(!f.cards[2].nodeEl.bright);
  f.board.edges.delete('0');
  f.update();
  f.expect([]);
});

void test('active listeners belong only to the current session', () =>
  check(
    fc.property(pairs, id, (links, i) => {
      const f = fixture(links);
      f.zen.toggle();
      f.expect([]);
      f.selection.add(f.cards[i]);
      f.zen.toggle();
      f.expect([i]);
      f.wrapper.dispatchEvent(
        Object.assign(new Event('keydown'), {key: 'Escape'}),
      );
      f.expect([]);
      f.zen.toggle();
      f.expect([i]);
      f.wrapper.classList.add('canvas-lod-inking');
      f.update();
      f.expect([]);
    }),
  ));
