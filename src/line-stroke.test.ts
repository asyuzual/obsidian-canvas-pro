import assert from 'node:assert/strict';
import {test} from 'node:test';
import fc from 'fast-check';
import {check} from './property';
import {dragLine, type LineDrag} from './line-edit';
import {
  baseStyle,
  segments,
  pathData,
  distance,
  type CanvasLine,
} from './line-geometry';
import {insertionPoint, newSketchSeed, strokePaths} from './line-stroke';
import {editLines, readLines, validLine} from './line-store';

const coord = fc.integer({min: -5000, max: 5000});
const point = fc.tuple(coord, coord);
const seed = fc.integer({min: 1, max: 0x7ffffffe});
const example: CanvasLine = {
  ...baseStyle,
  id: 'old',
  points: [
    [0, 0],
    [240, 0],
  ],
  sketch: true,
  end: 'arrow',
};
function paint(line: CanvasLine) {
  return strokePaths(line, segments(line));
}

void test('seeded brush keeps both endpoints and survives saving, zoom-independent redraw and duplicate', () =>
  check(
    fc.property(
      fc.array(point, {minLength: 2, maxLength: 9}),
      seed,
      fc.constantFrom('solid', 'dash', 'dot'),
      point,
      (points, sketchSeed, dash, tip) => {
        const line: CanvasLine = {...example, points, sketchSeed, dash, tip};
        const original = structuredClone(line);
        const result = paint(line);
        assert.deepEqual(line, original);
        assert.deepEqual(paint({...original, id: 'dup'}), result);
        const path = result.bodies[0].d;
        assert.doesNotMatch(result.hit, /NaN|Infinity|undefined/);
        const passes = path.split('M').slice(1);
        assert.equal(passes.length, dash === 'solid' ? 2 : 1);
        for (const pass of passes) {
          assert.ok(pass.startsWith(points[0].join(' ') + ' C'));
          assert.ok(
            pass.trim().endsWith(' ' + points[points.length - 1].join(' ')),
          );
        }
        assert.ok(result.hit.startsWith(path));
      },
    ),
  ));

void test('0.1.6 shapes keep their original two paths and metadata next to seeded lines', () =>
  check(
    fc.property(point, seed, (bend, sketchSeed) => {
      const old: CanvasLine = {
        ...example,
        points: [[0, 0], bend, [240, 0]],
        arc: true,
      };
      const raw = structuredClone(old);
      const added = editLines(
        {canvasProLines: {version: 1, lines: [old]}},
        undefined,
        {...example, id: 'new', sketchSeed},
      );
      assert.ok(added);
      const [restored] = readLines(added)!;
      assert.deepEqual(restored, raw);
      const rough = old.width * 1.15;
      assert.deepEqual(
        paint(restored).bodies.map(b => b.d),
        [rough, -rough * 0.8].map(r => pathData(segments(raw), r)),
      );
      assert.equal(validLine({...old, sketchSeed}), true);
    }),
  ));

void test('filled triangle is one closed contour and dash styles never double the pen passes', () => {
  const line: CanvasLine = {
    ...example,
    end: 'triangle',
    start: 'bar',
    sketchSeed: 42,
    smooth: false,
    dash: 'dash',
  };
  const result = paint(line);
  assert.equal(result.end.match(/M/g)?.length, 1);
  assert.equal(result.end.match(/C/g)?.length, 3);
  assert.ok(result.end.endsWith('Z'));
  assert.equal(result.bodies[0].d.match(/M/g)?.length, 1);
  assert.notEqual(
    paint({...line, sketchSeed: 41}).bodies[0].d,
    result.bodies[0].d,
  );
  for (const sketchSeed of [0, -1, 1.1, 0x7fffffff, Infinity, NaN])
    assert.ok(!validLine({...line, sketchSeed}));
  assert.ok(validLine({...line, sketchSeed: newSketchSeed()}));
});

void test('insertion handle bisects travel along a nonuniform cubic, even when one handle collapses', () =>
  check(
    fc.property(
      fc.integer({min: 5, max: 3000}),
      fc.integer({min: 0, max: 100}),
      point,
      (width, ratio, [x, y]) => {
        const p = insertionPoint({
          a: [x, y],
          b: [x, y],
          c: [x + (width * ratio) / 100, y],
          d: [x + width, y],
        });
        assert.ok(distance(p, [x + width / 2, y]) <= width * 0.00011);
      },
    ),
  ));

void test('each preview is recomputed from the initial gesture and preserves the grip offset and both bindings', () =>
  check(
    fc.property(
      point,
      point,
      point,
      seed,
      (skipped, end, offset, sketchSeed) => {
        const base: CanvasLine = {
          ...example,
          sketchSeed,
          from: {node: 'A', u: 1, v: 0.4},
          to: {node: 'B', u: 0, v: 0.6},
        };
        const drag: LineDrag = {
          base,
          origin: [120, 0],
          kind: 'insert',
          precision: false,
          index: 1,
          offset,
        };
        const expected = dragLine(structuredClone(drag), end, false);
        dragLine(drag, skipped, false);
        const result = dragLine(drag, end, false);
        assert.deepEqual(result, expected);
        assert.deepEqual(result.draft.points, [
          base.points[0],
          [end[0] + offset[0], end[1] + offset[1]],
          base.points[1],
        ]);
        assert.equal(result.draft.from, base.from);
        assert.equal(result.draft.to, base.to);
        assert.equal(result.draft.sketchSeed, sketchSeed);
        assert.equal(result.draft.arc, undefined);
        assert.equal(base.points.length, 2);
      },
    ),
  ));

void test('editing only one endpoint leaves the other attached and preserves hand-adjusted tangents', () =>
  check(
    fc.property(point, point, (tail, tip) => {
      const base: CanvasLine = {
        ...example,
        tail,
        tip,
        sketchSeed: 578,
        from: {node: 'A', u: 0, v: 0.5},
        to: {node: 'B', u: 1, v: 0.6},
      };
      const drag: LineDrag = {
        base,
        origin: [0, 0],
        offset: [0, 0],
        kind: 'point',
        precision: false,
        index: 0,
      };
      const {draft} = dragLine(drag, [4, 8], true);
      assert.equal(draft.from, undefined);
      assert.deepEqual(draft.to, base.to);
      assert.deepEqual(draft.points[0], [4, 0]);
      const {b, c} = segments(draft)[0];
      assert.deepEqual(b, [tail[0] + 4, tail[1] + 0]);
      assert.deepEqual(c, [tip[0] + 240, tip[1] + 0]);
      assert.doesNotMatch(paint(draft).hit, /NaN|Infinity/);
    }),
  ));
