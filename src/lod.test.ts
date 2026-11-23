import {test} from 'node:test';
import assert from 'node:assert/strict';
import {
  GROUP_MIN_FONT_PX,
  GROUP_SCALE,
  MIN_FONT_PX,
  TITLE_AT_READ_PX,
  cardFontPx,
  cardLayout,
  cardTitleLayout,
  groupTitleFontPx,
  readScaleFor,
  visualLength,
  wrapLineCount,
} from './lod';

// Card sizes from the GSE course map.
const LECTURE = {w: 700, h: 260};
const LONG_TITLE = '第 5 讲 · 软件工程的来龙去脉';

void test('counts CJK as wider than Latin', () => {
  assert.equal(visualLength('第5讲'), 2.55);
});

void test('finds the zoom where Obsidian text becomes readable', () => {
  assert.equal(readScaleFor(16), 0.75);
  assert.equal(readScaleFor(0), 0.75);
});

void test('never shrinks card titles as you zoom in', () => {
  let last = 0;
  for (let s = 0.02; s < 1; s += 0.01) {
    const f = cardFontPx(s);
    assert.ok(f >= last, `smaller at ${s}`);
    assert.ok(f >= MIN_FONT_PX);
    last = f;
  }
  assert.equal(cardFontPx(0.75), TITLE_AT_READ_PX);
});

void test('titles grow relative to the cards as you zoom out', () => {
  // Font in canvas units = screen px / scale.
  const near = cardFontPx(0.5) / 0.5;
  const mid = cardFontPx(0.15) / 0.15;
  const far = cardFontPx(0.05) / 0.05;
  assert.ok(near < mid && mid < far);
});

void test('gives cards of different sizes the same title size', () => {
  const lecture = cardTitleLayout(700, 260, 0.18, 'A');
  const wide = cardTitleLayout(2300, 230, 0.18, 'A');
  assert.ok(lecture && wide);
  assert.equal(lecture.fontPx, wide.fontPx);
});

void test('shows a whole lecture title down to about 13% zoom', () => {
  for (const s of [0.6, 0.4, 0.28, 0.2, 0.17, 0.134, 0.13]) {
    const l = cardTitleLayout(LECTURE.w, LECTURE.h, s, LONG_TITLE);
    assert.ok(l && l.fits >= 1, `cut at ${s}: ${JSON.stringify(l)}`);
  }
});

void test('reports a crowded title when zoomed far out', () => {
  const l = cardTitleLayout(LECTURE.w, LECTURE.h, 0.08, LONG_TITLE);
  assert.ok(l && l.fits < 0.6);
});

void test('shrinks the font for a card too short for one line', () => {
  const l = cardTitleLayout(2300, 140, 0.1, '目标');
  assert.ok(l);
  assert.equal(l.lines, 1);
  assert.ok(l.fontPx < cardFontPx(0.1));
});

void test('hides titles on cards too small on screen', () => {
  assert.equal(cardTitleLayout(700, 260, 0.03, 'A'), null);
  assert.equal(cardTitleLayout(100, 260, 0.2, 'A'), null);
  assert.equal(cardTitleLayout(700, 260, 0.2, ''), null);
});

void test('wraps CJK anywhere but Latin words only between words', () => {
  assert.equal(wrapLineCount('一二三四五六', 3), 2);
  assert.equal(wrapLineCount('第 9 讲 · DeepSeek Harness', 7.5), 3);
  assert.equal(wrapLineCount('Supercalifragilistic', 5), 3);
  assert.equal(wrapLineCount('', 5), 1);
});

void test('shrinks a title with long Latin words until it fits whole', () => {
  const l = cardTitleLayout(700, 260, 0.17, '第 9 讲 · DeepSeek Harness');
  assert.ok(l && l.fits >= 1, JSON.stringify(l));
});

void test('adds the summary under the title when there is room', () => {
  const summary =
    '模型只看得到 context：写清「完成」是什么，把有效经验沉淀成 skill。';
  const roomy = cardLayout(
    700,
    260,
    0.6,
    '第 2 讲 · 提示词与上下文工程',
    summary,
  );
  assert.ok(roomy?.summary && roomy.summary.lines >= 2);
  const tight = cardLayout(
    700,
    260,
    0.15,
    '第 2 讲 · 提示词与上下文工程',
    summary,
  );
  assert.ok(tight && !tight.summary);
});

void test('leaves the summary out when the title itself is cut', () => {
  const l = cardLayout(700, 260, 0.08, LONG_TITLE, 'some summary');
  assert.ok(l && !l.summary);
});

void test('makes group titles bigger than card titles', () => {
  assert.equal(groupTitleFontPx(740, 0.15), cardFontPx(0.15) * GROUP_SCALE);
  assert.equal(groupTitleFontPx(100, 0.15), null);
});

void test('shrinks a group title to the room above it, within limits', () => {
  const free = groupTitleFontPx(740, 0.3) ?? 0;
  const tight = groupTitleFontPx(740, 0.3, 20) ?? 0;
  const none = groupTitleFontPx(740, 0.3, 0) ?? 0;
  assert.ok(tight < free);
  assert.equal(none, GROUP_MIN_FONT_PX);
});
