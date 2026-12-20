import assert from 'node:assert/strict';
import {test} from 'node:test';
import fc from 'fast-check';
import {check} from './property';
import type {Menu} from 'obsidian';
import {installDirectionMenus} from './direction-menu';
import type {CanvasEdgeData, EdgeEnd, NodeSide} from 'obsidian/canvas';
import {reversibleEdge, reverseArrow, trackArrowHistory} from './edge-actions';

interface Endpoint {
  node: {id: string};
  side: NodeSide;
  end: EdgeEnd;
}

function fixture(extra: Partial<CanvasEdgeData> = {}) {
  const calls: string[] = [];
  const nodes = new Map(['A', 'B'].map(id => [id, {id}]));
  const fromIndex = new Set<{id: string}>();
  const toIndex = new Set<{id: string}>();
  let data: CanvasEdgeData = {
    id: 'link',
    fromNode: 'A',
    fromSide: 'right',
    toNode: 'B',
    toSide: 'top',
    label: 'Context',
    color: '5',
    extension: {custom: true},
    canvasLodToNodes: ['child', 'original'],
    ...structuredClone(extra),
  };
  const edge = {
    id: 'link',
    from: {} as Endpoint,
    to: {} as Endpoint,
    getData() {
      return {...data};
    },
    setData(next: CanvasEdgeData) {
      data = {...next};
      if (data.fromEnd === 'none') delete data.fromEnd;
      if (data.toEnd === 'arrow') delete data.toEnd;
      this.from = {
        node: nodes.get(data.fromNode)!,
        side: data.fromSide!,
        end: data.fromEnd ?? 'none',
      };
      this.to = {
        node: nodes.get(data.toNode)!,
        side: data.toSide!,
        end: data.toEnd ?? 'arrow',
      };
    },
    update(from: Endpoint, to: Endpoint) {
      fromIndex.delete(this.from.node);
      toIndex.delete(this.to.node);
      fromIndex.add(from.node);
      toIndex.add(to.node);
      this.from = from;
      this.to = to;
    },
  };
  edge.setData(data);
  fromIndex.add(edge.from.node);
  toIndex.add(edge.to.node);
  const board = {
    selection: new Set([edge]),
    readonly: false,
    nodes,
    edges: new Map([[edge.id, edge]]),
    wrapperEl: {
      focus() {
        calls.push('focus');
      },
      isConnected: true,
      classList: {contains: () => false},
    },
    requestSave() {
      calls.push('save');
    },
    requestPushHistory: {
      run() {
        calls.push('history');
      },
    },
    applyHistory(this: void, next: CanvasEdgeData) {
      edge.setData(next);
      return 42;
    },
    edgeFrom: fromIndex,
    edgeTo: toIndex,
  };
  return {
    board,
    edge,
    calls,
    checkIndexes: () => {
      assert.deepEqual([...fromIndex], [edge.from.node]);
      assert.deepEqual([...toIndex], [edge.to.node]);
    },
  };
}

void test('reverse a native edge and its nested paths in one undo step', () => {
  const {board, edge, calls, checkIndexes} = fixture();
  const before = edge.getData();
  assert.equal(reversibleEdge(board), edge);
  assert.ok(reverseArrow(board, edge));
  const {canvasLodToNodes, ...rest} = before;
  assert.deepEqual(edge.getData(), {
    ...rest,
    fromNode: 'B',
    fromSide: 'top',
    toNode: 'A',
    toSide: 'right',
    canvasLodFromNodes: canvasLodToNodes as unknown,
  });
  assert.deepEqual(calls, ['history', 'save', 'history', 'focus']);
  checkIndexes();
  assert.ok(reverseArrow(board, edge));
  assert.deepEqual(edge.getData(), before);
  checkIndexes();
});

const side = fc.constantFrom<NodeSide>('left', 'right', 'top', 'bottom');
const routes = fc.record({
  fromSide: side,
  toSide: side,
  toNode: fc.constantFrom('A', 'B'),
  canvasLodFromNodes: fc.array(fc.string({minLength: 1})),
  canvasLodToNodes: fc.array(fc.string({minLength: 1})),
  extension: fc.jsonValue(),
});

void test('reversal preserves physical endpoints and nested paths through loops and undo', () =>
  check(
    fc.property(routes, data => {
      const {board, edge, checkIndexes} = fixture(data);
      const before = structuredClone(edge.getData());
      const history = trackArrowHistory(board);
      assert.ok(reverseArrow(board, edge));
      history.remember(edge);
      const after = edge.getData();
      assert.deepEqual(after, {
        ...before,
        fromNode: before.toNode,
        fromSide: before.toSide,
        toNode: before.fromNode,
        toSide: before.fromSide,
        canvasLodFromNodes: data.canvasLodToNodes,
        canvasLodToNodes: data.canvasLodFromNodes,
      });
      for (const state of [before, after]) {
        board.applyHistory(state);
        checkIndexes();
      }
      history.destroy();
      assert.ok(reverseArrow(board, edge));
      assert.deepEqual(edge.getData(), before);
      checkIndexes();
    }),
  ));

void test('an imported backwards arrow becomes a standard forward arrow', () => {
  const {board, edge} = fixture({fromEnd: 'arrow', toEnd: 'none'});
  assert.ok(reverseArrow(board, edge));
  assert.deepEqual(edge.getData(), fixture().edge.getData());
});

void test('reject non-directional, bidirectional, detached, stale and locked selections', () => {
  for (const change of [
    ({edge}: ReturnType<typeof fixture>) => {
      edge.from.end = 'arrow';
    },
    ({edge}: ReturnType<typeof fixture>) => {
      edge.to.end = 'none';
    },
    ({board}: ReturnType<typeof fixture>) => {
      board.readonly = true;
    },
    ({board}: ReturnType<typeof fixture>) => {
      board.wrapperEl.isConnected = false;
    },
    ({board}: ReturnType<typeof fixture>) => {
      board.wrapperEl.classList.contains = () => true;
    },
    ({board}: ReturnType<typeof fixture>) => {
      board.nodes.clear();
    },
    ({board, edge}: ReturnType<typeof fixture>) => {
      board.edges.set(edge.id, {...edge});
    },
    ({board, edge}: ReturnType<typeof fixture>) => {
      board.selection.add({...edge});
    },
    ({board}: ReturnType<typeof fixture>) => {
      board.selection.clear();
    },
    ({board}: ReturnType<typeof fixture>) => {
      Reflect.deleteProperty(board, 'requestSave');
    },
  ]) {
    const f = fixture();
    change(f);
    assert.equal(reversibleEdge(f.board), undefined);
    assert.equal(reverseArrow(f.board, f.edge), false);
    assert.deepEqual(f.calls, []);
  }
});

void test('in-place argument corruption is detected and rolled back before saving', () =>
  check(
    fc.property(routes, fc.boolean(), (data, nested) => {
      const {edge, board, calls, checkIndexes} = fixture(data);
      const original = structuredClone(edge.getData());
      const set = edge.setData.bind(edge);
      edge.setData = d => {
        if (d.fromEnd === 'none') {
          if (nested) (d.canvasLodToNodes as string[]).push('wrong');
          else d.label = '';
        }
        set(d);
      };
      assert.throws(() => reverseArrow(board, edge), /Incomplete/);
      assert.deepEqual(edge.getData(), original);
      assert.deepEqual(calls, ['history']);
      checkIndexes();
    }),
  ));

void test('a failed save restores both endpoints and the original data', () => {
  const {edge, board, checkIndexes} = fixture();
  const original = edge.getData();
  board.requestSave = () => {
    throw Error('save');
  };
  assert.throws(() => reverseArrow(board, edge), /save/);
  assert.deepEqual(edge.getData(), original);
  checkIndexes();
});

void test('undo and redo repair only the affected edge and unload restores the host', () => {
  const {board, edge, checkIndexes} = fixture();
  const history = trackArrowHistory(board);
  const apply = board.applyHistory;
  const before = edge.getData();
  assert.ok(reverseArrow(board, edge));
  history.remember(edge);
  const after = edge.getData();
  assert.equal(board.applyHistory(before), 42);
  checkIndexes();
  board.applyHistory(after);
  checkIndexes();
  history.destroy();
  assert.equal(board.applyHistory, apply);
});

void test('do not overwrite a later history wrapper on unload', () => {
  const {board, edge} = fixture();
  const history = trackArrowHistory(board);
  history.remember(edge);
  const later = () => 7;
  board.applyHistory = later;
  history.destroy();
  assert.equal(board.applyHistory, later);
});

void test('do not reverse while editing a connection label', () => {
  const {board, edge, calls} = fixture();
  const labelElement = {isEditing: true};
  Object.assign(edge, {labelElement});
  assert.equal(reversibleEdge(board), undefined);
  assert.equal(reverseArrow(board, edge), false);
  assert.deepEqual(calls, []);
  labelElement.isEditing = false;
  assert.equal(reversibleEdge(board), edge);
});

// The host finishes building the three original choices before it sets the
// button. Simulate that lifecycle without loading the desktop application.
function directionFixture() {
  const {board, edge, calls} = fixture();
  const row = {};
  Object.assign(board, {menu: {menuEl: row}});
  let failures = 0;
  class Popup {
    titles = ['Nondirectional', 'Unidirectional', 'Bidirectional'];
    parent?: unknown;
    click?: () => void;
    setParentElement(button: unknown) {
      this.parent = button;
      return this;
    }
    addSeparator() {
      this.titles.push('separator');
      return this;
    }
    addItem(build: (item: unknown) => void) {
      const titles = this.titles;
      build({
        setIcon() {
          return this;
        },
        setTitle(title: string) {
          titles.push(title);
          return this;
        },
        onClick: (run: () => void) => {
          this.click = run;
        },
      });
      return this;
    }
  }
  const proto = Popup.prototype as unknown as Menu;
  const original = Object.getOwnPropertyDescriptor(proto, 'setParentElement');
  const install = () =>
    installDirectionMenus(proto, () => {
      failures++;
    });
  const button = {
    parentElement: row,
    matches: () => true,
    querySelector: (q: string) => q.includes('.lucide-arrow-right'),
  };
  return {
    board,
    edge,
    calls,
    button,
    proto,
    original,
    Popup,
    install,
    failures: () => failures,
  };
}

void test('append one action inside the original direction menu only', () => {
  const {board, edge, button, Popup, install, original, proto} =
    directionFixture();
  const menus = install()!;
  const dispose = menus.mount(board)!;
  const popup = new Popup();
  assert.equal(popup.setParentElement(button), popup);
  popup.setParentElement(button);
  assert.equal(popup.parent, button);
  assert.deepEqual(popup.titles, [
    'Nondirectional',
    'Unidirectional',
    'Bidirectional',
    'separator',
    '反转箭头',
  ]);
  popup.click!();
  assert.equal(edge.from.node.id, 'B');
  assert.equal(
    new Popup().setParentElement({...button, parentElement: {}}).titles.length,
    3,
  );
  assert.equal(
    new Popup().setParentElement({...button, querySelector: () => false}).titles
      .length,
    3,
  );
  edge.from.end = 'arrow';
  assert.equal(new Popup().setParentElement(button).titles.length, 3);
  edge.from.end = 'none';
  edge.to.end = 'none';
  assert.equal(new Popup().setParentElement(button).titles.length, 3);
  dispose();
  menus.destroy();
  assert.deepEqual(
    Object.getOwnPropertyDescriptor(proto, 'setParentElement'),
    original,
  );
});

void test('a stale or unloaded menu cannot write to another connection', () => {
  const {board, edge, calls, button, Popup, install, failures} =
    directionFixture();
  const menus = install()!;
  const dispose = menus.mount(board)!;
  const popup = new Popup().setParentElement(button);
  board.selection.clear();
  popup.click!();
  assert.equal(failures(), 1);
  board.selection.add(edge);
  dispose();
  popup.click!();
  assert.equal(new Popup().setParentElement(button).titles.length, 3);
  menus.destroy();
  assert.deepEqual(calls, []);
});

void test('preserve a later menu wrapper and skip a locked host', () => {
  const {board, button, Popup, install, proto} = directionFixture();
  const menus = install()!;
  const dispose = menus.mount(board)!;
  const ours = Object.getOwnPropertyDescriptor(
    Popup.prototype,
    'setParentElement',
  )!.value as typeof Popup.prototype.setParentElement;
  const later = function (this: InstanceType<typeof Popup>, b: unknown) {
    return ours.call(this, b);
  };
  Object.defineProperty(proto, 'setParentElement', {
    value: later,
    writable: false,
  });
  dispose();
  menus.destroy();
  assert.ok(Popup.prototype.setParentElement === later);
  assert.equal(install(), undefined);
  assert.equal(new Popup().setParentElement(button).titles.length, 3);
});

void test('reversal preserves labels committed by history and rejects stale endpoints', () =>
  check(
    fc.property(
      fc.string(),
      fc.constantFrom('label', 'lock', 'replace'),
      (label, action) => {
        const {board, edge, calls} = fixture();
        board.requestPushHistory.run = () => {
          if (calls.length) return;
          calls.push('history');
          if (action === 'lock') board.readonly = true;
          if (action === 'replace') board.edges.set(edge.id, {...edge});
          if (action === 'label') edge.setData({...edge.getData(), label});
        };
        assert.equal(reverseArrow(board, edge), action === 'label');
        assert.equal(
          edge.getData().label,
          action === 'label' ? label : 'Context',
        );
        assert.equal(calls.includes('save'), action === 'label');
      },
    ),
  ));

void test('a direction menu never applies to a replaced selection or a disposed session', () =>
  check(
    fc.property(
      fc.array(
        fc.constantFrom('lock', 'detach', 'clear', 'replace', 'dispose'),
        {minLength: 1},
      ),
      steps => {
        const {board, edge, calls, button, Popup, install} = directionFixture();
        const menus = install()!;
        const dispose = menus.mount(board)!;
        const popup = new Popup().setParentElement(button);
        assert.ok(popup.click);
        for (const step of steps) {
          if (step === 'lock') board.readonly = true;
          if (step === 'detach') board.wrapperEl.isConnected = false;
          if (step === 'clear') board.selection.clear();
          if (step === 'replace') board.edges.set(edge.id, {...edge});
          if (step === 'dispose') dispose();
          popup.click();
        }
        menus.destroy();
        assert.deepEqual(calls, []);
      },
    ),
  ));
