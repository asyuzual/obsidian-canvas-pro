import {test} from 'node:test';
import assert from 'node:assert/strict';
import {canUseCards, copyCards, duplicateCards} from './card-actions';
import type {CardCanvas} from './card-actions';

function card(id: string, x = 0, type = 'text') {
  const data = {
    id,
    type,
    x,
    y: 0,
    width: 100,
    height: 60,
    canvasLodInk: {version: 1, strokes: [{id: 'stroke'}]},
  };
  return {
    id,
    isEditing: false,
    getData: () => data,
    getBBox: () => ({minX: x, minY: 0, maxX: x + 100, maxY: 60}),
  };
}

function fixture() {
  const a = card('a'),
    b = card('b', 140),
    group = card('g', 0, 'group');
  const selection = new Set([a]);
  const calls: string[] = [];
  const clipboard = new Map<string, string>();
  let write: ((e: ClipboardEvent) => void) | undefined;
  const doc = {
    activeElement: null as unknown,
    addEventListener(type: string, handler: typeof write) {
      assert.equal(type, 'copy');
      write = handler;
    },
    removeEventListener(type: string, handler: typeof write) {
      assert.equal(handler, write);
      write = undefined;
    },
    execCommand(cmd: string) {
      assert.equal(cmd, 'copy');
      write?.({
        clipboardData: {setData: clipboard.set.bind(clipboard)},
        preventDefault: () => calls.push('prevent'),
      } as unknown as ClipboardEvent);
      return true;
    },
  };
  const host = {
    ownerDocument: doc,
    isConnected: true,
    classList: {contains: () => false},
    focus: () => {
      doc.activeElement = host;
    },
  };
  const canvas: CardCanvas = {
    wrapperEl: host as unknown as HTMLElement,
    readonly: false,
    selection,
    nodes: new Map([a, b, group].map(n => [n.id, n])),
    getContainingNodes: () => [group, a, b],
    getIntersectingNodes: () => [],
    getSelectionData(items) {
      const nodes = [...items].map(n => (n as typeof a).getData());
      return {
        nodes,
        edges:
          items.has(a) && items.has(b)
            ? [{id: 'edge', fromNode: 'a', toNode: 'b'}]
            : [],
        center: {x: 50, y: 30},
      };
    },
    cloneData(data, offset) {
      for (const node of data.nodes) {
        node.id += '2';
        node.x += offset.x;
        node.y += offset.y;
      }
      for (const edge of data.edges) {
        edge.id += '2';
        edge.fromNode += '2';
        edge.toNode += '2';
      }
      return data;
    },
    importData(data, replace) {
      assert.equal(replace, false);
      calls.push('import');
      return new Set(data.nodes.map(n => card(n.id, n.x)));
    },
    selectAll(items) {
      calls.push([...items].map(n => n.id).join(','));
    },
    requestSave() {
      calls.push('save');
    },
    requestPushHistory: {
      run() {
        calls.push('flush');
      },
    },
  };
  return {
    canvas,
    selection,
    a,
    b,
    group,
    host,
    calls,
    clipboard,
    doc,
    listening: () => !!write,
  };
}

void test('duplicates the group once, preserves ink, and selects the new cards in one save', () => {
  const {canvas, selection, group, a, calls} = fixture();
  selection.add(group);
  const original = structuredClone(a.getData());
  const insert = canvas.importData;
  canvas.importData = (data, replace) => {
    assert.deepEqual(
      data.nodes.map(n => n.x),
      [280, 280, 420],
    );
    assert.deepEqual(data.nodes[0], {...original, id: 'a2', x: 280});
    assert.deepEqual(data.edges, [{id: 'edge2', fromNode: 'a2', toNode: 'b2'}]);
    return insert(data, replace);
  };
  assert.equal(duplicateCards(canvas), true);
  assert.deepEqual(calls, ['flush', 'import', 'save', 'flush', 'a2,g2,b2']);
  assert.deepEqual(a.getData(), original);
});

void test('uses a free neighbor, then the end of a crowded row', () => {
  const {canvas, b} = fixture();
  const positions: number[][] = [];
  canvas.getIntersectingNodes = box => (box.minX > 0 ? [b] : []);
  canvas.panIntoView = box => positions.push([box.minX, box.minY]);
  assert.ok(duplicateCards(canvas));
  canvas.getIntersectingNodes = () => [b];
  assert.ok(duplicateCards(canvas));
  assert.deepEqual(positions, [
    [0, 100],
    [280, 0],
  ]);
});

void test('copies the native Canvas payload and leaves subsequent text copies alone', () => {
  const {canvas, clipboard, calls, a, b, selection, listening} = fixture();
  selection.add(b);
  assert.ok(copyCards(canvas));
  assert.deepEqual([...clipboard.keys()], ['obsidian/canvas']);
  assert.deepEqual(
    JSON.parse(clipboard.get('obsidian/canvas')!),
    canvas.getSelectionData(new Set([a, b])),
  );
  assert.deepEqual(calls, ['prevent']);
  assert.equal(listening(), false);
});

void test('cleans up after clipboard denial and refuses to copy without focus', () => {
  const {doc, canvas, listening, host} = fixture();
  host.focus = () => {};
  assert.equal(copyCards(canvas), false);
  doc.activeElement = host;
  doc.execCommand = () => {
    throw new Error('denied');
  };
  assert.throws(() => copyCards(canvas), /denied/);
  assert.equal(listening(), false);
});

void test('ignores text editing, pen mode, locked boards, detached views and edges alone', () => {
  const {canvas, a, host, selection, calls, clipboard} = fixture();
  for (const block of [
    () => {
      a.isEditing = true;
    },
    () => {
      a.isEditing = false;
      host.classList.contains = () => true;
    },
    () => {
      host.classList.contains = () => false;
      canvas.readonly = true;
    },
    () => {
      canvas.readonly = false;
      host.isConnected = false;
    },
    () => {
      host.isConnected = true;
      selection.clear();
      selection.add(card('edge'));
    },
    () => {
      selection.clear();
    },
  ]) {
    block();
    assert.equal(copyCards(canvas), false);
    assert.equal(duplicateCards(canvas), false);
  }
  assert.equal(canUseCards({}), false);
  assert.deepEqual(calls, []);
  assert.equal(clipboard.size, 0);
});

void test('refuses to import colliding node IDs', () => {
  const {canvas, calls} = fixture();
  canvas.cloneData = data => data;
  assert.equal(duplicateCards(canvas), false);
  assert.deepEqual(calls, []);
});

void test('desktop menus use the native copy route without a browser gesture', () => {
  const {canvas, doc, calls, selection, group, listening} = fixture();
  Object.assign(doc, {
    defaultView: {
      electron: {
        remote: {
          getCurrentWebContents: () => ({
            copy: () => {
              calls.push('native');
            },
          }),
        },
      },
    },
  });
  doc.execCommand = () => {
    throw new Error('no user gesture');
  };
  assert.ok(copyCards(canvas));
  assert.deepEqual(calls, ['native']);
  selection.clear();
  selection.add(group);
  assert.ok(copyCards(canvas));
  assert.deepEqual(calls, ['native', 'g,a,b', 'native']);
  assert.equal(listening(), false);
});
