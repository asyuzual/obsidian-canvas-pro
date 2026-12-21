import assert from 'node:assert/strict';
import {test} from 'node:test';
import fc from 'fast-check';
import {check} from './property';
import {supportsInkStore} from './ink-store';
import {supportsDrawingStore, supportsPointerInput} from './drawing-host';
import {LineStore} from './line-store';
import {baseStyle} from './line-geometry';

function board() {
  return {
    data: {},
    view: {file: {}},
    nodes: new Map<string, never>(),
    readonly: false,
    history: {data: [{}]},
    requestPushHistory: {run() {}},
    getData() {
      return this.data;
    },
    requestSave() {},
    pushHistory() {},
    importData() {},
    clear() {},
    canvasEl: {ownerDocument: {defaultView: {}}},
    wrapperEl: {
      parentElement: {},
      ownerDocument: {defaultView: {}},
      setPointerCapture() {},
      hasPointerCapture() {},
      releasePointerCapture() {},
    },
  };
}

void test('line storage has no dependency on clear and still requires safe saves and imports', () =>
  check(
    fc.property(
      fc.subarray([
        'data',
        'view',
        'nodes',
        'history',
        'requestPushHistory',
        'getData',
        'pushHistory',
        'requestSave',
        'importData',
      ] as const),
      fc.constantFrom('ok', 'missing', 'locked', 'throws'),
      fc.boolean(),
      fc.boolean(),
      (missing, clear, locked, pointer) => {
        const host = board();
        for (const key of missing) Reflect.deleteProperty(host, key);
        if (clear === 'missing') Reflect.deleteProperty(host, 'clear');
        if (clear === 'locked')
          Object.defineProperty(host, 'clear', {configurable: false});
        if (clear === 'throws')
          Object.defineProperty(host, 'clear', {
            get() {
              throw Error('clear');
            },
          });
        if (locked)
          Object.defineProperty(host, 'importData', {configurable: false});
        if (!pointer)
          Reflect.deleteProperty(host.wrapperEl, 'releasePointerCapture');
        const safe = !missing.length && !locked;
        assert.equal(supportsDrawingStore(host), safe);
        assert.equal(supportsPointerInput(host), pointer);
        if (clear !== 'throws')
          assert.equal(supportsInkStore(host), safe && clear === 'ok');
      },
    ),
  ));

void test('without clear, lines commit and undo without touching other board metadata', () =>
  check(
    fc.property(
      fc.integer({min: 1, max: 12}),
      fc.boolean(),
      (count, locked) => {
        const host = board();
        if (locked) Object.defineProperty(host, 'clear', {configurable: false});
        else Reflect.deleteProperty(host, 'clear');
        const original = host.importData;
        let saves = 0;
        host.requestSave = () => saves++;
        host.data = {foreign: count};
        const store = new LineStore(host, () => {});
        try {
          const history = [];
          for (let i = 0; i < count; i++) {
            history.push(host.data);
            assert.equal(
              store.commit(undefined, {
                ...baseStyle,
                id: String(i),
                points: [
                  [0, 0],
                  [i + 1, 7],
                ],
              }),
              true,
            );
            assert.equal(store.all()?.length, i + 1);
          }
          assert.equal(saves, count);
          while (history.length) {
            host.data = history.pop()!;
            host.importData();
            assert.equal(store.all()?.length, history.length);
          }
          assert.deepEqual(host.data, {foreign: count});
        } finally {
          store.destroy();
        }
        assert.ok(host.importData === original);
      },
    ),
  ));
