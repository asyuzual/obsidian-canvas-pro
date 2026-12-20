import assert from 'node:assert/strict';
import {test} from 'node:test';
import fc from 'fast-check';
import {check} from './property';
import {ownsColorTargets, RecentColors} from './recent-colors';

function vault(initial: unknown = null) {
  return {
    value: initial,
    writes: 0,
    loadLocalStorage() {
      return structuredClone(this.value);
    },
    saveLocalStorage(_key: string, value: unknown) {
      this.value = structuredClone(value);
      this.writes++;
    },
  };
}

const hex = fc
  .integer({min: 0, max: 0xffffff})
  .map(n => '#' + n.toString(16).padStart(6, '0'));

void test('cards and groups share the last six distinct preset and custom choices across windows and restarts', () =>
  check(
    fc.property(
      fc.array(fc.oneof(hex, fc.integer({min: 1, max: 6}).map(String)), {
        minLength: 1,
        maxLength: 12,
      }),
      fc.array(fc.nat(25), {minLength: 1, maxLength: 40}),
      (colors, choices) => {
        const storage = vault();
        const card = new RecentColors(storage);
        const group = new RecentColors(storage);
        const otherVault = new RecentColors(vault());
        const selected: string[] = [];
        for (const i of choices) {
          const color = colors[i % colors.length];
          const writer = i % 2 === 0 ? card : group;
          writer.remember(i % 3 === 0 ? color.toUpperCase() : color);
          selected.push(color);
        }
        const last = selected.filter(
          (color, i) => selected.lastIndexOf(color) === i,
        );
        const expected = last.slice(-6).reverse();
        assert.deepEqual(card.list(), expected);
        assert.deepEqual(group.list(), expected);
        assert.deepEqual(new RecentColors(storage).list(), expected);
        assert.deepEqual(otherVault.list(), []);
        assert.deepEqual(storage.value, expected);
      },
    ),
  ));

void test('clearing a color, invalid presets and reselecting the latest color do not evict recent choices', () => {
  const storage = vault();
  const history = new RecentColors(storage);
  for (const value of [
    '#8Ab1cd',
    '#8ab1cd',
    '',
    '0',
    '7',
    '00',
    '#fff',
    '#12345678',
  ])
    history.remember(value);
  assert.equal(storage.writes, 1);
  assert.deepEqual(history.list(), ['#8ab1cd']);
});

void test('only valid preset IDs and hex colors from vault storage reach swatches', () =>
  check(
    fc.property(fc.jsonValue(), hex, (unknown, color) => {
      const raw = [
        unknown,
        '#123',
        color,
        color.toUpperCase(),
        'var(--text-normal)',
      ];
      const storage = vault(raw);
      const colors = new RecentColors(storage).list();
      assert.ok(colors.includes(color));
      assert.equal(colors.length, new Set(colors).size);
      for (const item of colors) assert.match(item, /^(?:[1-6]|#[0-9a-f]{6})$/);
      assert.equal(storage.writes, 0);
      assert.deepEqual(storage.value, raw);
      assert.deepEqual(new RecentColors(vault({colors})).list(), []);
    }),
  ));

void test('choosing a preset keeps its theme ID and preserves older custom history', () => {
  const storage = vault(['#224499', '#e79c50']);
  const history = new RecentColors(storage);
  for (const choice of ['5', '1', '#224499', '1']) history.remember(choice);
  assert.deepEqual(history.list(), ['1', '#224499', '5', '#e79c50']);
});

void test('mixed cards and edges work until one selected object becomes stale', () =>
  check(
    fc.property(
      fc.array(fc.boolean(), {maxLength: 32}),
      fc.nat(),
      (types, n) => {
        const targets = types.map((_, i) => ({id: String(i)}));
        const nodes = new Map<string, {id: string}>();
        const edges = new Map<string, {id: string}>();
        targets.forEach((t, i) => (types[i] ? nodes : edges).set(t.id, t));
        const board = {nodes, edges};
        assert.equal(ownsColorTargets(board, targets), types.includes(true));
        assert.equal(
          ownsColorTargets({nodes}, targets),
          types.length > 0 && types.every(Boolean),
        );
        if (!targets.length) return;
        const index = n % targets.length;
        const target = targets[index];
        (types[index] ? nodes : edges).set(target.id, {...target});
        assert.equal(ownsColorTargets(board, targets), false);
      },
    ),
  ));

void test('open palettes refresh on committed changes only and stop listening after closing', () =>
  check(
    fc.property(fc.array(hex, {minLength: 1, maxLength: 25}), colors => {
      const vaultA = vault();
      const a = new RecentColors(vaultA);
      const b = new RecentColors(vaultA);
      let count = 0;
      const stop = b.subscribe(() => {
        count++;
        assert.deepEqual(a.list(), b.list());
      });
      for (const color of colors) {
        a.remember(color);
        a.remember(color);
      }
      stop();
      assert.equal(count, vaultA.writes);
      const total = count;
      a.remember('1');
      assert.equal(count, total);
    }),
  ));
