import assert from 'node:assert/strict';
import {test} from 'node:test';
import fc from 'fast-check';
import {check} from './property';
import {
  decorateFlowchart,
  edgeTone,
  fittedWidth,
  pastelTone,
  roundedDiamond,
} from './mermaid';

void test('pastel class colors keep their roles across different shapes', () => {
  assert.equal(pastelTone('rgb(220, 235, 255)'), 'blue');
  assert.equal(pastelTone('rgb(255, 240, 194)'), 'honey');
  assert.equal(pastelTone('rgb(201, 244, 216)'), 'mint');
  assert.equal(pastelTone('rgb(255, 209, 204)'), 'rose');
  for (const raw of [
    '',
    'none',
    'var(--ink)',
    'rgba(200, 240, 255, 0.5)',
    'url(#a)',
    'rgb(51, 102, 0)',
    'rgb(255, 255, 255)',
  ])
    assert.equal(pastelTone(raw), undefined);
});

void test('never remap dark, saturated, or nearly neutral colors', () => {
  const channel = fc.integer({min: 0, max: 255});
  check(
    fc.property(channel, channel, channel, (r, g, b) => {
      const hi = Math.max(r, g, b);
      const lo = Math.min(r, g, b);
      if (lo < 145 || hi < 200 || hi - lo < 12)
        assert.equal(
          pastelTone('rgb(' + [r, g, b].join(', ') + ')'),
          undefined,
        );
    }),
  );
});

void test('edge and label colors use only an unambiguous target', () => {
  const ids = new Map([
    ['a', 'mint'],
    ['b_c', 'blue'],
    ['c', 'honey'],
  ]);
  assert.equal(edgeTone('L_a_b_c_0', ids), 'blue');
  ids.set('a_b', 'violet');
  assert.equal(edgeTone('L_a_b_c_0', ids), undefined);
  ids.set('b_c', '');
  assert.equal(edgeTone('L_a_b_c_0', ids), undefined);
  assert.equal(edgeTone('L_missing_c_0', ids), undefined);
  assert.equal(edgeTone('author-edge', ids), undefined);
});

void test('underscores and parallel edge indices do not change the endpoint', () => {
  check(
    fc.property(fc.nat(), fc.nat(), fc.nat(), (a, b, i) => {
      const from = 'from_' + a;
      const to = 'to_' + b;
      const ids = new Map([
        [from, 'honey'],
        [to, 'mint'],
      ]);
      assert.equal(edgeTone('L_' + from + '_' + to + '_' + i, ids), 'mint');
    }),
  );
});

void test('rounded decisions retain all four connection points and bounds', () => {
  const size = fc.integer({min: 1, max: 5000});
  check(
    fc.property(size, size, fc.integer(), fc.integer(), (w, h, x, y) => {
      const corners = [
        {x, y: y - h},
        {x: x + w, y},
        {x, y: y + h},
        {x: x - w, y},
      ];
      const points = roundedDiamond(corners)
        ?.split(' ')
        .map(p => p.split(',').map(Number));
      assert.ok(points);
      for (const tip of corners)
        assert.ok(points.some(([x, y]) => x === tip.x && y === tip.y));
      for (const [px, py] of points)
        assert.ok(Math.abs(px - x) <= w && Math.abs(py - y) <= h);
    }),
  );
  assert.equal(roundedDiamond([]), undefined);
});

void test('contrasting accents and unsupported paints never collapse into a pastel fill', () =>
  check(
    fc.property(
      fc.integer({min: 155, max: 215}),
      fc.integer({min: 10, max: 255}),
      fc.boolean(),
      (n, x, reverse) => {
        const fill = 'rgb(' + [n, n, 255].join(',') + ')';
        const border = 'rgb(' + [0, 0, Math.max(x, 12)].join(',') + ')';
        const red = 'rgb(' + [x, 0, 0].join(',') + ')';
        assert.equal(pastelTone(fill, [border, '']), 'blue');
        for (const accent of [red, 'none', 'var(--alert)', 'rgba(0,0,0,0.5)']) {
          assert.equal(
            pastelTone(fill, reverse ? [accent, border] : [border, accent]),
            undefined,
          );
        }
      },
    ),
  ));

void test('single-line labels keep their gutters without stretching short text', () =>
  check(
    fc.property(
      fc.integer({min: 17, max: 10000}),
      fc.nat(20000),
      (width, text) => {
        const fit = fittedWidth(width, text);
        assert.equal(fit ?? text, Math.min(text, width - 16));
        if (fit !== undefined) assert.ok(fit > 0 && fit < text);
      },
    ),
  ));

void test('edge colors agree with exhaustive parsing even for overlapping IDs', () => {
  const id = fc
    .array(fc.constantFrom('a', 'b', '_'), {minLength: 1, maxLength: 5})
    .map(chars => chars.join(''));
  check(
    fc.property(
      fc.array(id, {maxLength: 12}),
      id,
      id,
      fc.nat(),
      (others, from, to, i) => {
        const ids = new Map(
          [...others, from, to].map((key, j) => [
            key,
            j % 3 === 0 ? '' : String(j),
          ]),
        );
        const pair = from + '_' + to;
        const candidates = [];
        for (const a of ids.keys())
          for (const [b, tone] of ids)
            if (a + '_' + b === pair) candidates.push(tone);
        assert.equal(
          edgeTone('L_' + pair + '_' + i, ids),
          candidates.length === 1 ? candidates[0] || undefined : undefined,
        );
      },
    ),
  );
});

void test('unloading restores fitted SVG labels without reverting later host changes', () =>
  check(
    fc.property(
      fc.integer({min: 60, max: 700}),
      fc.nat(1000),
      fc.boolean(),
      fc.boolean(),
      (width, measured, external, wrap) => {
        const attrs = new Map<string, string>();
        const label = {
          childElementCount: wrap ? 2 : 0,
          textContent: 'ThreadPoolExecutor.CallerRunsPolicy',
          getComputedTextLength: () => measured,
          hasAttribute: (key: string) => attrs.has(key),
          getAttribute: (key: string) => attrs.get(key) ?? null,
          setAttribute: (key: string, value: string) => attrs.set(key, value),
          removeAttribute: (key: string) => attrs.delete(key),
        };
        const rect = {getAttribute: () => String(width)};
        const node = {
          classList: {contains: (name: string) => name === 'pele-shape-rect'},
          dataset: {id: 'a'},
          querySelector: (selector: string) =>
            selector.includes('text.')
              ? label
              : selector === 'rect'
                ? rect
                : null,
        };
        const svg = {
          querySelectorAll: (selector: string) =>
            selector === '.pele-node' ? [node] : [],
        };
        const undo = decorateFlowchart(svg as unknown as Element);
        assert.equal(
          attrs.get('textLength'),
          !wrap && measured > width - 16 ? String(width - 16) : undefined,
        );
        if (external) attrs.set('textLength', '999');
        undo();
        undo();
        assert.deepEqual([...attrs], external ? [['textLength', '999']] : []);
      },
    ),
  ));
