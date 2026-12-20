import assert from 'node:assert/strict';
import {test} from 'node:test';
import fc from 'fast-check';
import {check} from './property';
import {
  BORDERLESS,
  STICKY,
  canToggleCardBorders,
  installCardBorders,
  toggleCardBorders,
  willHideBorders,
} from './card-borders';

const selections = fc.array(fc.boolean(), {minLength: 1, maxLength: 24});
type Data = {
  id: string;
  type: string;
  canvasLodBorderless?: unknown;
  canvasLodSticky?: unknown;
};

function fixture(flags: boolean[], text = '') {
  const calls: string[] = [];
  function card(id: string, type: string, hidden = false) {
    let data: Data = {id, type, ...(hidden ? {canvasLodBorderless: true} : {})};
    const classes = new Set<string>();
    return {
      id,
      isEditing: false,
      getBBox: () => ({}),
      getData: () => data,
      setData(this: void, next: Data) {
        data = next;
      },
      hidden: () => classes.has(BORDERLESS),
      sticky: () => classes.has(STICKY),
      nodeEl: {
        classList: {
          toggle: (key: string, on: boolean) =>
            on ? classes.add(key) : classes.delete(key),
          remove: (...keys: string[]) =>
            keys.forEach(key => classes.delete(key)),
        },
      },
    };
  }
  const group = card('g', 'group');
  const cards = flags.map((hidden, i) =>
    card(String(i), i % 2 ? 'file' : 'text', hidden),
  );
  const original = {
    ...cards[0].getData(),
    text,
    color: '2',
    canvasLodInk: {
      version: 1,
      strokes: [{id: text, points: [[0, 1]], width: 2}],
    },
  };
  cards[0].setData(original);
  const selection = new Set([...cards, group]);
  const nodes = new Map([...selection].map(n => [n.id, n]));
  const canvas = {
    nodes,
    selection,
    readonly: false,
    wrapperEl: {isConnected: true, classList: {contains: () => false}},
    getContainingNodes: () => cards,
    requestSave: () => calls.push('save'),
    requestPushHistory: {run: () => calls.push('flush')},
    importData(this: void, data: {nodes: Data[]}) {
      for (const entry of data.nodes) nodes.get(entry.id)!.setData(entry);
    },
  };
  const snapshot = () => [...selection].map(n => n.getData());
  const styles = () => cards.map(n => n.hidden());
  return {canvas, cards, group, calls, snapshot, styles};
}

void test('mixed cards converge together without changing groups, ink or content even if the button throws', t => {
  t.mock.method(console, 'warn', () => {});
  check(
    fc.property(
      selections,
      fc.string(),
      fc.boolean(),
      (flags, text, broken) => {
        const {canvas, cards, group, calls, snapshot, styles} = fixture(
          flags,
          text,
        );
        const before = structuredClone(snapshot());
        const dispose = installCardBorders(canvas, () => {
          if (broken) throw Error('detached');
        })!;
        assert.deepEqual(styles(), flags);
        let hide = flags.includes(false);
        for (let step = 0; step < 2; step++) {
          assert.equal(willHideBorders(canvas), hide);
          assert.equal(toggleCardBorders(canvas), true);
          assert.deepEqual(calls.splice(0), ['flush', 'save', 'flush']);
          cards.forEach((n, i) => {
            const expected = {...before[i]};
            if (hide) expected.canvasLodBorderless = true;
            else delete expected.canvasLodBorderless;
            assert.equal(n.hidden(), hide);
            assert.deepEqual(n.getData(), expected);
          });
          assert.ok(!group.hidden());
          assert.deepEqual(group.getData(), before.at(-1));
          hide = !hide;
        }
        dispose();
      },
    ),
  );
});

void test('no write on locked boards, editing, groups alone or unknown schema', () => {
  check(
    fc.property(selections, fc.nat(), (flags, index) => {
      const {canvas, cards, group, calls} = fixture(flags);
      const dispose = installCardBorders(canvas)!;
      canvas.readonly = true;
      assert.equal(toggleCardBorders(canvas), false);
      canvas.readonly = false;
      const owner = cards[index % cards.length];
      owner.isEditing = true;
      assert.equal(toggleCardBorders(canvas), false);
      owner.isEditing = false;
      owner.setData({
        ...owner.getData(),
        canvasLodBorderless: 'future',
      });
      assert.equal(toggleCardBorders(canvas), false);
      canvas.selection = new Set([group]);
      assert.equal(canToggleCardBorders(canvas), false);
      assert.deepEqual(calls, []);
      dispose();
    }),
  );
});

void test('undo, paste and plugin reload update reused nodes once and discard stale callbacks', () => {
  check(
    fc.property(selections, fc.boolean(), (flags, retainWrapper) => {
      const {canvas, cards, calls, snapshot, styles} = fixture(flags);
      const {importData} = canvas;
      const before = snapshot();
      const hide = flags.includes(false);
      const states: (boolean | undefined)[] = [];
      const watch = () => states.push(willHideBorders(canvas));
      const dispose = installCardBorders(canvas, watch)!;
      assert.ok(toggleCardBorders(canvas));
      canvas.importData({nodes: before});
      assert.deepEqual(styles(), flags);
      if (retainWrapper) {
        const wrapped = canvas.importData;
        canvas.importData = data => wrapped(data);
      }
      dispose();
      if (!retainWrapper) assert.equal(canvas.importData, importData);
      assert.ok(cards.every(n => !n.hidden()));
      assert.equal(canToggleCardBorders(canvas), false);
      canvas.importData({nodes: before});
      const unload = installCardBorders(canvas, watch)!;
      dispose();
      canvas.importData({nodes: before});
      assert.deepEqual(states, [!hide, hide, hide]);
      assert.deepEqual(snapshot(), before);
      assert.deepEqual(calls, ['flush', 'save', 'flush']);
      unload();
    }),
  );
});

void test('a throw after any write rolls back all affected cards and skips save', () => {
  check(
    fc.property(selections, fc.nat(), (flags, index) => {
      const {canvas, cards, calls, snapshot, styles} = fixture(flags);
      const dispose = installCardBorders(canvas)!;
      const allHidden = flags.every(Boolean);
      const targets = cards.filter(n => n.hidden() === allHidden);
      const card = targets[index % targets.length];
      const before = structuredClone(snapshot());
      const set = card.setData;
      card.setData = data => {
        set(data);
        card.setData = set;
        throw Error('blocked');
      };
      assert.throws(() => toggleCardBorders(canvas), /blocked/);
      assert.deepEqual(snapshot(), before);
      assert.deepEqual(styles(), flags);
      assert.deepEqual(calls, ['flush']);
      dispose();
    }),
  );
});

void test('sticky styling follows only tagged text nodes and survives hide, restore and undo', () =>
  check(
    fc.property(selections, fc.string(), (flags, text) => {
      const {canvas, cards, group, snapshot} = fixture(flags, text);
      const before = snapshot();
      const dispose = installCardBorders(canvas)!;
      const tagged = before.map(data => ({...data, canvasLodSticky: true}));
      const sticky = () => cards.map(card => card.sticky());
      canvas.importData({nodes: tagged});
      const expected = cards.map(card => card.getData().type === 'text');
      assert.deepEqual(sticky(), expected);
      assert.equal(group.sticky(), false);
      assert.ok(toggleCardBorders(canvas));
      assert.ok(toggleCardBorders(canvas));
      assert.deepEqual(sticky(), expected);
      assert.ok(cards.every(card => card.getData().canvasLodSticky));
      canvas.importData({nodes: before});
      assert.ok(!sticky().some(Boolean));
      canvas.importData({nodes: tagged});
      dispose();
      assert.ok(!sticky().some(Boolean));
      assert.deepEqual(snapshot(), tagged);
    }),
  ));

void test('border changes preserve the latest card data and reject stale selections after a flush', () =>
  check(
    fc.property(selections, fc.string(), fc.boolean(), (flags, text, stale) => {
      const {canvas, cards, calls} = fixture(flags);
      const dispose = installCardBorders(canvas)!;
      const fresh = {...cards[0].getData(), text};
      canvas.requestPushHistory.run = () => {
        if (!calls.length) {
          cards[0].setData(fresh);
          if (stale) canvas.selection.clear();
        }
        return calls.push('flush');
      };
      try {
        assert.equal(toggleCardBorders(canvas), !stale);
        assert.equal(calls.includes('save'), !stale);
        assert.equal(Reflect.get(cards[0].getData(), 'text'), text);
      } finally {
        dispose();
      }
    }),
  ));
