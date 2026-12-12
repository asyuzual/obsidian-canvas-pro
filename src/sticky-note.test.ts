import assert from 'node:assert/strict';
import {test} from 'node:test';
import fc from 'fast-check';
import {check} from './property';
import {addSticky, canAddSticky} from './sticky-note';

const axis = fc.integer({min: -400000, max: 400000}).map(n => n / 4);
const point = fc.record({x: axis, y: axis});
type Position = {x: number; y: number};
type Data = {id: string; type: string; text: string};

function fixture(center: Position, text: string, insert = true) {
  const calls: string[] = [];
  const card = (data: Data) => ({
    id: data.id,
    getData: () => data,
    startEditing: () => calls.push('edit ' + data.id),
  });
  const original = card({id: 'original', type: 'text', text});
  const nodes = new Map([[original.id, original]]);
  const imports: Array<{nodes: Data[]; edges: unknown[]}> = [];
  const classes = new Set<string>();
  const canvas = {
    readonly: false,
    wrapperEl: {
      isConnected: true,
      classList: {contains: (name: string) => classes.has(name)},
    },
    nodes,
    edges: new Map([['edge', {id: 'edge'}]]),
    posCenter: () => center,
    importData(data: {nodes: Data[]; edges: unknown[]}, replace: boolean) {
      calls.push('import');
      assert.equal(replace, false);
      imports.push(structuredClone(data));
      const added = data.nodes.map(card);
      if (insert) for (const item of added) nodes.set(item.id, item);
      return added;
    },
    requestSave: () => calls.push('save'),
    requestPushHistory: {run: () => calls.push('flush')},
    selectOnly: (item: ReturnType<typeof card>) =>
      calls.push('select ' + item.id),
  };
  return {canvas, classes, calls, imports, original};
}

void test('one sticky uses the requested center, preserves existing text and starts editing once', () =>
  check(
    fc.property(
      point,
      fc.option(point, {nil: undefined}),
      fc.string(),
      (center, pos, text) => {
        const {canvas, calls, imports, original} = fixture(center, text);
        const expected = pos ?? center;
        const x = Math.round(expected.x - 110);
        const y = Math.round(expected.y - 110);
        assert.equal(canAddSticky(canvas), true);
        assert.deepEqual(calls, []);
        assert.equal(addSticky(canvas, pos), true);
        assert.equal(imports.length, 1);
        const {id} = imports[0].nodes[0];
        assert.ok(typeof id === 'string' && id && !canvas.edges.has(id));
        assert.deepEqual(imports[0], {
          nodes: [
            {
              id,
              type: 'text',
              text: '',
              x,
              y,
              width: 220,
              height: 220,
              color: '3',
              canvasLodSticky: true,
            },
          ],
          edges: [],
        });
        assert.equal(canvas.nodes.size, 2);
        assert.equal(canvas.nodes.get('original'), original);
        assert.deepEqual(original.getData(), {
          id: 'original',
          type: 'text',
          text,
        });
        assert.deepEqual(
          calls.filter(c => c !== 'flush').sort(),
          ['import', 'save', 'select ' + id, 'edit ' + id].sort(),
        );
      },
    ),
  ));

void test('locked, detached, inking and unsupported boards reject the action without writes', () =>
  check(
    fc.property(
      point,
      fc.constantFrom(
        'lock',
        'detach',
        'ink',
        'importData',
        'requestSave',
        'requestPushHistory',
        'nodes',
        'wrapperEl',
      ),
      (center, fault) => {
        const {canvas, classes, calls} = fixture(center, '');
        if (fault === 'lock') canvas.readonly = true;
        else if (fault === 'detach') canvas.wrapperEl.isConnected = false;
        else if (fault === 'ink') classes.add('canvas-lod-inking');
        else Reflect.deleteProperty(canvas, fault);
        assert.equal(canAddSticky(canvas), false);
        assert.equal(addSticky(canvas), false);
        assert.deepEqual(calls, []);
      },
    ),
  ));

void test('nonfinite coordinates never reach history or import', () =>
  check(
    fc.property(
      point,
      fc.constantFrom('x', 'y'),
      fc.constantFrom(NaN, Infinity, -Infinity),
      fc.boolean(),
      (center, key, value, explicit) => {
        const invalid = {...center, [key]: value};
        const {canvas, calls} = fixture(explicit ? center : invalid, '');
        assert.equal(addSticky(canvas, explicit ? invalid : undefined), false);
        assert.deepEqual(calls, []);
      },
    ),
  ));

void test('a claimed import without an inserted card is never retried or edited', () =>
  check(
    fc.property(point, fc.string(), (center, text) => {
      const {canvas, calls, original} = fixture(center, text, false);
      assert.equal(addSticky(canvas), false);
      assert.deepEqual(
        calls.filter(c => c !== 'flush'),
        ['import'],
      );
      assert.deepEqual([...canvas.nodes.values()], [original]);
    }),
  ));
