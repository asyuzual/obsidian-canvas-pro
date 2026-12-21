import assert from 'node:assert/strict';
import {test} from 'node:test';
import fc from 'fast-check';
import {CardEditors} from './card-editors';
import {check} from './property';

function fixture() {
  let fire = () => {};
  let disconnects = 0;
  let editing = false;
  let doc: HTMLElement | undefined;
  const frame = {
    contentDocument: {
      get documentElement() {
        return doc;
      },
    },
  };
  const layer = {
    ownerDocument: {
      defaultView: {
        MutationObserver: class {
          constructor(callback: (records: unknown[]) => void) {
            fire = () => callback([{type: 'attributes', target: node}]);
          }
          observe() {}
          disconnect() {
            disconnects++;
          }
        },
      },
    },
    querySelectorAll: () => [],
    addEventListener() {},
    removeEventListener() {},
  };
  const node = {
    parentElement: layer,
    matches: () => editing,
    classList: {contains: () => editing},
    querySelector: () => frame,
  };
  return {
    layer: layer as unknown as HTMLElement,
    show(value?: HTMLElement) {
      doc = value;
      editing = !!value;
      fire();
    },
    disconnects: () => disconnects,
  };
}

function root() {
  const classes = new Set<string>();
  return {
    classList: {
      add: (name: string) => classes.add(name),
      remove: (name: string) => classes.delete(name),
      contains: (name: string) => classes.has(name),
    },
  } as unknown as HTMLElement;
}

void test('document identity alone controls tool lifetimes even with failing peers', t => {
  t.mock.method(console, 'warn', () => {});
  check(
    fc.property(
      fc.array(fc.integer({min: 0, max: 3}), {minLength: 1, maxLength: 28}),
      fc.constantFrom('attach', 'refresh', 'destroy', 'none'),
      (sequence, fault) => {
        const dom = fixture();
        const docs = [undefined, root(), root(), root()];
        const calls: string[] = [];
        const expected: string[] = [];
        let active = 0;
        let updates = 0;
        let repeated = 0;
        const fail = (stage: string) => {
          if (fault === stage) throw Error(stage);
        };
        const editors = new CardEditors(dom.layer, {
          typography: () => {
            fail('attach');
            return {
              refresh: () => {
                updates++;
                fail('refresh');
              },
              destroy: () => fail('destroy'),
            };
          },
          table: ({root}) => {
            const id = docs.indexOf(root);
            calls.push('open' + id);
            return () => calls.push('close' + id);
          },
          selection: ({root}) => {
            const id = docs.indexOf(root);
            calls.push('select' + id);
            return () => calls.push('release' + id);
          },
        });
        for (const next of [...sequence, 0]) {
          if (active && active === next) repeated++;
          if (active !== next) {
            if (active) expected.push('release' + active, 'close' + active);
            if (next) expected.push('open' + next, 'select' + next);
            active = next;
          }
          dom.show(docs[next]);
          for (let i = 1; i < docs.length; i++)
            assert.equal(
              docs[i]!.classList.contains('canvas-lod-sized'),
              i === active,
            );
        }
        editors.destroy();
        editors.destroy();
        dom.show(docs[1]);
        assert.equal(updates, fault === 'attach' ? 0 : repeated);
        assert.equal(dom.disconnects(), 1);
        assert.deepEqual(calls, expected);
      },
    ),
  );
});

void test('unloading an active editor cleans healthy siblings even when one disposer throws', t => {
  t.mock.method(console, 'warn', () => {});
  const dom = fixture();
  const doc = root();
  const released: string[] = [];
  const editors = new CardEditors(dom.layer, {
    first: () => () => released.push('first'),
    broken: () => () => {
      throw Error('closed window');
    },
    last: () => () => released.push('last'),
  });
  dom.show(doc);
  editors.destroy();
  editors.destroy();
  dom.show(doc);
  assert.deepEqual(released, ['last', 'first']);
  assert.equal(doc.classList.contains('canvas-lod-sized'), false);
});
