import {test} from 'node:test';
import assert from 'node:assert/strict';
import fc from 'fast-check';
import {check} from './property';
import {selectionPosition, visibleSelection} from './selection-position';

function rect(x: number, y: number, width: number, height: number) {
  return {left: x, top: y, right: x + width, bottom: y + height};
}
const bar = {width: 108, height: 38};
const viewport = rect(60, 90, 600, 400);
const title = rect(210, 230, 170, 85);
const menu = rect(200, 175, 158, 38);

void test('a wrapped title clears the card toolbar by moving below the last line', () => {
  assert.deepEqual(selectionPosition(viewport, bar, title, [menu]), {
    left: 181,
    top: 233,
  });
  assert.deepEqual(selectionPosition(viewport, bar, title, []), {
    left: 181,
    top: 94,
  });
  const elsewhere = rect(420, 175, 158, 38);
  assert.deepEqual(selectionPosition(viewport, bar, title, [elsewhere]), {
    left: 181,
    top: 94,
  });
});

void test('a clipped selection uses the visible iframe and pane at fractional zoom', () => {
  const frame = rect(25, 120, 260, 160);
  const rows = [
    rect(0, -4, 110, 16),
    rect(20, 80, 240, 45),
    rect(0, 140, 80, 20),
  ];
  assert.deepEqual(visibleSelection(rows, frame, viewport, 1.25, 1.5), {
    left: 60,
    top: 120,
    right: 285,
    bottom: 280,
  });
  assert.equal(
    visibleSelection([rows[2]], frame, viewport, 1.25, 1.5),
    undefined,
  );
  assert.equal(
    visibleSelection([rect(0, 0, 0, 10)], frame, viewport, 2, 2),
    undefined,
  );
});

void test('near the bottom the bar fits above the card menu, clear of the selection', () => {
  const heading = rect(232, 380, 200, 94);
  const native = rect(240, 330, 184, 38);
  const sidebar = rect(610, 106, 36, 260);
  assert.deepEqual(
    selectionPosition(viewport, bar, heading, [sidebar, native]),
    {
      left: 218,
      top: 194,
    },
  );
});

void test('when a tall selection fills the pane, use side space or a clear patch of text', () => {
  const pane = rect(0, 0, 420, 200);
  const selection = rect(150, 20, 130, 170);
  const native = rect(140, 10, 150, 38);
  const beside = selectionPosition(pane, bar, selection, [native])!;
  assert.ok(
    beside.left + bar.width <= selection.left || beside.left >= selection.right,
  );
  assert.ok(
    beside.left + bar.width <= native.left ||
      beside.left >= native.right ||
      beside.top >= native.bottom ||
      beside.top + bar.height <= native.top,
  );
  const tight = rect(0, 0, 166, 126);
  const row = rect(4, 5, 154, 38);
  const lower = selectionPosition(tight, bar, tight, [row])!;
  assert.ok(lower.top >= row.bottom && lower.top + bar.height <= 126);
  assert.equal(
    selectionPosition(rect(0, 0, 160, 68), bar, tight, [row]),
    undefined,
  );
});

void test('placement stays in the current pane and clear of visible controls', () =>
  check(
    fc.property(
      fc.integer({min: 108, max: 1600}),
      fc.integer({min: 38, max: 980}),
      fc.integer({min: 0, max: 2000}),
      fc.integer({min: 0, max: 2000}),
      fc.array(
        fc.tuple(
          fc.integer({min: 0, max: 880}),
          fc.integer({min: 0, max: 520}),
        ),
        {maxLength: 4},
      ),
      (width, height, x, y, points) => {
        const pane = rect(41, 19, width, height);
        const blockers = points.map(([x, y]) => rect(x + 41, y + 19, 157, 38));
        const text = rect(41 + (x % width), 19 + (y % height), 90, 60);
        const free = selectionPosition(pane, bar, text, blockers);
        const pos = free ?? selectionPosition(pane, bar, text, [])!;
        assert.ok(pos.left >= 0 && pos.left + bar.width <= width);
        assert.ok(pos.top >= 0 && pos.top + bar.height <= height);
        if (free)
          for (const r of blockers) {
            const l = 41 + free.left;
            const t = 19 + free.top;
            assert.ok(
              l + bar.width + 8 <= r.left ||
                l >= r.right + 8 ||
                t + bar.height + 8 <= r.top ||
                t >= r.bottom + 8,
            );
          }
      },
    ),
  ));

void test('clipping a zoomed selection ignores off-frame rows and keeps visible fragments', () =>
  check(
    fc.property(
      fc.integer({min: 1, max: 24}),
      fc.integer({min: 1, max: 24}),
      fc.array(fc.integer({min: 0, max: 23})),
      (scaleX, scaleY, indices) => {
        const sx = scaleX / 8;
        const sy = scaleY / 8;
        const frame = rect(20, 40, 100 * sx, 240 * sy);
        const pane = rect(20 + 20 * sx, 40 + 30 * sy, 100 * sx, 240 * sy);
        const visible = indices.filter(i => i >= 3);
        const rows = indices.map(i => rect(0, i * 10, 130, 10));
        rows.push(rect(0, 240, 130, 10), rect(-100, 0, 100, 240));
        const actual = visibleSelection(rows, frame, pane, sx, sy);
        assert.deepEqual(
          actual,
          visible.length
            ? {
                left: pane.left,
                right: frame.right,
                top: 40 + Math.min(...visible) * 10 * sy,
                bottom: 40 + (Math.max(...visible) + 1) * 10 * sy,
              }
            : undefined,
        );
      },
    ),
  ));
