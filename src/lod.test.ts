import {test} from 'node:test';
import assert from 'node:assert/strict';
import {MAX_FONT_PX, MIN_FONT_PX, titleLayout, visualLength} from './lod';

/** Height the laid-out title needs, in screen px. */
const needed = (l: {fontPx: number; lines: number}) =>
  l.fontPx * l.lines * 1.25;

void test('counts CJK as wider than Latin', () => {
  assert.equal(visualLength('第5讲'), 2.55);
});

void test('hides titles on cards too small on screen', () => {
  assert.equal(titleLayout(100, 100, 0.25, 'Hi'), null); // 25 px wide
  assert.equal(titleLayout(700, 40, 0.25, 'Hi'), null); // 10 px tall
  // 15 px tall is enough for one line at the smallest size
  const goal = titleLayout(2300, 180, 0.085, '目标');
  assert.equal(goal?.lines, 1);
  assert.ok((goal?.fontPx ?? 0) >= MIN_FONT_PX);
  assert.equal(titleLayout(700, 250, 0.25, ''), null);
});

void test('never draws above the max size, even on huge cards', () => {
  assert.equal(titleLayout(2300, 230, 1, 'A')?.fontPx, MAX_FONT_PX);
});

// Sizes from the GSE map at about 25% zoom: wide, short cards.
void test('fits a wide, short card by its height', () => {
  const l = titleLayout(700, 250, 0.25, '① 要什么');
  assert.ok(l);
  assert.ok(needed(l) <= 250 * 0.25);
});

void test('wraps a long title instead of overflowing', () => {
  const l = titleLayout(700, 260, 0.25, '第 5 讲 · 软件工程的来龙去脉');
  assert.ok(l);
  assert.ok(l.fontPx >= MIN_FONT_PX);
  assert.ok(needed(l) <= 260 * 0.25 + 0.01);
});

void test('cuts to the lines that fit when even the smallest font is too big', () => {
  const l = titleLayout(200, 80, 0.25, '一个非常非常非常非常非常非常长的标题');
  assert.deepEqual(l, {fontPx: MIN_FONT_PX, lines: 1});
});

void test('shrinks the title as you zoom out', () => {
  const near = titleLayout(300, 250, 0.3, '③ 怎么记')?.fontPx ?? 0;
  const far = titleLayout(300, 250, 0.2, '③ 怎么记')?.fontPx ?? 0;
  assert.ok(far < near);
});
