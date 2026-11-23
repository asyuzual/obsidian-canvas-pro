import {test} from 'node:test';
import assert from 'node:assert/strict';
import type {Card} from './card';
import {NodeMatcher} from './match';

const card = (id: string, x: number, y: number): Card => ({
  id,
  kind: 'text',
  rect: {x, y, width: 700, height: 260},
  title: id,
});
const at = (x: number, y: number) => ({x, y, width: 700, height: 260});

void test('matches nodes to cards by rectangle', () => {
  const m = new NodeMatcher<object>();
  const a = {};
  const g = {};
  const out = m.match(
    [
      {el: a, rect: at(0, 50)},
      {el: g, rect: {x: -20, y: -280, width: 740, height: 1270}}, // a group
    ],
    [card('L5', 0, 50), card('L6', 0, 350)],
  );
  assert.deepEqual([...out.keys()], ['L5']);
});

void test('keeps the match while a card is dragged away from its saved spot', () => {
  const m = new NodeMatcher<object>();
  const el = {};
  const cards = [card('L5', 0, 50)];
  m.match([{el, rect: at(0, 50)}], cards);
  const out = m.match([{el, rect: at(2700, 1100)}], cards);
  assert.deepEqual(out.get('L5')?.rect, at(2700, 1100));
});

void test('does not match an unknown node that is off its card', () => {
  const m = new NodeMatcher<object>();
  const out = m.match([{el: {}, rect: at(2700, 1100)}], [card('L5', 0, 50)]);
  assert.equal(out.size, 0);
});

void test('drops a remembered match once its card is gone', () => {
  const m = new NodeMatcher<object>();
  const el = {};
  m.match([{el, rect: at(0, 50)}], [card('L5', 0, 50)]);
  const out = m.match([{el, rect: at(0, 50)}], [card('L6', 0, 350)]);
  assert.equal(out.size, 0);
});
